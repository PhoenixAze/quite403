export type BackendMode = 'supabase' | 'relay';

export interface ServerConfig {
  mode: BackendMode;
  url: string;
  anonKey?: string;
}

export interface RoomSettings {
  maxFileMb: number; // 1..100 MB (disabled when allowFiles is false)
  allowFiles: boolean;
  allowJoins: boolean;
  isPublic: boolean; // if true, users can request to join with just a nickname and optional note
  requireApproval: boolean; // if false, valid joiners enter immediately without waiting for admin approval
  slowModeSeconds: number; // 0..60 seconds minimum gap between messages
  maxMsgsPerWindow: number; // max messages per 10 seconds per member (2..20)
  passwordVersion: number; // increments when admin rotates room password
}

export const DEFAULT_ROOM_SETTINGS: RoomSettings = {
  maxFileMb: 10,
  allowFiles: true,
  allowJoins: true,
  isPublic: false,
  requireApproval: true,
  slowModeSeconds: 1,
  maxMsgsPerWindow: 6,
  passwordVersion: 1,
};

export interface RoomLookupRecord {
  id: string;
  salt: string;
  createdAt: string;
  allowJoins?: boolean;
  isPublic?: boolean;
  requireApproval?: boolean;
  passwordVersion?: number;
}

export interface PublicRoomRecord {
  id: string;
  titleCiphertext: string;
  titleIv: string;
  salt: string;
  passwordVerifier?: string;
  createdAt: string;
  ownerSessionId?: string;
  settings?: RoomSettings;
}

export interface RoomMember {
  sessionId: string;
  nick: string;
  role: 'admin' | 'member';
  isOwner?: boolean;
  mutedUntil?: string | null;
  joinedAt: string;
}

export interface JoinRequestRecord {
  id: string;
  roomId: string;
  sessionId: string;
  nick: string;
  note?: string;
  isPublicJoin?: boolean;
  requesterPubkey?: string;
  encryptedRoomKey?: string;
  keyWrapIv?: string;
  approverPubkey?: string;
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

export interface ReplyReference {
  id: string;
  senderNick: string;
  preview: string;
  messageType: 'text' | 'file';
}

export interface ReactionPayload {
  targetId: string;
  emoji: string;
  action: 'add' | 'remove';
}

export interface DecryptedMessagePayload {
  text: string;
  senderNick: string;
  senderSessionId: string;
  sentAt: string;
  fileMeta?: DecryptedFileMeta;
  replyTo?: ReplyReference;
  reaction?: ReactionPayload;
}

export interface ChatMessageView {
  id: string;
  senderSessionId: string;
  senderNick: string;
  messageType: 'text' | 'file';
  text: string;
  fileId: string | null;
  fileMeta?: DecryptedFileMeta;
  replyTo?: ReplyReference;
  reaction?: ReactionPayload;
  createdAt: string;
  expiresAt: string;
  decryptFailed?: boolean;
}

export interface ActiveSession {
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
  key: CryptoKey;
  salt: string;
  passwordVersion?: number;
  createdAt: string;
  rememberSession?: boolean;
}

export interface PendingSession {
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
  expiresAt?: string;
  rememberSession?: boolean;
  key?: CryptoKey;
}
