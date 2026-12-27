import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decryptText,
  deriveRoomCrypto,
  encryptText,
  generateJoinKeyPair,
  randomSaltBase64,
} from './crypto';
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

test('multi-room storage persists and removes groups independently', async () => {
  installMemoryLocalStorage();
  const { restoreAllSavedSessions } = await import('./sessionStorage');
  const salt1 = randomSaltBase64();
  const salt2 = randomSaltBase64();
  const d1 = await deriveRoomCrypto('password-room-one', salt1, { extractable: true });
  const d2 = await deriveRoomCrypto('password-room-two', salt2, { extractable: true });

  await saveActiveSession({
    server,
    roomId: '1111111111',
    roomTitle: 'Room One',
    role: 'admin',
    isOwner: true,
    nick: 'founder',
    sessionId: 'ses_founder_111',
    memberToken: 'member-token-1111111111',
    adminToken: 'admin-token-1111111111',
    fingerprint: d1.fingerprint,
    key: d1.key,
    salt: salt1,
    passwordVersion: 1,
    createdAt: '2026-12-22T12:00:00.000Z',
  });

  await saveActiveSession({
    server,
    roomId: '2222222222',
    roomTitle: 'Room Two',
    role: 'admin',
    isOwner: false,
    nick: 'coadmin',
    sessionId: 'ses_coadmin_222',
    memberToken: 'member-token-2222222222',
    fingerprint: d2.fingerprint,
    key: d2.key,
    salt: salt2,
    passwordVersion: 2,
    createdAt: '2026-12-22T12:05:00.000Z',
  });

  let all = await restoreAllSavedSessions(server);
  assert.equal(all.length, 2);

  // Removing room 1 keeps co-admin room 2 intact even without adminToken
  clearSavedSession('1111111111');
  all = await restoreAllSavedSessions(server);
  assert.equal(all.length, 1);
  assert.equal(all[0].kind, 'chat');
  if (all[0].kind === 'chat') {
    assert.equal(all[0].session.roomId, '2222222222');
    assert.equal(all[0].session.role, 'admin');
    assert.equal(all[0].session.isOwner, false);
    assert.equal(all[0].session.passwordVersion, 2);
  }
});

test('clearSavedSession prevents an in-flight saveActiveSession from resurrecting the session', async () => {
  installMemoryLocalStorage();
  const salt = randomSaltBase64();
  const derived = await deriveRoomCrypto('race-condition-pw', salt, { extractable: true });

  const session: ActiveSession = {
    server,
    roomId: '5555555555',
    roomTitle: 'Race Test',
    role: 'member',
    nick: 'leaver',
    sessionId: 'ses_leaver_555',
    memberToken: 'member-token-5555555555',
    fingerprint: derived.fingerprint,
    key: derived.key,
    salt,
    createdAt: '2026-12-22T12:10:00.000Z',
  };

  // Start saving (awaits async exportRoomKeyJwk), then clear immediately before it resolves
  const savePromise = saveActiveSession(session);
  clearSavedSession('5555555555');
  await savePromise;

  assert.equal(await restoreSavedSession(server), null);
});

test('savePendingSession and restoreSavedSession support public join requests with note and ephemeral key', async () => {
  installMemoryLocalStorage();
  const keyPair = await generateJoinKeyPair();
  const salt = randomSaltBase64();

  const pending: PendingSession = {
    server,
    room: {
      id: '7777777777',
      titleCiphertext: 'ct',
      titleIv: 'iv',
      salt,
      passwordVerifier: 'verifier-placeholder',
      createdAt: '2026-12-22T12:00:00.000Z',
      settings: {
        maxFileMb: 10,
        allowFiles: true,
        allowJoins: true,
        isPublic: true,
        requireApproval: true,
        slowModeSeconds: 1,
        maxMsgsPerWindow: 6,
        passwordVersion: 1,
      },
    },
    roomTitle: 'Public Group 7777777777',
    requestId: 'req-public-1',
    nick: 'visitor',
    note: 'Hi, I am from the design team',
    isPublicJoin: true,
    requesterPrivateKeyJwk: keyPair.privateKeyJwk,
    sessionId: 'ses_visitor_777',
    memberToken: 'member-token-7777777777',
    fingerprint: 'Pending',
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  };

  await savePendingSession(pending);
  const restored = await restoreSavedSession(server);
  assert.ok(restored);
  assert.equal(restored.kind, 'waiting');
  if (restored.kind === 'waiting') {
    assert.equal(restored.pending.isPublicJoin, true);
    assert.equal(restored.pending.key, undefined);
    assert.equal(restored.pending.note, 'Hi, I am from the design team');
    assert.deepEqual(restored.pending.requesterPrivateKeyJwk, keyPair.privateKeyJwk);
  }
});

