import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  DEFAULT_ROOM_SETTINGS,
  type EncryptedMessageRecord,
  type JoinRequestRecord,
  type PublicRoomRecord,
  type RoomLookupRecord,
  type RoomMember,
  type RoomSettings,
  type ServerConfig,
} from '../types';
import { base64ToBytes, bytesToBase64, randomToken, sha256Hex } from './crypto';

export interface RoomEventHandlers {
  onMessageCreated?: (msg: EncryptedMessageRecord) => void;
  onMessageDeleted?: (id: string) => void;
  onMessagesPurged?: (ids: string[]) => void;
  onMessagesCleared?: () => void;
  onJoinRequestCreated?: (req: JoinRequestRecord) => void;
  onJoinRequestUpdated?: (payload: { id: string; sessionId: string; status: 'pending' | 'approved' | 'rejected' }) => void;
  onMemberJoined?: (member: RoomMember) => void;
  onMemberUpdated?: (member: RoomMember) => void;
  onMemberRemoved?: (sessionId: string) => void;
  onRoomSettingsUpdated?: (room: PublicRoomRecord) => void;
  onRoomDestroyed?: () => void;
}

const supabaseCache = new Map<string, SupabaseClient>();

function getSupabase(config: ServerConfig): SupabaseClient {
  if (!config.anonKey || config.anonKey.trim().length < 16) {
    throw new Error('A public Supabase anon key is required.');
  }
  const cacheKey = `${config.url}::${config.anonKey}`;
  let client = supabaseCache.get(cacheKey);
  if (!client) {
    client = createClient(config.url, config.anonKey.trim(), {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    supabaseCache.set(cacheKey, client);
  }
  return client;
}

export class RelayHttpError extends Error {
  status: number;
  code?: string;
  retryAfterSeconds?: number;
  constructor(status: number, message: string, extra?: { code?: string; retryAfterSeconds?: number }) {
    super(message);
    this.name = 'RelayHttpError';
    this.status = status;
    this.code = extra?.code;
    this.retryAfterSeconds = extra?.retryAfterSeconds;
  }
}

export type JoinRequestErrorCode =
  | 'wrong_password'
  | 'password_required'
  | 'locked_out'
  | 'nick_taken'
  | 'joins_locked'
  | 'invalid_input'
  | 'not_found'
  | 'too_many_requests'
  | 'unknown';

export class JoinRequestError extends Error {
  code: JoinRequestErrorCode;
  remainingAttempts?: number;
  lockedUntil?: string;
  constructor(
    code: JoinRequestErrorCode,
    message: string,
    extra?: { remainingAttempts?: number; lockedUntil?: string }
  ) {
    super(message);
    this.name = 'JoinRequestError';
    this.code = code;
    this.remainingAttempts = extra?.remainingAttempts;
    this.lockedUntil = extra?.lockedUntil;
  }
}

export class SendMessageError extends Error {
  code?: string;
  retryAfterSeconds?: number;
  constructor(message: string, code?: string, retryAfterSeconds?: number) {
    super(message);
    this.name = 'SendMessageError';
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

const CLIENT_ID_STORAGE_KEY = 'quite.client_id.v1';
let memoryClientId: string | null = null;

function generateClientId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return randomToken(24);
}

function getOrCreateClientId(): string {
  try {
    const existing = window.localStorage.getItem(CLIENT_ID_STORAGE_KEY)?.trim();
    if (existing && existing.length >= 8) return existing;
    const created = generateClientId();
    window.localStorage.setItem(CLIENT_ID_STORAGE_KEY, created);
    return created;
  } catch {
    if (!memoryClientId) memoryClientId = generateClientId();
    return memoryClientId;
  }
}

function parseJoinErrorCode(raw: unknown): JoinRequestErrorCode {
  if (
    raw === 'wrong_password' ||
    raw === 'password_required' ||
    raw === 'locked_out' ||
    raw === 'nick_taken' ||
    raw === 'joins_locked' ||
    raw === 'invalid_input' ||
    raw === 'not_found' ||
    raw === 'too_many_requests'
  ) {
    return raw;
  }
  return 'unknown';
}

async function relayFetch<T>(
  baseUrl: string,
  path: string,
  options: RequestInit = {},
  bearerToken?: string,
  timeoutMs = 30_000
): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options.headers as Record<string, string>) ?? {}),
  };
  if (bearerToken) {
    headers.Authorization = `Bearer ${bearerToken}`;
  }
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  const externalSignal = options.signal;
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', () => controller.abort(), { once: true });
    }
  }
  try {
    const res = await fetch(`${baseUrl}${path}`, {
      ...options,
      headers,
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new RelayHttpError(
        res.status,
        typeof data.error === 'string' ? data.error : `Server error (${res.status})`,
        {
          code: typeof data.code === 'string' ? data.code : undefined,
          retryAfterSeconds: typeof data.retryAfterSeconds === 'number' ? data.retryAfterSeconds : undefined,
        }
      );
    }
    return data as T;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('Request timed out. Please check your connection and try again.');
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }
}

function mapRoomSettings(raw: unknown): RoomSettings {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_ROOM_SETTINGS };
  const s = raw as Record<string, unknown>;
  return {
    maxFileMb: typeof s.maxFileMb === 'number' ? s.maxFileMb : typeof s.max_file_mb === 'number' ? s.max_file_mb : DEFAULT_ROOM_SETTINGS.maxFileMb,
    allowFiles: typeof s.allowFiles === 'boolean' ? s.allowFiles : typeof s.allow_files === 'boolean' ? s.allow_files : DEFAULT_ROOM_SETTINGS.allowFiles,
    allowJoins: typeof s.allowJoins === 'boolean' ? s.allowJoins : typeof s.allow_joins === 'boolean' ? s.allow_joins : DEFAULT_ROOM_SETTINGS.allowJoins,
    isPublic: typeof s.isPublic === 'boolean' ? s.isPublic : typeof s.is_public === 'boolean' ? s.is_public : DEFAULT_ROOM_SETTINGS.isPublic,
    requireApproval: typeof s.requireApproval === 'boolean' ? s.requireApproval : typeof s.require_approval === 'boolean' ? s.require_approval : DEFAULT_ROOM_SETTINGS.requireApproval,
    slowModeSeconds: typeof s.slowModeSeconds === 'number' ? s.slowModeSeconds : typeof s.slow_mode_seconds === 'number' ? s.slow_mode_seconds : DEFAULT_ROOM_SETTINGS.slowModeSeconds,
    maxMsgsPerWindow: typeof s.maxMsgsPerWindow === 'number' ? s.maxMsgsPerWindow : typeof s.max_msgs_per_window === 'number' ? s.max_msgs_per_window : DEFAULT_ROOM_SETTINGS.maxMsgsPerWindow,
    passwordVersion: typeof s.passwordVersion === 'number' ? s.passwordVersion : typeof s.password_version === 'number' ? s.password_version : DEFAULT_ROOM_SETTINGS.passwordVersion,
  };
}

function mapRoomRow(data: Record<string, unknown>): PublicRoomRecord {
  const mapped: PublicRoomRecord = {
    id: String(data.id),
    titleCiphertext: String(data.title_ciphertext ?? data.titleCiphertext ?? ''),
    titleIv: String(data.title_iv ?? data.titleIv ?? ''),
    salt: String(data.salt ?? ''),
    createdAt: String(data.created_at ?? data.createdAt ?? ''),
    ownerSessionId: typeof data.owner_session_id === 'string'
      ? data.owner_session_id
      : typeof data.ownerSessionId === 'string'
        ? data.ownerSessionId
        : undefined,
    settings: mapRoomSettings(data.settings ?? data),
  };
  if (typeof data.password_verifier === 'string' && data.password_verifier.length > 0) {
    mapped.passwordVerifier = data.password_verifier;
  }
  return mapped;
}

function mapRoomLookupRow(data: Record<string, unknown>): RoomLookupRecord {
  return {
    id: String(data.id),
    salt: String(data.salt),
    createdAt: String(data.created_at ?? data.createdAt),
    allowJoins: typeof data.allow_joins === 'boolean' ? data.allow_joins : typeof data.allowJoins === 'boolean' ? data.allowJoins : true,
    isPublic: typeof data.is_public === 'boolean' ? data.is_public : typeof data.isPublic === 'boolean' ? data.isPublic : false,
    requireApproval: typeof data.require_approval === 'boolean' ? data.require_approval : typeof data.requireApproval === 'boolean' ? data.requireApproval : true,
    passwordVersion: typeof data.password_version === 'number' ? data.password_version : typeof data.passwordVersion === 'number' ? data.passwordVersion : 1,
  };
}

function mapMemberRow(r: Record<string, unknown>): RoomMember {
  return {
    sessionId: String(r.session_id ?? r.sessionId),
    nick: String(r.nick),
    role: r.role === 'admin' ? 'admin' : 'member',
    isOwner: Boolean(r.is_owner ?? r.isOwner),
    mutedUntil: typeof r.muted_until === 'string' ? r.muted_until : typeof r.mutedUntil === 'string' ? r.mutedUntil : null,
    joinedAt: String(r.joined_at ?? r.joinedAt),
  };
}

function mapJoinRequestRow(row: Record<string, unknown>): JoinRequestRecord {
  return {
    id: String(row.id),
    roomId: String(row.room_id ?? row.roomId),
    sessionId: String(row.session_id ?? row.sessionId),
    nick: String(row.nick),
    note: typeof row.note === 'string' ? row.note : undefined,
    isPublicJoin: Boolean(row.is_public_join ?? row.isPublicJoin),
    requesterPubkey: typeof row.requester_pubkey === 'string'
      ? row.requester_pubkey
      : typeof row.requesterPubkey === 'string'
        ? row.requesterPubkey
        : undefined,
    encryptedRoomKey: typeof row.encrypted_room_key === 'string'
      ? row.encrypted_room_key
      : typeof row.encryptedRoomKey === 'string'
        ? row.encryptedRoomKey
        : undefined,
    keyWrapIv: typeof row.key_wrap_iv === 'string'
      ? row.key_wrap_iv
      : typeof row.keyWrapIv === 'string'
        ? row.keyWrapIv
        : undefined,
    approverPubkey: typeof row.approver_pubkey === 'string'
      ? row.approver_pubkey
      : typeof row.approverPubkey === 'string'
        ? row.approverPubkey
        : undefined,
    status: row.status === 'approved' || row.status === 'rejected' ? row.status : 'pending',
    createdAt: String(row.created_at ?? row.createdAt),
    expiresAt: String(row.expires_at ?? row.expiresAt),
  };
}

function mapMessageRow(row: Record<string, unknown>): EncryptedMessageRecord {
  return {
    id: String(row.id),
    roomId: String(row.room_id),
    senderSessionId: String(row.sender_session_id),
    messageType: row.message_type === 'file' ? 'file' : 'text',
    ciphertext: String(row.ciphertext),
    iv: String(row.iv),
    fileId: typeof row.file_id === 'string' ? row.file_id : null,
    createdAt: String(row.created_at),
    expiresAt: String(row.expires_at),
  };
}

export async function lookupRoom(
  config: ServerConfig,
  roomId: string
): Promise<RoomLookupRecord | null> {
  if (config.mode === 'relay') {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 15_000);
    try {
      const res = await fetch(`${config.url}/api/relay/rooms/${encodeURIComponent(roomId)}`, {
        signal: controller.signal,
      });
      if (res.status === 404) return null;
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(typeof data.error === 'string' ? data.error : 'Failed to look up group.');
      }
      if (!data.exists || !data.room) return null;
      return mapRoomLookupRow(data.room as Record<string, unknown>);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw new Error('Request timed out while looking up the group.');
      }
      throw err;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  const supabase = getSupabase(config);
  const { data, error } = await supabase.rpc('sessiz_lookup_room', {
    p_room_id: roomId,
  });

  if (error) {
    throw new Error(`Supabase error: ${error.message}`);
  }
  if (!data || typeof data !== 'object') return null;
  return mapRoomLookupRow(data as Record<string, unknown>);
}

export async function fetchRoomState(
  config: ServerConfig,
  roomId: string,
  token: string
): Promise<PublicRoomRecord | null> {
  if (config.mode === 'relay') {
    try {
      const res = await relayFetch<{ room: PublicRoomRecord }>(
        config.url,
        `/api/relay/rooms/${encodeURIComponent(roomId)}/state`,
        {},
        token
      );
      return res.room;
    } catch (err) {
      if (err instanceof RelayHttpError && err.status === 404) return null;
      throw err;
    }
  }

  const supabase = getSupabase(config);
  const { data, error } = await supabase.rpc('sessiz_get_room_state', {
    p_room_id: roomId,
    p_token: token,
  });
  if (error) {
    // Graceful fallback if the user hasn't re-run the updated schema.sql yet
    if (error.message.includes('sessiz_get_room_state')) return null;
    throw new Error(error.message);
  }
  if (!data || typeof data !== 'object') return null;
  return mapRoomRow(data as Record<string, unknown>);
}

export async function createRoom(
  config: ServerConfig,
  params: {
    id: string;
    titleCiphertext: string;
    titleIv: string;
    salt: string;
    passwordVerifier: string;
    adminToken: string;
    memberToken: string;
    adminSessionId: string;
    adminNick: string;
    isPublic?: boolean;
    requireApproval?: boolean;
    publicKeyEnvelope?: string;
  }
): Promise<PublicRoomRecord> {
  const adminTokenHash = await sha256Hex(params.adminToken);
  const memberTokenHash = await sha256Hex(params.memberToken);
  const requireApproval = params.requireApproval !== false;

  if (config.mode === 'relay') {
    const res = await relayFetch<{ room: PublicRoomRecord }>(config.url, '/api/relay/rooms', {
      method: 'POST',
      body: JSON.stringify({
        id: params.id,
        titleCiphertext: params.titleCiphertext,
        titleIv: params.titleIv,
        salt: params.salt,
        passwordVerifier: params.passwordVerifier,
        adminTokenHash,
        memberTokenHash,
        adminSessionId: params.adminSessionId,
        adminNick: params.adminNick,
        isPublic: Boolean(params.isPublic),
        requireApproval,
        publicKeyEnvelope: params.publicKeyEnvelope,
      }),
    });
    return res.room;
  }

  const supabase = getSupabase(config);
  const { data, error } = await supabase.rpc('sessiz_create_room', {
    p_id: params.id,
    p_title_ciphertext: params.titleCiphertext,
    p_title_iv: params.titleIv,
    p_salt: params.salt,
    p_password_verifier: params.passwordVerifier,
    p_admin_token_hash: adminTokenHash,
    p_member_token_hash: memberTokenHash,
    p_admin_session_id: params.adminSessionId,
    p_admin_nick: params.adminNick,
    p_is_public: Boolean(params.isPublic),
    p_require_approval: requireApproval,
    p_public_key_envelope: params.publicKeyEnvelope ?? null,
  });

  if (error) {
    if (error.code === '23505') {
      throw new Error('This 10-digit ID is already taken. Please choose another ID.');
    }
    throw new Error(`Failed to create group: ${error.message}`);
  }

  return mapRoomRow(data as Record<string, unknown>);
}

export async function submitJoinRequest(
  config: ServerConfig,
  params: {
    roomId: string;
    sessionId: string;
    nick: string;
    memberToken: string;
    passwordVerifier?: string;
    note?: string;
    requesterPubkey?: string;
  }
): Promise<{
  request: JoinRequestRecord;
  room: PublicRoomRecord;
  autoApproved?: boolean;
  publicKeyEnvelope?: string;
}> {
  const tokenHash = await sha256Hex(params.memberToken);

  if (config.mode === 'relay') {
    const res = await fetch(
      `${config.url}/api/relay/rooms/${encodeURIComponent(params.roomId)}/join-requests`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: params.sessionId,
          nick: params.nick,
          tokenHash,
          passwordVerifier: params.passwordVerifier ?? undefined,
          note: params.note ?? '',
          requesterPubkey: params.requesterPubkey ?? undefined,
        }),
      }
    );
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      throw new JoinRequestError(
        parseJoinErrorCode(data.code),
        typeof data.error === 'string' ? data.error : `Server error (${res.status})`,
        {
          remainingAttempts: typeof data.remainingAttempts === 'number' ? data.remainingAttempts : undefined,
          lockedUntil: typeof data.lockedUntil === 'string' ? data.lockedUntil : undefined,
        }
      );
    }
    return {
      request: data.request as JoinRequestRecord,
      room: data.room as PublicRoomRecord,
      autoApproved: data.autoApproved === true,
      publicKeyEnvelope:
        typeof data.publicKeyEnvelope === 'string' ? data.publicKeyEnvelope : undefined,
    };
  }

  const supabase = getSupabase(config);
  const { data, error } = await supabase.rpc('sessiz_submit_join_request', {
    p_room_id: params.roomId,
    p_session_id: params.sessionId,
    p_nick: params.nick,
    p_token_hash: tokenHash,
    p_password_verifier: params.passwordVerifier ?? '',
    p_client_id: getOrCreateClientId(),
    p_note: params.note ?? '',
    p_requester_pubkey: params.requesterPubkey ?? null,
  });

  if (error) {
    throw new Error(`Failed to send join request: ${error.message}`);
  }
  const payload = (data && typeof data === 'object' ? data : null) as Record<string, unknown> | null;
  if (!payload) {
    throw new Error('Unexpected response received from server.');
  }
  if (payload.ok === false) {
    throw new JoinRequestError(
      parseJoinErrorCode(payload.error_code),
      typeof payload.message === 'string' ? payload.message : 'Join request was rejected.',
      {
        remainingAttempts: typeof payload.remaining_attempts === 'number' ? payload.remaining_attempts : undefined,
        lockedUntil: typeof payload.locked_until === 'string' ? payload.locked_until : undefined,
      }
    );
  }
  if (payload.ok === true && payload.request && payload.room) {
    return {
      request: mapJoinRequestRow(payload.request as Record<string, unknown>),
      room: mapRoomRow(payload.room as Record<string, unknown>),
      autoApproved: payload.auto_approved === true,
      publicKeyEnvelope:
        typeof payload.public_key_envelope === 'string' ? payload.public_key_envelope : undefined,
    };
  }
  throw new Error('Unexpected response received from server. Please re-run Supabase schema.sql.');
}

export async function verifyRotatedPassword(
  config: ServerConfig,
  roomId: string,
  token: string,
  passwordVerifier: string
): Promise<PublicRoomRecord> {
  if (config.mode === 'relay') {
    const res = await relayFetch<{ room: PublicRoomRecord }>(
      config.url,
      `/api/relay/rooms/${encodeURIComponent(roomId)}/verify-password`,
      {
        method: 'POST',
        body: JSON.stringify({ passwordVerifier }),
      },
      token
    );
    return res.room;
  }

  const supabase = getSupabase(config);
  const { data, error } = await supabase.rpc('sessiz_verify_room_password', {
    p_room_id: roomId,
    p_token: token,
    p_password_verifier: passwordVerifier,
  });
  if (error) throw new Error(error.message);
  if (!data || typeof data !== 'object') throw new Error('Incorrect password.');
  return mapRoomRow(data as Record<string, unknown>);
}

export type JoinRequestCheckResult =
  | { state: 'ok'; request: JoinRequestRecord }
  | { state: 'not_found' }
  | { state: 'error'; message: string };

export async function fetchJoinRequestStatus(
  config: ServerConfig,
  roomId: string,
  requestId: string,
  memberToken: string
): Promise<JoinRequestCheckResult> {
  if (config.mode === 'relay') {
    try {
      const res = await relayFetch<{ request: JoinRequestRecord }>(
        config.url,
        `/api/relay/rooms/${encodeURIComponent(roomId)}/join-requests/${encodeURIComponent(requestId)}`,
        {},
        memberToken
      );
      return { state: 'ok', request: res.request };
    } catch (err) {
      if (err instanceof RelayHttpError && (err.status === 404 || err.status === 403 || err.status === 401)) {
        return { state: 'not_found' };
      }
      return { state: 'error', message: err instanceof Error ? err.message : 'Network error' };
    }
  }

  try {
    const supabase = getSupabase(config);
    const { data, error } = await supabase.rpc('sessiz_check_join_request', {
      p_room_id: roomId,
      p_request_id: requestId,
      p_member_token: memberToken,
    });
    if (error) {
      return { state: 'error', message: error.message };
    }
    if (!data || typeof data !== 'object') {
      return { state: 'not_found' };
    }
    return {
      state: 'ok',
      request: mapJoinRequestRow(data as Record<string, unknown>),
    };
  } catch (err) {
    return { state: 'error', message: err instanceof Error ? err.message : 'Network error' };
  }
}

export async function fetchPendingRequests(
  config: ServerConfig,
  roomId: string,
  adminOrMemberToken: string
): Promise<JoinRequestRecord[]> {
  if (config.mode === 'relay') {
    const res = await relayFetch<{ requests: JoinRequestRecord[] }>(
      config.url,
      `/api/relay/rooms/${encodeURIComponent(roomId)}/pending`,
      {},
      adminOrMemberToken
    );
    return res.requests;
  }

  const supabase = getSupabase(config);
  const { data, error } = await supabase.rpc('sessiz_list_pending_requests', {
    p_room_id: roomId,
    p_admin_token: adminOrMemberToken,
  });

  if (error) throw new Error(error.message);
  const list = Array.isArray(data) ? data : [];
  return list.map((row) => mapJoinRequestRow(row as Record<string, unknown>));
}

export async function decideJoinRequest(
  config: ServerConfig,
  roomId: string,
  requestId: string,
  decision: 'approved' | 'rejected',
  adminOrMemberToken: string,
  wrappedKey?: {
    encryptedRoomKey: string;
    keyWrapIv: string;
    approverPubkey: string;
  }
): Promise<void> {
  if (config.mode === 'relay') {
    await relayFetch(
      config.url,
      `/api/relay/rooms/${encodeURIComponent(roomId)}/join-requests/${encodeURIComponent(requestId)}/decision`,
      {
        method: 'POST',
        body: JSON.stringify({
          decision,
          encryptedRoomKey: wrappedKey?.encryptedRoomKey,
          keyWrapIv: wrappedKey?.keyWrapIv,
          approverPubkey: wrappedKey?.approverPubkey,
        }),
      },
      adminOrMemberToken
    );
    return;
  }

  const supabase = getSupabase(config);
  const { error } = await supabase.rpc('sessiz_decide_join_request', {
    p_room_id: roomId,
    p_request_id: requestId,
    p_decision: decision,
    p_admin_token: adminOrMemberToken,
    p_encrypted_room_key: wrappedKey?.encryptedRoomKey ?? null,
    p_key_wrap_iv: wrappedKey?.keyWrapIv ?? null,
    p_approver_pubkey: wrappedKey?.approverPubkey ?? null,
  });
  if (error) throw new Error(`Failed to apply decision: ${error.message}`);
}

export async function fetchMembers(
  config: ServerConfig,
  roomId: string,
  token: string
): Promise<RoomMember[]> {
  if (config.mode === 'relay') {
    const res = await relayFetch<{ members: RoomMember[] }>(
      config.url,
      `/api/relay/rooms/${encodeURIComponent(roomId)}/members`,
      {},
      token
    );
    return res.members;
  }

  const supabase = getSupabase(config);
  const { data, error } = await supabase.rpc('sessiz_list_members', {
    p_room_id: roomId,
    p_token: token,
  });
  if (error) throw new Error(error.message);
  const list = Array.isArray(data) ? data : [];
  return list.map((row) => mapMemberRow(row as Record<string, unknown>));
}

export async function setMemberRole(
  config: ServerConfig,
  roomId: string,
  sessionId: string,
  role: 'admin' | 'member',
  adminOrMemberToken: string
): Promise<RoomMember | null> {
  if (config.mode === 'relay') {
    const res = await relayFetch<{ member: RoomMember }>(
      config.url,
      `/api/relay/rooms/${encodeURIComponent(roomId)}/members/${encodeURIComponent(sessionId)}/role`,
      { method: 'PATCH', body: JSON.stringify({ role }) },
      adminOrMemberToken
    );
    return res.member;
  }

  const supabase = getSupabase(config);
  const { data, error } = await supabase.rpc('sessiz_set_member_role', {
    p_room_id: roomId,
    p_session_id: sessionId,
    p_role: role,
    p_admin_token: adminOrMemberToken,
  });
  if (error) throw new Error(error.message);
  return data && typeof data === 'object' ? mapMemberRow(data as Record<string, unknown>) : null;
}

export async function setMemberMute(
  config: ServerConfig,
  roomId: string,
  sessionId: string,
  minutes: number,
  adminOrMemberToken: string
): Promise<RoomMember | null> {
  if (config.mode === 'relay') {
    const res = await relayFetch<{ member: RoomMember }>(
      config.url,
      `/api/relay/rooms/${encodeURIComponent(roomId)}/members/${encodeURIComponent(sessionId)}/mute`,
      { method: 'PATCH', body: JSON.stringify({ minutes }) },
      adminOrMemberToken
    );
    return res.member;
  }

  const supabase = getSupabase(config);
  const { data, error } = await supabase.rpc('sessiz_mute_member', {
    p_room_id: roomId,
    p_session_id: sessionId,
    p_minutes: minutes,
    p_admin_token: adminOrMemberToken,
  });
  if (error) throw new Error(error.message);
  return data && typeof data === 'object' ? mapMemberRow(data as Record<string, unknown>) : null;
}

export async function removeMember(
  config: ServerConfig,
  roomId: string,
  sessionId: string,
  adminOrMemberToken: string
): Promise<void> {
  if (config.mode === 'relay') {
    await relayFetch(
      config.url,
      `/api/relay/rooms/${encodeURIComponent(roomId)}/members/${encodeURIComponent(sessionId)}`,
      { method: 'DELETE' },
      adminOrMemberToken
    );
    return;
  }

  const supabase = getSupabase(config);
  const { error } = await supabase.rpc('sessiz_remove_member', {
    p_room_id: roomId,
    p_session_id: sessionId,
    p_admin_token: adminOrMemberToken,
  });
  if (error) throw new Error(error.message);
}

export async function leaveRoom(
  config: ServerConfig,
  roomId: string,
  memberToken: string
): Promise<void> {
  if (config.mode === 'relay') {
    await relayFetch(
      config.url,
      `/api/relay/rooms/${encodeURIComponent(roomId)}/leave`,
      { method: 'POST' },
      memberToken
    );
    return;
  }

  const supabase = getSupabase(config);
  const { error } = await supabase.rpc('sessiz_leave_room', {
    p_room_id: roomId,
    p_member_token: memberToken,
  });
  if (error && !error.message.includes('sessiz_leave_room')) {
    throw new Error(error.message);
  }
}

export async function cancelJoinRequest(
  config: ServerConfig,
  roomId: string,
  requestId: string,
  memberToken: string
): Promise<void> {
  if (config.mode === 'relay') {
    await relayFetch(
      config.url,
      `/api/relay/rooms/${encodeURIComponent(roomId)}/join-requests/${encodeURIComponent(requestId)}`,
      { method: 'DELETE' },
      memberToken
    );
    return;
  }

  const supabase = getSupabase(config);
  const { error } = await supabase.rpc('sessiz_cancel_join_request', {
    p_room_id: roomId,
    p_request_id: requestId,
    p_member_token: memberToken,
  });
  if (error && !error.message.includes('sessiz_cancel_join_request')) {
    throw new Error(error.message);
  }
}

export async function updateRoomSettings(
  config: ServerConfig,
  roomId: string,
  adminOrMemberToken: string,
  patch: Partial<{
    maxFileMb: number;
    allowFiles: boolean;
    allowJoins: boolean;
    isPublic: boolean;
    requireApproval: boolean;
    publicKeyEnvelope?: string;
    slowModeSeconds: number;
    maxMsgsPerWindow: number;
    titleCiphertext: string;
    titleIv: string;
  }>
): Promise<PublicRoomRecord> {
  if (config.mode === 'relay') {
    const res = await relayFetch<{ room: PublicRoomRecord }>(
      config.url,
      `/api/relay/rooms/${encodeURIComponent(roomId)}/settings`,
      { method: 'PATCH', body: JSON.stringify(patch) },
      adminOrMemberToken
    );
    return res.room;
  }

  const supabase = getSupabase(config);
  const { data, error } = await supabase.rpc('sessiz_update_room_settings', {
    p_room_id: roomId,
    p_admin_token: adminOrMemberToken,
    p_max_file_mb: patch.maxFileMb ?? null,
    p_allow_files: typeof patch.allowFiles === 'boolean' ? patch.allowFiles : null,
    p_allow_joins: typeof patch.allowJoins === 'boolean' ? patch.allowJoins : null,
    p_slow_mode_seconds: patch.slowModeSeconds ?? null,
    p_max_msgs_per_window: patch.maxMsgsPerWindow ?? null,
    p_title_ciphertext: patch.titleCiphertext ?? null,
    p_title_iv: patch.titleIv ?? null,
    p_is_public: typeof patch.isPublic === 'boolean' ? patch.isPublic : null,
    p_require_approval: typeof patch.requireApproval === 'boolean' ? patch.requireApproval : null,
    p_public_key_envelope: patch.publicKeyEnvelope ?? null,
  });
  if (error) throw new Error(error.message);
  return mapRoomRow(data as Record<string, unknown>);
}

export async function rotateRoomPassword(
  config: ServerConfig,
  roomId: string,
  adminOrMemberToken: string,
  params: {
    salt: string;
    passwordVerifier: string;
    titleCiphertext: string;
    titleIv: string;
    clearMessages: boolean;
    publicKeyEnvelope?: string;
  }
): Promise<PublicRoomRecord> {
  if (config.mode === 'relay') {
    const res = await relayFetch<{ room: PublicRoomRecord }>(
      config.url,
      `/api/relay/rooms/${encodeURIComponent(roomId)}/rotate-password`,
      { method: 'POST', body: JSON.stringify(params) },
      adminOrMemberToken
    );
    return res.room;
  }

  const supabase = getSupabase(config);
  const { data, error } = await supabase.rpc('sessiz_rotate_password', {
    p_room_id: roomId,
    p_admin_token: adminOrMemberToken,
    p_salt: params.salt,
    p_password_verifier: params.passwordVerifier,
    p_title_ciphertext: params.titleCiphertext,
    p_title_iv: params.titleIv,
    p_clear_messages: params.clearMessages,
    p_public_key_envelope: params.publicKeyEnvelope ?? null,
  });
  if (error) throw new Error(error.message);
  return mapRoomRow(data as Record<string, unknown>);
}

export async function clearRoomMessages(
  config: ServerConfig,
  roomId: string,
  adminOrMemberToken: string
): Promise<{ deletedMessages: number; deletedFiles: number }> {
  if (config.mode === 'relay') {
    return relayFetch(
      config.url,
      `/api/relay/rooms/${encodeURIComponent(roomId)}/clear-messages`,
      { method: 'POST' },
      adminOrMemberToken
    );
  }

  const supabase = getSupabase(config);
  const { data, error } = await supabase.rpc('sessiz_clear_messages', {
    p_room_id: roomId,
    p_admin_token: adminOrMemberToken,
  });
  if (error) throw new Error(error.message);
  const result = (data ?? {}) as Record<string, unknown>;
  return {
    deletedMessages: Number(result.deleted_messages ?? 0),
    deletedFiles: Number(result.deleted_files ?? 0),
  };
}

export async function resetRoomLockouts(
  config: ServerConfig,
  roomId: string,
  adminOrMemberToken: string
): Promise<{ cleared: number }> {
  if (config.mode === 'relay') {
    return relayFetch(
      config.url,
      `/api/relay/rooms/${encodeURIComponent(roomId)}/reset-lockouts`,
      { method: 'POST' },
      adminOrMemberToken
    );
  }

  const supabase = getSupabase(config);
  const { data, error } = await supabase.rpc('sessiz_reset_lockouts', {
    p_room_id: roomId,
    p_admin_token: adminOrMemberToken,
  });
  if (error) throw new Error(error.message);
  const result = (data ?? {}) as Record<string, unknown>;
  return { cleared: Number(result.cleared ?? 0) };
}

export const DEFAULT_MESSAGE_PAGE_SIZE = 50;
export const MAX_MESSAGE_PAGE_SIZE = 100;

export interface FetchMessagesOptions {
  limit?: number;
  /** Raw `created_at` timestamp string from the oldest loaded message (never converted to Date). */
  before?: string | null;
}

export async function fetchMessages(
  config: ServerConfig,
  roomId: string,
  token: string,
  options?: FetchMessagesOptions
): Promise<EncryptedMessageRecord[]> {
  const limit =
    typeof options?.limit === 'number' && Number.isFinite(options.limit)
      ? Math.min(MAX_MESSAGE_PAGE_SIZE, Math.max(1, Math.trunc(options.limit)))
      : DEFAULT_MESSAGE_PAGE_SIZE;
  const before =
    typeof options?.before === 'string' && options.before.length > 0 ? options.before : null;

  if (config.mode === 'relay') {
    const qs = new URLSearchParams({ limit: String(limit) });
    if (before) qs.set('before', before);
    const res = await relayFetch<{ messages: EncryptedMessageRecord[] }>(
      config.url,
      `/api/relay/rooms/${encodeURIComponent(roomId)}/messages?${qs.toString()}`,
      {},
      token
    );
    return res.messages;
  }

  const supabase = getSupabase(config);
  const rpcParams: {
    p_room_id: string;
    p_token: string;
    p_limit: number;
    p_before?: string;
  } = {
    p_room_id: roomId,
    p_token: token,
    p_limit: limit,
  };
  if (before) {
    rpcParams.p_before = before;
  }
  const { data, error } = await supabase.rpc('sessiz_list_messages', rpcParams);
  if (error) throw new Error(error.message);
  const list = Array.isArray(data) ? data : [];
  return list.map((row) => mapMessageRow(row as Record<string, unknown>));
}

export async function sendEncryptedMessage(
  config: ServerConfig,
  roomId: string,
  memberToken: string,
  params: {
    senderSessionId: string;
    messageType: 'text' | 'file';
    ciphertext: string;
    iv: string;
    fileId?: string | null;
  }
): Promise<EncryptedMessageRecord> {
  if (config.mode === 'relay') {
    try {
      const res = await relayFetch<{ message: EncryptedMessageRecord }>(
        config.url,
        `/api/relay/rooms/${encodeURIComponent(roomId)}/messages`,
        {
          method: 'POST',
          body: JSON.stringify({
            messageType: params.messageType,
            ciphertext: params.ciphertext,
            iv: params.iv,
            fileId: params.fileId ?? null,
          }),
        },
        memberToken
      );
      return res.message;
    } catch (err) {
      if (err instanceof RelayHttpError) {
        throw new SendMessageError(err.message, err.code, err.retryAfterSeconds);
      }
      throw err;
    }
  }

  const supabase = getSupabase(config);
  const { data, error } = await supabase.rpc('sessiz_send_message', {
    p_room_id: roomId,
    p_member_token: memberToken,
    p_message_type: params.messageType,
    p_ciphertext: params.ciphertext,
    p_iv: params.iv,
    p_file_id: params.fileId ?? null,
  });
  if (error) {
    const match = error.message.match(/WAIT_(\d+)S/);
    if (match) {
      throw new SendMessageError(
        error.message.replace(/WAIT_\d+S:\s*/, ''),
        'flood_protection',
        Number(match[1])
      );
    }
    throw new SendMessageError(`Failed to send message: ${error.message}`);
  }
  return mapMessageRow(data as Record<string, unknown>);
}

export async function deleteEncryptedMessage(
  config: ServerConfig,
  roomId: string,
  messageId: string,
  token: string
): Promise<void> {
  if (config.mode === 'relay') {
    await relayFetch(
      config.url,
      `/api/relay/rooms/${encodeURIComponent(roomId)}/messages/${encodeURIComponent(messageId)}`,
      { method: 'DELETE' },
      token
    );
    return;
  }

  const supabase = getSupabase(config);
  const { error } = await supabase.rpc('sessiz_delete_message', {
    p_room_id: roomId,
    p_message_id: messageId,
    p_token: token,
  });
  if (error) throw new Error(error.message);
}

export async function uploadEncryptedFileBytes(
  config: ServerConfig,
  roomId: string,
  memberToken: string,
  params: {
    encryptedBytes: Uint8Array<ArrayBuffer>;
    iv: string;
    metaCiphertext: string;
    metaIv: string;
    sizeBytes: number;
  }
): Promise<{ fileId: string; expiresAt: string }> {
  if (config.mode === 'relay') {
    return relayFetch<{ fileId: string; expiresAt: string }>(
      config.url,
      `/api/relay/rooms/${encodeURIComponent(roomId)}/files`,
      {
        method: 'POST',
        body: JSON.stringify({
          encryptedData: bytesToBase64(params.encryptedBytes),
          iv: params.iv,
          metaCiphertext: params.metaCiphertext,
          metaIv: params.metaIv,
          sizeBytes: params.sizeBytes,
        }),
      },
      memberToken,
      120_000
    );
  }

  const supabase = getSupabase(config);
  const storagePath = `${roomId}/${randomToken(32)}.bin`;

  const { error: uploadErr } = await supabase.storage
    .from('sessiz-files')
    .upload(storagePath, params.encryptedBytes, {
      contentType: 'application/octet-stream',
      upsert: false,
    });
  if (uploadErr) throw new Error(`Failed to upload file: ${uploadErr.message}`);

  const { data, error } = await supabase.rpc('sessiz_register_file', {
    p_room_id: roomId,
    p_member_token: memberToken,
    p_storage_path: storagePath,
    p_iv: params.iv,
    p_meta_ciphertext: params.metaCiphertext,
    p_meta_iv: params.metaIv,
    p_size_bytes: params.sizeBytes,
  });
  if (error || !data || typeof data !== 'object') {
    throw new Error(error?.message ?? 'File registration error.');
  }
  const row = data as Record<string, unknown>;
  return { fileId: String(row.id), expiresAt: String(row.expires_at) };
}

export async function uploadEncryptedFile(
  config: ServerConfig,
  roomId: string,
  memberToken: string,
  params: {
    encryptedBase64: string;
    iv: string;
    metaCiphertext: string;
    metaIv: string;
    sizeBytes: number;
  }
): Promise<{ fileId: string; expiresAt: string }> {
  return uploadEncryptedFileBytes(config, roomId, memberToken, {
    encryptedBytes: base64ToBytes(params.encryptedBase64),
    iv: params.iv,
    metaCiphertext: params.metaCiphertext,
    metaIv: params.metaIv,
    sizeBytes: params.sizeBytes,
  });
}

export async function downloadEncryptedFileBytes(
  config: ServerConfig,
  roomId: string,
  fileId: string,
  token: string
): Promise<{ encryptedBytes: ArrayBuffer; iv: string; metaCiphertext: string; metaIv: string }> {
  if (config.mode === 'relay') {
    const res = await relayFetch<{
      file: { encryptedData: string; iv: string; metaCiphertext: string; metaIv: string };
    }>(config.url, `/api/relay/rooms/${encodeURIComponent(roomId)}/files/${encodeURIComponent(fileId)}`, {}, token, 120_000);
    const decoded = base64ToBytes(res.file.encryptedData);
    return {
      encryptedBytes: decoded.buffer,
      iv: res.file.iv,
      metaCiphertext: res.file.metaCiphertext,
      metaIv: res.file.metaIv,
    };
  }

  const supabase = getSupabase(config);
  const { data: meta, error } = await supabase.rpc('sessiz_get_file_meta', {
    p_room_id: roomId,
    p_file_id: fileId,
    p_token: token,
  });

  if (error || !meta || typeof meta !== 'object') {
    throw new Error('File not found or deleted after expiring (24 hours).');
  }

  const m = meta as Record<string, unknown>;
  const { data: blob, error: dlErr } = await supabase.storage
    .from('sessiz-files')
    .download(String(m.storage_path));
  if (dlErr || !blob) throw new Error('Failed to download encrypted file.');

  const encryptedBytes = await blob.arrayBuffer();
  return {
    encryptedBytes,
    iv: String(m.iv),
    metaCiphertext: String(m.meta_ciphertext),
    metaIv: String(m.meta_iv),
  };
}

export async function downloadEncryptedFile(
  config: ServerConfig,
  roomId: string,
  fileId: string,
  token: string
): Promise<{ encryptedData: string; iv: string; metaCiphertext: string; metaIv: string }> {
  const res = await downloadEncryptedFileBytes(config, roomId, fileId, token);
  return {
    encryptedData: bytesToBase64(new Uint8Array(res.encryptedBytes)),
    iv: res.iv,
    metaCiphertext: res.metaCiphertext,
    metaIv: res.metaIv,
  };
}

export async function triggerPurge(
  config: ServerConfig,
  roomId: string,
  token: string
): Promise<{ deletedMessages: number; deletedFiles: number }> {
  if (config.mode === 'relay') {
    return relayFetch(config.url, `/api/relay/rooms/${encodeURIComponent(roomId)}/purge`, { method: 'POST' }, token);
  }
  // Supabase purges expired rows automatically via server-side cron; clients cannot invoke it.
  return { deletedMessages: 0, deletedFiles: 0 };
}

export async function destroyRoom(
  config: ServerConfig,
  roomId: string,
  adminToken: string
): Promise<void> {
  if (config.mode === 'relay') {
    await relayFetch(config.url, `/api/relay/rooms/${encodeURIComponent(roomId)}`, { method: 'DELETE' }, adminToken);
    return;
  }
  const supabase = getSupabase(config);
  const { error } = await supabase.rpc('sessiz_destroy_room', {
    p_room_id: roomId,
    p_admin_token: adminToken,
  });
  if (error) throw new Error(error.message);
}

export function subscribeToRoom(
  config: ServerConfig,
  roomId: string,
  auth: { token: string; requestId?: string },
  handlers: RoomEventHandlers
): () => void {
  if (config.mode === 'relay') {
    const qs = new URLSearchParams({ token: auth.token });
    if (auth.requestId) qs.set('requestId', auth.requestId);
    const source = new EventSource(`${config.url}/api/relay/rooms/${encodeURIComponent(roomId)}/events?${qs.toString()}`);

    source.addEventListener('message:created', (e) => {
      try {
        handlers.onMessageCreated?.(JSON.parse((e as MessageEvent).data));
      } catch {
        // ignore malformed frame
      }
    });
    source.addEventListener('message:deleted', (e) => {
      try {
        const data = JSON.parse((e as MessageEvent).data);
        if (typeof data.id === 'string') handlers.onMessageDeleted?.(data.id);
      } catch {
        // ignore
      }
    });
    source.addEventListener('messages:purged', (e) => {
      try {
        const data = JSON.parse((e as MessageEvent).data);
        if (Array.isArray(data.ids)) handlers.onMessagesPurged?.(data.ids);
      } catch {
        // ignore
      }
    });
    source.addEventListener('messages:cleared', () => {
      handlers.onMessagesCleared?.();
    });
    source.addEventListener('join_request:created', (e) => {
      try {
        handlers.onJoinRequestCreated?.(JSON.parse((e as MessageEvent).data));
      } catch {
        // ignore
      }
    });
    source.addEventListener('join_request:updated', (e) => {
      try {
        handlers.onJoinRequestUpdated?.(JSON.parse((e as MessageEvent).data));
      } catch {
        // ignore
      }
    });
    source.addEventListener('member:joined', (e) => {
      try {
        handlers.onMemberJoined?.(JSON.parse((e as MessageEvent).data));
      } catch {
        // ignore
      }
    });
    source.addEventListener('member:updated', (e) => {
      try {
        handlers.onMemberUpdated?.(JSON.parse((e as MessageEvent).data));
      } catch {
        // ignore
      }
    });
    source.addEventListener('member:removed', (e) => {
      try {
        const data = JSON.parse((e as MessageEvent).data);
        if (typeof data.sessionId === 'string') handlers.onMemberRemoved?.(data.sessionId);
      } catch {
        // ignore
      }
    });
    source.addEventListener('room:settings_updated', (e) => {
      try {
        handlers.onRoomSettingsUpdated?.(JSON.parse((e as MessageEvent).data));
      } catch {
        // ignore
      }
    });
    source.addEventListener('room:destroyed', () => {
      handlers.onRoomDestroyed?.();
    });

    return () => {
      source.close();
    };
  }

  return () => {};
}
