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
const MAX_FILE_BYTES = 5 * 1024 * 1024; // 5 MB encrypted blob cap for relay
const MAX_FAILED_PASSWORD_ATTEMPTS = 5;
const MAX_GLOBAL_FAILED_ATTEMPTS = 20;
const PASSWORD_LOCKOUT_MS = 15 * 60 * 1000; // 15 minutes
const ROOM_ID_RE = /^\d{10}$/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

interface RelayRoom {
  id: string;
  titleCiphertext: string;
  titleIv: string;
  salt: string;
  passwordVerifier: string;
  adminTokenHash: string;
  adminSessionId: string;
  createdAt: string;
}

interface RelayMember {
  sessionId: string;
  nick: string;
  role: 'admin' | 'member';
  joinedAt: string;
  tokenHash: string;
}

interface RelayJoinRequest {
  id: string;
  roomId: string;
  sessionId: string;
  nick: string;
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

// Ephemeral in-memory store (zero plaintext, 24h auto-purge)
const rooms = new Map<string, RelayRoom>();
const members = new Map<string, Map<string, RelayMember>>();
const joinRequests = new Map<string, Map<string, RelayJoinRequest>>();
const joinAttempts = new Map<string, { failedCount: number; lockedUntil: number | null; updatedAt: number }>();
const messages = new Map<string, RelayMessage[]>();
const files = new Map<string, RelayFile>();
const sseClients = new Map<string, Set<express.Response>>();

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

function isValidNick(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return trimmed.length >= 2 && trimmed.length <= 24;
}

function isNonEmptyString(value: unknown, maxLen = 65536): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= maxLen;
}

function isSha256Hex(value: unknown): value is string {
  return typeof value === 'string' && SHA256_HEX_RE.test(value);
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
  for (const res of clients) {
    try {
      res.write(data);
    } catch {
      clients.delete(res);
    }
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

function verifyAdmin(roomId: string, token: string | null): boolean {
  if (!token) return false;
  const room = rooms.get(roomId);
  if (!room) return false;
  const hash = sha256Hex(token);
  return timingSafeHexEqual(room.adminTokenHash, hash);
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
  app.use(express.json({ limit: '10mb' }));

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

    const now = new Date().toISOString();
    const room: RelayRoom = {
      id,
      titleCiphertext,
      titleIv,
      salt,
      passwordVerifier,
      adminTokenHash,
      adminSessionId,
      createdAt: now,
    };

    rooms.set(id, room);
    const roomMembers = new Map<string, RelayMember>();
    roomMembers.set(adminSessionId, {
      sessionId: adminSessionId,
      nick: adminNick.trim(),
      role: 'admin',
      joinedAt: now,
      tokenHash: memberTokenHash,
    });
    members.set(id, roomMembers);
    joinRequests.set(id, new Map());
    messages.set(id, []);

    res.status(201).json({
      room: {
        id: room.id,
        titleCiphertext: room.titleCiphertext,
        titleIv: room.titleIv,
        salt: room.salt,
        passwordVerifier: room.passwordVerifier,
        createdAt: room.createdAt,
      },
    });
  });

  // Submit a join request with brute-force wrong-password lockout (5 per client / 20 per room -> 15 min)
  app.post('/api/relay/rooms/:roomId/join-requests', rateLimit('join-req', 20, 60_000), (req, res) => {
    const { roomId } = req.params;
    const { sessionId, nick, tokenHash, passwordVerifier } = req.body ?? {};
    const room = rooms.get(roomId);
    if (!room) {
      res.status(404).json({ error: 'Group not found.' });
      return;
    }
    if (!isValidSessionId(sessionId) || !isValidNick(nick) || !isSha256Hex(tokenHash) || !isSha256Hex(passwordVerifier)) {
      res.status(400).json({ error: 'Invalid request data.' });
      return;
    }

    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const clientKey = `${roomId}:ip:${sha256Hex(ip).slice(0, 24)}`;
    const globalKey = `${roomId}:__room_global__`;
    const now = Date.now();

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
      nick: nick.trim(),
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
      status: request.status,
      createdAt: request.createdAt,
      expiresAt: request.expiresAt,
    };
    broadcastRoom(roomId, 'join_request:created', publicReq);
    res.status(201).json({
      request: publicReq,
      room: {
        id: room.id,
        titleCiphertext: room.titleCiphertext,
        titleIv: room.titleIv,
        salt: room.salt,
        createdAt: room.createdAt,
      },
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
        status: request.status,
        createdAt: request.createdAt,
        expiresAt: request.expiresAt,
      },
    });
  });

  // Admin: list pending join requests
  app.get('/api/relay/rooms/:roomId/pending', (req, res) => {
    const { roomId } = req.params;
    if (!verifyAdmin(roomId, getBearerToken(req))) {
      res.status(403).json({ error: 'Only the group admin can view pending requests.' });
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
    const { decision } = req.body ?? {};
    if (!verifyAdmin(roomId, getBearerToken(req))) {
      res.status(403).json({ error: 'Only the group admin can make this decision.' });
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
    request.status = decision;

    if (decision === 'approved') {
      const roomMembers = members.get(roomId) ?? new Map<string, RelayMember>();
      members.set(roomId, roomMembers);
      if (roomMembers.size >= MAX_MEMBERS_PER_ROOM && !roomMembers.has(request.sessionId)) {
        res.status(400).json({ error: 'Group member limit (100) reached.' });
        return;
      }
      const member: RelayMember = {
        sessionId: request.sessionId,
        nick: request.nick,
        role: 'member',
        joinedAt: new Date().toISOString(),
        tokenHash: request.tokenHash,
      };
      roomMembers.set(request.sessionId, member);
      broadcastRoom(roomId, 'member:joined', {
        sessionId: member.sessionId,
        nick: member.nick,
        role: member.role,
        joinedAt: member.joinedAt,
      });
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
    if (!rooms.has(roomId)) {
      res.status(404).json({ error: 'Group not found or deleted.' });
      return;
    }
    const token = getBearerToken(req);
    const isAdmin = verifyAdmin(roomId, token);
    const member = verifyMember(roomId, token);
    if (!isAdmin && !member) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }
    const roomMembers = members.get(roomId);
    const list = roomMembers
      ? Array.from(roomMembers.values()).map((m) => ({
          sessionId: m.sessionId,
          nick: m.nick,
          role: m.role,
          joinedAt: m.joinedAt,
        }))
      : [];
    res.json({ members: list });
  });

  // Admin: kick/remove member
  app.delete('/api/relay/rooms/:roomId/members/:sessionId', (req, res) => {
    const { roomId, sessionId } = req.params;
    if (!verifyAdmin(roomId, getBearerToken(req))) {
      res.status(403).json({ error: 'Only the admin can remove members.' });
      return;
    }
    const room = rooms.get(roomId);
    if (!room || room.adminSessionId === sessionId) {
      res.status(400).json({ error: 'Admin cannot remove themselves.' });
      return;
    }
    const roomMembers = members.get(roomId);
    if (roomMembers?.delete(sessionId)) {
      broadcastRoom(roomId, 'member:removed', { sessionId });
    }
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
    res.json({ messages: messages.get(roomId) ?? [] });
  });

  // Post encrypted message (strictly ciphertext + IV)
  app.post('/api/relay/rooms/:roomId/messages', rateLimit('send-msg', 60, 60_000), (req, res) => {
    const { roomId } = req.params;
    if (!rooms.has(roomId)) {
      res.status(404).json({ error: 'Group not found or deleted.' });
      return;
    }
    const token = getBearerToken(req);
    const member = verifyMember(roomId, token);
    if (!member) {
      res.status(403).json({ error: 'Admin approval is required to send messages.' });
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
      if (!f || f.roomId !== roomId || Date.parse(f.expiresAt) <= Date.now()) {
        res.status(400).json({ error: 'This file does not belong to the group or has expired.' });
        return;
      }
      verifiedFileId = fileId;
    }
    const now = Date.now();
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
      res.status(403).json({ error: 'You can only delete your own messages unless you are the admin.' });
      return;
    }
    roomMsgs.splice(idx, 1);
    if (target.fileId) {
      files.delete(target.fileId);
    }
    broadcastRoom(roomId, 'message:deleted', { id: messageId });
    res.json({ ok: true });
  });

  // Upload encrypted file blob (max 5 MB)
  app.post('/api/relay/rooms/:roomId/files', rateLimit('upload-file', 15, 60_000), (req, res) => {
    const { roomId } = req.params;
    if (!rooms.has(roomId)) {
      res.status(404).json({ error: 'Group not found or deleted.' });
      return;
    }
    const token = getBearerToken(req);
    if (!verifyMember(roomId, token)) {
      res.status(403).json({ error: 'Admin approval is required to send files.' });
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
    const { encryptedData, iv, metaCiphertext, metaIv, sizeBytes } = req.body ?? {};
    if (
      !isNonEmptyString(encryptedData, MAX_FILE_BYTES * 2) ||
      !isNonEmptyString(iv, 256) ||
      !isNonEmptyString(metaCiphertext, 8192) ||
      !isNonEmptyString(metaIv, 256) ||
      typeof sizeBytes !== 'number' ||
      sizeBytes <= 0 ||
      sizeBytes > MAX_FILE_BYTES
    ) {
      res.status(400).json({ error: 'File size or encrypted payload exceeds limit (max 5 MB).' });
      return;
    }
    const now = Date.now();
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

  // Admin: destroy entire room immediately
  app.delete('/api/relay/rooms/:roomId', (req, res) => {
    const { roomId } = req.params;
    if (!rooms.has(roomId)) {
      res.status(404).json({ error: 'Group not found.' });
      return;
    }
    if (!verifyAdmin(roomId, getBearerToken(req))) {
      res.status(403).json({ error: 'Only the admin can permanently delete this group.' });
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
    for (const [fId, f] of files.entries()) {
      if (f.roomId === roomId) files.delete(fId);
    }
    broadcastRoom(roomId, 'room:destroyed', { roomId });
    const clients = sseClients.get(roomId);
    if (clients) {
      for (const clientRes of clients) {
        try {
          clientRes.end();
        } catch {
          // ignore already-closed stream
        }
      }
      sseClients.delete(roomId);
    }
    res.json({ ok: true });
  });

  // Server-Sent Events stream for real-time updates (zero polling simulation)
  app.get('/api/relay/rooms/:roomId/events', (req, res) => {
    const { roomId } = req.params;
    if (!ROOM_ID_RE.test(roomId)) {
      res.status(400).end();
      return;
    }
    const token = typeof req.query.token === 'string' ? req.query.token : getBearerToken(req);
    const reqId = typeof req.query.requestId === 'string' ? req.query.requestId : null;

    let authorized = verifyAdmin(roomId, token) || verifyMember(roomId, token) !== null;
    if (!authorized && reqId && token) {
      const pending = joinRequests.get(roomId)?.get(reqId);
      if (pending && timingSafeHexEqual(pending.tokenHash, sha256Hex(token))) {
        authorized = true;
      }
    }
    if (!authorized) {
      res.status(403).json({ error: 'Not authorized to access the event stream.' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();
    res.write(': connected\n\n');

    let set = sseClients.get(roomId);
    if (!set) {
      set = new Set();
      sseClients.set(roomId, set);
    }
    set.add(res);

    const keepAlive = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        clearInterval(keepAlive);
      }
    }, 25_000);

    req.on('close', () => {
      clearInterval(keepAlive);
      set?.delete(res);
      if (set && set.size === 0) {
        sseClients.delete(roomId);
      }
    });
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
