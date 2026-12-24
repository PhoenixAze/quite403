import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type {
  EncryptedMessageRecord,
  JoinRequestRecord,
  PublicRoomRecord,
  RoomLookupRecord,
  RoomMember,
  ServerConfig,
} from '../types';
import { randomToken, sha256Hex } from './crypto';

export interface RoomEventHandlers {
  onMessageCreated?: (msg: EncryptedMessageRecord) => void;
  onMessageDeleted?: (id: string) => void;
  onMessagesPurged?: (ids: string[]) => void;
  onJoinRequestCreated?: (req: JoinRequestRecord) => void;
  onJoinRequestUpdated?: (payload: { id: string; sessionId: string; status: 'pending' | 'approved' | 'rejected' }) => void;
  onMemberJoined?: (member: RoomMember) => void;
  onMemberRemoved?: (sessionId: string) => void;
  onRoomDestroyed?: () => void;
}

const supabaseCache = new Map<string, SupabaseClient>();

function getSupabase(config: ServerConfig): SupabaseClient {
  if (!config.anonKey || config.anonKey.trim().length < 16) {
    throw new Error('Supabase serveri üçün ictimai Anon açar (anon key) daxil edilməlidir.');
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

class RelayHttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'RelayHttpError';
    this.status = status;
  }
}

export type JoinRequestErrorCode =
  | 'wrong_password'
  | 'locked_out'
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

const CLIENT_ID_STORAGE_KEY = 'quite.client_id.v1';
let memoryClientId: string | null = null;

function getOrCreateClientId(): string {
  try {
    const existing = window.localStorage.getItem(CLIENT_ID_STORAGE_KEY);
    if (existing && existing.length >= 16) return existing;
    const created = randomToken(24);
    window.localStorage.setItem(CLIENT_ID_STORAGE_KEY, created);
    return created;
  } catch {
    if (!memoryClientId) memoryClientId = randomToken(24);
    return memoryClientId;
  }
}

function parseJoinErrorCode(raw: unknown): JoinRequestErrorCode {
  if (
    raw === 'wrong_password' ||
    raw === 'locked_out' ||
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
  bearerToken?: string
): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options.headers as Record<string, string>) ?? {}),
  };
  if (bearerToken) {
    headers.Authorization = `Bearer ${bearerToken}`;
  }
  const res = await fetch(`${baseUrl}${path}`, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new RelayHttpError(
      res.status,
      typeof data.error === 'string' ? data.error : `Server xətası (${res.status})`
    );
  }
  return data as T;
}

function mapRoomRow(data: Record<string, unknown>): PublicRoomRecord {
  const mapped: PublicRoomRecord = {
    id: String(data.id),
    titleCiphertext: String(data.title_ciphertext),
    titleIv: String(data.title_iv),
    salt: String(data.salt),
    createdAt: String(data.created_at),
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
    createdAt: String(data.created_at),
  };
}

function mapJoinRequestRow(row: Record<string, unknown>): JoinRequestRecord {
  return {
    id: String(row.id),
    roomId: String(row.room_id),
    sessionId: String(row.session_id),
    nick: String(row.nick),
    status: (row.status === 'approved' || row.status === 'rejected' ? row.status : 'pending'),
    createdAt: String(row.created_at),
    expiresAt: String(row.expires_at),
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
    const res = await fetch(`${config.url}/api/relay/rooms/${encodeURIComponent(roomId)}`);
    if (res.status === 404) return null;
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(typeof data.error === 'string' ? data.error : 'Qrup yoxlanarkən xəta baş verdi.');
    }
    if (!data.exists || !data.room) return null;
    return {
      id: String(data.room.id),
      salt: String(data.room.salt),
      createdAt: String(data.room.createdAt),
    };
  }

  const supabase = getSupabase(config);
  const { data, error } = await supabase.rpc('sessiz_lookup_room', {
    p_room_id: roomId,
  });

  if (error) {
    throw new Error(`Supabase xətası: ${error.message}`);
  }
  if (!data || typeof data !== 'object') return null;
  return mapRoomLookupRow(data as Record<string, unknown>);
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
  }
): Promise<PublicRoomRecord> {
  const adminTokenHash = await sha256Hex(params.adminToken);
  const memberTokenHash = await sha256Hex(params.memberToken);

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
  });

  if (error) {
    if (error.code === '23505') {
      throw new Error('Bu 10 rəqəmli ID artıq mövcuddur. Başqa ID seçin.');
    }
    throw new Error(`Qrup yaradılmadı: ${error.message}`);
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
    passwordVerifier: string;
  }
): Promise<{ request: JoinRequestRecord; room: PublicRoomRecord }> {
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
          passwordVerifier: params.passwordVerifier,
        }),
      }
    );
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      throw new JoinRequestError(
        parseJoinErrorCode(data.code),
        typeof data.error === 'string' ? data.error : `Server xətası (${res.status})`,
        {
          remainingAttempts: typeof data.remainingAttempts === 'number' ? data.remainingAttempts : undefined,
          lockedUntil: typeof data.lockedUntil === 'string' ? data.lockedUntil : undefined,
        }
      );
    }
    return {
      request: data.request as JoinRequestRecord,
      room: data.room as PublicRoomRecord,
    };
  }

  const supabase = getSupabase(config);
  const { data, error } = await supabase.rpc('sessiz_submit_join_request', {
    p_room_id: params.roomId,
    p_session_id: params.sessionId,
    p_nick: params.nick,
    p_token_hash: tokenHash,
    p_password_verifier: params.passwordVerifier,
    p_client_id: getOrCreateClientId(),
  });

  if (error) {
    throw new Error(`Qoşulma sorğusu göndərilmədi: ${error.message}`);
  }
  const payload = (data && typeof data === 'object' ? data : null) as Record<string, unknown> | null;
  if (!payload) {
    throw new Error('Serverdən gözlənilməz cavab alındı.');
  }
  if (payload.ok === false) {
    throw new JoinRequestError(
      parseJoinErrorCode(payload.error_code),
      typeof payload.message === 'string' ? payload.message : 'Qoşulma sorğusu rədd edildi.',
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
    };
  }
  throw new Error('Serverdən gözlənilməz cavab alındı. Supabase schema.sql faylını yenidən icra edin.');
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
      return { state: 'error', message: err instanceof Error ? err.message : 'Şəbəkə xətası' };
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
    return { state: 'error', message: err instanceof Error ? err.message : 'Şəbəkə xətası' };
  }
}

export async function fetchPendingRequests(
  config: ServerConfig,
  roomId: string,
  adminToken: string
): Promise<JoinRequestRecord[]> {
  if (config.mode === 'relay') {
    const res = await relayFetch<{ requests: JoinRequestRecord[] }>(
      config.url,
      `/api/relay/rooms/${encodeURIComponent(roomId)}/pending`,
      {},
      adminToken
    );
    return res.requests;
  }

  const supabase = getSupabase(config);
  const { data, error } = await supabase.rpc('sessiz_list_pending_requests', {
    p_room_id: roomId,
    p_admin_token: adminToken,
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
  adminToken: string
): Promise<void> {
  if (config.mode === 'relay') {
    await relayFetch(
      config.url,
      `/api/relay/rooms/${encodeURIComponent(roomId)}/join-requests/${encodeURIComponent(requestId)}/decision`,
      { method: 'POST', body: JSON.stringify({ decision }) },
      adminToken
    );
    return;
  }

  const supabase = getSupabase(config);
  const { error } = await supabase.rpc('sessiz_decide_join_request', {
    p_room_id: roomId,
    p_request_id: requestId,
    p_decision: decision,
    p_admin_token: adminToken,
  });
  if (error) throw new Error(`Qərar icra olunmadı: ${error.message}`);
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
  return list.map((row) => {
    const r = row as Record<string, unknown>;
    return {
      sessionId: String(r.session_id),
      nick: String(r.nick),
      role: r.role === 'admin' ? 'admin' : 'member',
      joinedAt: String(r.joined_at),
    };
  });
}

export async function removeMember(
  config: ServerConfig,
  roomId: string,
  sessionId: string,
  adminToken: string
): Promise<void> {
  if (config.mode === 'relay') {
    await relayFetch(
      config.url,
      `/api/relay/rooms/${encodeURIComponent(roomId)}/members/${encodeURIComponent(sessionId)}`,
      { method: 'DELETE' },
      adminToken
    );
    return;
  }

  const supabase = getSupabase(config);
  const { error } = await supabase.rpc('sessiz_remove_member', {
    p_room_id: roomId,
    p_session_id: sessionId,
    p_admin_token: adminToken,
  });
  if (error) throw new Error(error.message);
}

export async function fetchMessages(
  config: ServerConfig,
  roomId: string,
  token: string
): Promise<EncryptedMessageRecord[]> {
  if (config.mode === 'relay') {
    const res = await relayFetch<{ messages: EncryptedMessageRecord[] }>(
      config.url,
      `/api/relay/rooms/${encodeURIComponent(roomId)}/messages`,
      {},
      token
    );
    return res.messages;
  }

  const supabase = getSupabase(config);
  const { data, error } = await supabase.rpc('sessiz_list_messages', {
    p_room_id: roomId,
    p_token: token,
  });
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
  if (error) throw new Error(`Mesaj göndərilmədi: ${error.message}`);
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
  if (config.mode === 'relay') {
    return relayFetch<{ fileId: string; expiresAt: string }>(
      config.url,
      `/api/relay/rooms/${encodeURIComponent(roomId)}/files`,
      {
        method: 'POST',
        body: JSON.stringify({
          encryptedData: params.encryptedBase64,
          iv: params.iv,
          metaCiphertext: params.metaCiphertext,
          metaIv: params.metaIv,
          sizeBytes: params.sizeBytes,
        }),
      },
      memberToken
    );
  }

  const supabase = getSupabase(config);
  // 256-bit unguessable object name matching the bucket path regex policy
  const storagePath = `${roomId}/${randomToken(32)}.bin`;
  const binary = atob(params.encryptedBase64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);

  const { error: uploadErr } = await supabase.storage
    .from('sessiz-files')
    .upload(storagePath, bytes, { contentType: 'application/octet-stream', upsert: false });
  if (uploadErr) throw new Error(`Fayl yüklənmədi: ${uploadErr.message}`);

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
    throw new Error(error?.message ?? 'Fayl qeydiyyatı xətası.');
  }
  const row = data as Record<string, unknown>;
  return { fileId: String(row.id), expiresAt: String(row.expires_at) };
}

export async function downloadEncryptedFile(
  config: ServerConfig,
  roomId: string,
  fileId: string,
  token: string
): Promise<{ encryptedData: string; iv: string; metaCiphertext: string; metaIv: string }> {
  if (config.mode === 'relay') {
    const res = await relayFetch<{
      file: { encryptedData: string; iv: string; metaCiphertext: string; metaIv: string };
    }>(config.url, `/api/relay/rooms/${encodeURIComponent(roomId)}/files/${encodeURIComponent(fileId)}`, {}, token);
    return res.file;
  }

  const supabase = getSupabase(config);
  const { data: meta, error } = await supabase.rpc('sessiz_get_file_meta', {
    p_room_id: roomId,
    p_file_id: fileId,
    p_token: token,
  });

  if (error || !meta || typeof meta !== 'object') {
    throw new Error('Fayl tapılmadı və ya 24 saatlıq vaxtı bitdiyi üçün silinib.');
  }

  const m = meta as Record<string, unknown>;
  const { data: blob, error: dlErr } = await supabase.storage
    .from('sessiz-files')
    .download(String(m.storage_path));
  if (dlErr || !blob) throw new Error('Şifrəli fayl yüklənə bilmədi.');

  const arrayBuffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(arrayBuffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return {
    encryptedData: btoa(binary),
    iv: String(m.iv),
    metaCiphertext: String(m.meta_ciphertext),
    metaIv: String(m.meta_iv),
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
  const supabase = getSupabase(config);
  const { data, error } = await supabase.rpc('sessiz_purge_expired');
  if (error) throw new Error(`Təmizləmə xətası: ${error.message}`);
  const result = (data ?? {}) as Record<string, unknown>;
  return {
    deletedMessages: Number(result.deleted_messages ?? 0),
    deletedFiles: Number(result.deleted_files ?? 0),
  };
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
    source.addEventListener('member:removed', (e) => {
      try {
        const data = JSON.parse((e as MessageEvent).data);
        if (typeof data.sessionId === 'string') handlers.onMemberRemoved?.(data.sessionId);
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

  // Supabase tables are locked down behind default-deny RLS; views reconcile via
  // token-authenticated RPC polling so no table rows are ever exposed over public channels.
  return () => {};
}
