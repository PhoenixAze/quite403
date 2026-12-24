import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Clock,
  Copy,
  Download,
  FileText,
  Lock,
  LogOut,
  Menu,
  Paperclip,
  Send,
  Shield,
  Trash2,
  UserMinus,
  UserX,
  X,
} from 'lucide-react';
import type {
  ActiveSession,
  ChatMessageView,
  DecryptedMessagePayload,
  EncryptedMessageRecord,
  JoinRequestRecord,
  RoomMember,
} from '../types';
import {
  decideJoinRequest,
  deleteEncryptedMessage,
  destroyRoom,
  downloadEncryptedFile,
  fetchMembers,
  fetchMessages,
  fetchPendingRequests,
  lookupRoom,
  removeMember,
  sendEncryptedMessage,
  subscribeToRoom,
  triggerPurge,
  uploadEncryptedFile,
} from '../lib/chatBackend';
import { copyTextToClipboard } from '../lib/clipboard';
import { decryptBytes, decryptText, encryptBytes, encryptText } from '../lib/crypto';
import {
  formatClockTime,
  formatRemainingTtl,
  isExpired,
  isExpiringSoon,
} from '../lib/ttl';
import {
  formatBytes,
  formatRoomId,
  MAX_MESSAGE_LENGTH,
  MAX_RELAY_FILE_BYTES,
  MAX_SUPABASE_FILE_BYTES,
  sanitizeFileName,
} from '../lib/validation';

interface ChatRoomViewProps {
  session: ActiveSession;
  onExit: (reason?: string) => void;
}

export function ChatRoomView({ session, onExit }: ChatRoomViewProps) {
  const [messages, setMessages] = useState<ChatMessageView[]>([]);
  const [members, setMembers] = useState<RoomMember[]>([]);
  const [pendingRequests, setPendingRequests] = useState<JoinRequestRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [uploadingFile, setUploadingFile] = useState(false);
  const [downloadingFileId, setDownloadingFileId] = useState<string | null>(null);
  const [previewUrls, setPreviewUrls] = useState<Record<string, string>>({});
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [copiedId, setCopiedId] = useState(false);
  const [confirmDestroy, setConfirmDestroy] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'info' | 'error'; text: string } | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const previewUrlsRef = useRef<Record<string, string>>({});
  const noticeTimerRef = useRef<number | null>(null);

  const isAdmin = session.role === 'admin' && Boolean(session.adminToken);
  const maxFileBytes = session.server.mode === 'relay' ? MAX_RELAY_FILE_BYTES : MAX_SUPABASE_FILE_BYTES;

  useEffect(() => {
    previewUrlsRef.current = previewUrls;
  }, [previewUrls]);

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
    }, 4000);
  }, []);

  const decryptMessageRecord = useCallback(
    async (record: EncryptedMessageRecord): Promise<ChatMessageView> => {
      try {
        const plainJson = await decryptText(session.key, record.ciphertext, record.iv);
        const parsed = JSON.parse(plainJson) as DecryptedMessagePayload;
        return {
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
      } catch {
        return {
          id: record.id,
          senderSessionId: record.senderSessionId,
          senderNick: 'Unknown',
          messageType: record.messageType,
          text: 'This message could not be decrypted (key mismatch).',
          fileId: record.fileId,
          createdAt: record.createdAt,
          expiresAt: record.expiresAt,
          decryptFailed: true,
        };
      }
    },
    [session.key]
  );

  // Revoke decrypted image object URLs and clear notice timers on unmount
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

  // Tick every second to update live 24h TTL countdowns and drop expired items from UI
  useEffect(() => {
    const timer = setInterval(() => {
      const current = Date.now();
      setNowMs(current);
      setMessages((prev) => {
        const expired = prev.filter((m) => isExpired(m.expiresAt, current));
        if (expired.length === 0) return prev;
        for (const msg of expired) {
          if (previewUrlsRef.current[msg.id]) {
            revokePreviewUrl(msg.id);
          }
        }
        return prev.filter((m) => !isExpired(m.expiresAt, current));
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [revokePreviewUrl]);

  // Initial load + real-time subscription + session validity check on restore
  useEffect(() => {
    let active = true;

    async function syncRoomState(showLoader: boolean) {
      if (showLoader) setLoading(true);
      try {
        const existingRoom = await lookupRoom(session.server, session.roomId);
        if (!active) return;
        if (!existingRoom) {
          onExit('This group no longer exists or has been deleted.');
          return;
        }

        const [rawMessages, initialMembers] = await Promise.all([
          fetchMessages(session.server, session.roomId, session.memberToken),
          fetchMembers(session.server, session.roomId, session.memberToken),
        ]);
        if (!active) return;

        if (!initialMembers.some((m) => m.sessionId === session.sessionId)) {
          onExit('You are no longer a member of this group. Encryption key cleared.');
          return;
        }

        const decrypted = await Promise.all(
          rawMessages.filter((m) => !isExpired(m.expiresAt)).map(decryptMessageRecord)
        );
        if (!active) return;
        setMessages(decrypted);
        setMembers(initialMembers);

        if (isAdmin && session.adminToken) {
          const reqs = await fetchPendingRequests(
            session.server,
            session.roomId,
            session.adminToken
          );
          if (active) setPendingRequests(reqs);
        }
      } catch (err) {
        if (active) {
          showNotice('error', err instanceof Error ? err.message : 'Failed to load group data.');
        }
      } finally {
        if (active && showLoader) setLoading(false);
      }
    }

    void syncRoomState(true);

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void syncRoomState(false);
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    // Supabase mode enforces default-deny RLS with token-verified RPCs, so sync every 3s while visible
    const syncTimer =
      session.server.mode === 'supabase'
        ? window.setInterval(() => {
            if (document.visibilityState === 'visible') {
              void syncRoomState(false);
            }
          }, 3000)
        : null;

    const unsubscribe = subscribeToRoom(
      session.server,
      session.roomId,
      { token: session.adminToken ?? session.memberToken },
      {
        onMessageCreated: (record) => {
          if (isExpired(record.expiresAt)) return;
          void decryptMessageRecord(record).then((view) => {
            if (!active) return;
            setMessages((prev) => {
              if (prev.some((m) => m.id === view.id)) return prev;
              return [...prev, view];
            });
          });
        },
        onMessageDeleted: (id) => {
          if (!active) return;
          revokePreviewUrl(id);
          setMessages((prev) => prev.filter((m) => m.id !== id));
        },
        onMessagesPurged: (ids) => {
          if (!active) return;
          const idSet = new Set(ids);
          for (const id of ids) revokePreviewUrl(id);
          setMessages((prev) => prev.filter((m) => !idSet.has(m.id)));
        },
        onJoinRequestCreated: (req) => {
          if (!active || !isAdmin || req.status !== 'pending') return;
          setPendingRequests((prev) => {
            if (prev.some((r) => r.id === req.id)) return prev;
            return [...prev, req];
          });
          showNotice('info', `${req.nick} is waiting for approval to join.`);
        },
        onJoinRequestUpdated: ({ id, status }) => {
          if (!active || !isAdmin) return;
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
        onMemberRemoved: (sessionId) => {
          if (!active) return;
          if (sessionId === session.sessionId) {
            onExit('The admin removed you from this group. Encryption key cleared.');
            return;
          }
          setMembers((prev) => prev.filter((m) => m.sessionId !== sessionId));
        },
        onRoomDestroyed: () => {
          if (!active) return;
          onExit('This group was permanently deleted by the admin.');
        },
      }
    );

    return () => {
      active = false;
      if (syncTimer !== null) window.clearInterval(syncTimer);
      document.removeEventListener('visibilitychange', handleVisibility);
      unsubscribe();
    };
  }, [session, isAdmin, decryptMessageRecord, onExit, revokePreviewUrl, showNotice]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length]);

  const handleCopyRoomId = async () => {
    const ok = await copyTextToClipboard(session.roomId);
    if (ok) {
      setCopiedId(true);
      window.setTimeout(() => setCopiedId(false), 1800);
    } else {
      showNotice('error', 'Could not copy to clipboard.');
    }
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text || sending) return;
    if (text.length > MAX_MESSAGE_LENGTH) {
      showNotice('error', `Messages can be at most ${MAX_MESSAGE_LENGTH} characters.`);
      return;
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

      setDraft('');
      setMessages((prev) => {
        if (prev.some((m) => m.id === record.id)) return prev;
        return [
          ...prev,
          {
            id: record.id,
            senderSessionId: record.senderSessionId,
            senderNick: session.nick,
            messageType: 'text',
            text,
            fileId: null,
            createdAt: record.createdAt,
            expiresAt: record.expiresAt,
          },
        ];
      });
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Failed to send message.');
    } finally {
      setSending(false);
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (file.size <= 0) {
      showNotice('error', 'Cannot send an empty file.');
      return;
    }
    if (file.size > maxFileBytes) {
      showNotice('error', `File exceeds the size limit (max ${formatBytes(maxFileBytes)}).`);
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

      setMessages((prev) => {
        if (prev.some((m) => m.id === record.id)) return prev;
        return [
          ...prev,
          {
            id: record.id,
            senderSessionId: record.senderSessionId,
            senderNick: session.nick,
            messageType: 'file',
            text: cleanName,
            fileId: uploaded.fileId,
            fileMeta: metaObj,
            createdAt: record.createdAt,
            expiresAt: record.expiresAt,
          },
        ];
      });
      showNotice('info', 'File encrypted on device and sent (auto-deletes after 24 hours).');
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Failed to upload file.');
    } finally {
      setUploadingFile(false);
    }
  };

  const handleDownloadFile = async (msg: ChatMessageView) => {
    if (!msg.fileId) return;
    setDownloadingFileId(msg.id);
    try {
      const encFile = await downloadEncryptedFile(
        session.server,
        session.roomId,
        msg.fileId,
        session.memberToken
      );
      const plainBytes = await decryptBytes(session.key, encFile.encryptedData, encFile.iv);
      const metaJson = await decryptText(session.key, encFile.metaCiphertext, encFile.metaIv);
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
  };

  const handleDecision = async (req: JoinRequestRecord, decision: 'approved' | 'rejected') => {
    if (!session.adminToken) return;
    try {
      await decideJoinRequest(session.server, session.roomId, req.id, decision, session.adminToken);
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

  const handleKick = async (member: RoomMember) => {
    if (!session.adminToken) return;
    try {
      await removeMember(session.server, session.roomId, member.sessionId, session.adminToken);
      setMembers((prev) => prev.filter((m) => m.sessionId !== member.sessionId));
      showNotice('info', `${member.nick} was removed from the group.`);
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Failed to remove member.');
    }
  };

  const handleDeleteMessage = async (msgId: string) => {
    try {
      await deleteEncryptedMessage(
        session.server,
        session.roomId,
        msgId,
        session.adminToken ?? session.memberToken
      );
      revokePreviewUrl(msgId);
      setMessages((prev) => prev.filter((m) => m.id !== msgId));
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Failed to delete message.');
    }
  };

  const handleManualPurge = async () => {
    try {
      const result = await triggerPurge(
        session.server,
        session.roomId,
        session.adminToken ?? session.memberToken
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

  const handleDestroyRoom = async () => {
    if (!session.adminToken) return;
    try {
      await destroyRoom(session.server, session.roomId, session.adminToken);
      onExit('Group and all encrypted data have been permanently deleted.');
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Failed to delete group.');
    }
  };

  const visibleMessages = useMemo(
    () => messages.filter((m) => !isExpired(m.expiresAt, nowMs)),
    [messages, nowMs]
  );

  const sidebarContent = (
    <div className="flex flex-col h-full bg-[#111114] text-[#ededef]">
      {/* Room header */}
      <div className="px-5 py-4 border-b border-[#232329] space-y-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-semibold text-[#ededef] truncate">{session.roomTitle}</span>
          <button
            type="button"
            onClick={() => setSidebarOpen(false)}
            aria-label="Close sidebar"
            className="lg:hidden p-1.5 rounded-md text-[#9a9aa4] hover:text-[#ededef]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex items-center justify-between gap-2 pt-0.5">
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

        <div className="flex items-center justify-between text-[11px] text-[#6c6c76] pt-2 border-t border-[#1e1e24]">
          <span>Fingerprint</span>
          <span className="font-mono tabular-nums text-[#9a9aa4]">{session.fingerprint}</span>
        </div>
      </div>

      {/* Scrollable admin requests & members */}
      <div className="flex-1 overflow-y-auto px-4 py-5 space-y-6">
        {/* Pending Join Requests (Admin only) */}
        {isAdmin && (
          <section className="space-y-2.5" aria-label="Pending join requests">
            <div className="flex items-center justify-between px-1">
              <h2 className="text-xs font-medium text-[#9a9aa4]">Pending requests</h2>
              <span className="text-xs font-mono tabular-nums text-[#d2943a]">
                {pendingRequests.length}
              </span>
            </div>

            {pendingRequests.length === 0 ? (
              <p className="px-1 text-xs text-[#6c6c76]">No pending requests right now.</p>
            ) : (
              <div className="divide-y divide-[#232329] border-t border-b border-[#232329]">
                {pendingRequests.map((req) => (
                  <div key={req.id} className="py-3 px-1 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-medium text-[#ededef] truncate">{req.nick}</span>
                      <span className="text-[11px] font-mono tabular-nums text-[#6c6c76]">
                        {formatClockTime(req.createdAt)}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => handleDecision(req, 'approved')}
                        aria-label={`Approve ${req.nick}`}
                        className="h-8 inline-flex items-center justify-center gap-1 rounded-md bg-[#ededef] hover:bg-white text-[#0c0c0e] text-xs font-semibold transition-colors whitespace-nowrap"
                      >
                        <Check className="w-3.5 h-3.5" aria-hidden="true" />
                        Approve
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDecision(req, 'rejected')}
                        aria-label={`Reject ${req.nick}'s request`}
                        className="h-8 inline-flex items-center justify-center gap-1 rounded-md bg-[#17171b] border border-[#2a2a32] hover:border-[#d85c5c] hover:text-[#f0b4b4] text-xs text-[#9a9aa4] transition-colors whitespace-nowrap"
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
        <section className="space-y-2" aria-label="Group members">
          <div className="flex items-center justify-between px-1">
            <h2 className="text-xs font-medium text-[#9a9aa4]">Members</h2>
            <span className="text-xs font-mono tabular-nums text-[#6c6c76]">{members.length}</span>
          </div>
          <ul className="space-y-0.5">
            {members.map((member) => {
              const isSelf = member.sessionId === session.sessionId;
              return (
                <li
                  key={member.sessionId}
                  className="flex items-center justify-between gap-2 px-1.5 py-2 rounded-md hover:bg-[#17171b] transition-colors"
                >
                  <div className="min-w-0 flex items-center gap-2">
                    <span className="text-sm text-[#ededef] truncate">{member.nick}</span>
                    {member.role === 'admin' && (
                      <span className="inline-flex items-center gap-1 text-[11px] text-[#9a9aa4] shrink-0">
                        <Shield className="w-3 h-3 text-[#6c6c76]" aria-hidden="true" />
                        admin
                      </span>
                    )}
                    {isSelf && <span className="text-[11px] text-[#6c6c76] shrink-0">you</span>}
                  </div>
                  {isAdmin && member.role !== 'admin' && (
                    <button
                      type="button"
                      onClick={() => handleKick(member)}
                      aria-label={`Remove ${member.nick} from group`}
                      className="p-1.5 rounded-md text-[#6c6c76] hover:text-[#d85c5c] transition-colors shrink-0"
                    >
                      <UserMinus className="w-3.5 h-3.5" />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      </div>

      {/* Bottom utility actions */}
      <div className="p-4 border-t border-[#232329] space-y-2">
        {isAdmin && !confirmDestroy && (
          <button
            type="button"
            onClick={() => setConfirmDestroy(true)}
            className="w-full h-9 px-3 inline-flex items-center gap-2 rounded-md text-xs text-[#d85c5c] hover:bg-[#d85c5c]/10 transition-colors"
          >
            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
            Delete group permanently
          </button>
        )}

        {isAdmin && confirmDestroy && (
          <div className="rounded-md border border-[#d85c5c]/40 bg-[#d85c5c]/10 p-2.5 space-y-2">
            <p className="text-[11px] text-[#f0b4b4]">All messages and files will be permanently deleted.</p>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={handleDestroyRoom}
                className="h-8 rounded-md bg-[#d85c5c] hover:bg-[#e16b6b] text-white text-xs font-medium"
              >
                Confirm
              </button>
              <button
                type="button"
                onClick={() => setConfirmDestroy(false)}
                className="h-8 rounded-md bg-[#17171b] text-[#ededef] text-xs"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        <button
          type="button"
          onClick={() => onExit()}
          className="w-full h-9 px-3 inline-flex items-center gap-2 rounded-md border border-[#2a2a32] bg-[#17171b] hover:border-[#3a3a45] text-xs font-medium text-[#ededef] transition-colors"
        >
          <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
          Exit and clear key
        </button>
      </div>
    </div>
  );

  return (
    <div className="h-dvh bg-[#0c0c0e] text-[#ededef] flex overflow-hidden">
      {/* Desktop sidebar */}
      <aside className="hidden lg:block w-[272px] border-r border-[#232329] shrink-0 h-full">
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

      {/* Main chat column */}
      <div className="flex-1 flex flex-col min-w-0 h-full">
        {/* Top bar */}
        <header className="h-14 px-4 sm:px-6 border-b border-[#232329] bg-[#0c0c0e] flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              aria-label="Open sidebar"
              className="lg:hidden p-2 -ml-1 rounded-md text-[#9a9aa4] hover:text-[#ededef] hover:bg-[#17171b]"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-baseline gap-2.5 min-w-0">
              <h1 className="text-sm sm:text-[15px] font-semibold text-[#ededef] truncate">
                {session.roomTitle}
              </h1>
              <span className="hidden sm:inline text-xs text-[#6c6c76] truncate whitespace-nowrap">
                {members.length} {members.length === 1 ? 'member' : 'members'} · 24h auto-delete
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
                {pendingRequests.length} {pendingRequests.length === 1 ? 'request' : 'requests'}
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
            className={`px-4 sm:px-6 py-2 text-xs border-b border-[#232329] flex items-center justify-between gap-4 shrink-0 ${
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

        {/* Flat timeline message stream */}
        <main className="flex-1 overflow-y-auto px-4 sm:px-6 py-4" aria-label="Encrypted message stream">
          {loading ? (
            <div className="space-y-4 max-w-2xl py-2">
              <div className="space-y-2">
                <div className="h-3 w-28 rounded bg-[#17171b]" />
                <div className="h-4 w-2/3 rounded bg-[#17171b]" />
              </div>
              <div className="space-y-2">
                <div className="h-3 w-24 rounded bg-[#17171b]" />
                <div className="h-4 w-1/2 rounded bg-[#17171b]" />
              </div>
            </div>
          ) : visibleMessages.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center gap-3 py-16">
              <Lock className="w-5 h-5 text-[#6c6c76]" aria-hidden="true" />
              <div className="space-y-1.5 max-w-sm">
                <p className="text-sm font-medium text-[#ededef]">No messages yet</p>
                <p className="text-xs leading-relaxed text-[#9a9aa4]">
                  Share the Group ID (<span className="font-mono text-[#ededef] tabular-nums">{formatRoomId(session.roomId)}</span>) and password. Every message and file sent here is automatically deleted after 24 hours.
                </p>
              </div>
            </div>
          ) : (
            <div className="divide-y divide-[#1a1a1f] max-w-3xl">
              {visibleMessages.map((msg) => {
                const isOwn = msg.senderSessionId === session.sessionId;
                const expiring = isExpiringSoon(msg.expiresAt, nowMs);
                const canDelete = isOwn || isAdmin;
                const previewUrl = previewUrls[msg.id];

                return (
                  <article
                    key={msg.id}
                    data-testid="chat-message"
                    className={`group py-3.5 px-3 -mx-3 rounded-md space-y-1 transition-colors ${
                      isOwn ? 'bg-[#121216]' : 'hover:bg-[#101013]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-4 text-xs">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className={`font-semibold truncate ${isOwn ? 'text-[#ededef]' : 'text-[#c9c9d1]'}`}>
                          {msg.senderNick}
                        </span>
                        {isOwn && <span className="text-[11px] text-[#6c6c76] shrink-0">you</span>}
                        <span aria-hidden="true" className="text-[#4a4a54]">·</span>
                        <time className="font-mono tabular-nums text-[11px] text-[#6c6c76]">
                          {formatClockTime(msg.createdAt)}
                        </time>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span
                          className={`font-mono tabular-nums text-[11px] ${
                            expiring ? 'text-[#d2943a]' : 'text-[#6c6c76]'
                          }`}
                          title="Time remaining until 24-hour auto-deletion"
                        >
                          {formatRemainingTtl(msg.expiresAt, nowMs)}
                        </span>
                        {canDelete && (
                          <button
                            type="button"
                            onClick={() => handleDeleteMessage(msg.id)}
                            aria-label="Delete message now"
                            className="p-1 rounded text-[#6c6c76] opacity-50 group-hover:opacity-100 hover:text-[#d85c5c] transition-colors"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>

                    {msg.messageType === 'text' ? (
                      <p
                        className={`text-sm leading-relaxed whitespace-pre-wrap break-words ${
                          msg.decryptFailed ? 'text-[#d2943a] italic' : 'text-[#e2e2e6]'
                        }`}
                      >
                        {msg.text}
                      </p>
                    ) : (
                      <div className="space-y-2.5 pt-1">
                        <div className="inline-flex max-w-md w-full items-center justify-between gap-4 rounded-md bg-[#17171b] px-3.5 py-2.5">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <FileText className="w-4 h-4 text-[#9a9aa4] shrink-0" aria-hidden="true" />
                            <div className="min-w-0">
                              <p className="text-xs font-medium text-[#ededef] truncate">
                                {msg.fileMeta?.name ?? msg.text}
                              </p>
                              <p className="text-[11px] text-[#6c6c76] font-mono tabular-nums">
                                Encrypted file
                                {msg.fileMeta ? ` · ${formatBytes(msg.fileMeta.size)}` : ''}
                              </p>
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={downloadingFileId === msg.id}
                            onClick={() => handleDownloadFile(msg)}
                            className="h-8 px-3 inline-flex items-center gap-1.5 rounded-md border border-[#2a2a32] bg-[#0c0c0e] hover:border-[#4a4a56] text-xs text-[#ededef] transition-colors shrink-0 whitespace-nowrap"
                          >
                            <Download className="w-3.5 h-3.5" aria-hidden="true" />
                            {downloadingFileId === msg.id ? 'Decrypting...' : 'Download'}
                          </button>
                        </div>
                        {previewUrl && (
                          <img
                            src={previewUrl}
                            alt={msg.fileMeta?.name ?? 'Decrypted image'}
                            className="max-h-64 rounded-md border border-[#232329] object-contain"
                          />
                        )}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
          <div ref={bottomRef} />
        </main>

        {/* Composer */}
        <footer className="border-t border-[#232329] bg-[#0c0c0e] px-4 sm:px-6 py-3 shrink-0">
          <form onSubmit={handleSend} className="flex items-center gap-2.5 max-w-3xl">
            <input
              ref={fileInputRef}
              type="file"
              onChange={handleFileChange}
              className="hidden"
              aria-label="Choose encrypted file"
            />
            <button
              type="button"
              disabled={uploadingFile}
              onClick={() => fileInputRef.current?.click()}
              aria-label="Attach file (will be sent encrypted)"
              title={`Attach file (max ${formatBytes(maxFileBytes)})`}
              className="h-10 w-10 inline-flex items-center justify-center rounded-md border border-[#26262e] bg-[#111114] text-[#9a9aa4] hover:text-[#ededef] hover:border-[#3a3a45] disabled:opacity-50 transition-colors shrink-0"
            >
              <Paperclip className="w-4 h-4" />
            </button>

            <input
              type="text"
              value={draft}
              maxLength={MAX_MESSAGE_LENGTH}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={
                uploadingFile
                  ? 'Encrypting and uploading file...'
                  : 'Write an encrypted message...'
              }
              aria-label="Encrypted message text"
              className="flex-1 h-10 px-3.5 rounded-md bg-[#111114] border border-[#26262e] text-sm text-[#ededef] placeholder:text-[#6c6c76] focus:border-[#6c6c76] focus:outline-none transition-colors min-w-0"
            />

            <button
              type="submit"
              disabled={sending || !draft.trim()}
              aria-label="Send message"
              className="h-10 px-4 inline-flex items-center justify-center gap-2 rounded-md bg-[#ededef] hover:bg-white disabled:opacity-40 text-[#0c0c0e] font-semibold text-sm transition-colors shrink-0 whitespace-nowrap"
            >
              <Send className="w-4 h-4" aria-hidden="true" />
              <span className="hidden sm:inline">Send</span>
            </button>
          </form>
        </footer>
      </div>
    </div>
  );
}
