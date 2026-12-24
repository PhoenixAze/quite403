export type BackendMode = 'supabase' | 'relay';

export interface ServerConfig {
  mode: BackendMode;
  url: string;
  anonKey?: string;
}

export interface RoomLookupRecord {
  id: string;
  salt: string;
  createdAt: string;
}

export interface PublicRoomRecord {
  id: string;
  titleCiphertext: string;
  titleIv: string;
  salt: string;
  passwordVerifier?: string;
  createdAt: string;
}

export interface RoomMember {
  sessionId: string;
  nick: string;
  role: 'admin' | 'member';
  joinedAt: string;
}

export interface JoinRequestRecord {
  id: string;
  roomId: string;
  sessionId: string;
  nick: string;
  status: 'pending' | 'approved' | 'rejected';
  createdAt: string;
  expiresAt: string;
}

export interface EncryptedMessageRecord {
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

export interface DecryptedFileMeta {
  name: string;
  mimeType: string;
  size: number;
}

export interface DecryptedMessagePayload {
  text: string;
  senderNick: string;
  senderSessionId: string;
  sentAt: string;
  fileMeta?: DecryptedFileMeta;
}

export interface ChatMessageView {
  id: string;
  senderSessionId: string;
  senderNick: string;
  messageType: 'text' | 'file';
  text: string;
  fileId: string | null;
  fileMeta?: DecryptedFileMeta;
  createdAt: string;
  expiresAt: string;
  decryptFailed?: boolean;
}

export interface ActiveSession {
  server: ServerConfig;
  roomId: string;
  roomTitle: string;
  role: 'admin' | 'member';
  nick: string;
  sessionId: string;
  memberToken: string;
  adminToken?: string;
  fingerprint: string;
  key: CryptoKey;
  salt: string;
  createdAt: string;
}

export interface PendingSession {
  server: ServerConfig;
  room: PublicRoomRecord;
  roomTitle: string;
  requestId: string;
  nick: string;
  sessionId: string;
  memberToken: string;
  fingerprint: string;
  expiresAt?: string;
  rememberSession?: boolean;
  key: CryptoKey;
}
