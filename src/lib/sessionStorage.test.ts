import test from 'node:test';
import assert from 'node:assert/strict';
import { decryptText, deriveRoomCrypto, encryptText, randomSaltBase64 } from './crypto';
import {
  clearSavedSession,
  restoreSavedSession,
  saveActiveSession,
  savePendingSession,
  STORAGE_KEY,
} from './sessionStorage';
import type { ActiveSession, PendingSession, ServerConfig } from '../types';

function installMemoryLocalStorage() {
  const store = new Map<string, string>();
  const mockStorage: Storage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
  Object.defineProperty(globalThis, 'localStorage', {
    value: mockStorage,
    configurable: true,
    writable: true,
  });
  return mockStorage;
}

const server: ServerConfig = {
  mode: 'supabase',
  url: 'https://demo.supabase.co',
  anonKey: 'anon-key-placeholder-123456',
};

test('saveActiveSession and restoreSavedSession round-trip admin session and usable key', async () => {
  installMemoryLocalStorage();
  const salt = randomSaltBase64();
  const derived = await deriveRoomCrypto('test-password-123', salt, { extractable: true });
  const encrypted = await encryptText(derived.key, 'Hello session!');

  const session: ActiveSession = {
    server,
    roomId: '4829103745',
    roomTitle: 'Friends',
    role: 'admin',
    nick: 'admin_tux',
    sessionId: 'ses_admin_123456',
    memberToken: 'member-token-1234567890',
    adminToken: 'admin-token-1234567890',
    fingerprint: derived.fingerprint,
    key: derived.key,
    salt,
    createdAt: '2026-12-22T12:00:00.000Z',
  };

  await saveActiveSession(session);
  const restored = await restoreSavedSession(server);
  assert.ok(restored);
  assert.equal(restored.kind, 'chat');
  assert.equal(restored.session.roomId, session.roomId);
  assert.equal(restored.session.adminToken, session.adminToken);
  assert.equal(await decryptText(restored.session.key, encrypted.ciphertext, encrypted.iv), 'Hello session!');

  clearSavedSession();
  assert.equal(await restoreSavedSession(server), null);
});

test('savePendingSession and restoreSavedSession preserve waiting request and reject expired ones', async () => {
  const storage = installMemoryLocalStorage();
  const salt = randomSaltBase64();
  const derived = await deriveRoomCrypto('test-password-456', salt, { extractable: true });

  const pending: PendingSession = {
    server,
    room: {
      id: '1234567890',
      titleCiphertext: 'ct',
      titleIv: 'iv',
      salt,
      passwordVerifier: derived.passwordVerifier,
      createdAt: '2026-12-22T12:00:00.000Z',
    },
    roomTitle: 'Private',
    requestId: 'req-123',
    nick: 'guest',
    sessionId: 'ses_member_123456',
    memberToken: 'member-token-abcdef1234',
    fingerprint: derived.fingerprint,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    key: derived.key,
  };

  await savePendingSession(pending);
  const restored = await restoreSavedSession(server);
  assert.ok(restored);
  assert.equal(restored.kind, 'waiting');
  assert.equal(restored.pending.requestId, 'req-123');

  // Expired pending request must be cleared automatically
  await savePendingSession({
    ...pending,
    expiresAt: new Date(Date.now() - 1000).toISOString(),
  });
  assert.equal(await restoreSavedSession(server), null);
  assert.equal(storage.getItem(STORAGE_KEY), null);
});

test('restoreSavedSession clears session when backend URL changes', async () => {
  installMemoryLocalStorage();
  const salt = randomSaltBase64();
  const derived = await deriveRoomCrypto('test-password-789', salt, { extractable: true });

  await saveActiveSession({
    server,
    roomId: '9876543210',
    roomTitle: 'Test',
    role: 'member',
    nick: 'user1',
    sessionId: 'ses_user_123456',
    memberToken: 'member-token-9876543210',
    fingerprint: derived.fingerprint,
    key: derived.key,
    salt,
    createdAt: '2026-12-22T12:00:00.000Z',
  });

  const restored = await restoreSavedSession({
    mode: 'relay',
    url: 'http://localhost:3000',
  });
  assert.equal(restored, null);
});
