import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Clock,
  Copy,
  Download,
  FileText,
  KeyRound,
  Lock,
  LogOut,
  Menu,
  Paperclip,
  Send,
  Settings,
  Shield,
  ShieldOff,
  Trash2,
  UserMinus,
  UserX,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  DEFAULT_ROOM_SETTINGS,
  type ActiveSession,
  type ChatMessageView,
  type DecryptedMessagePayload,
  type EncryptedMessageRecord,
  type JoinRequestRecord,
  type PublicRoomRecord,
  type RoomMember,
  type RoomSettings,
} from '../types';
import {
  clearRoomMessages,
  decideJoinRequest,
  deleteEncryptedMessage,
  destroyRoom,
  downloadEncryptedFile,
  fetchMembers,
  fetchMessages,
  fetchPendingRequests,
  fetchRoomState,
  leaveRoom,
  lookupRoom,
  removeMember,
  resetRoomLockouts,
  rotateRoomPassword,
  sendEncryptedMessage,
  SendMessageError,
  setMemberMute,
  setMemberRole,
  subscribeToRoom,
  triggerPurge,
  updateRoomSettings,
  uploadEncryptedFile,
  verifyRotatedPassword,
} from '../lib/chatBackend';
import { copyTextToClipboard } from '../lib/clipboard';
import {
  decryptBytes,
  decryptText,
  deriveRoomCrypto,
  encryptBytes,
  encryptText,
  randomSaltBase64,
} from '../lib/crypto';
import {
  formatClockTime,
  formatRemainingTtl,
  isExpired,
  isExpiringSoon,
} from '../lib/ttl';
import {
  formatBytes,
  formatRoomId,
  getNickInitials,
  MAX_MESSAGE_LENGTH,
  sanitizeFileName,
} from '../lib/validation';
import { RoomSettingsModal } from './RoomSettingsModal';

interface ChatRoomViewProps {
  session: ActiveSession;
  isActiveTab?: boolean;
  onSessionUpdated?: (next: ActiveSession) => void;
  onRoomMetaUpdate?: (
    roomId: string,
    meta: { title?: string; pendingAdminCount?: number; unreadDelta?: number }
  ) => void;
  onExit: (roomId: string, reason?: string) => void;
}

const GROUP_WINDOW_MS = 3 * 60 * 1000;

function areSettingsEqual(a: RoomSettings, b: RoomSettings): boolean {
  return (
    a.maxFileMb === b.maxFileMb &&
    a.allowFiles === b.allowFiles &&
    a.allowJoins === b.allowJoins &&
    a.slowModeSeconds === b.slowModeSeconds &&
    a.maxMsgsPerWindow === b.maxMsgsPerWindow &&
    a.passwordVersion === b.passwordVersion
  );
}

interface ChatMessageItemProps {
  msg: ChatMessageView;
  isOwn: boolean;
  sameSenderAsPrev: boolean;
  canDelete: boolean;
  isSenderAdmin: boolean;
  expiring: boolean;
  remainingTtl: string;
  previewUrl?: string;
  isDownloading: boolean;
  onDelete: (msgId: string) => void;
  onDownload: (msg: ChatMessageView) => void;
}

const ChatMessageItem = React.memo(function ChatMessageItem({
  msg,
  isOwn,
  sameSenderAsPrev,
  canDelete,
  isSenderAdmin,
  expiring,
  remainingTtl,
  previewUrl,
  isDownloading,
  onDelete,
  onDownload,
}: ChatMessageItemProps) {
  return (
    <article
      data-testid="chat-message"
      className={`group flex items-end gap-2.5 ${
        isOwn ? 'justify-end' : 'justify-start'
      } ${sameSenderAsPrev ? 'mt-0.5' : 'mt-4 first:mt-0'}`}
    >
      {/* Others' avatar column */}
      {!isOwn && (
        <div className="w-7 shrink-0 flex items-end justify-center">
          {!sameSenderAsPrev && (
            <span
              aria-hidden="true"
              className="w-7 h-7 rounded-full bg-[#1a1a21] border border-[#2a2a33] text-[10px] font-semibold text-[#c9c9d1] flex items-center justify-center"
            >
              {getNickInitials(msg.senderNick)}
            </span>
          )}
        </div>
      )}

      {/* Delete button on left for own messages */}
      {isOwn && canDelete && (
        <button
          type="button"
          onClick={() => onDelete(msg.id)}
          aria-label="Delete message now"
          className="mb-1.5 p-1 rounded text-[#6c6c76] opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-[#d85c5c] transition-opacity shrink-0"
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      )}

      <div
        className={`flex flex-col min-w-0 max-w-[min(78%,680px)] ${
          isOwn ? 'items-end' : 'items-start'
        }`}
      >
        {!sameSenderAsPrev && !isOwn && (
          <div className="flex items-center gap-1.5 px-1 pb-1 text-xs">
            <span className="font-semibold text-[#d6d6de] truncate">
              {msg.senderNick}
            </span>
            {isSenderAdmin && (
              <span className="text-[11px] text-[#9a9aa4]">· admin</span>
            )}
          </div>
        )}

        <div
          className={`px-3.5 py-2.5 space-y-2 ${
            isOwn
              ? 'bg-[#dcdce2] text-[#0c0c0e] rounded-2xl rounded-br-sm'
              : 'bg-[#15151a] border border-[#24242c] text-[#ededef] rounded-2xl rounded-bl-sm'
          }`}
        >
          {msg.messageType === 'text' ? (
            <p
              className={`text-sm leading-relaxed whitespace-pre-wrap break-words ${
                msg.decryptFailed
                  ? isOwn
                    ? 'text-[#7c4e12] italic'
                    : 'text-[#d2943a] italic'
                  : ''
              }`}
            >
              {msg.text}
            </p>
          ) : (
            <div className="space-y-2.5">
              <div
                className={`flex items-center justify-between gap-4 rounded-xl px-3 py-2 border ${
                  isOwn
                    ? 'bg-[#cdced7] border-[#b4b6c3]'
                    : 'bg-[#0c0c0e] border-[#26262f]'
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <FileText
                    className={`w-4 h-4 shrink-0 ${
                      isOwn ? 'text-[#3c3c46]' : 'text-[#9a9aa4]'
                    }`}
                    aria-hidden="true"
                  />
                  <div className="min-w-0">
                    <p
                      className={`text-xs font-semibold truncate ${
                        isOwn ? 'text-[#0c0c0e]' : 'text-[#ededef]'
                      }`}
                    >
                      {msg.fileMeta?.name ?? msg.text}
                    </p>
                    <p
                      className={`text-[11px] font-mono tabular-nums ${
                        isOwn ? 'text-[#484852]' : 'text-[#6c6c76]'
                      }`}
                    >
                      Encrypted file
                      {msg.fileMeta ? ` · ${formatBytes(msg.fileMeta.size)}` : ''}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={isDownloading}
                  onClick={() => onDownload(msg)}
                  className={`h-7 px-2.5 inline-flex items-center gap-1 rounded-md text-xs font-medium transition-colors shrink-0 whitespace-nowrap ${
                    isOwn
                      ? 'bg-[#0c0c0e] text-[#ededef] hover:bg-[#1f1f26]'
                      : 'border border-[#2e2e38] bg-[#17171b] text-[#ededef] hover:border-[#4a4a56]'
                  }`}
                >
                  <Download className="w-3 h-3" aria-hidden="true" />
                  {isDownloading ? 'Decrypting...' : 'Download'}
                </button>
              </div>
              {previewUrl && (
                <img
                  src={previewUrl}
                  alt={msg.fileMeta?.name ?? 'Decrypted image'}
                  className="max-h-72 rounded-xl border border-[#232329] object-contain"
                />
              )}
            </div>
          )}

          <div
            className={`flex items-center justify-end gap-1.5 text-[10px] font-mono tabular-nums leading-none ${
              isOwn ? 'text-[#50505c]' : 'text-[#6c6c76]'
            }`}
          >
            <time>{formatClockTime(msg.createdAt)}</time>
            <span aria-hidden="true">·</span>
            <span
              className={
                expiring
                  ? isOwn
                    ? 'text-[#92580e] font-semibold'
                    : 'text-[#d2943a]'
                  : ''
              }
              title="Time remaining until 24-hour auto-deletion"
            >
              {remainingTtl}
            </span>
          </div>
        </div>
      </div>

      {/* Delete button on right for others' messages (admin only) */}
      {!isOwn && canDelete && (
        <button
          type="button"
          onClick={() => onDelete(msg.id)}
          aria-label="Delete message now"
          className="mb-1.5 p-1 rounded text-[#6c6c76] opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-[#d85c5c] transition-opacity shrink-0"
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      )}
    </article>
  );
});

export function ChatRoomView({
  session,
  isActiveTab = true,
  onSessionUpdated,
  onRoomMetaUpdate,
  onExit,
}: ChatRoomViewProps) {
  const [messages, setMessages] = useState<ChatMessageView[]>([]);
  const [members, setMembers] = useState<RoomMember[]>([]);
  const [pendingRequests, setPendingRequests] = useState<JoinRequestRecord[]>([]);
  const [settings, setSettings] = useState<RoomSettings>({
    ...DEFAULT_ROOM_SETTINGS,
    passwordVersion: session.passwordVersion ?? 1,
  });
  const [roomSalt, setRoomSalt] = useState(session.salt);
  const [roomTitle, setRoomTitle] = useState(session.roomTitle);
  const [needsReauth, setNeedsReauth] = useState(false);
  const [reauthPassword, setReauthPassword] = useState('');
  const [reauthBusy, setReauthBusy] = useState(false);
  const [reauthError, setReauthError] = useState<string | null>(null);

  const [loading, setLoading] = useState(true);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [uploadingFile, setUploadingFile] = useState(false);
  const [downloadingFileId, setDownloadingFileId] = useState<string | null>(null);
  const [previewUrls, setPreviewUrls] = useState<Record<string, string>>({});
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [copiedId, setCopiedId] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'info' | 'error'; text: string } | null>(null);
  const [cooldownUntilMs, setCooldownUntilMs] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const streamRef = useRef<HTMLElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const previewUrlsRef = useRef<Record<string, string>>({});
  const noticeTimerRef = useRef<number | null>(null);
  const isActiveTabRef = useRef(isActiveTab);
  const sessionRef = useRef(session);
  const roomTitleRef = useRef(session.roomTitle);
  const lastLocalSendMsRef = useRef(0);
  const leavingSelfRef = useRef(false);
  const decryptCacheRef = useRef<WeakMap<CryptoKey, Map<string, ChatMessageView>>>(new WeakMap());
  const knownMessageIdsRef = useRef<Set<string>>(new Set());
  const syncInFlightRef = useRef(false);
  const syncSeqRef = useRef(0);
  const clearEpochRef = useRef(0);
  const hasInitialScrolledRef = useRef(false);
  const onExitRef = useRef(onExit);
  const onSessionUpdatedRef = useRef(onSessionUpdated);
  const onRoomMetaUpdateRef = useRef(onRoomMetaUpdate);

  useEffect(() => {
    isActiveTabRef.current = isActiveTab;
  }, [isActiveTab]);

  useEffect(() => {
    sessionRef.current = session;
  }, [session]);

  useEffect(() => {
    roomTitleRef.current = roomTitle;
  }, [roomTitle]);

  useEffect(() => {
    onExitRef.current = onExit;
  }, [onExit]);

  useEffect(() => {
    onSessionUpdatedRef.current = onSessionUpdated;
  }, [onSessionUpdated]);

  useEffect(() => {
    onRoomMetaUpdateRef.current = onRoomMetaUpdate;
  }, [onRoomMetaUpdate]);

  const selfMember = useMemo(
    () => members.find((m) => m.sessionId === session.sessionId),
    [members, session.sessionId]
  );
  const isOwner = Boolean(session.isOwner || session.adminToken || selfMember?.isOwner);
  const isAdmin = Boolean(session.role === 'admin' || session.adminToken || selfMember?.role === 'admin');
  const authAdminToken = session.adminToken ?? session.memberToken;

  const adminSessionIds = useMemo(() => {
    const set = new Set<string>();
    for (const m of members) {
      if (m.role === 'admin') set.add(m.sessionId);
    }
    return set;
  }, [members]);

  const selfMutedUntilMs = selfMember?.mutedUntil ? Date.parse(selfMember.mutedUntil) : 0;
  const effectiveCooldownMs = Math.max(
    cooldownUntilMs ?? 0,
    Number.isFinite(selfMutedUntilMs) ? selfMutedUntilMs : 0
  );
  const cooldownRemainingSec = effectiveCooldownMs > nowMs ? Math.ceil((effectiveCooldownMs - nowMs) / 1000) : 0;
  const maxFileBytes = settings.maxFileMb * 1024 * 1024;

  const hasFastTickNeed = useMemo(() => {
    if (effectiveCooldownMs > nowMs) return true;
    return messages.some((m) => isExpiringSoon(m.expiresAt, nowMs));
  }, [effectiveCooldownMs, messages, nowMs]);

  useEffect(() => {
    previewUrlsRef.current = previewUrls;
  }, [previewUrls]);

  useEffect(() => {
    if (!isAdmin) return;
    onRoomMetaUpdateRef.current?.(session.roomId, { pendingAdminCount: pendingRequests.length });
  }, [isAdmin, pendingRequests.length, session.roomId]);

  const revokePreviewUrl = useCallback((msgId: string) => {
    setPreviewUrls((prev) => {
      const url = prev[msgId];
      if (!url) return prev;
      URL.revokeObjectURL(url);
      const next = { ...prev };
      delete next[msgId];
      return next;
    });
  }, []);

  const showNotice = useCallback((kind: 'info' | 'error', text: string) => {
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
    }
    setNotice({ kind, text });
    noticeTimerRef.current = window.setTimeout(() => {
      noticeTimerRef.current = null;
      setNotice((prev) => (prev?.text === text ? null : prev));
    }, 4500);
  }, []);

  const decryptMessageRecord = useCallback(
    async (record: EncryptedMessageRecord, key: CryptoKey): Promise<ChatMessageView> => {
      let keyCache = decryptCacheRef.current.get(key);
      if (!keyCache) {
        keyCache = new Map<string, ChatMessageView>();
        decryptCacheRef.current.set(key, keyCache);
      }
      const cached = keyCache.get(record.id);
      if (cached) return cached;

      try {
        const plainJson = await decryptText(key, record.ciphertext, record.iv);
        const parsed = JSON.parse(plainJson) as DecryptedMessagePayload;
        const view: ChatMessageView = {
          id: record.id,
          senderSessionId: record.senderSessionId,
          senderNick: parsed.senderNick || 'Anonymous',
          messageType: record.messageType,
          text: parsed.text ?? '',
          fileId: record.fileId,
          fileMeta: parsed.fileMeta,
          createdAt: record.createdAt,
          expiresAt: record.expiresAt,
        };
        keyCache.set(record.id, view);
        return view;
      } catch {
        return {
          id: record.id,
          senderSessionId: record.senderSessionId,
          senderNick: 'Unknown',
          messageType: record.messageType,
          text: 'Encrypted with a different room password.',
          fileId: record.fileId,
          createdAt: record.createdAt,
          expiresAt: record.expiresAt,
          decryptFailed: true,
        };
      }
    },
    []
  );

  const applyRoomStateUpdate = useCallback(async (room: PublicRoomRecord) => {
    const nextSettings = room.settings ?? { ...DEFAULT_ROOM_SETTINGS };
    setSettings((prev) => (areSettingsEqual(prev, nextSettings) ? prev : nextSettings));
    if (room.salt) {
      setRoomSalt((prev) => (prev === room.salt ? prev : room.salt));
    }

    const currentPwVer = sessionRef.current.passwordVersion ?? 1;
    if (nextSettings.passwordVersion > currentPwVer) {
      setNeedsReauth(true);
    } else {
      setNeedsReauth(false);
      if (room.titleCiphertext && room.titleIv) {
        try {
          const decryptedTitle = await decryptText(
            sessionRef.current.key,
            room.titleCiphertext,
            room.titleIv
          );
          if (decryptedTitle) {
            if (decryptedTitle !== roomTitleRef.current) {
              setRoomTitle(decryptedTitle);
              roomTitleRef.current = decryptedTitle;
              onRoomMetaUpdateRef.current?.(sessionRef.current.roomId, { title: decryptedTitle });
            }
            if (decryptedTitle !== sessionRef.current.roomTitle) {
              onSessionUpdatedRef.current?.({ ...sessionRef.current, roomTitle: decryptedTitle });
            }
          }
        } catch {
          // Key mismatch indicates password was rotated
          if (nextSettings.passwordVersion !== currentPwVer) {
            setNeedsReauth(true);
          }
        }
      }
    }
  }, []);

  // Clean up object URLs & timers
  useEffect(() => {
    return () => {
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
      for (const url of Object.values(previewUrlsRef.current)) {
        URL.revokeObjectURL(url);
      }
    };
  }, []);

  // Adaptive tick for TTL countdowns & anti-flood cooldowns
  useEffect(() => {
    const intervalMs = hasFastTickNeed ? 1000 : 15_000;
    const timer = setInterval(() => {
      const current = Date.now();
      if (isActiveTabRef.current || hasFastTickNeed) {
        setNowMs(current);
      }
      setCooldownUntilMs((prev) => (prev && prev <= current ? null : prev));
      setMessages((prev) => {
        const expired = prev.filter((m) => isExpired(m.expiresAt, current));
        if (expired.length === 0) return prev;
        for (const msg of expired) {
          knownMessageIdsRef.current.delete(msg.id);
          if (previewUrlsRef.current[msg.id]) {
            revokePreviewUrl(msg.id);
          }
        }
        return prev.filter((m) => !isExpired(m.expiresAt, current));
      });
    }, intervalMs);
    return () => clearInterval(timer);
  }, [hasFastTickNeed, revokePreviewUrl]);

  // Keep textarea auto-sized neatly on desktop
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
  }, [draft]);

  // Initial load + real-time subscription + role sync (scoped strictly to room identity & key)
  useEffect(() => {
    let active = true;
    const activeKey = session.key;
    const roomId = session.roomId;
    const serverConfig = session.server;
    const mySessionId = session.sessionId;
    const memberToken = session.memberToken;
    const adminToken = session.adminToken;

    hasInitialScrolledRef.current = false;

    async function syncRoomState(showLoader: boolean, checkLookup: boolean) {
      if (!showLoader && syncInFlightRef.current) return;
      const seq = ++syncSeqRef.current;
      const startClearEpoch = clearEpochRef.current;
      syncInFlightRef.current = true;
      if (showLoader) setLoading(true);
      try {
        if (checkLookup) {
          const existingRoom = await lookupRoom(serverConfig, roomId);
          if (!active || seq !== syncSeqRef.current) return;
          if (!existingRoom) {
            onExitRef.current(roomId, 'This group no longer exists or has been deleted.');
            return;
          }
        }

        const [rawMessages, initialMembers, roomState] = await Promise.all([
          fetchMessages(serverConfig, roomId, memberToken),
          fetchMembers(serverConfig, roomId, memberToken),
          fetchRoomState(serverConfig, roomId, memberToken).catch(() => null),
        ]);
        if (!active || seq !== syncSeqRef.current) return;

        const me = initialMembers.find((m) => m.sessionId === mySessionId);
        if (!me) {
          if (initialMembers.length === 0 && !checkLookup) {
            const exists = await lookupRoom(serverConfig, roomId).catch(() => null);
            if (!active || seq !== syncSeqRef.current) return;
            if (!exists) {
              onExitRef.current(roomId, 'This group no longer exists or has been deleted.');
              return;
            }
          }
          onExitRef.current(roomId, 'You are no longer a member of this group. Encryption key cleared.');
          return;
        }

        // Sync role changes (e.g. promoted to co-admin or demoted)
        if (me.role !== sessionRef.current.role || Boolean(me.isOwner) !== Boolean(sessionRef.current.isOwner)) {
          onSessionUpdatedRef.current?.({
            ...sessionRef.current,
            role: me.role,
            isOwner: me.isOwner,
          });
        }

        if (roomState) {
          await applyRoomStateUpdate(roomState);
        }

        const validRaw = rawMessages.filter((m) => !isExpired(m.expiresAt));
        const decrypted = await Promise.all(
          validRaw.map((m) => decryptMessageRecord(m, activeKey))
        );
        if (!active || seq !== syncSeqRef.current) return;

        if (clearEpochRef.current === startClearEpoch) {
          setMessages((prev) => {
            // Preserve any message sent locally while this snapshot was in flight
            const incomingIds = new Set(decrypted.map((m) => m.id));
            const next = [...decrypted];
            if (!showLoader) {
              for (const existing of prev) {
                if (
                  !incomingIds.has(existing.id) &&
                  !isExpired(existing.expiresAt) &&
                  existing.senderSessionId === mySessionId &&
                  Date.now() - Date.parse(existing.createdAt) < 15_000
                ) {
                  next.push(existing);
                }
              }
            }
            next.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));

            // Avoid state update if message list is identical
            if (
              prev.length === next.length &&
              prev.every((m, idx) => m === next[idx] || (m.id === next[idx].id && m.decryptFailed === next[idx].decryptFailed))
            ) {
              return prev;
            }

            if (!showLoader && !isActiveTabRef.current) {
              let unreadDelta = 0;
              for (const m of next) {
                if (!knownMessageIdsRef.current.has(m.id) && m.senderSessionId !== mySessionId) {
                  unreadDelta += 1;
                }
              }
              if (unreadDelta > 0) {
                onRoomMetaUpdateRef.current?.(roomId, { unreadDelta });
              }
            }
            knownMessageIdsRef.current = new Set(next.map((m) => m.id));
            return next;
          });
        }

        setMembers((prev) => {
          if (
            prev.length === initialMembers.length &&
            prev.every(
              (m, i) =>
                m.sessionId === initialMembers[i].sessionId &&
                m.role === initialMembers[i].role &&
                Boolean(m.isOwner) === Boolean(initialMembers[i].isOwner) &&
                m.mutedUntil === initialMembers[i].mutedUntil &&
                m.nick === initialMembers[i].nick
            )
          ) {
            return prev;
          }
          return initialMembers;
        });

        if (me.role === 'admin' || adminToken) {
          const reqs = await fetchPendingRequests(
            serverConfig,
            roomId,
            adminToken ?? memberToken
          ).catch(() => null);
          if (active && seq === syncSeqRef.current && reqs !== null) {
            setPendingRequests((prev) => {
              if (
                prev.length === reqs.length &&
                prev.every((r, i) => r.id === reqs[i].id && r.status === reqs[i].status)
              ) {
                return prev;
              }
              return reqs;
            });
          }
        } else {
          setPendingRequests((prev) => (prev.length === 0 ? prev : []));
        }
      } catch (err) {
        if (active && showLoader) {
          showNotice('error', err instanceof Error ? err.message : 'Failed to load group data.');
        }
      } finally {
        syncInFlightRef.current = false;
        if (active && showLoader) setLoading(false);
      }
    }

    void syncRoomState(true, true);

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void syncRoomState(false, false);
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    const syncTimer =
      serverConfig.mode === 'supabase'
        ? window.setInterval(() => {
            if (document.visibilityState === 'visible') {
              void syncRoomState(false, false);
            }
          }, 3000)
        : null;

    const unsubscribe = subscribeToRoom(
      serverConfig,
      roomId,
      { token: adminToken ?? memberToken },
      {
        onMessageCreated: (record) => {
          if (isExpired(record.expiresAt)) return;
          void decryptMessageRecord(record, activeKey).then((view) => {
            if (!active) return;
            const isNew = !knownMessageIdsRef.current.has(view.id);
            if (isNew) {
              knownMessageIdsRef.current.add(view.id);
            }
            setMessages((prev) => {
              if (prev.some((m) => m.id === view.id)) return prev;
              return [...prev, view];
            });
            if (isNew && !isActiveTabRef.current && record.senderSessionId !== mySessionId) {
              onRoomMetaUpdateRef.current?.(roomId, { unreadDelta: 1 });
            }
          });
        },
        onMessageDeleted: (id) => {
          if (!active) return;
          knownMessageIdsRef.current.delete(id);
          revokePreviewUrl(id);
          setMessages((prev) => prev.filter((m) => m.id !== id));
        },
        onMessagesPurged: (ids) => {
          if (!active) return;
          const idSet = new Set(ids);
          for (const id of ids) {
            knownMessageIdsRef.current.delete(id);
            revokePreviewUrl(id);
          }
          setMessages((prev) => prev.filter((m) => !idSet.has(m.id)));
        },
        onMessagesCleared: () => {
          if (!active) return;
          clearEpochRef.current += 1;
          knownMessageIdsRef.current.clear();
          for (const url of Object.values(previewUrlsRef.current)) {
            URL.revokeObjectURL(url);
          }
          setPreviewUrls({});
          setMessages([]);
          showNotice('info', 'Chat history was cleared by an admin.');
        },
        onJoinRequestCreated: (req) => {
          if (!active || req.status !== 'pending') return;
          setPendingRequests((prev) => {
            if (prev.some((r) => r.id === req.id)) return prev;
            return [...prev, req];
          });
          if (sessionRef.current.role === 'admin' || sessionRef.current.adminToken) {
            showNotice('info', `${req.nick} is waiting for approval to join.`);
          }
        },
        onJoinRequestUpdated: ({ id, status }) => {
          if (!active) return;
          if (status !== 'pending') {
            setPendingRequests((prev) => prev.filter((r) => r.id !== id));
          }
        },
        onMemberJoined: (member) => {
          if (!active) return;
          setMembers((prev) => {
            if (prev.some((m) => m.sessionId === member.sessionId)) return prev;
            return [...prev, member];
          });
        },
        onMemberUpdated: (member) => {
          if (!active) return;
          setMembers((prev) => prev.map((m) => (m.sessionId === member.sessionId ? member : m)));
          if (member.sessionId === mySessionId) {
            const roleChanged = member.role !== sessionRef.current.role;
            if (roleChanged) {
              showNotice(
                'info',
                member.role === 'admin'
                  ? 'You were promoted to group admin.'
                  : 'Your admin role was removed.'
              );
              onSessionUpdatedRef.current?.({
                ...sessionRef.current,
                role: member.role,
                isOwner: member.isOwner,
              });
            }
          }
        },
        onMemberRemoved: (removedSessionId) => {
          if (!active) return;
          if (removedSessionId === mySessionId) {
            if (!leavingSelfRef.current) {
              onExitRef.current(roomId, 'An admin removed you from this group. Encryption key cleared.');
            }
            return;
          }
          setMembers((prev) => prev.filter((m) => m.sessionId !== removedSessionId));
        },
        onRoomSettingsUpdated: (updatedRoom) => {
          if (!active) return;
          void applyRoomStateUpdate(updatedRoom);
        },
        onRoomDestroyed: () => {
          if (!active) return;
          onExitRef.current(roomId, 'This group was permanently deleted by the founder.');
        },
      }
    );

    return () => {
      active = false;
      syncInFlightRef.current = false;
      if (syncTimer !== null) window.clearInterval(syncTimer);
      document.removeEventListener('visibilitychange', handleVisibility);
      unsubscribe();
    };
  }, [
    session.server,
    session.roomId,
    session.sessionId,
    session.memberToken,
    session.adminToken,
    session.key,
    decryptMessageRecord,
    applyRoomStateUpdate,
    revokePreviewUrl,
    showNotice,
  ]);

  useEffect(() => {
    if (!isActiveTab || loading) return;
    if (!hasInitialScrolledRef.current) {
      hasInitialScrolledRef.current = true;
      bottomRef.current?.scrollIntoView({ behavior: 'auto' });
      return;
    }
    const stream = streamRef.current;
    if (!stream) return;
    const distanceFromBottom = stream.scrollHeight - stream.scrollTop - stream.clientHeight;
    const lastMsg = messages[messages.length - 1];
    if (distanceFromBottom < 180 || lastMsg?.senderSessionId === session.sessionId) {
      bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, isActiveTab, loading, session.sessionId]);

  const handleCopyRoomId = async () => {
    const ok = await copyTextToClipboard(session.roomId);
    if (ok) {
      setCopiedId(true);
      window.setTimeout(() => setCopiedId(false), 1800);
    } else {
      showNotice('error', 'Could not copy to clipboard.');
    }
  };

  const handleReauthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reauthPassword) return;
    setReauthError(null);
    setReauthBusy(true);
    try {
      const derived = await deriveRoomCrypto(reauthPassword, roomSalt, {
        extractable: session.rememberSession !== false,
      });
      const updatedRoom = await verifyRotatedPassword(
        session.server,
        session.roomId,
        session.memberToken,
        derived.passwordVerifier
      );
      let nextTitle = roomTitle;
      try {
        nextTitle = await decryptText(derived.key, updatedRoom.titleCiphertext, updatedRoom.titleIv);
      } catch {
        // keep current title
      }
      const nextSession: ActiveSession = {
        ...sessionRef.current,
        key: derived.key,
        salt: updatedRoom.salt,
        fingerprint: derived.fingerprint,
        roomTitle: nextTitle,
        passwordVersion: updatedRoom.settings?.passwordVersion ?? settings.passwordVersion,
      };
      setNeedsReauth(false);
      setReauthPassword('');
      setRoomTitle(nextTitle);
      roomTitleRef.current = nextTitle;
      onSessionUpdatedRef.current?.(nextSession);
      onRoomMetaUpdateRef.current?.(session.roomId, { title: nextTitle });
      showNotice('info', 'Encryption key updated. You can continue chatting.');
    } catch (err) {
      setReauthError(err instanceof Error ? err.message : 'Incorrect password.');
    } finally {
      setReauthBusy(false);
    }
  };

  const submitMessage = async () => {
    const text = draft.trim();
    if (!text || sending || needsReauth) return;

    if (cooldownRemainingSec > 0) {
      showNotice('error', `Please wait ${cooldownRemainingSec}s before sending another message.`);
      return;
    }

    if (text.length > MAX_MESSAGE_LENGTH) {
      showNotice('error', `Messages can be at most ${MAX_MESSAGE_LENGTH} characters.`);
      return;
    }

    // Immediate client-side slow mode guard
    if (!isAdmin && settings.slowModeSeconds > 0 && lastLocalSendMsRef.current > 0) {
      const elapsed = Date.now() - lastLocalSendMsRef.current;
      const minGap = settings.slowModeSeconds * 1000;
      if (elapsed < minGap) {
        const waitSec = Math.ceil((minGap - elapsed) / 1000);
        setCooldownUntilMs(Date.now() + waitSec * 1000);
        showNotice('error', `Slow mode active. Wait ${waitSec}s.`);
        return;
      }
    }

    setSending(true);
    try {
      const payload: DecryptedMessagePayload = {
        text,
        senderNick: session.nick,
        senderSessionId: session.sessionId,
        sentAt: new Date().toISOString(),
      };
      const { ciphertext, iv } = await encryptText(session.key, JSON.stringify(payload));
      const record = await sendEncryptedMessage(session.server, session.roomId, session.memberToken, {
        senderSessionId: session.sessionId,
        messageType: 'text',
        ciphertext,
        iv,
      });

      const sentAtMs = Date.now();
      lastLocalSendMsRef.current = sentAtMs;
      if (!isAdmin && settings.slowModeSeconds > 0) {
        setCooldownUntilMs(sentAtMs + settings.slowModeSeconds * 1000);
      }

      setDraft('');
      knownMessageIdsRef.current.add(record.id);
      const localView: ChatMessageView = {
        id: record.id,
        senderSessionId: record.senderSessionId,
        senderNick: session.nick,
        messageType: 'text',
        text,
        fileId: null,
        createdAt: record.createdAt,
        expiresAt: record.expiresAt,
      };
      let keyCache = decryptCacheRef.current.get(session.key);
      if (!keyCache) {
        keyCache = new Map();
        decryptCacheRef.current.set(session.key, keyCache);
      }
      keyCache.set(record.id, localView);
      setMessages((prev) => {
        if (prev.some((m) => m.id === record.id)) return prev;
        return [...prev, localView];
      });
    } catch (err) {
      if (err instanceof SendMessageError && err.retryAfterSeconds && err.retryAfterSeconds > 0) {
        setCooldownUntilMs(Date.now() + err.retryAfterSeconds * 1000);
      }
      showNotice('error', err instanceof Error ? err.message : 'Failed to send message.');
    } finally {
      setSending(false);
    }
  };

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void submitMessage();
  };

  const handleTextareaKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void submitMessage();
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (!settings.allowFiles) {
      showNotice('error', 'File uploads are disabled by the group admin.');
      return;
    }
    if (file.size <= 0) {
      showNotice('error', 'Cannot send an empty file.');
      return;
    }
    if (file.size > maxFileBytes) {
      showNotice('error', `File exceeds this group's limit (max ${settings.maxFileMb} MB).`);
      return;
    }

    const cleanName = sanitizeFileName(file.name);
    const mimeType = file.type || 'application/octet-stream';

    setUploadingFile(true);
    try {
      const rawBuf = await file.arrayBuffer();
      const encBlob = await encryptBytes(session.key, rawBuf);
      const metaObj = { name: cleanName, mimeType, size: file.size };
      const encMeta = await encryptText(session.key, JSON.stringify(metaObj));

      const uploaded = await uploadEncryptedFile(session.server, session.roomId, session.memberToken, {
        encryptedBase64: encBlob.encryptedBase64,
        iv: encBlob.iv,
        metaCiphertext: encMeta.ciphertext,
        metaIv: encMeta.iv,
        sizeBytes: file.size,
      });

      const payload: DecryptedMessagePayload = {
        text: cleanName,
        senderNick: session.nick,
        senderSessionId: session.sessionId,
        sentAt: new Date().toISOString(),
        fileMeta: metaObj,
      };
      const encMsg = await encryptText(session.key, JSON.stringify(payload));
      const record = await sendEncryptedMessage(session.server, session.roomId, session.memberToken, {
        senderSessionId: session.sessionId,
        messageType: 'file',
        ciphertext: encMsg.ciphertext,
        iv: encMsg.iv,
        fileId: uploaded.fileId,
      });

      const sentAtMs = Date.now();
      lastLocalSendMsRef.current = sentAtMs;
      if (!isAdmin && settings.slowModeSeconds > 0) {
        setCooldownUntilMs(sentAtMs + settings.slowModeSeconds * 1000);
      }

      knownMessageIdsRef.current.add(record.id);
      const localView: ChatMessageView = {
        id: record.id,
        senderSessionId: record.senderSessionId,
        senderNick: session.nick,
        messageType: 'file',
        text: cleanName,
        fileId: uploaded.fileId,
        fileMeta: metaObj,
        createdAt: record.createdAt,
        expiresAt: record.expiresAt,
      };
      let keyCache = decryptCacheRef.current.get(session.key);
      if (!keyCache) {
        keyCache = new Map();
        decryptCacheRef.current.set(session.key, keyCache);
      }
      keyCache.set(record.id, localView);
      setMessages((prev) => {
        if (prev.some((m) => m.id === record.id)) return prev;
        return [...prev, localView];
      });
      showNotice('info', 'Encrypted file sent (auto-deletes after 24 hours).');
    } catch (err) {
      if (err instanceof SendMessageError && err.retryAfterSeconds && err.retryAfterSeconds > 0) {
        setCooldownUntilMs(Date.now() + err.retryAfterSeconds * 1000);
      }
      showNotice('error', err instanceof Error ? err.message : 'Failed to upload file.');
    } finally {
      setUploadingFile(false);
    }
  };

  const handleDownloadFile = useCallback(async (msg: ChatMessageView) => {
    if (!msg.fileId) return;
    setDownloadingFileId(msg.id);
    try {
      const encFile = await downloadEncryptedFile(
        sessionRef.current.server,
        sessionRef.current.roomId,
        msg.fileId,
        sessionRef.current.memberToken
      );
      const plainBytes = await decryptBytes(sessionRef.current.key, encFile.encryptedData, encFile.iv);
      const metaJson = await decryptText(sessionRef.current.key, encFile.metaCiphertext, encFile.metaIv);
      const meta = JSON.parse(metaJson) as { name: string; mimeType: string };
      const safeName = sanitizeFileName(meta.name || msg.fileMeta?.name || 'file');
      const mimeType = meta.mimeType || msg.fileMeta?.mimeType || 'application/octet-stream';

      const blob = new Blob([plainBytes], { type: mimeType });
      const blobUrl = URL.createObjectURL(blob);

      if (mimeType.startsWith('image/')) {
        setPreviewUrls((prev) => {
          if (prev[msg.id]) URL.revokeObjectURL(prev[msg.id]);
          return { ...prev, [msg.id]: blobUrl };
        });
      }

      const anchor = document.createElement('a');
      anchor.href = blobUrl;
      anchor.download = safeName;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);

      if (!mimeType.startsWith('image/')) {
        setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);
      }
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Failed to decrypt file.');
    } finally {
      setDownloadingFileId(null);
    }
  }, [showNotice]);

  const handleDecision = async (req: JoinRequestRecord, decision: 'approved' | 'rejected') => {
    if (!isAdmin) return;
    try {
      await decideJoinRequest(session.server, session.roomId, req.id, decision, authAdminToken);
      setPendingRequests((prev) => prev.filter((r) => r.id !== req.id));
      showNotice(
        'info',
        decision === 'approved'
          ? `${req.nick} was approved to join.`
          : `${req.nick}'s request was rejected.`
      );
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Failed to apply decision.');
    }
  };

  const handleToggleRole = async (member: RoomMember) => {
    if (!isAdmin || member.isOwner) return;
    const nextRole: 'admin' | 'member' = member.role === 'admin' ? 'member' : 'admin';
    try {
      const updated = await setMemberRole(
        session.server,
        session.roomId,
        member.sessionId,
        nextRole,
        authAdminToken
      );
      if (updated) {
        setMembers((prev) => prev.map((m) => (m.sessionId === updated.sessionId ? updated : m)));
      }
      showNotice(
        'info',
        nextRole === 'admin'
          ? `${member.nick} is now a group admin.`
          : `${member.nick} was changed to member.`
      );
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Failed to update member role.');
    }
  };

  const handleToggleMute = async (member: RoomMember) => {
    if (!isAdmin || member.isOwner) return;
    const currentlyMuted = member.mutedUntil ? Date.parse(member.mutedUntil) > Date.now() : false;
    const minutes = currentlyMuted ? 0 : 15;
    try {
      const updated = await setMemberMute(
        session.server,
        session.roomId,
        member.sessionId,
        minutes,
        authAdminToken
      );
      if (updated) {
        setMembers((prev) => prev.map((m) => (m.sessionId === updated.sessionId ? updated : m)));
      }
      showNotice(
        'info',
        currentlyMuted
          ? `${member.nick} was unmuted.`
          : `${member.nick} was muted for 15 minutes.`
      );
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Failed to update mute status.');
    }
  };

  const handleKick = async (member: RoomMember) => {
    if (!isAdmin || member.isOwner) return;
    try {
      await removeMember(session.server, session.roomId, member.sessionId, authAdminToken);
      setMembers((prev) => prev.filter((m) => m.sessionId !== member.sessionId));
      showNotice('info', `${member.nick} was removed from the group.`);
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Failed to remove member.');
    }
  };

  const handleDeleteMessage = useCallback(
    async (msgId: string) => {
      const current = sessionRef.current;
      const canUseAdmin = current.role === 'admin' || Boolean(current.adminToken);
      const token = canUseAdmin ? (current.adminToken ?? current.memberToken) : current.memberToken;
      try {
        await deleteEncryptedMessage(current.server, current.roomId, msgId, token);
        knownMessageIdsRef.current.delete(msgId);
        revokePreviewUrl(msgId);
        setMessages((prev) => prev.filter((m) => m.id !== msgId));
      } catch (err) {
        showNotice('error', err instanceof Error ? err.message : 'Failed to delete message.');
      }
    },
    [revokePreviewUrl, showNotice]
  );

  const handleManualPurge = async () => {
    try {
      const result = await triggerPurge(
        session.server,
        session.roomId,
        isAdmin ? authAdminToken : session.memberToken
      );
      const total = result.deletedMessages + result.deletedFiles;
      showNotice(
        'info',
        total > 0
          ? `Deleted ${result.deletedMessages} expired message(s) and ${result.deletedFiles} expired file(s).`
          : 'No expired messages or files found.'
      );
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Cleanup error.');
    }
  };

  const handleSaveSettings = async (patch: {
    roomTitle?: string;
    maxFileMb: number;
    allowFiles: boolean;
    allowJoins: boolean;
    slowModeSeconds: number;
    maxMsgsPerWindow: number;
  }) => {
    let titleCiphertext: string | undefined;
    let titleIv: string | undefined;
    if (patch.roomTitle) {
      const enc = await encryptText(session.key, patch.roomTitle);
      titleCiphertext = enc.ciphertext;
      titleIv = enc.iv;
    }

    const updated = await updateRoomSettings(session.server, session.roomId, authAdminToken, {
      maxFileMb: patch.maxFileMb,
      allowFiles: patch.allowFiles,
      allowJoins: patch.allowJoins,
      slowModeSeconds: patch.slowModeSeconds,
      maxMsgsPerWindow: patch.maxMsgsPerWindow,
      titleCiphertext,
      titleIv,
    });

    if (updated.settings) setSettings(updated.settings);
    if (patch.roomTitle) {
      setRoomTitle(patch.roomTitle);
      roomTitleRef.current = patch.roomTitle;
      onRoomMetaUpdateRef.current?.(session.roomId, { title: patch.roomTitle });
      onSessionUpdatedRef.current?.({ ...sessionRef.current, roomTitle: patch.roomTitle });
    }
  };

  const handleRotatePassword = async (newPassword: string, clearMessages: boolean) => {
    const newSalt = randomSaltBase64(16);
    const derived = await deriveRoomCrypto(newPassword, newSalt, {
      extractable: sessionRef.current.rememberSession !== false,
    });
    const encTitle = await encryptText(derived.key, roomTitle);

    const updated = await rotateRoomPassword(session.server, session.roomId, authAdminToken, {
      salt: newSalt,
      passwordVerifier: derived.passwordVerifier,
      titleCiphertext: encTitle.ciphertext,
      titleIv: encTitle.iv,
      clearMessages,
    });

    const nextVersion = updated.settings?.passwordVersion ?? settings.passwordVersion + 1;
    setRoomSalt(newSalt);
    if (updated.settings) setSettings(updated.settings);
    if (clearMessages) {
      clearEpochRef.current += 1;
      knownMessageIdsRef.current.clear();
      for (const url of Object.values(previewUrlsRef.current)) URL.revokeObjectURL(url);
      setPreviewUrls({});
      setMessages([]);
    }
    setNeedsReauth(false);
    onSessionUpdatedRef.current?.({
      ...sessionRef.current,
      key: derived.key,
      salt: newSalt,
      fingerprint: derived.fingerprint,
      passwordVersion: nextVersion,
    });
  };

  const handleClearMessages = async () => {
    await clearRoomMessages(session.server, session.roomId, authAdminToken);
    clearEpochRef.current += 1;
    knownMessageIdsRef.current.clear();
    for (const url of Object.values(previewUrlsRef.current)) URL.revokeObjectURL(url);
    setPreviewUrls({});
    setMessages([]);
  };

  const handleResetLockouts = async () => {
    await resetRoomLockouts(session.server, session.roomId, authAdminToken);
  };

  const handleDestroyRoom = async () => {
    if (!isOwner) return;
    leavingSelfRef.current = true;
    await destroyRoom(session.server, session.roomId, authAdminToken);
    onExitRef.current(session.roomId, 'Group and all encrypted data have been permanently deleted.');
  };

  const handleLeaveSelf = async () => {
    if (leaving) return;
    setLeaving(true);
    leavingSelfRef.current = true;
    try {
      await leaveRoom(session.server, session.roomId, session.memberToken);
    } catch {
      // Always finish exiting locally even if the room already expired or network failed
    } finally {
      onExitRef.current(session.roomId);
    }
  };

  const visibleMessages = useMemo(
    () => messages.filter((m) => !isExpired(m.expiresAt, nowMs)),
    [messages, nowMs]
  );

  const policySummary = useMemo(() => {
    const parts = [`${members.length} ${members.length === 1 ? 'member' : 'members'}`];
    parts.push(settings.allowFiles ? `Max ${settings.maxFileMb} MB` : 'Files off');
    if (settings.slowModeSeconds > 0) parts.push(`Slow ${settings.slowModeSeconds}s`);
    if (!settings.allowJoins) parts.push('Joins locked');
    return parts.join(' · ');
  }, [members.length, settings]);

  const sidebarContent = (
    <div className="flex flex-col h-full bg-[#111114] text-[#ededef]">
      {/* Room header */}
      <div className="px-4 py-4 border-b border-[#232329] space-y-3 shrink-0">
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-semibold text-[#ededef] truncate">{roomTitle}</span>
          <button
            type="button"
            onClick={() => setSidebarOpen(false)}
            aria-label="Close sidebar"
            className="lg:hidden p-1.5 rounded-md text-[#9a9aa4] hover:text-[#ededef]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="text-[11px] text-[#6c6c76]">Group ID</p>
            <p className="text-sm font-mono tabular-nums text-[#ededef] tracking-wider">
              {formatRoomId(session.roomId)}
            </p>
          </div>
          <button
            type="button"
            onClick={handleCopyRoomId}
            aria-label="Copy 10-digit group ID"
            className="p-2 rounded-md text-[#9a9aa4] hover:text-[#ededef] hover:bg-[#1a1a20] transition-colors shrink-0"
          >
            {copiedId ? <Check className="w-4 h-4 text-[#3ea374]" /> : <Copy className="w-4 h-4" />}
          </button>
        </div>

        <div className="space-y-1.5 pt-2 border-t border-[#1e1e24] text-[11px] text-[#6c6c76]">
          <div className="flex items-center justify-between gap-2">
            <span>Fingerprint</span>
            <span className="font-mono tabular-nums text-[#9a9aa4]">{session.fingerprint}</span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span>Session</span>
            <span className="text-[#9a9aa4]">
              {session.rememberSession !== false ? 'Saved on device' : 'Memory only'}
            </span>
          </div>
        </div>
      </div>

      {/* Scrollable requests & members */}
      <div className="flex-1 overflow-y-auto px-3 py-4 space-y-5">
        {isAdmin && (
          <section className="space-y-2" aria-label="Pending join requests">
            <div className="flex items-center justify-between px-1.5">
              <h2 className="text-xs font-medium text-[#9a9aa4]">Pending requests</h2>
              <span className="text-xs font-mono tabular-nums text-[#d2943a]">
                {pendingRequests.length}
              </span>
            </div>

            {pendingRequests.length === 0 ? (
              <p className="px-1.5 text-xs text-[#6c6c76]">No pending requests.</p>
            ) : (
              <div className="divide-y divide-[#232329] border-t border-b border-[#232329]">
                {pendingRequests.map((req) => (
                  <div key={req.id} className="py-2.5 px-1.5 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-medium text-[#ededef] truncate">{req.nick}</span>
                      <span className="text-[11px] font-mono tabular-nums text-[#6c6c76]">
                        {formatClockTime(req.createdAt)}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleDecision(req, 'approved')}
                        aria-label={`Approve ${req.nick}`}
                        className="h-7 inline-flex items-center justify-center gap-1 rounded-md bg-[#ededef] hover:bg-white text-[#0c0c0e] text-xs font-semibold transition-colors whitespace-nowrap"
                      >
                        <Check className="w-3.5 h-3.5" aria-hidden="true" />
                        Approve
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDecision(req, 'rejected')}
                        aria-label={`Reject ${req.nick}`}
                        className="h-7 inline-flex items-center justify-center gap-1 rounded-md bg-[#17171b] border border-[#2a2a32] hover:border-[#d85c5c] hover:text-[#f0b4b4] text-xs text-[#9a9aa4] transition-colors whitespace-nowrap"
                      >
                        <UserX className="w-3.5 h-3.5" aria-hidden="true" />
                        Reject
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {/* Active members */}
        <section className="space-y-1.5" aria-label="Group members">
          <div className="flex items-center justify-between px-1.5">
            <h2 className="text-xs font-medium text-[#9a9aa4]">Members</h2>
            <span className="text-xs font-mono tabular-nums text-[#6c6c76]">{members.length}</span>
          </div>
          <ul className="space-y-0.5">
            {members.map((member) => {
              const isSelf = member.sessionId === session.sessionId;
              const isMuted = Boolean(member.mutedUntil && Date.parse(member.mutedUntil) > nowMs);
              const canManageMember =
                isAdmin &&
                !isSelf &&
                !member.isOwner &&
                (member.role !== 'admin' || isOwner);

              return (
                <li
                  key={member.sessionId}
                  className="group flex items-center justify-between gap-2 px-1.5 py-2 rounded-md hover:bg-[#17171b] transition-colors"
                >
                  <div className="min-w-0 flex items-center gap-2">
                    <span className="w-6 h-6 rounded-md bg-[#1c1c23] border border-[#282832] text-[10px] font-semibold text-[#c9c9d1] flex items-center justify-center shrink-0">
                      {getNickInitials(member.nick)}
                    </span>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="text-sm text-[#ededef] truncate">{member.nick}</span>
                        {isSelf && <span className="text-[11px] text-[#6c6c76] shrink-0">you</span>}
                      </div>
                      {(member.role === 'admin' || isMuted) && (
                        <div className="flex items-center gap-1.5 text-[11px] text-[#6c6c76]">
                          {member.role === 'admin' && (
                            <span className="text-[#9a9aa4]">
                              {member.isOwner ? 'founder' : 'admin'}
                            </span>
                          )}
                          {isMuted && <span className="text-[#d2943a]">muted</span>}
                        </div>
                      )}
                    </div>
                  </div>

                  {canManageMember && (
                    <div className="flex items-center gap-0.5 shrink-0 opacity-75 group-hover:opacity-100">
                      <button
                        type="button"
                        onClick={() => handleToggleRole(member)}
                        title={member.role === 'admin' ? 'Remove admin role' : 'Make admin'}
                        aria-label={member.role === 'admin' ? `Demote ${member.nick}` : `Make ${member.nick} admin`}
                        className="p-1.5 rounded text-[#6c6c76] hover:text-[#ededef] hover:bg-[#232329] transition-colors"
                      >
                        {member.role === 'admin' ? (
                          <ShieldOff className="w-3.5 h-3.5" />
                        ) : (
                          <Shield className="w-3.5 h-3.5" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleToggleMute(member)}
                        title={isMuted ? 'Unmute member' : 'Mute for 15 minutes'}
                        aria-label={isMuted ? `Unmute ${member.nick}` : `Mute ${member.nick}`}
                        className={`p-1.5 rounded transition-colors ${
                          isMuted
                            ? 'text-[#d2943a] hover:text-[#ededef] hover:bg-[#232329]'
                            : 'text-[#6c6c76] hover:text-[#d2943a] hover:bg-[#232329]'
                        }`}
                      >
                        {isMuted ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleKick(member)}
                        title="Remove from group"
                        aria-label={`Remove ${member.nick}`}
                        className="p-1.5 rounded text-[#6c6c76] hover:text-[#d85c5c] hover:bg-[#232329] transition-colors"
                      >
                        <UserMinus className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      </div>

      {/* Bottom controls */}
      <div className="p-3 border-t border-[#232329] space-y-2 shrink-0">
        {isAdmin && (
          <button
            type="button"
            onClick={() => {
              setSidebarOpen(false);
              setSettingsOpen(true);
            }}
            className="w-full h-9 px-3 inline-flex items-center gap-2 rounded-md border border-[#2a2a32] bg-[#17171b] hover:border-[#40404c] text-xs font-medium text-[#ededef] transition-colors"
          >
            <Settings className="w-3.5 h-3.5" aria-hidden="true" />
            Group settings
          </button>
        )}
        <button
          type="button"
          disabled={leaving}
          onClick={() => void handleLeaveSelf()}
          className="w-full h-9 px-3 inline-flex items-center gap-2 rounded-md text-xs font-medium text-[#9a9aa4] hover:text-[#f0b4b4] hover:bg-[#d85c5c]/10 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
        >
          <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
          {leaving ? 'Leaving...' : 'Leave this group'}
        </button>
      </div>
    </div>
  );

  return (
    <div className="flex-1 flex min-w-0 h-full overflow-hidden bg-[#0c0c0e] text-[#ededef]">
      {/* Desktop room sidebar */}
      <aside className="hidden lg:block w-[264px] border-r border-[#232329] shrink-0 h-full">
        {sidebarContent}
      </aside>

      {/* Mobile sidebar drawer */}
      {sidebarOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div className="w-[272px] max-w-[85vw] h-full border-r border-[#232329] shrink-0">
            {sidebarContent}
          </div>
          <div className="flex-1 bg-black/70" onClick={() => setSidebarOpen(false)} aria-hidden="true" />
        </div>
      )}

      {/* Full-width main chat pane */}
      <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden">
        {/* Top bar */}
        <header className="h-14 px-4 sm:px-6 lg:px-7 border-b border-[#232329] bg-[#0c0c0e] flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              aria-label="Open group panel"
              className="lg:hidden p-2 -ml-1 rounded-md text-[#9a9aa4] hover:text-[#ededef] hover:bg-[#17171b]"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-baseline gap-2.5 min-w-0">
              <h1 className="text-sm sm:text-[15px] font-semibold text-[#ededef] truncate">
                {roomTitle}
              </h1>
              <span className="hidden md:inline text-xs text-[#6c6c76] truncate whitespace-nowrap tabular-nums">
                {policySummary}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {isAdmin && pendingRequests.length > 0 && (
              <button
                type="button"
                onClick={() => setSidebarOpen(true)}
                className="lg:hidden h-8 px-2.5 rounded-md bg-[#d2943a]/15 text-[#e6b364] text-xs font-medium whitespace-nowrap tabular-nums"
              >
                {pendingRequests.length} pending
              </button>
            )}
            {isAdmin && (
              <button
                type="button"
                onClick={() => setSettingsOpen(true)}
                aria-label="Open group settings"
                className="h-8 px-3 inline-flex items-center gap-1.5 rounded-md border border-[#232329] hover:border-[#3a3a45] text-xs text-[#9a9aa4] hover:text-[#ededef] transition-colors whitespace-nowrap shrink-0"
              >
                <Settings className="w-3.5 h-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Settings</span>
              </button>
            )}
            <button
              type="button"
              onClick={handleManualPurge}
              className="h-8 px-3 inline-flex items-center gap-1.5 rounded-md border border-[#232329] hover:border-[#3a3a45] text-xs text-[#9a9aa4] hover:text-[#ededef] transition-colors whitespace-nowrap shrink-0"
            >
              <Clock className="w-3.5 h-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Purge expired</span>
            </button>
          </div>
        </header>

        {/* Inline notice banner */}
        {notice && (
          <div
            role={notice.kind === 'error' ? 'alert' : 'status'}
            className={`px-4 sm:px-6 lg:px-7 py-2 text-xs border-b border-[#232329] flex items-center justify-between gap-4 shrink-0 ${
              notice.kind === 'error'
                ? 'bg-[#d85c5c]/10 text-[#f0b4b4]'
                : 'bg-[#17171b] text-[#ededef]'
            }`}
          >
            <span>{notice.text}</span>
            <button
              type="button"
              onClick={() => setNotice(null)}
              aria-label="Close notification"
              className="p-0.5 text-[#9a9aa4] hover:text-[#ededef]"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Full-width asymmetric chat stream */}
        <main
          ref={streamRef}
          className="flex-1 overflow-y-auto px-4 sm:px-6 lg:px-8 py-5 w-full"
          aria-label="Encrypted message stream"
        >
          {loading ? (
            <div className="space-y-4 py-2">
              <div className="flex flex-col items-start gap-2">
                <div className="h-3 w-24 rounded bg-[#17171b]" />
                <div className="h-12 w-72 rounded-2xl rounded-bl-sm bg-[#15151a]" />
              </div>
              <div className="flex flex-col items-end gap-2">
                <div className="h-11 w-64 rounded-2xl rounded-br-sm bg-[#23232a]" />
              </div>
            </div>
          ) : visibleMessages.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center gap-3 py-16">
              <Lock className="w-5 h-5 text-[#6c6c76]" aria-hidden="true" />
              <div className="space-y-1.5 max-w-md">
                <p className="text-sm font-medium text-[#ededef]">No messages yet</p>
                <p className="text-xs leading-relaxed text-[#9a9aa4]">
                  Share the Group ID (
                  <span className="font-mono text-[#ededef] tabular-nums">
                    {formatRoomId(session.roomId)}
                  </span>
                  ) and password. Messages and files auto-delete after 24 hours.
                </p>
              </div>
            </div>
          ) : (
            <div className="w-full space-y-1.5">
              {visibleMessages.map((msg, idx) => {
                const isOwn = msg.senderSessionId === session.sessionId;
                const prev = idx > 0 ? visibleMessages[idx - 1] : null;
                const sameSenderAsPrev =
                  prev !== null &&
                  prev.senderSessionId === msg.senderSessionId &&
                  Math.abs(Date.parse(msg.createdAt) - Date.parse(prev.createdAt)) < GROUP_WINDOW_MS;
                const expiring = isExpiringSoon(msg.expiresAt, nowMs);
                const remainingTtl = formatRemainingTtl(msg.expiresAt, nowMs);
                const canDelete = isOwn || isAdmin;
                const previewUrl = previewUrls[msg.id];
                const isSenderAdmin = adminSessionIds.has(msg.senderSessionId);

                return (
                  <ChatMessageItem
                    key={msg.id}
                    msg={msg}
                    isOwn={isOwn}
                    sameSenderAsPrev={sameSenderAsPrev}
                    canDelete={canDelete}
                    isSenderAdmin={isSenderAdmin}
                    expiring={expiring}
                    remainingTtl={remainingTtl}
                    previewUrl={previewUrl}
                    isDownloading={downloadingFileId === msg.id}
                    onDelete={handleDeleteMessage}
                    onDownload={handleDownloadFile}
                  />
                );
              })}
            </div>
          )}
          <div ref={bottomRef} />
        </main>

        {/* Password rotation unlock bar OR full-width desktop composer */}
        {needsReauth ? (
          <footer className="border-t border-[#3a3326] bg-[#16130e] px-4 sm:px-6 lg:px-8 py-4 shrink-0">
            <form
              onSubmit={handleReauthSubmit}
              className="flex flex-col sm:flex-row sm:items-center gap-3 w-full"
            >
              <div className="flex items-center gap-2 text-xs text-[#e3c794] shrink-0">
                <KeyRound className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>Admin changed the group password. Enter the new password to continue:</span>
              </div>
              <div className="flex items-center gap-2 flex-1 min-w-0">
                <input
                  type="password"
                  value={reauthPassword}
                  onChange={(e) => setReauthPassword(e.target.value)}
                  placeholder="New group password"
                  className="flex-1 h-9 px-3 rounded-md bg-[#0c0c0e] border border-[#3a3326] text-sm text-[#ededef] focus:border-[#d2943a] focus:outline-none min-w-0"
                />
                <button
                  type="submit"
                  disabled={reauthBusy || !reauthPassword}
                  className="h-9 px-4 rounded-md bg-[#ededef] hover:bg-white disabled:opacity-50 text-[#0c0c0e] text-xs font-semibold whitespace-nowrap shrink-0"
                >
                  {reauthBusy ? 'Unlocking...' : 'Unlock'}
                </button>
              </div>
            </form>
            {reauthError && <p className="mt-2 text-xs text-[#f0b4b4]">{reauthError}</p>}
          </footer>
        ) : (
          <footer className="border-t border-[#232329] bg-[#0c0c0e] px-4 sm:px-6 lg:px-8 py-3 shrink-0 w-full">
            <form onSubmit={handleFormSubmit} className="flex items-end gap-2.5 w-full">
              <input
                ref={fileInputRef}
                type="file"
                onChange={handleFileChange}
                className="hidden"
                aria-label="Choose encrypted file"
              />
              <button
                type="button"
                disabled={uploadingFile || !settings.allowFiles || cooldownRemainingSec > 0}
                onClick={() => fileInputRef.current?.click()}
                aria-label="Attach encrypted file"
                title={
                  settings.allowFiles
                    ? `Attach file (max ${settings.maxFileMb} MB)`
                    : 'File uploads disabled by admin'
                }
                className="h-10 w-10 inline-flex items-center justify-center rounded-lg border border-[#26262e] bg-[#111114] text-[#9a9aa4] hover:text-[#ededef] hover:border-[#3a3a45] disabled:opacity-40 disabled:cursor-not-allowed transition-colors shrink-0"
              >
                <Paperclip className="w-4 h-4" />
              </button>

              <textarea
                ref={textareaRef}
                rows={1}
                value={draft}
                maxLength={MAX_MESSAGE_LENGTH}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={handleTextareaKeyDown}
                placeholder={
                  cooldownRemainingSec > 0
                    ? selfMutedUntilMs > nowMs
                      ? `Muted by admin (${cooldownRemainingSec}s remaining)...`
                      : `Please wait ${cooldownRemainingSec}s before sending...`
                    : uploadingFile
                      ? 'Encrypting and uploading file...'
                      : 'Write an encrypted message... (Enter to send, Shift+Enter for new line)'
                }
                aria-label="Encrypted message text"
                className="flex-1 min-h-[40px] max-h-[140px] px-3.5 py-2.5 rounded-lg bg-[#111114] border border-[#26262e] text-sm leading-snug text-[#ededef] placeholder:text-[#6c6c76] focus:border-[#6c6c76] focus:outline-none transition-colors min-w-0 resize-none"
              />

              <button
                type="submit"
                disabled={sending || !draft.trim() || cooldownRemainingSec > 0}
                aria-label="Send message"
                className="h-10 px-4 inline-flex items-center justify-center gap-2 rounded-lg bg-[#ededef] hover:bg-white disabled:opacity-40 disabled:cursor-not-allowed text-[#0c0c0e] font-semibold text-sm transition-colors shrink-0 whitespace-nowrap tabular-nums"
              >
                <Send className="w-4 h-4" aria-hidden="true" />
                <span className="hidden sm:inline">
                  {cooldownRemainingSec > 0 ? `Wait ${cooldownRemainingSec}s` : 'Send'}
                </span>
              </button>
            </form>
          </footer>
        )}
      </div>

      {/* Admin Settings Modal */}
      {isAdmin && (
        <RoomSettingsModal
          open={settingsOpen}
          roomTitle={roomTitle}
          settings={settings}
          isOwner={isOwner}
          onClose={() => setSettingsOpen(false)}
          onSaveSettings={handleSaveSettings}
          onRotatePassword={handleRotatePassword}
          onClearMessages={handleClearMessages}
          onResetLockouts={handleResetLockouts}
          onDestroyRoom={handleDestroyRoom}
        />
      )}
    </div>
  );
}
