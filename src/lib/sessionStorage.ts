import type { ActiveSession, PendingSession, PublicRoomRecord, ServerConfig } from '../types';
import { exportRoomKeyJwk, importRoomKeyJwk } from './crypto';
import { isExpired } from './ttl';

const STORAGE_KEY = 'quite.session.v1';
const MULTI_STORAGE_KEY = 'quite.sessions.v2';

interface StoredWaitingSession {
  version: 1 | 2;
  kind: 'waiting';
  server: ServerConfig;
  room: PublicRoomRecord;
  roomTitle: string;
  requestId: string;
  nick: string;
  note?: string;
  isPublicJoin?: boolean;
  requesterPrivateKeyJwk?: JsonWebKey;
  sessionId: string;
  memberToken: string;
  fingerprint: string;
  keyJwk?: JsonWebKey;
  expiresAt?: string;
  savedAt: string;
}

interface StoredChatSession {
  version: 1 | 2;
  kind: 'chat';
  server: ServerConfig;
  roomId: string;
  roomTitle: string;
  role: 'admin' | 'member';
  isOwner?: boolean;
  nick: string;
  sessionId: string;
  memberToken: string;
  adminToken?: string;
  fingerprint: string;
  salt: string;
  passwordVersion?: number;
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
    typeof v.createdAt === 'string'
  );
}

function isValidJwk(value: unknown): value is JsonWebKey {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return v.kty === 'oct' && typeof v.k === 'string' && v.k.length > 0;
}

function getRecordRoomId(record: StoredSessionRecord): string {
  return record.kind === 'chat' ? record.roomId : record.room.id;
}

function validateRecord(raw: unknown): StoredSessionRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const parsed = raw as Record<string, unknown>;
  if ((parsed.version !== 1 && parsed.version !== 2) || !isValidServerConfig(parsed.server)) {
    return null;
  }

  if (parsed.kind === 'waiting') {
    const isPublicWaiting = parsed.isPublicJoin === true;
    if (isPublicWaiting) {
      const priv = parsed.requesterPrivateKeyJwk as Record<string, unknown> | undefined;
      if (!priv || typeof priv !== 'object' || priv.kty !== 'EC' || priv.crv !== 'P-256' || typeof priv.d !== 'string') {
        return null;
      }
    } else if (!isValidJwk(parsed.keyJwk)) {
      return null;
    }
    if (
      !isValidRoomRecord(parsed.room) ||
      typeof parsed.requestId !== 'string' ||
      typeof parsed.nick !== 'string' ||
      typeof parsed.sessionId !== 'string' ||
      typeof parsed.memberToken !== 'string' ||
      typeof parsed.fingerprint !== 'string' ||
      typeof parsed.roomTitle !== 'string'
    ) {
      return null;
    }
    if (typeof parsed.expiresAt === 'string' && isExpired(parsed.expiresAt)) {
      return null;
    }
    return parsed as unknown as StoredWaitingSession;
  }

  if (!isValidJwk(parsed.keyJwk)) {
    return null;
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
      return null;
    }
    // Note: Co-admins authenticate with memberToken, so adminToken is optional
    // even when role === 'admin'.
    if (parsed.adminToken !== undefined && typeof parsed.adminToken !== 'string') {
      return null;
    }
    return parsed as unknown as StoredChatSession;
  }

  return null;
}

function readRawStoredList(): StoredSessionRecord[] {
  const storage = getStorage();
  if (!storage) return [];

  const result: StoredSessionRecord[] = [];
  const seen = new Set<string>();

  try {
    const multiRaw = storage.getItem(MULTI_STORAGE_KEY);
    if (multiRaw) {
      const arr = JSON.parse(multiRaw);
      if (Array.isArray(arr)) {
        for (const item of arr) {
          const valid = validateRecord(item);
          if (valid) {
            const rid = getRecordRoomId(valid);
            if (!seen.has(rid)) {
              seen.add(rid);
              result.push(valid);
            }
          }
        }
      }
    }
  } catch {
    // ignore corrupted multi-session payload
  }

  // Migrate legacy single-session key if present
  try {
    const legacyRaw = storage.getItem(STORAGE_KEY);
    if (legacyRaw) {
      const valid = validateRecord(JSON.parse(legacyRaw));
      if (valid) {
        const rid = getRecordRoomId(valid);
        if (!seen.has(rid)) {
          seen.add(rid);
          result.push(valid);
        }
      }
    }
  } catch {
    // ignore corrupted legacy payload
  }

  return result;
}

function writeRawStoredList(list: StoredSessionRecord[]): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    if (list.length === 0) {
      storage.removeItem(MULTI_STORAGE_KEY);
      storage.removeItem(STORAGE_KEY);
      return;
    }
    storage.setItem(MULTI_STORAGE_KEY, JSON.stringify(list));
    storage.removeItem(STORAGE_KEY);
  } catch {
    // Fail silently if storage quota is unavailable
  }
}

// Revision guards prevent an async exportRoomKeyJwk() call from writing a room
// back into localStorage after clearSavedSession() was called.
let globalClearEpoch = 0;
const roomSaveEpoch = new Map<string, number>();

function bumpRoomEpoch(roomId: string): number {
  const next = (roomSaveEpoch.get(roomId) ?? 0) + 1;
  roomSaveEpoch.set(roomId, next);
  return next;
}

export function clearSavedSession(roomId?: string): void {
  const storage = getStorage();
  if (!roomId) {
    globalClearEpoch += 1;
    roomSaveEpoch.clear();
    if (!storage) return;
    try {
      storage.removeItem(MULTI_STORAGE_KEY);
      storage.removeItem(STORAGE_KEY);
    } catch {
      // Ignore storage removal errors
    }
    return;
  }
  bumpRoomEpoch(roomId);
  if (!storage) return;
  const next = readRawStoredList().filter((rec) => getRecordRoomId(rec) !== roomId);
  writeRawStoredList(next);
}

export async function savePendingSession(pending: PendingSession): Promise<void> {
  const storage = getStorage();
  if (!storage) return;
  const startGlobal = globalClearEpoch;
  const startEpoch = bumpRoomEpoch(pending.room.id);
  try {
    const keyJwk = pending.key ? await exportRoomKeyJwk(pending.key) : undefined;
    if (globalClearEpoch !== startGlobal || roomSaveEpoch.get(pending.room.id) !== startEpoch) {
      return;
    }
    if (!pending.isPublicJoin && !keyJwk) {
      return;
    }
    const payload: StoredWaitingSession = {
      version: 2,
      kind: 'waiting',
      server: pending.server,
      room: pending.room,
      roomTitle: pending.roomTitle,
      requestId: pending.requestId,
      nick: pending.nick,
      note: pending.note,
      isPublicJoin: pending.isPublicJoin,
      requesterPrivateKeyJwk: pending.requesterPrivateKeyJwk,
      sessionId: pending.sessionId,
      memberToken: pending.memberToken,
      fingerprint: pending.fingerprint,
      keyJwk,
      expiresAt: pending.expiresAt,
      savedAt: new Date().toISOString(),
    };
    const existing = readRawStoredList().filter((rec) => getRecordRoomId(rec) !== pending.room.id);
    existing.push(payload);
    writeRawStoredList(existing);
  } catch {
    // Fail silently if key is non-extractable or storage quota is unavailable
  }
}

export async function saveActiveSession(session: ActiveSession): Promise<void> {
  const storage = getStorage();
  if (!storage) return;
  const startGlobal = globalClearEpoch;
  const startEpoch = bumpRoomEpoch(session.roomId);
  try {
    const keyJwk = await exportRoomKeyJwk(session.key);
    if (globalClearEpoch !== startGlobal || roomSaveEpoch.get(session.roomId) !== startEpoch) {
      return;
    }
    const payload: StoredChatSession = {
      version: 2,
      kind: 'chat',
      server: session.server,
      roomId: session.roomId,
      roomTitle: session.roomTitle,
      role: session.role,
      isOwner: session.isOwner,
      nick: session.nick,
      sessionId: session.sessionId,
      memberToken: session.memberToken,
      adminToken: session.adminToken,
      fingerprint: session.fingerprint,
      salt: session.salt,
      passwordVersion: session.passwordVersion ?? 1,
      createdAt: session.createdAt,
      keyJwk,
      savedAt: new Date().toISOString(),
    };
    const existing = readRawStoredList().filter((rec) => getRecordRoomId(rec) !== session.roomId);
    existing.push(payload);
    writeRawStoredList(existing);
  } catch {
    // Fail silently if key is non-extractable or storage quota is unavailable
  }
}

export function readRawSavedSession(): StoredSessionRecord | null {
  const list = readRawStoredList();
  return list[0] ?? null;
}

export async function restoreAllSavedSessions(
  currentServerConfig?: ServerConfig | null
): Promise<RestoredSession[]> {
  const rawList = readRawStoredList();
  if (rawList.length === 0) {
    clearSavedSession();
    return [];
  }

  const keptRaw: StoredSessionRecord[] = [];
  const restored: RestoredSession[] = [];

  for (const raw of rawList) {
    if (currentServerConfig) {
      if (
        currentServerConfig.mode !== raw.server.mode ||
        currentServerConfig.url.replace(/\/+$/, '') !== raw.server.url.replace(/\/+$/, '')
      ) {
        continue;
      }
    }

    const effectiveServer = currentServerConfig ?? raw.server;

    try {
      if (raw.kind === 'waiting') {
        const key = raw.keyJwk ? await importRoomKeyJwk(raw.keyJwk, true) : undefined;
        keptRaw.push(raw);
        restored.push({
          kind: 'waiting',
          pending: {
            server: effectiveServer,
            room: raw.room,
            roomTitle: raw.roomTitle,
            requestId: raw.requestId,
            nick: raw.nick,
            note: raw.note,
            isPublicJoin: raw.isPublicJoin,
            requesterPrivateKeyJwk: raw.requesterPrivateKeyJwk,
            sessionId: raw.sessionId,
            memberToken: raw.memberToken,
            fingerprint: raw.fingerprint,
            expiresAt: raw.expiresAt,
            rememberSession: true,
            key,
          },
        });
      } else {
        const key = await importRoomKeyJwk(raw.keyJwk, true);
        keptRaw.push(raw);
        restored.push({
          kind: 'chat',
          session: {
            server: effectiveServer,
            roomId: raw.roomId,
            roomTitle: raw.roomTitle,
            role: raw.role,
            isOwner: raw.isOwner ?? Boolean(raw.adminToken),
            nick: raw.nick,
            sessionId: raw.sessionId,
            memberToken: raw.memberToken,
            adminToken: raw.adminToken,
            fingerprint: raw.fingerprint,
            key,
            salt: raw.salt,
            passwordVersion: raw.passwordVersion ?? 1,
            createdAt: raw.createdAt,
            rememberSession: true,
          },
        });
      }
    } catch {
      // Drop broken record
    }
  }

  writeRawStoredList(keptRaw);
  return restored;
}

export async function restoreSavedSession(
  currentServerConfig?: ServerConfig | null
): Promise<RestoredSession | null> {
  const list = await restoreAllSavedSessions(currentServerConfig);
  return list[0] ?? null;
}

export { STORAGE_KEY, MULTI_STORAGE_KEY };
