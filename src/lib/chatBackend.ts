import { createClient, type RealtimeChannel, type SupabaseClient } from '@supabase/supabase-js';
import type {
  EncryptedMessageRecord,
  JoinRequestRecord,
  PublicRoomRecord,
  RoomMember,
  ServerConfig,
} from '../types';
import { sha256Hex } from './crypto';
import { TTL_MS } from './ttl';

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

export async function lookupRoom(
  config: ServerConfig,
  roomId: string
): Promise<PublicRoomRecord | null> {
  if (config.mode === 'relay') {
    const res = await fetch(`${config.url}/api/relay/rooms/${encodeURIComponent(roomId)}`);
    if (res.status === 404) return null;
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(typeof data.error === 'string' ? data.error : 'Qrup yoxlanarkən xəta baş verdi.');
    }
    if (!data.exists || !data.room) return null;
    return data.room as PublicRoomRecord;
  }

  const supabase = getSupabase(config);
  const { data, error } = await supabase
    .from('rooms')
    .select('id, title_ciphertext, title_iv, salt, password_verifier, created_at')
    .eq('id', roomId)
    .maybeSingle();

  if (error) {
    throw new Error(`Supabase xətası: ${error.message}`);
  }
  if (!data) return null;
  return {
    id: data.id,
    titleCiphertext: data.title_ciphertext,
    titleIv: data.title_iv,
    salt: data.salt,
    passwordVerifier: data.password_verifier,
    createdAt: data.created_at,
  };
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
  const { data, error } = await supabase
    .from('rooms')
    .insert({
      id: params.id,
      title_ciphertext: params.titleCiphertext,
      title_iv: params.titleIv,
      salt: params.salt,
      password_verifier: params.passwordVerifier,
      admin_token_hash: adminTokenHash,
      admin_session_id: params.adminSessionId,
    })
    .select('id, title_ciphertext, title_iv, salt, password_verifier, created_at')
    .single();

  if (error) {
    if (error.code === '23505') {
      throw new Error('Bu 10 rəqəmli ID artıq mövcuddur. Başqa ID seçin.');
    }
    throw new Error(`Qrup yaradılmadı: ${error.message}`);
  }

  const { error: memberError } = await supabase.from('members').insert({
    room_id: params.id,
    session_id: params.adminSessionId,
    nick: params.adminNick,
    role: 'admin',
    token_hash: memberTokenHash,
  });

  if (memberError) {
    // Best-effort rollback so failed admin registration does not leave an orphaned room ID
    try {
      await supabase.rpc('sessiz_destroy_room', {
        p_room_id: params.id,
        p_admin_token: params.adminToken,
      });
    } catch {
      // Ignore rollback failure and surface the original member insert error
    }
    throw new Error(`Admin qeydiyyatı xətası: ${memberError.message}`);
  }

  return {
    id: data.id,
    titleCiphertext: data.title_ciphertext,
    titleIv: data.title_iv,
    salt: data.salt,
    passwordVerifier: data.password_verifier,
    createdAt: data.created_at,
  };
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
): Promise<JoinRequestRecord> {
  const tokenHash = await sha256Hex(params.memberToken);

  if (config.mode === 'relay') {
    const res = await relayFetch<{ request: JoinRequestRecord }>(
      config.url,
      `/api/relay/rooms/${encodeURIComponent(params.roomId)}/join-requests`,
      {
        method: 'POST',
        body: JSON.stringify({
          sessionId: params.sessionId,
          nick: params.nick,
          tokenHash,
          passwordVerifier: params.passwordVerifier,
        }),
      }
    );
    return res.request;
  }

  const supabase = getSupabase(config);
  const expiresAt = new Date(Date.now() + TTL_MS).toISOString();
  const { data, error } = await supabase
    .from('join_requests')
    .insert({
      room_id: params.roomId,
      session_id: params.sessionId,
      nick: params.nick,
      token_hash: tokenHash,
      status: 'pending',
      expires_at: expiresAt,
    })
    .select('id, room_id, session_id, nick, status, created_at, expires_at')
    .single();

  if (error) {
    throw new Error(`Qoşulma sorğusu göndərilmədi: ${error.message}`);
  }
  return {
    id: data.id,
    roomId: data.room_id,
    sessionId: data.session_id,
    nick: data.nick,
    status: data.status,
    createdAt: data.created_at,
    expiresAt: data.expires_at,
  };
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
    const { data, error } = await supabase
      .from('join_requests')
      .select('id, room_id, session_id, nick, status, created_at, expires_at')
      .eq('room_id', roomId)
      .eq('id', requestId)
      .maybeSingle();
    if (error) {
      return { state: 'error', message: error.message };
    }
    if (!data) {
      return { state: 'not_found' };
    }
    return {
      state: 'ok',
      request: {
        id: data.id,
        roomId: data.room_id,
        sessionId: data.session_id,
        nick: data.nick,
        status: data.status,
        createdAt: data.created_at,
        expiresAt: data.expires_at,
      },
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
  const { data, error } = await supabase
    .from('join_requests')
    .select('id, room_id, session_id, nick, status, created_at, expires_at')
    .eq('room_id', roomId)
    .eq('status', 'pending')
    .gt('expires_at', new Date().toISOString())
    .order('created_at', { ascending: true });

  if (error) throw new Error(error.message);
  return (data ?? []).map((row) => ({
    id: row.id,
    roomId: row.room_id,
    sessionId: row.session_id,
    nick: row.nick,
    status: row.status,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  }));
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
  const { data, error } = await supabase
    .from('members')
    .select('session_id, nick, role, joined_at')
    .eq('room_id', roomId)
    .order('joined_at', { ascending: true });
  if (error) throw new Error(error.message);
  return (data ?? []).map((row) => ({
    sessionId: row.session_id,
    nick: row.nick,
    role: row.role,
    joinedAt: row.joined_at,
  }));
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
  const { data, error } = await supabase
    .from('messages')
    .select('id, room_id, sender_session_id, message_type, ciphertext, iv, file_id, created_at, expires_at')
    .eq('room_id', roomId)
    .gt('expires_at', new Date().toISOString())
    .order('created_at', { ascending: true });
  if (error) throw new Error(error.message);
  return (data ?? []).map((row) => ({
    id: row.id,
    roomId: row.room_id,
    senderSessionId: row.sender_session_id,
    messageType: row.message_type,
    ciphertext: row.ciphertext,
    iv: row.iv,
    fileId: row.file_id,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  }));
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
  const expiresAt = new Date(Date.now() + TTL_MS).toISOString();
  const { data, error } = await supabase
    .from('messages')
    .insert({
      room_id: roomId,
      sender_session_id: params.senderSessionId,
      message_type: params.messageType,
      ciphertext: params.ciphertext,
      iv: params.iv,
      file_id: params.fileId ?? null,
      expires_at: expiresAt,
    })
    .select('id, room_id, sender_session_id, message_type, ciphertext, iv, file_id, created_at, expires_at')
    .single();
  if (error) throw new Error(`Mesaj göndərilmədi: ${error.message}`);
  return {
    id: data.id,
    roomId: data.room_id,
    senderSessionId: data.sender_session_id,
    messageType: data.message_type,
    ciphertext: data.ciphertext,
    iv: data.iv,
    fileId: data.file_id,
    createdAt: data.created_at,
    expiresAt: data.expires_at,
  };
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
  let storagePath: string | null = null;
  try {
    const { data: msgMeta } = await supabase
      .from('messages')
      .select('file_id')
      .eq('room_id', roomId)
      .eq('id', messageId)
      .maybeSingle();
    if (msgMeta?.file_id) {
      const { data: fileMeta } = await supabase
        .from('encrypted_files')
        .select('storage_path')
        .eq('room_id', roomId)
        .eq('id', msgMeta.file_id)
        .maybeSingle();
      storagePath = fileMeta?.storage_path ?? null;
    }
  } catch {
    // Best-effort lookup for Storage API cleanup
  }

  const { error } = await supabase.rpc('sessiz_delete_message', {
    p_room_id: roomId,
    p_message_id: messageId,
    p_token: token,
  });
  if (error) throw new Error(error.message);

  if (storagePath) {
    try {
      await supabase.storage.from('sessiz-files').remove([storagePath]);
    } catch {
      // Ignore storage cleanup error after DB record is deleted
    }
  }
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
  const storagePath = `${roomId}/${crypto.randomUUID()}.bin`;
  const binary = atob(params.encryptedBase64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);

  const { error: uploadErr } = await supabase.storage
    .from('sessiz-files')
    .upload(storagePath, bytes, { contentType: 'application/octet-stream', upsert: false });
  if (uploadErr) throw new Error(`Fayl yüklənmədi: ${uploadErr.message}`);

  const expiresAt = new Date(Date.now() + TTL_MS).toISOString();
  const { data, error } = await supabase
    .from('encrypted_files')
    .insert({
      room_id: roomId,
      storage_path: storagePath,
      iv: params.iv,
      meta_ciphertext: params.metaCiphertext,
      meta_iv: params.metaIv,
      size_bytes: params.sizeBytes,
      expires_at: expiresAt,
    })
    .select('id, expires_at')
    .single();
  if (error) {
    // Avoid leaving orphaned encrypted blobs in Storage if metadata insert fails
    try {
      await supabase.storage.from('sessiz-files').remove([storagePath]);
    } catch {
      // Ignore cleanup error
    }
    throw new Error(error.message);
  }
  return { fileId: data.id, expiresAt: data.expires_at };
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
  const { data: meta, error } = await supabase
    .from('encrypted_files')
    .select('storage_path, iv, meta_ciphertext, meta_iv, expires_at')
    .eq('room_id', roomId)
    .eq('id', fileId)
    .gt('expires_at', new Date().toISOString())
    .maybeSingle();

  if (error || !meta) {
    throw new Error('Fayl tapılmadı və ya 24 saatlıq vaxtı bitdiyi üçün silinib.');
  }

  const { data: blob, error: dlErr } = await supabase.storage
    .from('sessiz-files')
    .download(meta.storage_path);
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
    iv: meta.iv,
    metaCiphertext: meta.meta_ciphertext,
    metaIv: meta.meta_iv,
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

  const storagePaths = Array.isArray(data?.deleted_storage_paths)
    ? (data.deleted_storage_paths as string[]).filter((p) => typeof p === 'string' && p.length > 0)
    : [];
  if (storagePaths.length > 0) {
    try {
      await supabase.storage.from('sessiz-files').remove(storagePaths);
    } catch {
      // Ignore storage cleanup error after DB rows are removed
    }
  }

  return {
    deletedMessages: Number(data?.deleted_messages ?? 0),
    deletedFiles: Number(data?.deleted_files ?? 0),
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
  let storagePaths: string[] = [];
  try {
    const { data: filesMeta } = await supabase
      .from('encrypted_files')
      .select('storage_path')
      .eq('room_id', roomId);
    storagePaths = (filesMeta ?? [])
      .map((f) => f.storage_path)
      .filter((p): p is string => typeof p === 'string' && p.length > 0);
  } catch {
    // Best-effort storage listing before destroying room
  }

  const { error } = await supabase.rpc('sessiz_destroy_room', {
    p_room_id: roomId,
    p_admin_token: adminToken,
  });
  if (error) throw new Error(error.message);

  if (storagePaths.length > 0) {
    try {
      await supabase.storage.from('sessiz-files').remove(storagePaths);
    } catch {
      // Ignore storage cleanup failure after DB room is deleted
    }
  }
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

  const supabase = getSupabase(config);
  const channel: RealtimeChannel = supabase
    .channel(`sessiz-room-${roomId}`)
    .on(
      'postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'messages', filter: `room_id=eq.${roomId}` },
      (payload) => {
        const row = payload.new as Record<string, string | null>;
        if (!row?.id) return;
        handlers.onMessageCreated?.({
          id: row.id,
          roomId: String(row.room_id),
          senderSessionId: String(row.sender_session_id),
          messageType: row.message_type === 'file' ? 'file' : 'text',
          ciphertext: String(row.ciphertext),
          iv: String(row.iv),
          fileId: row.file_id,
          createdAt: String(row.created_at),
          expiresAt: String(row.expires_at),
        });
      }
    )
    .on(
      'postgres_changes',
      { event: 'DELETE', schema: 'public', table: 'messages' },
      (payload) => {
        const oldRow = payload.old as Record<string, string>;
        if (!oldRow?.id) return;
        if (oldRow.room_id && oldRow.room_id !== roomId) return;
        handlers.onMessageDeleted?.(oldRow.id);
      }
    )
    .on(
      'postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'join_requests', filter: `room_id=eq.${roomId}` },
      (payload) => {
        const row = payload.new as Record<string, string>;
        if (!row?.id) return;
        handlers.onJoinRequestCreated?.({
          id: row.id,
          roomId: row.room_id,
          sessionId: row.session_id,
          nick: row.nick,
          status: row.status as 'pending' | 'approved' | 'rejected',
          createdAt: row.created_at,
          expiresAt: row.expires_at,
        });
      }
    )
    .on(
      'postgres_changes',
      { event: 'UPDATE', schema: 'public', table: 'join_requests', filter: `room_id=eq.${roomId}` },
      (payload) => {
        const row = payload.new as Record<string, string>;
        if (!row?.id) return;
        handlers.onJoinRequestUpdated?.({
          id: row.id,
          sessionId: row.session_id,
          status: row.status as 'pending' | 'approved' | 'rejected',
        });
      }
    )
    .on(
      'postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'members', filter: `room_id=eq.${roomId}` },
      (payload) => {
        const row = payload.new as Record<string, string>;
        if (!row?.session_id) return;
        handlers.onMemberJoined?.({
          sessionId: row.session_id,
          nick: row.nick,
          role: row.role === 'admin' ? 'admin' : 'member',
          joinedAt: row.joined_at,
        });
      }
    )
    .on(
      'postgres_changes',
      { event: 'DELETE', schema: 'public', table: 'members', filter: `room_id=eq.${roomId}` },
      (payload) => {
        const oldRow = payload.old as Record<string, string>;
        if (oldRow?.session_id) handlers.onMemberRemoved?.(oldRow.session_id);
      }
    )
    .on(
      'postgres_changes',
      { event: 'DELETE', schema: 'public', table: 'rooms', filter: `id=eq.${roomId}` },
      () => {
        handlers.onRoomDestroyed?.();
      }
    )
    .subscribe();

  return () => {
    void supabase.removeChannel(channel);
  };
}
