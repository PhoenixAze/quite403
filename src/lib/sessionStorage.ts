import type { ActiveSession, PendingSession, PublicRoomRecord, ServerConfig } from '../types';
import { exportRoomKeyJwk, importRoomKeyJwk } from './crypto';
import { isExpired } from './ttl';

const STORAGE_KEY = 'quite.session.v1';

interface StoredWaitingSession {
  version: 1;
  kind: 'waiting';
  server: ServerConfig;
  room: PublicRoomRecord;
  roomTitle: string;
  requestId: string;
  nick: string;
  sessionId: string;
  memberToken: string;
  fingerprint: string;
  keyJwk: JsonWebKey;
  expiresAt?: string;
  savedAt: string;
}

interface StoredChatSession {
  version: 1;
  kind: 'chat';
  server: ServerConfig;
  roomId: string;
  roomTitle: string;
  role: 'admin' | 'member';
  nick: string;
  sessionId: string;
  memberToken: string;
  adminToken?: string;
  fingerprint: string;
  salt: string;
  createdAt: string;
  keyJwk: JsonWebKey;
  savedAt: string;
}

export type StoredSessionRecord = StoredWaitingSession | StoredChatSession;

export type RestoredSession =
  | { kind: 'waiting'; pending: PendingSession }
  | { kind: 'chat'; session: ActiveSession };

function getStorage(): Storage | null {
  try {
    if (typeof globalThis.localStorage === 'undefined') return null;
    return globalThis.localStorage;
  } catch {
    return null;
  }
}

function isValidServerConfig(value: unknown): value is ServerConfig {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  if (v.mode !== 'supabase' && v.mode !== 'relay') return false;
  if (typeof v.url !== 'string' || !v.url) return false;
  if (v.mode === 'supabase' && (typeof v.anonKey !== 'string' || v.anonKey.length < 16)) {
    return false;
  }
  return true;
}

function isValidRoomRecord(value: unknown): value is PublicRoomRecord {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === 'string' &&
    /^\d{10}$/.test(v.id) &&
    typeof v.titleCiphertext === 'string' &&
    typeof v.titleIv === 'string' &&
    typeof v.salt === 'string' &&
    typeof v.passwordVerifier === 'string' &&
    typeof v.createdAt === 'string'
  );
}

function isValidJwk(value: unknown): value is JsonWebKey {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return v.kty === 'oct' && typeof v.k === 'string' && v.k.length > 0;
}

export function clearSavedSession(): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore storage removal errors in restricted environments
  }
}

export async function savePendingSession(pending: PendingSession): Promise<void> {
  const storage = getStorage();
  if (!storage) return;
  try {
    const keyJwk = await exportRoomKeyJwk(pending.key);
    const payload: StoredWaitingSession = {
      version: 1,
      kind: 'waiting',
      server: pending.server,
      room: pending.room,
      roomTitle: pending.roomTitle,
      requestId: pending.requestId,
      nick: pending.nick,
      sessionId: pending.sessionId,
      memberToken: pending.memberToken,
      fingerprint: pending.fingerprint,
      keyJwk,
      expiresAt: pending.expiresAt,
      savedAt: new Date().toISOString(),
    };
    storage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Fail silently if key is non-extractable or storage quota is unavailable
  }
}

export async function saveActiveSession(session: ActiveSession): Promise<void> {
  const storage = getStorage();
  if (!storage) return;
  try {
    const keyJwk = await exportRoomKeyJwk(session.key);
    const payload: StoredChatSession = {
      version: 1,
      kind: 'chat',
      server: session.server,
      roomId: session.roomId,
      roomTitle: session.roomTitle,
      role: session.role,
      nick: session.nick,
      sessionId: session.sessionId,
      memberToken: session.memberToken,
      adminToken: session.adminToken,
      fingerprint: session.fingerprint,
      salt: session.salt,
      createdAt: session.createdAt,
      keyJwk,
      savedAt: new Date().toISOString(),
    };
    storage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Fail silently if key is non-extractable or storage quota is unavailable
  }
}

export function readRawSavedSession(): StoredSessionRecord | null {
  const storage = getStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || parsed.version !== 1 || !isValidServerConfig(parsed.server) || !isValidJwk(parsed.keyJwk)) {
      clearSavedSession();
      return null;
    }

    if (parsed.kind === 'waiting') {
      if (
        !isValidRoomRecord(parsed.room) ||
        typeof parsed.requestId !== 'string' ||
        typeof parsed.nick !== 'string' ||
        typeof parsed.sessionId !== 'string' ||
        typeof parsed.memberToken !== 'string' ||
        typeof parsed.fingerprint !== 'string' ||
        typeof parsed.roomTitle !== 'string'
      ) {
        clearSavedSession();
        return null;
      }
      if (typeof parsed.expiresAt === 'string' && isExpired(parsed.expiresAt)) {
        clearSavedSession();
        return null;
      }
      return parsed as unknown as StoredWaitingSession;
    }

    if (parsed.kind === 'chat') {
      if (
        typeof parsed.roomId !== 'string' ||
        !/^\d{10}$/.test(parsed.roomId) ||
        typeof parsed.roomTitle !== 'string' ||
        (parsed.role !== 'admin' && parsed.role !== 'member') ||
        typeof parsed.nick !== 'string' ||
        typeof parsed.sessionId !== 'string' ||
        typeof parsed.memberToken !== 'string' ||
        typeof parsed.fingerprint !== 'string' ||
        typeof parsed.salt !== 'string' ||
        typeof parsed.createdAt !== 'string'
      ) {
        clearSavedSession();
        return null;
      }
      if (parsed.role === 'admin' && (typeof parsed.adminToken !== 'string' || !parsed.adminToken)) {
        clearSavedSession();
        return null;
      }
      return parsed as unknown as StoredChatSession;
    }

    clearSavedSession();
    return null;
  } catch {
    clearSavedSession();
    return null;
  }
}

export async function restoreSavedSession(
  currentServerConfig?: ServerConfig | null
): Promise<RestoredSession | null> {
  const raw = readRawSavedSession();
  if (!raw) return null;

  // If the app now points to a different backend mode/URL than the saved session, clear it.
  if (currentServerConfig) {
    if (
      currentServerConfig.mode !== raw.server.mode ||
      currentServerConfig.url.replace(/\/+$/, '') !== raw.server.url.replace(/\/+$/, '')
    ) {
      clearSavedSession();
      return null;
    }
  }

  const effectiveServer = currentServerConfig ?? raw.server;

  try {
    const key = await importRoomKeyJwk(raw.keyJwk, true);
    if (raw.kind === 'waiting') {
      return {
        kind: 'waiting',
        pending: {
          server: effectiveServer,
          room: raw.room,
          roomTitle: raw.roomTitle,
          requestId: raw.requestId,
          nick: raw.nick,
          sessionId: raw.sessionId,
          memberToken: raw.memberToken,
          fingerprint: raw.fingerprint,
          expiresAt: raw.expiresAt,
          key,
        },
      };
    }

    return {
      kind: 'chat',
      session: {
        server: effectiveServer,
        roomId: raw.roomId,
        roomTitle: raw.roomTitle,
        role: raw.role,
        nick: raw.nick,
        sessionId: raw.sessionId,
        memberToken: raw.memberToken,
        adminToken: raw.adminToken,
        fingerprint: raw.fingerprint,
        key,
        salt: raw.salt,
        createdAt: raw.createdAt,
      },
    };
  } catch {
    clearSavedSession();
    return null;
  }
}

export { STORAGE_KEY };
