import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';

const PORT = 3000;
const TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const MAX_ROOMS = 200;
const MAX_MEMBERS_PER_ROOM = 100;
const MAX_PENDING_PER_ROOM = 50;
const MAX_MESSAGES_PER_ROOM = 500;
const MAX_FILES_PER_ROOM = 100;
const ABSOLUTE_MAX_FILE_BYTES = 100 * 1024 * 1024; // 100 MB hard ceiling
const MAX_FAILED_PASSWORD_ATTEMPTS = 5;
const MAX_GLOBAL_FAILED_ATTEMPTS = 20;
const PASSWORD_LOCKOUT_MS = 15 * 60 * 1000; // 15 minutes
const FLOOD_WINDOW_MS = 10_000; // 10 seconds sliding window
const FLOOD_AUTO_MUTE_MS = 30_000; // 30s auto-mute when spamming nonstop
const FILE_WINDOW_MS = 60_000; // 60s window
const MAX_FILES_PER_MINUTE_PER_MEMBER = 4;
const ROOM_ID_RE = /^\d{10}$/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

interface RelayRoomSettings {
  maxFileMb: number; // 1..100
  allowFiles: boolean;
  allowJoins: boolean;
  isPublic: boolean;
  requireApproval: boolean;
  slowModeSeconds: number; // 0..60
  maxMsgsPerWindow: number; // 2..20 per 10s
  passwordVersion: number;
}

interface RelayRoom {
  id: string;
  titleCiphertext: string;
  titleIv: string;
  salt: string;
  passwordVerifier: string;
  adminTokenHash: string;
  adminSessionId: string; // founder/owner sessionId
  publicKeyEnvelope?: string | null; // stored ONLY when isPublic === true && requireApproval === false
  createdAt: string;
  settings: RelayRoomSettings;
}

interface RelayMember {
  sessionId: string;
  nick: string;
  role: 'admin' | 'member';
  joinedAt: string;
  tokenHash: string;
  mutedUntil: number | null;
}

interface RelayJoinRequest {
  id: string;
  roomId: string;
  sessionId: string;
  nick: string;
  note: string;
  isPublicJoin: boolean;
  requesterPubkey?: string;
  encryptedRoomKey?: string;
  keyWrapIv?: string;
  approverPubkey?: string;
  tokenHash: string;
  status: 'pending' | 'approved' | 'rejected';
  createdAt: string;
  expiresAt: string;
}

interface RelayMessage {
  id: string;
  roomId: string;
  senderSessionId: string;
  messageType: 'text' | 'file';
  ciphertext: string;
  iv: string;
  fileId: string | null;
  createdAt: string;
  expiresAt: string;
}

interface RelayFile {
  id: string;
  roomId: string;
  encryptedData: string; // base64 encrypted bytes
  iv: string;
  metaCiphertext: string; // encrypted { name, mimeType, size }
  metaIv: string;
  sizeBytes: number;
  createdAt: string;
  expiresAt: string;
}

interface MemberFloodState {
  lastMessageAt: number;
  recentTimestamps: number[];
  recentFileTimestamps: number[];
  strikes: number;
  autoMutedUntil: number | null;
}

interface SseClient {
  res: express.Response;
  role: 'admin' | 'member' | 'waiting';
  sessionId?: string;
  requestId?: string;
}

// Ephemeral in-memory store (zero plaintext, 24h auto-purge)
const rooms = new Map<string, RelayRoom>();
const members = new Map<string, Map<string, RelayMember>>();
const joinRequests = new Map<string, Map<string, RelayJoinRequest>>();
const joinAttempts = new Map<string, { failedCount: number; lockedUntil: number | null; updatedAt: number }>();
const floodStates = new Map<string, MemberFloodState>();
const messages = new Map<string, RelayMessage[]>();
const files = new Map<string, RelayFile>();
const sseClients = new Map<string, Set<SseClient>>();

function defaultRoomSettings(): RelayRoomSettings {
  return {
    maxFileMb: 10,
    allowFiles: true,
    allowJoins: true,
    isPublic: false,
    requireApproval: true,
    slowModeSeconds: 1,
    maxMsgsPerWindow: 6,
    passwordVersion: 1,
  };
}

function sanitizeJoinNote(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim()
    .slice(0, 280);
}

function isValidEcPubkeyJson(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 1024) return false;
  try {
    const parsed = JSON.parse(value) as Record<string, unknown>;
    return (
      parsed.kty === 'EC' &&
      parsed.crv === 'P-256' &&
      typeof parsed.x === 'string' &&
      parsed.x.length > 0 &&
      typeof parsed.y === 'string' &&
      parsed.y.length > 0
    );
  } catch {
    return false;
  }
}

function isValidPublicKeyEnvelope(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2048) return false;
  try {
    const parsed = JSON.parse(value) as Record<string, unknown>;
    const keyJwk = parsed.keyJwk as Record<string, unknown> | undefined;
    return (
      Boolean(keyJwk) &&
      keyJwk?.kty === 'oct' &&
      typeof keyJwk?.k === 'string' &&
      keyJwk.k.length >= 20
    );
  } catch {
    return false;
  }
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function timingSafeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
  } catch {
    return false;
  }
}

function isValidSessionId(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 8 && value.length <= 80;
}

function normalizeNick(value: string): string {
  return value.trim().replace(/\s+/g, ' ');
}

function nickKey(value: string): string {
  return normalizeNick(value).toLowerCase();
}

function isValidNick(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = normalizeNick(value);
  return trimmed.length >= 2 && trimmed.length <= 24;
}

function isNonEmptyString(value: unknown, maxLen = 65536): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= maxLen;
}

function isSha256Hex(value: unknown): value is string {
  return typeof value === 'string' && SHA256_HEX_RE.test(value);
}

function isNickTaken(roomId: string, candidateNick: string, excludeSessionId?: string): boolean {
  const key = nickKey(candidateNick);
  const roomMembers = members.get(roomId);
  if (roomMembers) {
    for (const m of roomMembers.values()) {
      if (excludeSessionId && m.sessionId === excludeSessionId) continue;
      if (nickKey(m.nick) === key) return true;
    }
  }
  const roomReqs = joinRequests.get(roomId);
  if (roomReqs) {
    const now = Date.now();
    for (const r of roomReqs.values()) {
      if (excludeSessionId && r.sessionId === excludeSessionId) continue;
      if (r.status === 'pending' && Date.parse(r.expiresAt) > now && nickKey(r.nick) === key) {
        return true;
      }
    }
  }
  return false;
}

function mapPublicMember(room: RelayRoom, m: RelayMember) {
  return {
    sessionId: m.sessionId,
    nick: m.nick,
    role: m.role,
    isOwner: m.sessionId === room.adminSessionId,
    mutedUntil: m.mutedUntil && m.mutedUntil > Date.now() ? new Date(m.mutedUntil).toISOString() : null,
    joinedAt: m.joinedAt,
  };
}

function mapPublicRoom(room: RelayRoom, includeVerifier = false) {
  const base: Record<string, unknown> = {
    id: room.id,
    titleCiphertext: room.titleCiphertext,
    titleIv: room.titleIv,
    salt: room.salt,
    createdAt: room.createdAt,
    ownerSessionId: room.adminSessionId,
    settings: { ...room.settings },
  };
  if (includeVerifier) {
    base.passwordVerifier = room.passwordVerifier;
  }
  return base;
}

const rateBuckets = new Map<string, { count: number; resetAt: number }>();

function rateLimit(bucket: string, maxRequests: number, windowMs: number): express.RequestHandler {
  return (req, res, next) => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const key = `${bucket}:${ip}`;
    const now = Date.now();
    const entry = rateBuckets.get(key);
    if (!entry || entry.resetAt <= now) {
      rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }
    if (entry.count >= maxRequests) {
      res.status(429).json({ error: 'Too many requests. Please try again shortly.' });
      return;
    }
    entry.count += 1;
    next();
  };
}

function getBearerToken(req: express.Request): string | null {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith('Bearer ')) return null;
  const token = auth.slice(7).trim();
  return token.length >= 16 && token.length <= 256 ? token : null;
}

function broadcastRoom(roomId: string, event: string, payload: unknown): void {
  const clients = sseClients.get(roomId);
  if (!clients || clients.size === 0) return;
  const data = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  const reqId =
    payload && typeof payload === 'object' && 'id' in payload && typeof (payload as { id?: unknown }).id === 'string'
      ? (payload as { id: string }).id
      : null;

  for (const client of clients) {
    if (client.role === 'waiting') {
      const isOwnDecision = event === 'join_request:updated' && reqId !== null && client.requestId === reqId;
      if (!isOwnDecision && event !== 'room:destroyed') {
        continue;
      }
    }
    if (event === 'join_request:created' && client.role !== 'admin') {
      continue;
    }
    try {
      client.res.write(data);
    } catch {
      clients.delete(client);
    }
  }
}

function updateMemberSseRole(roomId: string, sessionId: string, role: 'admin' | 'member'): void {
  const clients = sseClients.get(roomId);
  if (!clients) return;
  for (const client of clients) {
    if (client.sessionId === sessionId) {
      client.role = role;
    }
  }
}

function closeMemberSse(roomId: string, sessionId: string): void {
  const clients = sseClients.get(roomId);
  if (!clients) return;
  for (const client of Array.from(clients)) {
    if (client.sessionId === sessionId) {
      clients.delete(client);
      try {
        client.res.end();
      } catch {
        // ignore already closed socket
      }
    }
  }
  if (clients.size === 0) {
    sseClients.delete(roomId);
  }
}

function purgeExpired(targetRoomId?: string): { deletedMessages: number; deletedFiles: number; deletedRequests: number } {
  const now = Date.now();
  let deletedMessages = 0;
  let deletedFiles = 0;
  let deletedRequests = 0;

  const roomIds = targetRoomId ? [targetRoomId] : Array.from(messages.keys());
  for (const roomId of roomIds) {
    const roomMsgs = messages.get(roomId);
    if (roomMsgs) {
      const expiredIds: string[] = [];
      const kept = roomMsgs.filter((m) => {
        const exp = Date.parse(m.expiresAt);
        if (exp <= now) {
          expiredIds.push(m.id);
          return false;
        }
        return true;
      });
      if (expiredIds.length > 0) {
        messages.set(roomId, kept);
        deletedMessages += expiredIds.length;
        broadcastRoom(roomId, 'messages:purged', { ids: expiredIds });
      }
    }
  }

  for (const [fileId, f] of files.entries()) {
    if (targetRoomId && f.roomId !== targetRoomId) continue;
    if (Date.parse(f.expiresAt) <= now) {
      files.delete(fileId);
      deletedFiles += 1;
    }
  }

  const reqRoomIds = targetRoomId ? [targetRoomId] : Array.from(joinRequests.keys());
  for (const roomId of reqRoomIds) {
    const roomReqs = joinRequests.get(roomId);
    if (!roomReqs) continue;
    for (const [reqId, r] of roomReqs.entries()) {
      if (Date.parse(r.expiresAt) <= now) {
        roomReqs.delete(reqId);
        deletedRequests += 1;
      }
    }
  }

  return { deletedMessages, deletedFiles, deletedRequests };
}

function verifyMember(roomId: string, token: string | null): RelayMember | null {
  if (!token) return null;
  const roomMembers = members.get(roomId);
  if (!roomMembers) return null;
  const hash = sha256Hex(token);
  for (const member of roomMembers.values()) {
    if (timingSafeHexEqual(member.tokenHash, hash)) {
      return member;
    }
  }
  return null;
}

/**
 * Verifies admin privileges for BOTH the room founder (adminToken)
 * AND any promoted co-admin (whose memberToken has role === 'admin').
 */
function verifyAdmin(roomId: string, token: string | null): boolean {
  if (!token) return false;
  const room = rooms.get(roomId);
  if (!room) return false;
  const hash = sha256Hex(token);
  if (timingSafeHexEqual(room.adminTokenHash, hash)) return true;
  const member = verifyMember(roomId, token);
  return member?.role === 'admin';
}

function verifyOwner(roomId: string, token: string | null): boolean {
  if (!token) return false;
  const room = rooms.get(roomId);
  if (!room) return false;
  const hash = sha256Hex(token);
  if (timingSafeHexEqual(room.adminTokenHash, hash)) return true;
  const member = verifyMember(roomId, token);
  return member?.sessionId === room.adminSessionId;
}

function getFloodState(roomId: string, sessionId: string): MemberFloodState {
  const key = `${roomId}:${sessionId}`;
  let st = floodStates.get(key);
  if (!st) {
    st = {
      lastMessageAt: 0,
      recentTimestamps: [],
      recentFileTimestamps: [],
      strikes: 0,
      autoMutedUntil: null,
    };
    floodStates.set(key, st);
  }
  return st;
}

// Periodic 24h auto-purge sweep + rate-limit bucket cleanup every 60 seconds
const purgeTimer = setInterval(() => {
  purgeExpired();
  const now = Date.now();
  for (const [k, v] of rateBuckets.entries()) {
    if (v.resetAt <= now) rateBuckets.delete(k);
  }
  for (const [k, v] of joinAttempts.entries()) {
    if ((v.lockedUntil !== null && v.lockedUntil <= now) || (v.lockedUntil === null && now - v.updatedAt > PASSWORD_LOCKOUT_MS)) {
      joinAttempts.delete(k);
    }
  }
  for (const [k, v] of floodStates.entries()) {
    if (now - v.lastMessageAt > 5 * 60_000 && (!v.autoMutedUntil || v.autoMutedUntil <= now)) {
      floodStates.delete(k);
    }
  }
}, 60_000);
purgeTimer.unref();

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
  });
  const defaultJsonParser = express.json({ limit: '1mb' });
  const fileUploadJsonParser = express.json({ limit: '145mb' });
  app.use((req, res, next) => {
    if (req.method === 'POST' && /^\/api\/relay\/rooms\/\d{10}\/files\/?$/.test(req.path)) {
      fileUploadJsonParser(req, res, next);
      return;
    }
    defaultJsonParser(req, res, next);
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, mode: 'relay', ttlHours: 24 });
  });

  // Check if a 10-digit room exists (never exposes passwordVerifier or encrypted title before password check)
  app.get('/api/relay/rooms/:roomId', rateLimit('lookup-room', 40, 60_000), (req, res) => {
    const { roomId } = req.params;
    if (!ROOM_ID_RE.test(roomId)) {
      res.status(400).json({ error: 'Group ID must be exactly 10 digits.' });
      return;
    }
    const room = rooms.get(roomId);
    if (!room) {
      res.status(200).json({ exists: false, room: null });
      return;
    }
    res.json({
      exists: true,
      room: {
        id: room.id,
        salt: room.salt,
        createdAt: room.createdAt,
        allowJoins: room.settings.allowJoins,
        isPublic: room.settings.isPublic,
        requireApproval: room.settings.requireApproval,
        passwordVersion: room.settings.passwordVersion,
      },
    });
  });

  // Create a new encrypted group room
  app.post('/api/relay/rooms', rateLimit('create-room', 10, 60_000), (req, res) => {
    const {
      id,
      titleCiphertext,
      titleIv,
      salt,
      passwordVerifier,
      adminTokenHash,
      adminSessionId,
      adminNick,
      memberTokenHash,
      isPublic,
      requireApproval,
      publicKeyEnvelope,
    } = req.body ?? {};

    if (rooms.size >= MAX_ROOMS) {
      res.status(503).json({ error: 'Server has reached the maximum group limit.' });
      return;
    }
    if (!ROOM_ID_RE.test(String(id ?? ''))) {
      res.status(400).json({ error: 'Group ID must be exactly 10 digits.' });
      return;
    }
    if (rooms.has(id)) {
      res.status(409).json({ error: 'This 10-digit ID is already taken. Please choose another ID.' });
      return;
    }
    if (
      !isNonEmptyString(titleCiphertext, 4096) ||
      !isNonEmptyString(titleIv, 256) ||
      !isNonEmptyString(salt, 256) ||
      !isSha256Hex(passwordVerifier) ||
      !isSha256Hex(adminTokenHash) ||
      !isSha256Hex(memberTokenHash) ||
      !isValidSessionId(adminSessionId) ||
      !isValidNick(adminNick)
    ) {
      res.status(400).json({ error: 'Group details are incomplete or invalid.' });
      return;
    }

    const roomIsPublic = isPublic === true;
    const roomRequireApproval = requireApproval !== false;
    let storedEnvelope: string | null = null;
    if (roomIsPublic && !roomRequireApproval) {
      if (!isValidPublicKeyEnvelope(publicKeyEnvelope)) {
        res.status(400).json({ error: 'Public instant-join room key envelope is required.' });
        return;
      }
      storedEnvelope = publicKeyEnvelope;
    }

    const now = new Date().toISOString();
    const room: RelayRoom = {
      id,
      titleCiphertext,
      titleIv,
      salt,
      passwordVerifier,
      adminTokenHash,
      adminSessionId,
      publicKeyEnvelope: storedEnvelope,
      createdAt: now,
      settings: {
        ...defaultRoomSettings(),
        isPublic: roomIsPublic,
        requireApproval: roomRequireApproval,
      },
    };

    rooms.set(id, room);
    const roomMembers = new Map<string, RelayMember>();
    roomMembers.set(adminSessionId, {
      sessionId: adminSessionId,
      nick: normalizeNick(adminNick),
      role: 'admin',
      joinedAt: now,
      tokenHash: memberTokenHash,
      mutedUntil: null,
    });
    members.set(id, roomMembers);
    joinRequests.set(id, new Map());
    messages.set(id, []);

    res.status(201).json({
      room: mapPublicRoom(room, true),
    });
  });

  // Submit a join request with brute-force lockout + unique nick enforcement + join-lock check
  app.post('/api/relay/rooms/:roomId/join-requests', rateLimit('join-req', 20, 60_000), (req, res) => {
    const { roomId } = req.params;
    const { sessionId, nick, tokenHash, passwordVerifier, note, requesterPubkey } = req.body ?? {};
    const room = rooms.get(roomId);
    if (!room) {
      res.status(404).json({ error: 'Group not found.' });
      return;
    }
    if (!isValidSessionId(sessionId) || !isValidNick(nick) || !isSha256Hex(tokenHash)) {
      res.status(400).json({ error: 'Invalid request data.' });
      return;
    }

    if (!room.settings.allowJoins) {
      res.status(403).json({
        error: 'The admin has temporarily paused new joins for this group.',
        code: 'joins_locked',
      });
      return;
    }

    const hasVerifier = typeof passwordVerifier === 'string' && passwordVerifier.length > 0;
    const isPublicJoin = !hasVerifier;
    const cleanedNote = sanitizeJoinNote(note);
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const clientKey = `${roomId}:ip:${sha256Hex(ip).slice(0, 24)}`;
    const globalKey = `${roomId}:__room_global__`;
    const now = Date.now();

    if (isPublicJoin) {
      if (!room.settings.isPublic) {
        res.status(403).json({
          error: 'This group requires a password to join.',
          code: 'password_required',
        });
        return;
      }
      if (room.settings.requireApproval && !isValidEcPubkeyJson(requesterPubkey)) {
        res.status(400).json({
          error: 'A valid public key is required to request entry to a public group.',
          code: 'invalid_input',
        });
        return;
      }
    } else {
      if (!isSha256Hex(passwordVerifier)) {
        res.status(400).json({ error: 'Invalid request data.', code: 'invalid_input' });
        return;
      }

      const clientEntry = joinAttempts.get(clientKey);
      if (clientEntry?.lockedUntil && clientEntry.lockedUntil > now) {
        res.status(429).json({
          error: 'Too many wrong password attempts. Joining this group is temporarily locked.',
          code: 'locked_out',
          remainingAttempts: 0,
          lockedUntil: new Date(clientEntry.lockedUntil).toISOString(),
        });
        return;
      }

      const globalEntry = joinAttempts.get(globalKey);
      if (globalEntry?.lockedUntil && globalEntry.lockedUntil > now) {
        res.status(429).json({
          error: 'Too many failed attempts recorded. This group is temporarily in protection mode.',
          code: 'locked_out',
          remainingAttempts: 0,
          lockedUntil: new Date(globalEntry.lockedUntil).toISOString(),
        });
        return;
      }

      if (!timingSafeHexEqual(room.passwordVerifier, passwordVerifier)) {
        const prevClient = clientEntry?.lockedUntil && clientEntry.lockedUntil <= now ? 0 : (clientEntry?.failedCount ?? 0);
        const prevGlobal = globalEntry?.lockedUntil && globalEntry.lockedUntil <= now ? 0 : (globalEntry?.failedCount ?? 0);
        const nextClient = prevClient + 1;
        const nextGlobal = prevGlobal + 1;
        const lockUntilMs =
          nextClient >= MAX_FAILED_PASSWORD_ATTEMPTS || nextGlobal >= MAX_GLOBAL_FAILED_ATTEMPTS
            ? now + PASSWORD_LOCKOUT_MS
            : null;

        joinAttempts.set(clientKey, {
          failedCount: nextClient >= MAX_FAILED_PASSWORD_ATTEMPTS ? 0 : nextClient,
          lockedUntil: nextClient >= MAX_FAILED_PASSWORD_ATTEMPTS ? now + PASSWORD_LOCKOUT_MS : null,
          updatedAt: now,
        });
        joinAttempts.set(globalKey, {
          failedCount: nextGlobal >= MAX_GLOBAL_FAILED_ATTEMPTS ? 0 : nextGlobal,
          lockedUntil: nextGlobal >= MAX_GLOBAL_FAILED_ATTEMPTS ? now + PASSWORD_LOCKOUT_MS : null,
          updatedAt: now,
        });

        if (lockUntilMs) {
          const isClientLock = nextClient >= MAX_FAILED_PASSWORD_ATTEMPTS;
          res.status(429).json({
            error: isClientLock
              ? '5 consecutive wrong password attempts. Joining this group is locked for 15 minutes.'
              : 'Too many failed attempts recorded. This group is locked for 15 minutes.',
            code: 'locked_out',
            remainingAttempts: 0,
            lockedUntil: new Date(lockUntilMs).toISOString(),
          });
          return;
        }

        const remainingAttempts = Math.max(0, MAX_FAILED_PASSWORD_ATTEMPTS - nextClient);
        res.status(403).json({
          error: `Incorrect group password. Remaining attempts: ${remainingAttempts}`,
          code: 'wrong_password',
          remainingAttempts,
        });
        return;
      }

      // Valid password: reset this caller's failed attempt counter
      joinAttempts.delete(clientKey);
    }

    const cleanedNick = normalizeNick(nick);
    if (isNickTaken(roomId, cleanedNick, sessionId)) {
      res.status(409).json({
        error: `The nickname "${cleanedNick}" is already taken in this group. Choose another nickname.`,
        code: 'nick_taken',
      });
      return;
    }

    // Instant entry when admin approval system is turned off
    if (!room.settings.requireApproval) {
      const roomMembers = members.get(roomId) ?? new Map<string, RelayMember>();
      members.set(roomId, roomMembers);
      if (roomMembers.has(sessionId)) {
        res.status(409).json({
          error: 'This session ID is already active in the group. Please try again.',
          code: 'invalid_input',
        });
        return;
      }
      if (roomMembers.size >= MAX_MEMBERS_PER_ROOM) {
        res.status(400).json({ error: 'Group member limit (100) reached.' });
        return;
      }
      if (isPublicJoin && !room.publicKeyEnvelope) {
        res.status(409).json({
          error: 'This public group needs an admin to update its settings before instant join is ready.',
          code: 'invalid_input',
        });
        return;
      }
      const member: RelayMember = {
        sessionId,
        nick: cleanedNick,
        role: 'member',
        joinedAt: new Date(now).toISOString(),
        tokenHash,
        mutedUntil: null,
      };
      roomMembers.set(sessionId, member);
      broadcastRoom(roomId, 'member:joined', mapPublicMember(room, member));
      res.status(201).json({
        autoApproved: true,
        publicKeyEnvelope: isPublicJoin ? room.publicKeyEnvelope ?? undefined : undefined,
        request: {
          id: crypto.randomUUID(),
          roomId,
          sessionId,
          nick: cleanedNick,
          note: cleanedNote,
          isPublicJoin,
          status: 'approved',
          createdAt: member.joinedAt,
          expiresAt: new Date(now + TTL_MS).toISOString(),
        },
        room: mapPublicRoom(room, false),
      });
      return;
    }

    const reqMap = joinRequests.get(roomId) ?? new Map<string, RelayJoinRequest>();
    joinRequests.set(roomId, reqMap);

    // Replace existing pending request from the same sessionId
    for (const [k, existing] of reqMap.entries()) {
      if (existing.sessionId === sessionId) {
        reqMap.delete(k);
      }
    }

    const pendingCount = Array.from(reqMap.values()).filter((r) => r.status === 'pending').length;
    if (pendingCount >= MAX_PENDING_PER_ROOM) {
      res.status(429).json({ error: 'This group currently has too many pending requests.' });
      return;
    }

    const request: RelayJoinRequest = {
      id: crypto.randomUUID(),
      roomId,
      sessionId,
      nick: cleanedNick,
      note: cleanedNote,
      isPublicJoin,
      requesterPubkey: isPublicJoin ? String(requesterPubkey) : undefined,
      tokenHash,
      status: 'pending',
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + TTL_MS).toISOString(),
    };
    reqMap.set(request.id, request);

    const publicReq = {
      id: request.id,
      roomId: request.roomId,
      sessionId: request.sessionId,
      nick: request.nick,
      note: request.note,
      isPublicJoin: request.isPublicJoin,
      requesterPubkey: request.requesterPubkey,
      status: request.status,
      createdAt: request.createdAt,
      expiresAt: request.expiresAt,
    };
    broadcastRoom(roomId, 'join_request:created', publicReq);
    res.status(201).json({
      autoApproved: false,
      request: {
        id: request.id,
        roomId: request.roomId,
        sessionId: request.sessionId,
        nick: request.nick,
        note: request.note,
        isPublicJoin: request.isPublicJoin,
        status: request.status,
        createdAt: request.createdAt,
        expiresAt: request.expiresAt,
      },
      room: mapPublicRoom(room, false),
    });
  });

  // Poll/check join request status for the requesting client
  app.get('/api/relay/rooms/:roomId/join-requests/:requestId', (req, res) => {
    const { roomId, requestId } = req.params;
    const token = getBearerToken(req);
    if (!token) {
      res.status(401).json({ error: 'Authorization token is required.' });
      return;
    }
    const reqMap = joinRequests.get(roomId);
    const request = reqMap?.get(requestId);
    if (!request) {
      res.status(404).json({ error: 'Request not found or expired.' });
      return;
    }
    if (!timingSafeHexEqual(request.tokenHash, sha256Hex(token))) {
      res.status(403).json({ error: 'You do not have access to this request.' });
      return;
    }
    res.json({
      request: {
        id: request.id,
        roomId: request.roomId,
        sessionId: request.sessionId,
        nick: request.nick,
        note: request.note,
        isPublicJoin: request.isPublicJoin,
        encryptedRoomKey: request.encryptedRoomKey,
        keyWrapIv: request.keyWrapIv,
        approverPubkey: request.approverPubkey,
        status: request.status,
        createdAt: request.createdAt,
        expiresAt: request.expiresAt,
      },
    });
  });

  // Cancel own pending join request
  app.delete('/api/relay/rooms/:roomId/join-requests/:requestId', (req, res) => {
    const { roomId, requestId } = req.params;
    const token = getBearerToken(req);
    if (!token) {
      res.status(401).json({ error: 'Authorization token is required.' });
      return;
    }
    const reqMap = joinRequests.get(roomId);
    const request = reqMap?.get(requestId);
    if (!request) {
      res.json({ ok: true });
      return;
    }
    if (!timingSafeHexEqual(request.tokenHash, sha256Hex(token))) {
      res.status(403).json({ error: 'You do not have access to this request.' });
      return;
    }
    reqMap?.delete(requestId);
    broadcastRoom(roomId, 'join_request:updated', {
      id: request.id,
      sessionId: request.sessionId,
      status: 'rejected',
    });
    res.json({ ok: true });
  });

  // Member or admin: fetch current room settings & encrypted title (for password rotation / live sync)
  app.get('/api/relay/rooms/:roomId/state', (req, res) => {
    const { roomId } = req.params;
    const room = rooms.get(roomId);
    if (!room) {
      res.status(404).json({ error: 'Group not found or deleted.' });
      return;
    }
    const token = getBearerToken(req);
    if (!verifyAdmin(roomId, token) && !verifyMember(roomId, token)) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }
    res.json({ room: mapPublicRoom(room, false) });
  });

  // Member: verify new room password after admin rotates password
  app.post('/api/relay/rooms/:roomId/verify-password', rateLimit('verify-pw', 15, 60_000), (req, res) => {
    const { roomId } = req.params;
    const room = rooms.get(roomId);
    if (!room) {
      res.status(404).json({ error: 'Group not found or deleted.' });
      return;
    }
    const token = getBearerToken(req);
    const member = verifyMember(roomId, token);
    if (!member && !verifyAdmin(roomId, token)) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }
    const { passwordVerifier } = req.body ?? {};
    if (!isSha256Hex(passwordVerifier)) {
      res.status(400).json({ error: 'Invalid verifier.' });
      return;
    }
    if (!timingSafeHexEqual(room.passwordVerifier, passwordVerifier)) {
      res.status(403).json({ error: 'Incorrect password.' });
      return;
    }
    res.json({ ok: true, room: mapPublicRoom(room, false) });
  });

  // Admin: update room settings (file limit MB, allowFiles, allowJoins, slowModeSeconds, maxMsgsPerWindow, rename title)
  app.patch('/api/relay/rooms/:roomId/settings', (req, res) => {
    const { roomId } = req.params;
    const room = rooms.get(roomId);
    if (!room) {
      res.status(404).json({ error: 'Group not found.' });
      return;
    }
    if (!verifyAdmin(roomId, getBearerToken(req))) {
      res.status(403).json({ error: 'Only group admins can update settings.' });
      return;
    }
    const {
      maxFileMb,
      allowFiles,
      allowJoins,
      isPublic,
      requireApproval,
      publicKeyEnvelope,
      slowModeSeconds,
      maxMsgsPerWindow,
      titleCiphertext,
      titleIv,
    } = req.body ?? {};

    const nextIsPublic = typeof isPublic === 'boolean' ? isPublic : room.settings.isPublic;
    const nextRequireApproval =
      typeof requireApproval === 'boolean' ? requireApproval : room.settings.requireApproval;

    if (nextIsPublic && !nextRequireApproval) {
      if (isValidPublicKeyEnvelope(publicKeyEnvelope)) {
        room.publicKeyEnvelope = publicKeyEnvelope;
      } else if (!room.publicKeyEnvelope) {
        res.status(400).json({ error: 'Public instant-join room key envelope is required.' });
        return;
      }
    } else {
      room.publicKeyEnvelope = null;
    }

    if (typeof maxFileMb === 'number' && Number.isFinite(maxFileMb)) {
      room.settings.maxFileMb = Math.max(1, Math.min(100, Math.round(maxFileMb)));
    }
    if (typeof allowFiles === 'boolean') {
      room.settings.allowFiles = allowFiles;
    }
    if (typeof allowJoins === 'boolean') {
      room.settings.allowJoins = allowJoins;
    }
    if (typeof isPublic === 'boolean') {
      room.settings.isPublic = isPublic;
    }
    if (typeof requireApproval === 'boolean') {
      room.settings.requireApproval = requireApproval;
    }
    if (typeof slowModeSeconds === 'number' && Number.isFinite(slowModeSeconds)) {
      room.settings.slowModeSeconds = Math.max(0, Math.min(60, Math.round(slowModeSeconds)));
    }
    if (typeof maxMsgsPerWindow === 'number' && Number.isFinite(maxMsgsPerWindow)) {
      room.settings.maxMsgsPerWindow = Math.max(2, Math.min(20, Math.round(maxMsgsPerWindow)));
    }
    if (isNonEmptyString(titleCiphertext, 4096) && isNonEmptyString(titleIv, 256)) {
      room.titleCiphertext = titleCiphertext;
      room.titleIv = titleIv;
    }

    const updated = mapPublicRoom(room, false);
    broadcastRoom(roomId, 'room:settings_updated', updated);
    res.json({ room: updated });
  });

  // Admin: rotate room password (new salt + verifier + re-encrypted title + optional wipe messages)
  app.post('/api/relay/rooms/:roomId/rotate-password', (req, res) => {
    const { roomId } = req.params;
    const room = rooms.get(roomId);
    if (!room) {
      res.status(404).json({ error: 'Group not found.' });
      return;
    }
    if (!verifyAdmin(roomId, getBearerToken(req))) {
      res.status(403).json({ error: 'Only group admins can change the password.' });
      return;
    }
    const { salt, passwordVerifier, titleCiphertext, titleIv, clearMessages, publicKeyEnvelope } = req.body ?? {};
    if (
      !isNonEmptyString(salt, 256) ||
      !isSha256Hex(passwordVerifier) ||
      !isNonEmptyString(titleCiphertext, 4096) ||
      !isNonEmptyString(titleIv, 256)
    ) {
      res.status(400).json({ error: 'Invalid password rotation payload.' });
      return;
    }

    room.salt = salt;
    room.passwordVerifier = passwordVerifier;
    room.titleCiphertext = titleCiphertext;
    room.titleIv = titleIv;
    room.settings.passwordVersion += 1;
    if (room.settings.isPublic && !room.settings.requireApproval) {
      room.publicKeyEnvelope = isValidPublicKeyEnvelope(publicKeyEnvelope) ? publicKeyEnvelope : null;
    } else {
      room.publicKeyEnvelope = null;
    }

    // Clear lockouts since the password changed
    const prefix = `${roomId}:`;
    for (const k of joinAttempts.keys()) {
      if (k.startsWith(prefix)) joinAttempts.delete(k);
    }

    if (clearMessages) {
      messages.set(roomId, []);
      for (const [fId, f] of files.entries()) {
        if (f.roomId === roomId) files.delete(fId);
      }
      broadcastRoom(roomId, 'messages:cleared', {});
    }

    const updated = mapPublicRoom(room, false);
    broadcastRoom(roomId, 'room:settings_updated', updated);
    res.json({ room: updated });
  });

  // Admin: clear all messages and files in the room
  app.post('/api/relay/rooms/:roomId/clear-messages', (req, res) => {
    const { roomId } = req.params;
    if (!rooms.has(roomId)) {
      res.status(404).json({ error: 'Group not found.' });
      return;
    }
    if (!verifyAdmin(roomId, getBearerToken(req))) {
      res.status(403).json({ error: 'Only group admins can clear chat history.' });
      return;
    }
    const roomMsgs = messages.get(roomId) ?? [];
    const deletedMessages = roomMsgs.length;
    messages.set(roomId, []);
    let deletedFiles = 0;
    for (const [fId, f] of files.entries()) {
      if (f.roomId === roomId) {
        files.delete(fId);
        deletedFiles += 1;
      }
    }
    broadcastRoom(roomId, 'messages:cleared', {});
    res.json({ deletedMessages, deletedFiles });
  });

  // Admin: reset failed password lockouts for the room
  app.post('/api/relay/rooms/:roomId/reset-lockouts', (req, res) => {
    const { roomId } = req.params;
    if (!rooms.has(roomId)) {
      res.status(404).json({ error: 'Group not found.' });
      return;
    }
    if (!verifyAdmin(roomId, getBearerToken(req))) {
      res.status(403).json({ error: 'Only group admins can reset lockouts.' });
      return;
    }
    const prefix = `${roomId}:`;
    let cleared = 0;
    for (const k of Array.from(joinAttempts.keys())) {
      if (k.startsWith(prefix)) {
        joinAttempts.delete(k);
        cleared += 1;
      }
    }
    res.json({ cleared });
  });

  // Admin: list pending join requests
  app.get('/api/relay/rooms/:roomId/pending', (req, res) => {
    const { roomId } = req.params;
    if (!verifyAdmin(roomId, getBearerToken(req))) {
      res.status(403).json({ error: 'Only group admins can view pending requests.' });
      return;
    }
    purgeExpired(roomId);
    const reqMap = joinRequests.get(roomId);
    const list = reqMap
      ? Array.from(reqMap.values())
          .filter((r) => r.status === 'pending')
          .map((r) => ({
            id: r.id,
            roomId: r.roomId,
            sessionId: r.sessionId,
            nick: r.nick,
            note: r.note,
            isPublicJoin: r.isPublicJoin,
            requesterPubkey: r.requesterPubkey,
            status: r.status,
            createdAt: r.createdAt,
            expiresAt: r.expiresAt,
          }))
      : [];
    res.json({ requests: list });
  });

  // Admin: approve or reject join request
  app.post('/api/relay/rooms/:roomId/join-requests/:requestId/decision', (req, res) => {
    const { roomId, requestId } = req.params;
    const { decision, encryptedRoomKey, keyWrapIv, approverPubkey } = req.body ?? {};
    const room = rooms.get(roomId);
    if (!room || !verifyAdmin(roomId, getBearerToken(req))) {
      res.status(403).json({ error: 'Only group admins can make this decision.' });
      return;
    }
    if (decision !== 'approved' && decision !== 'rejected') {
      res.status(400).json({ error: 'Decision must be "approved" or "rejected".' });
      return;
    }
    const reqMap = joinRequests.get(roomId);
    const request = reqMap?.get(requestId);
    if (!request) {
      res.status(404).json({ error: 'Request not found.' });
      return;
    }

    if (decision === 'approved') {
      if (request.isPublicJoin) {
        if (
          !isNonEmptyString(encryptedRoomKey, 4096) ||
          !isNonEmptyString(keyWrapIv, 256) ||
          !isValidEcPubkeyJson(approverPubkey)
        ) {
          res.status(400).json({ error: 'Encrypted room key envelope is required to approve a public join request.' });
          return;
        }
      }
      const roomMembers = members.get(roomId) ?? new Map<string, RelayMember>();
      members.set(roomId, roomMembers);
      if (roomMembers.size >= MAX_MEMBERS_PER_ROOM && !roomMembers.has(request.sessionId)) {
        res.status(400).json({ error: 'Group member limit (100) reached.' });
        return;
      }
      // Double-check unique nickname among active members
      for (const m of roomMembers.values()) {
        if (m.sessionId !== request.sessionId && nickKey(m.nick) === nickKey(request.nick)) {
          request.status = 'rejected';
          broadcastRoom(roomId, 'join_request:updated', {
            id: request.id,
            sessionId: request.sessionId,
            status: request.status,
          });
          res.status(409).json({ error: `Nickname "${request.nick}" is already taken by an active member.` });
          return;
        }
      }
      if (request.isPublicJoin) {
        request.encryptedRoomKey = encryptedRoomKey;
        request.keyWrapIv = keyWrapIv;
        request.approverPubkey = approverPubkey;
      }
      request.status = 'approved';
      const member: RelayMember = {
        sessionId: request.sessionId,
        nick: request.nick,
        role: 'member',
        joinedAt: new Date().toISOString(),
        tokenHash: request.tokenHash,
        mutedUntil: null,
      };
      roomMembers.set(request.sessionId, member);
      broadcastRoom(roomId, 'member:joined', mapPublicMember(room, member));
    } else {
      request.status = 'rejected';
    }

    broadcastRoom(roomId, 'join_request:updated', {
      id: request.id,
      sessionId: request.sessionId,
      status: request.status,
    });
    res.json({ ok: true, status: request.status });
  });

  // List active members (requires approved member or admin token)
  app.get('/api/relay/rooms/:roomId/members', (req, res) => {
    const { roomId } = req.params;
    const room = rooms.get(roomId);
    if (!room) {
      res.status(404).json({ error: 'Group not found or deleted.' });
      return;
    }
    const token = getBearerToken(req);
    if (!verifyAdmin(roomId, token) && !verifyMember(roomId, token)) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }
    const roomMembers = members.get(roomId);
    const list = roomMembers ? Array.from(roomMembers.values()).map((m) => mapPublicMember(room, m)) : [];
    res.json({ members: list });
  });

  // Admin: promote/demote member role
  app.patch('/api/relay/rooms/:roomId/members/:sessionId/role', (req, res) => {
    const { roomId, sessionId } = req.params;
    const { role } = req.body ?? {};
    const room = rooms.get(roomId);
    const token = getBearerToken(req);
    if (!room || !verifyAdmin(roomId, token)) {
      res.status(403).json({ error: 'Only group admins can change member roles.' });
      return;
    }
    if (role !== 'admin' && role !== 'member') {
      res.status(400).json({ error: 'Role must be "admin" or "member".' });
      return;
    }
    if (sessionId === room.adminSessionId) {
      res.status(400).json({ error: 'The group founder role cannot be changed.' });
      return;
    }
    const roomMembers = members.get(roomId);
    const target = roomMembers?.get(sessionId);
    if (!target) {
      res.status(404).json({ error: 'Member not found.' });
      return;
    }
    if (role === 'member' && target.role === 'admin' && !verifyOwner(roomId, token)) {
      const actor = verifyMember(roomId, token);
      if (actor?.sessionId !== sessionId) {
        res.status(403).json({ error: 'Only the group founder can demote another admin.' });
        return;
      }
    }
    target.role = role;
    updateMemberSseRole(roomId, sessionId, role);
    const publicMember = mapPublicMember(room, target);
    broadcastRoom(roomId, 'member:updated', publicMember);
    res.json({ member: publicMember });
  });

  // Admin: mute or unmute a member temporarily
  app.patch('/api/relay/rooms/:roomId/members/:sessionId/mute', (req, res) => {
    const { roomId, sessionId } = req.params;
    const { minutes } = req.body ?? {};
    const room = rooms.get(roomId);
    if (!room || !verifyAdmin(roomId, getBearerToken(req))) {
      res.status(403).json({ error: 'Only group admins can mute members.' });
      return;
    }
    if (sessionId === room.adminSessionId) {
      res.status(400).json({ error: 'The group founder cannot be muted.' });
      return;
    }
    const target = members.get(roomId)?.get(sessionId);
    if (!target) {
      res.status(404).json({ error: 'Member not found.' });
      return;
    }
    if (typeof minutes !== 'number' || minutes <= 0) {
      target.mutedUntil = null;
      const st = floodStates.get(`${roomId}:${sessionId}`);
      if (st) st.autoMutedUntil = null;
    } else {
      const clamped = Math.min(24 * 60, Math.max(1, Math.round(minutes)));
      target.mutedUntil = Date.now() + clamped * 60_000;
    }
    const publicMember = mapPublicMember(room, target);
    broadcastRoom(roomId, 'member:updated', publicMember);
    res.json({ member: publicMember });
  });

  // Admin: kick/remove member
  app.delete('/api/relay/rooms/:roomId/members/:sessionId', (req, res) => {
    const { roomId, sessionId } = req.params;
    const token = getBearerToken(req);
    const room = rooms.get(roomId);
    if (!room || !verifyAdmin(roomId, token)) {
      res.status(403).json({ error: 'Only group admins can remove members.' });
      return;
    }
    if (room.adminSessionId === sessionId) {
      res.status(400).json({ error: 'The group founder cannot be removed.' });
      return;
    }
    const roomMembers = members.get(roomId);
    const target = roomMembers?.get(sessionId);
    if (target?.role === 'admin' && !verifyOwner(roomId, token)) {
      res.status(403).json({ error: 'Only the group founder can remove another admin.' });
      return;
    }
    if (roomMembers?.delete(sessionId)) {
      floodStates.delete(`${roomId}:${sessionId}`);
      broadcastRoom(roomId, 'member:removed', { sessionId });
      closeMemberSse(roomId, sessionId);
    }
    res.json({ ok: true });
  });

  // Member: leave group voluntarily (removes from members, frees nickname, transfers ownership if founder leaves)
  app.post('/api/relay/rooms/:roomId/leave', (req, res) => {
    const { roomId } = req.params;
    const token = getBearerToken(req);
    if (!token) {
      res.status(401).json({ error: 'Authorization token is required.' });
      return;
    }
    const room = rooms.get(roomId);
    if (!room) {
      res.json({ ok: true });
      return;
    }
    const member = verifyMember(roomId, token);
    if (!member) {
      res.status(403).json({ error: 'Member session not found.' });
      return;
    }

    const leavingSessionId = member.sessionId;
    const roomMembers = members.get(roomId);
    roomMembers?.delete(leavingSessionId);
    floodStates.delete(`${roomId}:${leavingSessionId}`);

    const reqMap = joinRequests.get(roomId);
    if (reqMap) {
      for (const [reqId, r] of reqMap.entries()) {
        if (r.sessionId === leavingSessionId) {
          reqMap.delete(reqId);
        }
      }
    }

    if (room.adminSessionId === leavingSessionId && roomMembers && roomMembers.size > 0) {
      const remaining = Array.from(roomMembers.values()).sort(
        (a, b) => Date.parse(a.joinedAt) - Date.parse(b.joinedAt)
      );
      const successor = remaining.find((m) => m.role === 'admin') ?? remaining[0];
      if (successor) {
        successor.role = 'admin';
        room.adminSessionId = successor.sessionId;
        room.adminTokenHash = successor.tokenHash;
        broadcastRoom(roomId, 'member:updated', mapPublicMember(room, successor));
      }
    }

    broadcastRoom(roomId, 'member:removed', { sessionId: leavingSessionId });
    closeMemberSse(roomId, leavingSessionId);
    res.json({ ok: true });
  });

  // List non-expired encrypted messages
  app.get('/api/relay/rooms/:roomId/messages', (req, res) => {
    const { roomId } = req.params;
    if (!rooms.has(roomId)) {
      res.status(404).json({ error: 'Group not found or deleted.' });
      return;
    }
    const token = getBearerToken(req);
    if (!verifyAdmin(roomId, token) && !verifyMember(roomId, token)) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }
    purgeExpired(roomId);
    const all = messages.get(roomId) ?? [];
    const rawLimit = Number(req.query.limit);
    const limit = Number.isFinite(rawLimit)
      ? Math.min(100, Math.max(1, Math.trunc(rawLimit)))
      : 50;
    const before =
      typeof req.query.before === 'string' && req.query.before.length > 0
        ? req.query.before
        : null;
    const filtered = before
      ? all.filter((m) => {
          const mt = Date.parse(m.createdAt);
          const bt = Date.parse(before);
          if (Number.isFinite(mt) && Number.isFinite(bt) && mt !== bt) {
            return mt < bt;
          }
          return m.createdAt < before;
        })
      : all;
    const sorted = [...filtered].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
    res.json({ messages: sorted.slice(-limit) });
  });

  // Post encrypted message (strictly ciphertext + IV + anti-flood / slow-mode / mute enforcement)
  app.post('/api/relay/rooms/:roomId/messages', rateLimit('send-msg', 90, 60_000), (req, res) => {
    const { roomId } = req.params;
    const room = rooms.get(roomId);
    if (!room) {
      res.status(404).json({ error: 'Group not found or deleted.' });
      return;
    }
    const token = getBearerToken(req);
    const member = verifyMember(roomId, token);
    if (!member) {
      res.status(403).json({ error: 'Admin approval is required to send messages.' });
      return;
    }

    const now = Date.now();
    // 1. Admin manual mute check
    if (member.mutedUntil && member.mutedUntil > now) {
      const retryAfterSeconds = Math.ceil((member.mutedUntil - now) / 1000);
      res.status(429).json({
        error: `You are muted by an admin for ${retryAfterSeconds}s.`,
        code: 'muted',
        retryAfterSeconds,
      });
      return;
    }

    // 2. Per-member anti-flood & slow-mode enforcement (admins bypass slow mode, still protected against runaway scripts)
    const st = getFloodState(roomId, member.sessionId);
    if (st.autoMutedUntil && st.autoMutedUntil > now) {
      const retryAfterSeconds = Math.ceil((st.autoMutedUntil - now) / 1000);
      res.status(429).json({
        error: `Anti-flood protection active. Please wait ${retryAfterSeconds}s before sending again.`,
        code: 'flood_protection',
        retryAfterSeconds,
      });
      return;
    }

    if (member.role !== 'admin' && room.settings.slowModeSeconds > 0 && st.lastMessageAt > 0) {
      const elapsed = now - st.lastMessageAt;
      const minGapMs = room.settings.slowModeSeconds * 1000;
      if (elapsed < minGapMs) {
        const retryAfterSeconds = Math.ceil((minGapMs - elapsed) / 1000);
        res.status(429).json({
          error: `Slow mode is enabled. Wait ${retryAfterSeconds}s.`,
          code: 'slow_mode',
          retryAfterSeconds,
        });
        return;
      }
    }

    st.recentTimestamps = st.recentTimestamps.filter((ts) => now - ts < FLOOD_WINDOW_MS);
    const burstLimit = member.role === 'admin' ? Math.max(15, room.settings.maxMsgsPerWindow * 2) : room.settings.maxMsgsPerWindow;
    if (st.recentTimestamps.length >= burstLimit) {
      st.strikes += 1;
      const cooldownMs = st.strikes >= 2 ? FLOOD_AUTO_MUTE_MS : 10_000;
      st.autoMutedUntil = now + cooldownMs;
      const retryAfterSeconds = Math.ceil(cooldownMs / 1000);
      res.status(429).json({
        error: `Too many messages sent at once. Anti-flood cooldown: ${retryAfterSeconds}s.`,
        code: 'flood_protection',
        retryAfterSeconds,
      });
      return;
    }

    const { messageType, ciphertext, iv, fileId } = req.body ?? {};
    if (
      (messageType !== 'text' && messageType !== 'file') ||
      !isNonEmptyString(ciphertext, 65536) ||
      !isNonEmptyString(iv, 256)
    ) {
      res.status(400).json({ error: 'Invalid encrypted message payload.' });
      return;
    }
    let verifiedFileId: string | null = null;
    if (typeof fileId === 'string' && fileId.length > 0) {
      const f = files.get(fileId);
      if (!f || f.roomId !== roomId || Date.parse(f.expiresAt) <= now) {
        res.status(400).json({ error: 'This file does not belong to the group or has expired.' });
        return;
      }
      verifiedFileId = fileId;
    }

    st.lastMessageAt = now;
    st.recentTimestamps.push(now);
    if (st.recentTimestamps.length <= 2) {
      st.strikes = Math.max(0, st.strikes - 1);
    }

    const msg: RelayMessage = {
      id: crypto.randomUUID(),
      roomId,
      senderSessionId: member.sessionId,
      messageType,
      ciphertext,
      iv,
      fileId: verifiedFileId,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + TTL_MS).toISOString(),
    };
    const roomMsgs = messages.get(roomId) ?? [];
    roomMsgs.push(msg);
    if (roomMsgs.length > MAX_MESSAGES_PER_ROOM) {
      const removed = roomMsgs.splice(0, roomMsgs.length - MAX_MESSAGES_PER_ROOM);
      for (const oldMsg of removed) {
        if (oldMsg.fileId) files.delete(oldMsg.fileId);
      }
    }
    messages.set(roomId, roomMsgs);
    broadcastRoom(roomId, 'message:created', msg);
    res.status(201).json({ message: msg });
  });

  // Delete message (sender or admin)
  app.delete('/api/relay/rooms/:roomId/messages/:messageId', (req, res) => {
    const { roomId, messageId } = req.params;
    const token = getBearerToken(req);
    const isAdmin = verifyAdmin(roomId, token);
    const member = verifyMember(roomId, token);
    if (!isAdmin && !member) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }
    const roomMsgs = messages.get(roomId) ?? [];
    const idx = roomMsgs.findIndex((m) => m.id === messageId);
    if (idx === -1) {
      res.status(404).json({ error: 'Message not found.' });
      return;
    }
    const target = roomMsgs[idx];
    if (!isAdmin && target.senderSessionId !== member?.sessionId) {
      res.status(403).json({ error: 'You can only delete your own messages unless you are an admin.' });
      return;
    }
    roomMsgs.splice(idx, 1);
    if (target.fileId) {
      files.delete(target.fileId);
    }
    broadcastRoom(roomId, 'message:deleted', { id: messageId });
    res.json({ ok: true });
  });

  // Upload encrypted file blob (enforces per-room maxFileMb & allowFiles + anti-flood)
  app.post('/api/relay/rooms/:roomId/files', rateLimit('upload-file', 15, 60_000), (req, res) => {
    const { roomId } = req.params;
    const room = rooms.get(roomId);
    if (!room) {
      res.status(404).json({ error: 'Group not found or deleted.' });
      return;
    }
    const token = getBearerToken(req);
    const member = verifyMember(roomId, token);
    if (!member) {
      res.status(403).json({ error: 'Admin approval is required to send files.' });
      return;
    }
    const now = Date.now();
    if (member.mutedUntil && member.mutedUntil > now) {
      res.status(429).json({ error: 'You are muted and cannot upload files right now.' });
      return;
    }
    if (!room.settings.allowFiles) {
      res.status(403).json({ error: 'File uploads are disabled by the group admin.' });
      return;
    }

    const st = getFloodState(roomId, member.sessionId);
    st.recentFileTimestamps = st.recentFileTimestamps.filter((ts) => now - ts < FILE_WINDOW_MS);
    if (member.role !== 'admin' && st.recentFileTimestamps.length >= MAX_FILES_PER_MINUTE_PER_MEMBER) {
      res.status(429).json({ error: 'Too many files uploaded in a short time. Wait a moment.' });
      return;
    }

    let roomFileCount = 0;
    for (const f of files.values()) {
      if (f.roomId === roomId) roomFileCount += 1;
    }
    if (roomFileCount >= MAX_FILES_PER_ROOM) {
      res.status(429).json({ error: 'Active file limit (100) reached for this group.' });
      return;
    }

    const roomMaxBytes = Math.min(ABSOLUTE_MAX_FILE_BYTES, room.settings.maxFileMb * 1024 * 1024);
    const { encryptedData, iv, metaCiphertext, metaIv, sizeBytes } = req.body ?? {};
    if (
      !isNonEmptyString(encryptedData, Math.ceil(roomMaxBytes * 1.6) + 1024) ||
      !isNonEmptyString(iv, 256) ||
      !isNonEmptyString(metaCiphertext, 8192) ||
      !isNonEmptyString(metaIv, 256) ||
      typeof sizeBytes !== 'number' ||
      sizeBytes <= 0 ||
      sizeBytes > roomMaxBytes
    ) {
      res.status(400).json({ error: `File size exceeds the group limit (max ${room.settings.maxFileMb} MB).` });
      return;
    }

    st.recentFileTimestamps.push(now);
    const fileRecord: RelayFile = {
      id: crypto.randomUUID(),
      roomId,
      encryptedData,
      iv,
      metaCiphertext,
      metaIv,
      sizeBytes,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + TTL_MS).toISOString(),
    };
    files.set(fileRecord.id, fileRecord);
    res.status(201).json({ fileId: fileRecord.id, expiresAt: fileRecord.expiresAt });
  });

  // Download encrypted file blob
  app.get('/api/relay/rooms/:roomId/files/:fileId', (req, res) => {
    const { roomId, fileId } = req.params;
    const token = getBearerToken(req);
    if (!verifyAdmin(roomId, token) && !verifyMember(roomId, token)) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }
    const fileRecord = files.get(fileId);
    if (!fileRecord || fileRecord.roomId !== roomId || Date.parse(fileRecord.expiresAt) <= Date.now()) {
      files.delete(fileId);
      res.status(404).json({ error: 'File not found or deleted after expiring (24 hours).' });
      return;
    }
    res.json({ file: fileRecord });
  });

  // Trigger manual 24h expiry purge
  app.post('/api/relay/rooms/:roomId/purge', (req, res) => {
    const { roomId } = req.params;
    const token = getBearerToken(req);
    if (!verifyAdmin(roomId, token) && !verifyMember(roomId, token)) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }
    res.json(purgeExpired(roomId));
  });

  // Admin: destroy entire room immediately (owner only)
  app.delete('/api/relay/rooms/:roomId', (req, res) => {
    const { roomId } = req.params;
    if (!rooms.has(roomId)) {
      res.status(404).json({ error: 'Group not found.' });
      return;
    }
    if (!verifyOwner(roomId, getBearerToken(req))) {
      res.status(403).json({ error: 'Only the group founder can permanently delete this group.' });
      return;
    }
    rooms.delete(roomId);
    members.delete(roomId);
    joinRequests.delete(roomId);
    messages.delete(roomId);
    const attemptPrefix = `${roomId}:`;
    for (const attemptKey of joinAttempts.keys()) {
      if (attemptKey.startsWith(attemptPrefix)) joinAttempts.delete(attemptKey);
    }
    for (const floodKey of floodStates.keys()) {
      if (floodKey.startsWith(attemptPrefix)) floodStates.delete(floodKey);
    }
    for (const [fId, f] of files.entries()) {
      if (f.roomId === roomId) files.delete(fId);
    }
    broadcastRoom(roomId, 'room:destroyed', { roomId });
    const clients = sseClients.get(roomId);
    if (clients) {
      for (const client of clients) {
        try {
          client.res.end();
        } catch {
          // ignore already-closed stream
        }
      }
      sseClients.delete(roomId);
    }
    res.json({ ok: true });
  });

  // Server-Sent Events stream for real-time updates
  app.get('/api/relay/rooms/:roomId/events', (req, res) => {
    const { roomId } = req.params;
    if (!ROOM_ID_RE.test(roomId)) {
      res.status(400).end();
      return;
    }
    const token = typeof req.query.token === 'string' ? req.query.token : getBearerToken(req);
    const reqId = typeof req.query.requestId === 'string' ? req.query.requestId : undefined;

    const isAdminClient = verifyAdmin(roomId, token);
    const memberClient = verifyMember(roomId, token);
    let clientRole: 'admin' | 'member' | 'waiting' | null = null;
    let clientSessionId: string | undefined;
    let clientRequestId: string | undefined;

    if (isAdminClient) {
      clientRole = 'admin';
      clientSessionId = memberClient?.sessionId ?? rooms.get(roomId)?.adminSessionId;
    } else if (memberClient) {
      clientRole = 'member';
      clientSessionId = memberClient.sessionId;
    } else if (reqId && token) {
      const pending = joinRequests.get(roomId)?.get(reqId);
      if (pending && timingSafeHexEqual(pending.tokenHash, sha256Hex(token))) {
        clientRole = 'waiting';
        clientSessionId = pending.sessionId;
        clientRequestId = reqId;
      }
    }

    if (!clientRole) {
      res.status(403).json({ error: 'Not authorized to access the event stream.' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();
    res.write(': connected\n\n');

    const sseClient: SseClient = {
      res,
      role: clientRole,
      sessionId: clientSessionId,
      requestId: clientRequestId,
    };

    let set = sseClients.get(roomId);
    if (!set) {
      set = new Set();
      sseClients.set(roomId, set);
    }
    set.add(sseClient);

    const keepAlive = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        clearInterval(keepAlive);
      }
    }, 25_000);

    const cleanup = () => {
      clearInterval(keepAlive);
      set?.delete(sseClient);
      if (set && set.size === 0) {
        sseClients.delete(roomId);
      }
    };

    req.on('close', cleanup);
    res.on('error', cleanup);
  });

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use('/api', (_req, res) => {
      res.status(404).json({ error: 'API endpoint not found.' });
    });
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Quite server running at http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Server boot error:', err);
  process.exit(1);
});
