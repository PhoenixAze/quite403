import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Clock,
  Copy,
  Download,
  Eye,
  FileText,
  Film,
  Image as ImageIcon,
  KeyRound,
  Loader2,
  Lock,
  LogOut,
  Maximize2,
  Menu,
  Music,
  Paperclip,
  Reply,
  Send,
  Settings,
  Shield,
  ShieldOff,
  SmilePlus,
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
  type ReplyReference,
  type RoomMember,
  type RoomSettings,
} from '../types';
import {
  clearRoomMessages,
  decideJoinRequest,
  DEFAULT_MESSAGE_PAGE_SIZE,
  deleteEncryptedMessage,
  destroyRoom,
  downloadEncryptedFileBytes,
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
  uploadEncryptedFileBytes,
  verifyRotatedPassword,
} from '../lib/chatBackend';
import { copyTextToClipboard } from '../lib/clipboard';
import {
  decryptBytesRaw,
  decryptText,
  deriveRoomCrypto,
  encryptBytesRaw,
  encryptText,
  randomSaltBase64,
  serializePublicKeyEnvelope,
  wrapRoomKeyForRequester,
} from '../lib/crypto';
import { openOrShareBlobUrl, saveBlobToDevice, saveBlobUrlToDevice } from '../lib/download';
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
import { ReactionPicker } from './ReactionPicker';
import { MediaViewerModal, type MediaViewerItem } from './MediaViewerModal';
import {
  getMediaKind,
  isAutoPreviewable,
  isViewableInModal,
  resolveSafePreviewMimeType,
} from '../lib/media';
import {
  DEFAULT_APPEARANCE,
  getFontById,
  getFontSizeById,
  getRadiusById,
  type AppearancePreferences,
} from '../lib/appearance';

interface AggregatedReaction {
  emoji: string;
  count: number;
  reactedByMe: boolean;
  reactors: string[];
}

interface ChatRoomViewProps {
  session: ActiveSession;
  isActiveTab?: boolean;
  appearance?: AppearancePreferences;
  onOpenAppearance?: () => void;
  onSessionUpdated?: (next: ActiveSession) => void;
  onRoomMetaUpdate?: (
    roomId: string,
    meta: { title?: string; pendingAdminCount?: number; unreadDelta?: number }
  ) => void;
  onExit: (roomId: string, reason?: string) => void;
}

const GROUP_WINDOW_MS = 3 * 60 * 1000;

function parseSubMsFraction(timestamp: string): string {
  const match = timestamp.match(/\.(\d+)/);
  return match ? match[1] : '';
}

function compareCreatedAt(a: string, b: string): number {
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) {
    return ta - tb;
  }
  if (a !== b) {
    const fa = parseSubMsFraction(a);
    const fb = parseSubMsFraction(b);
    if (fa !== fb) return fa < fb ? -1 : 1;
    return a < b ? -1 : 1;
  }
  return 0;
}

/** Returns the exact raw `createdAt` string of the oldest record without converting to Date. */
function findOldestRawCreatedAt(records: Array<{ createdAt: string }>): string | null {
  if (records.length === 0) return null;
  let oldest = records[0].createdAt;
  for (let i = 1; i < records.length; i++) {
    if (compareCreatedAt(records[i].createdAt, oldest) < 0) {
      oldest = records[i].createdAt;
    }
  }
  return oldest;
}

/** Merges an incoming page into the existing message list by `id` without discarding older loaded pages. */
function mergeMessagesById(
  prev: ChatMessageView[],
  incoming: ChatMessageView[],
  dedupeTmp: boolean
): ChatMessageView[] {
  const byId = new Map<string, ChatMessageView>();
  const matchedTmpIds = new Set<string>();
  const prevNonTmpIds = new Set<string>();

  for (const existing of prev) {
    if (isExpired(existing.expiresAt)) continue;
    byId.set(existing.id, existing);
    if (!existing.id.startsWith('tmp-')) {
      prevNonTmpIds.add(existing.id);
    }
  }

  for (const inc of incoming) {
    if (isExpired(inc.expiresAt)) continue;
    if (dedupeTmp && !prevNonTmpIds.has(inc.id)) {
      const incTs = Date.parse(inc.createdAt);
      for (const existing of prev) {
        if (!existing.id.startsWith('tmp-') || matchedTmpIds.has(existing.id)) continue;
        if (existing.senderSessionId !== inc.senderSessionId) continue;
        if (existing.text !== inc.text) continue;
        if (Boolean(existing.reaction) !== Boolean(inc.reaction)) continue;
        if (
          existing.reaction &&
          inc.reaction &&
          (inc.reaction.targetId !== existing.reaction.targetId ||
            inc.reaction.emoji !== existing.reaction.emoji ||
            inc.reaction.action !== existing.reaction.action)
        ) {
          continue;
        }
        if (Math.abs(Date.parse(existing.createdAt) - incTs) < 20_000) {
          matchedTmpIds.add(existing.id);
          byId.delete(existing.id);
          break;
        }
      }
    }
    byId.set(inc.id, inc);
  }

  const next = Array.from(byId.values());
  next.sort((a, b) => {
    const cmp = compareCreatedAt(a.createdAt, b.createdAt);
    if (cmp !== 0) return cmp;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  return next;
}

function areSettingsEqual(a: RoomSettings, b: RoomSettings): boolean {
  return (
    a.maxFileMb === b.maxFileMb &&
    a.allowFiles === b.allowFiles &&
    a.allowJoins === b.allowJoins &&
    a.isPublic === b.isPublic &&
    (a.requireApproval !== false) === (b.requireApproval !== false) &&
    a.slowModeSeconds === b.slowModeSeconds &&
    a.maxMsgsPerWindow === b.maxMsgsPerWindow &&
    a.passwordVersion === b.passwordVersion
  );
}

function buildReplyPreview(msg: ChatMessageView): ReplyReference {
  const raw = msg.messageType === 'file' ? msg.fileMeta?.name ?? 'Encrypted file' : msg.text;
  const singleLine = raw.replace(/\s+/g, ' ').trim();
  const preview = singleLine.length > 96 ? `${singleLine.slice(0, 95)}…` : singleLine;
  return {
    id: msg.id,
    senderNick: msg.senderNick,
    preview: preview || (msg.messageType === 'file' ? 'Encrypted file' : 'Message'),
    messageType: msg.messageType,
  };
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
  isLoadingPreview: boolean;
  isDownloading: boolean;
  isHighlighted: boolean;
  reactions: AggregatedReaction[];
  reactionPickerOpen: boolean;
  mobileActionsOpen: boolean;
  isFirstMessage: boolean;
  animateIn: boolean;
  appearance: AppearancePreferences;
  onToggleMobileActions: (msgId: string) => void;
  onDelete: (msgId: string) => void;
  onDownload: (msg: ChatMessageView) => void;
  onPreviewMedia: (msg: ChatMessageView) => void;
  onOpenViewer: (msgId: string) => void;
  onReply: (msg: ChatMessageView) => void;
  onToggleReactionPicker: (msgId: string) => void;
  onCloseReactionPicker: () => void;
  onToggleReaction: (msgId: string, emoji: string) => void;
  onJumpToMessage: (targetId: string) => void;
}

const EMPTY_REACTIONS: AggregatedReaction[] = [];

const ChatMessageItem = React.memo(function ChatMessageItem({
  msg,
  isOwn,
  sameSenderAsPrev,
  canDelete,
  isSenderAdmin,
  expiring,
  remainingTtl,
  previewUrl,
  isLoadingPreview,
  isDownloading,
  isHighlighted,
  reactions,
  reactionPickerOpen,
  mobileActionsOpen,
  isFirstMessage,
  animateIn,
  appearance,
  onToggleMobileActions,
  onDelete,
  onDownload,
  onPreviewMedia,
  onOpenViewer,
  onReply,
  onToggleReactionPicker,
  onCloseReactionPicker,
  onToggleReaction,
  onJumpToMessage,
}: ChatMessageItemProps) {
  const [failedInlineUrl, setFailedInlineUrl] = useState<string | null>(null);
  const fontOpt = getFontById(appearance.fontFamily);
  const sizeOpt = getFontSizeById(appearance.fontSize);
  const radiusOpt = getRadiusById(appearance.bubbleRadius);

  const spacingClass =
    appearance.density === 'compact'
      ? sameSenderAsPrev
        ? 'mt-0.5'
        : 'mt-2.5 first:mt-0'
      : appearance.density === 'relaxed'
        ? sameSenderAsPrev
          ? 'mt-1.5'
          : 'mt-5 first:mt-0'
        : sameSenderAsPrev
          ? 'mt-0.5'
          : 'mt-4 first:mt-0';

  const bubblePadClass =
    appearance.density === 'compact'
      ? 'px-3 py-1.5 space-y-1'
      : appearance.density === 'relaxed'
        ? 'px-4 py-3 space-y-2.5'
        : 'px-3.5 py-2.5 space-y-2';

  const borderRadiusStyle = isOwn
    ? `${radiusOpt.radius} ${radiusOpt.radius} ${radiusOpt.tail} ${radiusOpt.radius}`
    : `${radiusOpt.radius} ${radiusOpt.radius} ${radiusOpt.radius} ${radiusOpt.tail}`;

  const isPending = msg.id.startsWith('tmp-');

  const actionButtons = (
    <div
      className={`q-glass-control relative mb-1 hidden sm:flex items-center gap-0.5 rounded-xl border p-0.5 shrink-0 transition-opacity ${
        reactionPickerOpen
          ? 'opacity-100'
          : 'opacity-0 group-hover:opacity-100 focus-within:opacity-100'
      }`}
    >
      {!msg.decryptFailed && !isPending && (
        <>
          <button
            type="button"
            data-reaction-trigger="true"
            onClick={(e) => {
              e.stopPropagation();
              onToggleReactionPicker(msg.id);
            }}
            aria-label="Add reaction"
            title="React with emoji"
            className="p-1 rounded-md text-[var(--q-ink-muted)] hover:text-[var(--q-ink)] hover:bg-[var(--q-elevated)] transition-colors"
          >
            <SmilePlus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onReply(msg)}
            aria-label="Reply to message"
            title="Reply"
            className="p-1 rounded-md text-[var(--q-ink-muted)] hover:text-[var(--q-ink)] hover:bg-[var(--q-elevated)] transition-colors"
          >
            <Reply className="w-3.5 h-3.5" />
          </button>
        </>
      )}
      {canDelete && !isPending && (
        <button
          type="button"
          onClick={() => onDelete(msg.id)}
          aria-label="Delete message now"
          title="Delete message"
          className="p-1 rounded-md text-[var(--q-ink-muted)] hover:text-[#d85c5c] hover:bg-[var(--q-elevated)] transition-colors"
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      )}
    </div>
  );

  return (
    <article
      id={`msg-${msg.id}`}
      data-testid="chat-message"
      className={`${reactionPickerOpen ? 'q-msg-row-open' : 'q-msg-row'} group flex items-end gap-2 w-full min-w-0 max-w-full ${
        isOwn ? 'justify-end' : 'justify-start'
      } ${animateIn ? (isOwn ? 'q-msg-in-self' : 'q-msg-in-other') : ''} ${spacingClass}`}
    >
      {/* Others' avatar column */}
      {!isOwn && appearance.showAvatars && (
        <div className="w-7 shrink-0 flex items-end justify-center">
          {!sameSenderAsPrev && (
            <span
              aria-hidden="true"
              className="q-glass-control w-7 h-7 rounded-full border text-[10px] font-semibold text-[var(--q-ink-secondary)] flex items-center justify-center"
            >
              {getNickInitials(msg.senderNick)}
            </span>
          )}
        </div>
      )}

      {/* Action buttons on left for own messages */}
      {isOwn && actionButtons}

      <div
        className={`relative flex flex-col min-w-0 max-w-[88%] sm:max-w-[min(78%,680px)] ${
          isOwn ? 'items-end' : 'items-start'
        }`}
      >
        {/* Single ReactionPicker mount point (fixes double-mount pointerdown close bug!) */}
        {reactionPickerOpen && !isPending && (
          <ReactionPicker
            align={isOwn ? 'right' : 'left'}
            openDown={isFirstMessage}
            onPick={(emoji) => onToggleReaction(msg.id, emoji)}
            onClose={onCloseReactionPicker}
          />
        )}
        {!sameSenderAsPrev && !isOwn && (
          <div className="flex items-center gap-1.5 px-1 pb-1 text-xs min-w-0 max-w-full">
            <span className="font-semibold text-[var(--q-ink-secondary)] truncate">
              {msg.senderNick}
            </span>
            {isSenderAdmin && (
              <span className="text-[11px] text-[var(--q-ink-muted)] shrink-0">· admin</span>
            )}
          </div>
        )}

        <div
          onClick={(e) => {
            if (window.innerWidth >= 640) return;
            const target = e.target as HTMLElement;
            if (target.closest('button, a, input, textarea')) return;
            onToggleMobileActions(msg.id);
          }}
          className={`${bubblePadClass} max-w-full min-w-0 overflow-hidden border transition-colors ${
            isHighlighted ? 'q-reply-flash' : ''
          } ${
            isOwn
              ? 'q-glass-bubble-self text-[var(--q-self-text)]'
              : 'q-glass-bubble-other text-[var(--q-other-text)]'
          }`}
          style={{
            borderRadius: borderRadiusStyle,
            fontFamily: fontOpt.stack,
          }}
        >
          {/* Replied message quote */}
          {msg.replyTo && (
            <button
              type="button"
              onClick={() => onJumpToMessage(msg.replyTo!.id)}
              title="Jump to replied message"
              className={`w-full text-left px-2.5 py-1.5 rounded-lg transition-opacity hover:opacity-100 opacity-85 ${
                isOwn
                  ? 'bg-black/10'
                  : 'bg-[var(--q-canvas)]/45 border border-[var(--q-border)]/70'
              }`}
            >
              <span className="flex items-center gap-1 text-[11px] font-semibold leading-tight truncate">
                <Reply className="w-3 h-3 shrink-0 opacity-75" aria-hidden="true" />
                <span className="truncate">{msg.replyTo.senderNick}</span>
              </span>
              <span className="block text-[11px] leading-snug opacity-80 truncate mt-0.5">
                {msg.replyTo.messageType === 'file' ? 'File: ' : ''}
                {msg.replyTo.preview}
              </span>
            </button>
          )}

          {msg.messageType === 'text' ? (
            <p
              style={{ fontSize: sizeOpt.px, lineHeight: sizeOpt.lineHeight }}
              className={`whitespace-pre-wrap break-words [overflow-wrap:anywhere] max-w-full ${
                msg.decryptFailed
                  ? isOwn
                    ? 'opacity-80 italic'
                    : 'text-[#d2943a] italic'
                  : ''
              }`}
            >
              {msg.text}
            </p>
          ) : (
            (() => {
              const fileName = msg.fileMeta?.name ?? msg.text;
              const mimeType = msg.fileMeta?.mimeType;
              const fileSize = msg.fileMeta?.size;
              const mediaKind = getMediaKind(mimeType, fileName);
              const canView = isViewableInModal(mediaKind);

              if (previewUrl && mediaKind === 'image') {
                return (
                  <div className="space-y-1.5 min-w-[160px]">
                    <button
                      type="button"
                      onClick={() => onOpenViewer(msg.id)}
                      aria-label={`View image ${fileName}`}
                      className="group/media relative block overflow-hidden rounded-xl border border-black/15 focus-visible:outline-2 focus-visible:outline-[var(--q-accent)]"
                    >
                      <img
                        src={previewUrl}
                        alt={fileName}
                        loading="lazy"
                        className="max-h-72 w-auto max-w-full object-cover rounded-xl transition-transform duration-200 ease-out group-hover/media:scale-[1.015]"
                      />
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute top-2 right-2 h-7 w-7 rounded-lg bg-black/55 text-white flex items-center justify-center opacity-0 group-hover/media:opacity-100 transition-opacity"
                      >
                        <Maximize2 className="w-3.5 h-3.5" />
                      </span>
                    </button>
                    <div className="flex items-center justify-between gap-2 px-0.5 text-[11px] opacity-80">
                      <span className="truncate max-w-[200px]">
                        {fileName}
                        {typeof fileSize === 'number' ? ` · ${formatBytes(fileSize)}` : ''}
                      </span>
                      <button
                        type="button"
                        disabled={isDownloading}
                        onClick={() => onDownload(msg)}
                        aria-label={`Download ${fileName}`}
                        title="Download"
                        className="p-1 rounded-md hover:bg-black/15 transition-colors shrink-0 disabled:opacity-50"
                      >
                        <Download className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                );
              }

              if (previewUrl && mediaKind === 'video' && failedInlineUrl !== previewUrl) {
                return (
                  <div className="space-y-1.5 w-[min(340px,100%)] max-w-full">
                    <div className="relative overflow-hidden rounded-xl border border-black/20 bg-black">
                      <video
                        src={previewUrl}
                        controls
                        playsInline
                        preload="metadata"
                        onError={() => setFailedInlineUrl(previewUrl)}
                        className="max-h-72 w-full rounded-xl bg-black"
                      />
                    </div>
                    <div className="flex items-center justify-between gap-2 px-0.5 text-[11px] opacity-80">
                      <span className="truncate">
                        {fileName}
                        {typeof fileSize === 'number' ? ` · ${formatBytes(fileSize)}` : ''}
                      </span>
                      <div className="flex items-center gap-0.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => onOpenViewer(msg.id)}
                          aria-label={`Open video ${fileName} in viewer`}
                          title="Open in viewer"
                          className="p-1 rounded-md hover:bg-black/15 transition-colors"
                        >
                          <Maximize2 className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          disabled={isDownloading}
                          onClick={() => onDownload(msg)}
                          aria-label={`Download ${fileName}`}
                          title="Download"
                          className="p-1 rounded-md hover:bg-black/15 transition-colors disabled:opacity-50"
                        >
                          <Download className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              }

              if (previewUrl && mediaKind === 'audio' && failedInlineUrl !== previewUrl) {
                return (
                  <div className="space-y-2 w-[min(300px,100%)] max-w-full">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <Music className="w-4 h-4 shrink-0 opacity-75" aria-hidden="true" />
                        <div className="min-w-0">
                          <p className="text-xs font-semibold truncate">{fileName}</p>
                          <p className="text-[11px] font-mono tabular-nums opacity-70">
                            Audio{typeof fileSize === 'number' ? ` · ${formatBytes(fileSize)}` : ''}
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={isDownloading}
                        onClick={() => onDownload(msg)}
                        aria-label={`Download ${fileName}`}
                        title="Download"
                        className="p-1.5 rounded-md hover:bg-black/15 transition-colors shrink-0 disabled:opacity-50"
                      >
                        <Download className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </div>
                    <audio
                      src={previewUrl}
                      controls
                      preload="metadata"
                      onError={() => setFailedInlineUrl(previewUrl)}
                      className="w-full h-9"
                    />
                  </div>
                );
              }

              const IconComp =
                mediaKind === 'image'
                  ? ImageIcon
                  : mediaKind === 'video'
                    ? Film
                    : mediaKind === 'audio'
                      ? Music
                      : FileText;

              const typeLabel =
                mediaKind === 'image'
                  ? 'Photo'
                  : mediaKind === 'video'
                    ? 'Video'
                    : mediaKind === 'audio'
                      ? 'Audio'
                      : mediaKind === 'pdf'
                        ? 'PDF document'
                        : 'Encrypted file';

              return (
                <div
                  className={`flex flex-wrap sm:flex-nowrap items-center justify-between gap-2.5 sm:gap-3 rounded-xl px-3 py-2 border ${
                    isOwn
                      ? 'bg-black/12 border-current/20'
                      : 'bg-[var(--q-canvas)]/70 border-[var(--q-border)]'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    {isLoadingPreview ? (
                      <Loader2 className="w-4 h-4 shrink-0 animate-spin opacity-75" aria-hidden="true" />
                    ) : (
                      <IconComp className="w-4 h-4 shrink-0 opacity-75" aria-hidden="true" />
                    )}
                    <div className="min-w-0">
                      <p className="text-xs font-semibold truncate">{fileName}</p>
                      <p className="text-[11px] font-mono tabular-nums opacity-70">
                        {isLoadingPreview ? 'Loading preview...' : typeLabel}
                        {typeof fileSize === 'number' ? ` · ${formatBytes(fileSize)}` : ''}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {canView && (
                      <button
                        type="button"
                        disabled={isLoadingPreview || isDownloading}
                        onClick={() => (previewUrl ? onOpenViewer(msg.id) : onPreviewMedia(msg))}
                        className={`h-8 sm:h-7 px-2.5 inline-flex items-center gap-1 rounded-md text-xs font-medium transition-colors shrink-0 whitespace-nowrap disabled:opacity-50 ${
                          isOwn
                            ? 'bg-[var(--q-canvas)] text-[var(--q-ink)] hover:opacity-90'
                            : 'border border-[var(--q-border-strong)] bg-[var(--q-elevated)] text-[var(--q-ink)] hover:opacity-90'
                        }`}
                      >
                        <Eye className="w-3 h-3" aria-hidden="true" />
                        {isLoadingPreview ? 'Loading...' : 'View'}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={isDownloading}
                      onClick={() => onDownload(msg)}
                      aria-label={`Download ${fileName}`}
                      title="Download"
                      className={`h-8 sm:h-7 px-2.5 inline-flex items-center gap-1 rounded-md text-xs font-medium transition-colors shrink-0 whitespace-nowrap disabled:opacity-50 ${
                        canView
                          ? isOwn
                            ? 'bg-black/15 hover:bg-black/25'
                            : 'border border-[var(--q-border)] hover:border-[var(--q-border-strong)]'
                          : isOwn
                            ? 'bg-[var(--q-canvas)] text-[var(--q-ink)] hover:opacity-90'
                            : 'border border-[var(--q-border-strong)] bg-[var(--q-elevated)] text-[var(--q-ink)] hover:opacity-90'
                      }`}
                    >
                      <Download className="w-3 h-3" aria-hidden="true" />
                      {!canView && <span>{isDownloading ? 'Decrypting...' : 'Download'}</span>}
                    </button>
                  </div>
                </div>
              );
            })()
          )}

          <div
            className="flex items-center justify-end gap-1.5 text-[10px] font-mono tabular-nums leading-none"
            style={{ color: isOwn ? 'var(--q-self-muted)' : 'var(--q-ink-muted)' }}
          >
            {isPending ? (
              <span className="inline-flex items-center gap-1 opacity-75" title="Sending...">
                <Clock className="w-2.5 h-2.5" aria-hidden="true" />
                <span>Sending</span>
              </span>
            ) : (
              <>
                <time>{formatClockTime(msg.createdAt)}</time>
                {appearance.showTtl && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span
                      className={
                        expiring
                          ? isOwn
                            ? appearance.paletteId === 'obsidian'
                              ? 'font-semibold text-[#92580e]'
                              : 'font-semibold text-[#e6b364]'
                            : 'text-[#d2943a]'
                          : ''
                      }
                      title="Time remaining until 24-hour auto-deletion"
                    >
                      {remainingTtl}
                    </span>
                  </>
                )}
              </>
            )}
          </div>
        </div>

        {/* Emoji reaction pills */}
        {reactions.length > 0 && (
          <div
            className={`mt-1 flex flex-wrap items-center gap-1 px-0.5 ${
              isOwn ? 'justify-end' : 'justify-start'
            }`}
          >
            {reactions.map((r) => (
              <button
                key={r.emoji}
                type="button"
                onClick={() => onToggleReaction(msg.id, r.emoji)}
                title={`${r.reactors.join(', ')}${r.reactedByMe ? ' (click to remove)' : ' (click to react)'}`}
                aria-pressed={r.reactedByMe}
                className={`q-reaction-pop inline-flex items-center gap-1 h-6 px-2 rounded-full border text-xs transition-colors ${
                  r.reactedByMe
                    ? 'border-[var(--q-accent)]/60 bg-[var(--q-elevated)] text-[var(--q-ink)]'
                    : 'q-glass-control text-[var(--q-ink-secondary)] hover:border-[var(--q-border-strong)] hover:text-[var(--q-ink)]'
                }`}
              >
                <span className="font-emoji text-[13px] leading-none">{r.emoji}</span>
                <span className="font-mono text-[11px] tabular-nums leading-none">{r.count}</span>
              </button>
            ))}
          </div>
        )}
        {/* Mobile tap-to-open action strip (no horizontal squeeze on phones) */}
        {(mobileActionsOpen || reactionPickerOpen) && !isPending && (!msg.decryptFailed || canDelete) && (
          <div
            className={`sm:hidden mt-1.5 flex items-center gap-1.5 ${
              isOwn ? 'justify-end' : 'justify-start'
            }`}
          >
            {!msg.decryptFailed && (
              <>
                <button
                  type="button"
                  data-reaction-trigger="true"
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleReactionPicker(msg.id);
                  }}
                  className="q-glass-control h-8 px-2.5 inline-flex items-center gap-1 rounded-lg border text-xs text-[var(--q-ink-secondary)] active:bg-[var(--q-elevated)]"
                >
                  <SmilePlus className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>React</span>
                </button>
                <button
                  type="button"
                  onClick={() => onReply(msg)}
                  className="q-glass-control h-8 px-2.5 inline-flex items-center gap-1 rounded-lg border text-xs text-[var(--q-ink-secondary)] active:bg-[var(--q-elevated)]"
                >
                  <Reply className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Reply</span>
                </button>
              </>
            )}
            {canDelete && (
              <button
                type="button"
                onClick={() => onDelete(msg.id)}
                className="h-8 px-2.5 inline-flex items-center gap-1 rounded-lg border border-[#d85c5c]/35 bg-[#d85c5c]/10 text-xs text-[#f0b4b4] active:bg-[#d85c5c]/20"
              >
                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Delete</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Action buttons on right for others' messages */}
      {!isOwn && actionButtons}
    </article>
  );
});

export function ChatRoomView({
  session,
  isActiveTab = true,
  appearance = DEFAULT_APPEARANCE,
  onOpenAppearance,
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
  const [hasMoreOlder, setHasMoreOlder] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [draft, setDraft] = useState('');
  const [uploadingFile, setUploadingFile] = useState(false);
  const [downloadingFileId, setDownloadingFileId] = useState<string | null>(null);
  const [previewUrls, setPreviewUrls] = useState<Record<string, string>>({});
  const [loadingPreviewIds, setLoadingPreviewIds] = useState<Record<string, boolean>>({});
  const [viewerMsgId, setViewerMsgId] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [copiedId, setCopiedId] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'info' | 'error'; text: string } | null>(null);
  const [cooldownUntilMs, setCooldownUntilMs] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [replyingTo, setReplyingTo] = useState<ChatMessageView | null>(null);
  const [openReactionPickerId, setOpenReactionPickerId] = useState<string | null>(null);
  const [selectedMsgId, setSelectedMsgId] = useState<string | null>(null);
  const [highlightedMsgId, setHighlightedMsgId] = useState<string | null>(null);
  const [sendAnimKey, setSendAnimKey] = useState(0);

  const highlightTimerRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const resizeRafRef = useRef<number | null>(null);
  const streamRef = useRef<HTMLElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const previewUrlsRef = useRef<Record<string, string>>({});
  const previewMetaRef = useRef<Map<string, { name: string; mimeType: string }>>(new Map());
  const pendingPreviewPromisesRef = useRef<Map<string, Promise<string | null>>>(new Map());
  const attemptedPreviewIdsRef = useRef<Set<string>>(new Set());
  const activePreviewCountRef = useRef(0);
  const noticeTimerRef = useRef<number | null>(null);
  const isActiveTabRef = useRef(isActiveTab);
  const sessionRef = useRef(session);
  const messagesRef = useRef<ChatMessageView[]>(messages);
  const roomTitleRef = useRef(session.roomTitle);
  const lastLocalSendMsRef = useRef(0);
  const leavingSelfRef = useRef(false);
  const decryptCacheRef = useRef<WeakMap<CryptoKey, Map<string, ChatMessageView>>>(new WeakMap());
  const knownMessageIdsRef = useRef<Set<string>>(new Set());
  const initialMsgIdsRef = useRef<Set<string> | null>(null);
  const syncInFlightRef = useRef(false);
  const syncSeqRef = useRef(0);
  const clearEpochRef = useRef(0);
  const hasInitialScrolledRef = useRef(false);
  const oldestCursorRef = useRef<string | null>(null);
  const loadingOlderRef = useRef(false);
  const pendingScrollRestoreRef = useRef<{ scrollHeight: number; scrollTop: number } | null>(null);
  const lastRenderedLastMsgIdRef = useRef<string | null>(null);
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
    messagesRef.current = messages;
  }, [messages]);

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
    previewMetaRef.current.delete(msgId);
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
        const validReply =
          parsed.replyTo &&
          typeof parsed.replyTo.id === 'string' &&
          typeof parsed.replyTo.senderNick === 'string'
            ? {
                id: parsed.replyTo.id,
                senderNick: parsed.replyTo.senderNick,
                preview: typeof parsed.replyTo.preview === 'string' ? parsed.replyTo.preview : '',
                messageType:
                  parsed.replyTo.messageType === 'file' ? ('file' as const) : ('text' as const),
              }
            : undefined;
        const validReaction =
          parsed.reaction &&
          typeof parsed.reaction.targetId === 'string' &&
          typeof parsed.reaction.emoji === 'string' &&
          parsed.reaction.emoji.trim().length > 0 &&
          parsed.reaction.emoji.length <= 16 &&
          (parsed.reaction.action === 'add' || parsed.reaction.action === 'remove')
            ? {
                targetId: parsed.reaction.targetId,
                emoji: parsed.reaction.emoji,
                action: parsed.reaction.action,
              }
            : undefined;
        const view: ChatMessageView = {
          id: record.id,
          senderSessionId: record.senderSessionId,
          senderNick: parsed.senderNick || 'Anonymous',
          messageType: record.messageType,
          text: parsed.text ?? '',
          fileId: record.fileId,
          fileMeta: parsed.fileMeta,
          replyTo: validReply,
          reaction: validReaction,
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
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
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

  // Synchronously auto-size textarea without flicker/height collapse on Android typing
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    if (resizeRafRef.current !== null) {
      window.cancelAnimationFrame(resizeRafRef.current);
      resizeRafRef.current = null;
    }
    if (!draft) {
      el.style.height = '';
      return;
    }
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 128)}px`;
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
    initialMsgIdsRef.current = null;
    oldestCursorRef.current = null;
    loadingOlderRef.current = false;
    pendingScrollRestoreRef.current = null;
    lastRenderedLastMsgIdRef.current = null;
    setHasMoreOlder(false);
    setLoadingOlder(false);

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
          fetchMessages(serverConfig, roomId, memberToken, { limit: DEFAULT_MESSAGE_PAGE_SIZE }),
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
          if (showLoader) {
            oldestCursorRef.current = findOldestRawCreatedAt(rawMessages);
            setHasMoreOlder(rawMessages.length >= DEFAULT_MESSAGE_PAGE_SIZE);
          }

          setMessages((prev) => {
            const next = mergeMessagesById(prev, decrypted, !showLoader);

            // Avoid state update if message list is identical
            if (
              prev.length === next.length &&
              prev.every(
                (m, idx) =>
                  m === next[idx] ||
                  (m.id === next[idx].id && m.decryptFailed === next[idx].decryptFailed)
              )
            ) {
              return prev;
            }

            if (!showLoader && !isActiveTabRef.current) {
              let unreadDelta = 0;
              for (const m of next) {
                if (
                  !knownMessageIdsRef.current.has(m.id) &&
                  m.senderSessionId !== mySessionId &&
                  !m.reaction
                ) {
                  unreadDelta += 1;
                }
              }
              if (unreadDelta > 0) {
                onRoomMetaUpdateRef.current?.(roomId, { unreadDelta });
              }
            }
            for (const m of next) {
              knownMessageIdsRef.current.add(m.id);
            }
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
          }, 1800)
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
              if (record.senderSessionId === mySessionId) {
                const viewTs = Date.parse(view.createdAt);
                const tmpIdx = prev.findIndex(
                  (m) =>
                    m.id.startsWith('tmp-') &&
                    m.senderSessionId === mySessionId &&
                    m.text === view.text &&
                    Boolean(m.reaction) === Boolean(view.reaction) &&
                    (!view.reaction ||
                      (m.reaction?.targetId === view.reaction.targetId &&
                        m.reaction?.emoji === view.reaction.emoji &&
                        m.reaction?.action === view.reaction.action)) &&
                    Math.abs(Date.parse(m.createdAt) - viewTs) < 20_000
                );
                if (tmpIdx !== -1) {
                  initialMsgIdsRef.current?.add(view.id);
                  const next = [...prev];
                  next[tmpIdx] = view;
                  return next;
                }
              }
              return [...prev, view];
            });
            if (
              isNew &&
              !isActiveTabRef.current &&
              record.senderSessionId !== mySessionId &&
              !view.reaction
            ) {
              onRoomMetaUpdateRef.current?.(roomId, { unreadDelta: 1 });
            }
          });
        },
        onMessageDeleted: (id) => {
          if (!active) return;
          knownMessageIdsRef.current.delete(id);
          revokePreviewUrl(id);
          setViewerMsgId((curr) => (curr === id ? null : curr));
          setMessages((prev) => prev.filter((m) => m.id !== id));
        },
        onMessagesPurged: (ids) => {
          if (!active) return;
          const idSet = new Set(ids);
          for (const id of ids) {
            knownMessageIdsRef.current.delete(id);
            revokePreviewUrl(id);
          }
          setViewerMsgId((curr) => (curr && idSet.has(curr) ? null : curr));
          setMessages((prev) => prev.filter((m) => !idSet.has(m.id)));
        },
        onMessagesCleared: () => {
          if (!active) return;
          clearEpochRef.current += 1;
          oldestCursorRef.current = null;
          pendingScrollRestoreRef.current = null;
          lastRenderedLastMsgIdRef.current = null;
          setHasMoreOlder(false);
          knownMessageIdsRef.current.clear();
          for (const url of Object.values(previewUrlsRef.current)) {
            URL.revokeObjectURL(url);
          }
          previewMetaRef.current.clear();
          attemptedPreviewIdsRef.current.clear();
          setPreviewUrls({});
          setViewerMsgId(null);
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

  const handleLoadOlderMessages = useCallback(async () => {
    if (loadingOlderRef.current || !hasMoreOlder) return;
    const beforeCursor = oldestCursorRef.current;
    if (!beforeCursor) {
      setHasMoreOlder(false);
      return;
    }

    const current = sessionRef.current;
    const startClearEpoch = clearEpochRef.current;
    const startRoomId = current.roomId;
    const stream = streamRef.current;
    loadingOlderRef.current = true;
    setLoadingOlder(true);

    try {
      const olderRaw = await fetchMessages(current.server, current.roomId, current.memberToken, {
        limit: DEFAULT_MESSAGE_PAGE_SIZE,
        before: beforeCursor,
      });
      if (
        clearEpochRef.current !== startClearEpoch ||
        sessionRef.current.roomId !== startRoomId
      ) {
        return;
      }

      if (olderRaw.length === 0) {
        setHasMoreOlder(false);
        return;
      }

      const nextOldest = findOldestRawCreatedAt(olderRaw);
      if (nextOldest && compareCreatedAt(nextOldest, beforeCursor) < 0) {
        oldestCursorRef.current = nextOldest;
      }
      if (olderRaw.length < DEFAULT_MESSAGE_PAGE_SIZE || nextOldest === beforeCursor) {
        setHasMoreOlder(false);
      }

      const validRaw = olderRaw.filter((m) => !isExpired(m.expiresAt));
      const decrypted = await Promise.all(
        validRaw.map((m) => decryptMessageRecord(m, sessionRef.current.key))
      );
      if (
        clearEpochRef.current !== startClearEpoch ||
        sessionRef.current.roomId !== startRoomId
      ) {
        return;
      }

      for (const m of decrypted) {
        knownMessageIdsRef.current.add(m.id);
        initialMsgIdsRef.current?.add(m.id);
      }

      if (stream) {
        pendingScrollRestoreRef.current = {
          scrollHeight: stream.scrollHeight,
          scrollTop: stream.scrollTop,
        };
      }

      setMessages((prev) => {
        const next = mergeMessagesById(prev, decrypted, false);
        if (
          prev.length === next.length &&
          prev.every((m, idx) => m === next[idx] || m.id === next[idx].id)
        ) {
          pendingScrollRestoreRef.current = null;
          return prev;
        }
        return next;
      });
    } catch (err) {
      pendingScrollRestoreRef.current = null;
      showNotice('error', err instanceof Error ? err.message : 'Failed to load older messages.');
    } finally {
      loadingOlderRef.current = false;
      setLoadingOlder(false);
    }
  }, [decryptMessageRecord, hasMoreOlder, showNotice]);

  const scrollStreamToBottom = useCallback((behavior: ScrollBehavior = 'auto') => {
    const stream = streamRef.current;
    if (!stream) return;
    if (behavior === 'smooth') {
      stream.scrollTo({ top: stream.scrollHeight, behavior: 'smooth' });
    } else {
      stream.scrollTop = stream.scrollHeight;
    }
  }, []);

  const handleStreamScroll = useCallback(
    (e: React.UIEvent<HTMLElement>) => {
      if (loading || loadingOlderRef.current || !hasMoreOlder) return;
      if (!hasInitialScrolledRef.current) return;
      const el = e.currentTarget;
      if (el.scrollHeight <= el.clientHeight + 40) return;
      if (el.scrollTop <= 120) {
        void handleLoadOlderMessages();
      }
    },
    [handleLoadOlderMessages, hasMoreOlder, loading]
  );

  useEffect(() => {
    if (!isActiveTab || loading) return;
    if (!hasInitialScrolledRef.current) {
      hasInitialScrolledRef.current = true;
      initialMsgIdsRef.current = new Set(messages.map((m) => m.id));
      lastRenderedLastMsgIdRef.current = messages.length > 0 ? messages[messages.length - 1].id : null;
      scrollStreamToBottom('auto');
      return;
    }
    if (pendingScrollRestoreRef.current) {
      const { scrollHeight, scrollTop } = pendingScrollRestoreRef.current;
      pendingScrollRestoreRef.current = null;
      const stream = streamRef.current;
      if (stream) {
        stream.scrollTop = Math.max(0, scrollTop + (stream.scrollHeight - scrollHeight));
      }
      lastRenderedLastMsgIdRef.current = messages.length > 0 ? messages[messages.length - 1].id : null;
      return;
    }
    const stream = streamRef.current;
    if (!stream) return;
    const distanceFromBottom = stream.scrollHeight - stream.scrollTop - stream.clientHeight;
    const lastMsg = messages[messages.length - 1];
    const lastMsgChanged = (lastMsg?.id ?? null) !== lastRenderedLastMsgIdRef.current;
    lastRenderedLastMsgIdRef.current = lastMsg?.id ?? null;
    if (lastMsgChanged && (distanceFromBottom < 180 || lastMsg?.senderSessionId === session.sessionId)) {
      scrollStreamToBottom('smooth');
    }
  }, [messages, isActiveTab, loading, scrollStreamToBottom, session.sessionId]);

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
    if (!text || needsReauth) return;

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

    const current = sessionRef.current;
    const replyRef = replyingTo ? buildReplyPreview(replyingTo) : undefined;
    const maxExistingTs = messagesRef.current.reduce(
      (max, m) => Math.max(max, Date.parse(m.createdAt) || 0),
      0
    );
    const nowIso = new Date(Math.max(Date.now(), maxExistingTs + 1)).toISOString();
    const tmpId = `tmp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    // Instant optimistic message display (<10ms perceived latency)
    const optimisticView: ChatMessageView = {
      id: tmpId,
      senderSessionId: current.sessionId,
      senderNick: current.nick,
      messageType: 'text',
      text,
      fileId: null,
      replyTo: replyRef,
      createdAt: nowIso,
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    };

    setDraft('');
    setReplyingTo(null);
    setSendAnimKey((k) => k + 1);
    setMessages((prev) => [...prev, optimisticView]);
    lastLocalSendMsRef.current = Date.now();
    if (!isAdmin && settings.slowModeSeconds > 0) {
      setCooldownUntilMs(Date.now() + settings.slowModeSeconds * 1000);
    }

    try {
      const payload: DecryptedMessagePayload = {
        text,
        senderNick: current.nick,
        senderSessionId: current.sessionId,
        sentAt: nowIso,
        ...(replyRef ? { replyTo: replyRef } : {}),
      };
      const { ciphertext, iv } = await encryptText(current.key, JSON.stringify(payload));
      const record = await sendEncryptedMessage(current.server, current.roomId, current.memberToken, {
        senderSessionId: current.sessionId,
        messageType: 'text',
        ciphertext,
        iv,
      });

      knownMessageIdsRef.current.add(record.id);
      initialMsgIdsRef.current?.add(record.id);
      const confirmedView: ChatMessageView = {
        id: record.id,
        senderSessionId: record.senderSessionId,
        senderNick: current.nick,
        messageType: 'text',
        text,
        fileId: null,
        replyTo: replyRef,
        createdAt: record.createdAt,
        expiresAt: record.expiresAt,
      };
      let keyCache = decryptCacheRef.current.get(current.key);
      if (!keyCache) {
        keyCache = new Map();
        decryptCacheRef.current.set(current.key, keyCache);
      }
      keyCache.set(record.id, confirmedView);
      setMessages((prev) => {
        const alreadyHasReal = prev.some((m) => m.id === record.id);
        if (alreadyHasReal) {
          return prev.filter((m) => m.id !== tmpId);
        }
        return prev.map((m) => (m.id === tmpId ? confirmedView : m));
      });
    } catch (err) {
      setMessages((prev) => prev.filter((m) => m.id !== tmpId));
      setDraft((curr) => (curr ? curr : text));
      if (err instanceof SendMessageError && err.retryAfterSeconds && err.retryAfterSeconds > 0) {
        setCooldownUntilMs(Date.now() + err.retryAfterSeconds * 1000);
      }
      showNotice('error', err instanceof Error ? err.message : 'Failed to send message.');
    }
  };

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void submitMessage();
  };

  const handleTextareaKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submitMessage();
    } else if (e.key === 'Escape' && replyingTo) {
      e.preventDefault();
      setReplyingTo(null);
    }
  };

  const handleStartReply = useCallback((msg: ChatMessageView) => {
    setReplyingTo(msg);
    setOpenReactionPickerId(null);
    window.setTimeout(() => textareaRef.current?.focus(), 0);
  }, []);

  const handleToggleMobileActions = useCallback((id: string) => {
    setSelectedMsgId((curr) => (curr === id ? null : id));
  }, []);

  const handleReplyFromItem = useCallback(
    (m: ChatMessageView) => {
      setSelectedMsgId(null);
      handleStartReply(m);
    },
    [handleStartReply]
  );

  const handleToggleReactionPicker = useCallback((id: string) => {
    setOpenReactionPickerId((curr) => (curr === id ? null : id));
  }, []);

  const handleCloseReactionPicker = useCallback(() => {
    setOpenReactionPickerId(null);
  }, []);

  const handleJumpToMessage = useCallback(
    (targetId: string) => {
      const el = document.getElementById(`msg-${targetId}`);
      if (!el) {
        showNotice('info', 'The original message is no longer available (expired or deleted).');
        return;
      }
      const stream = streamRef.current;
      if (stream) {
        const elRect = el.getBoundingClientRect();
        const streamRect = stream.getBoundingClientRect();
        const targetTop =
          stream.scrollTop + (elRect.top - streamRect.top) - stream.clientHeight / 2 + elRect.height / 2;
        stream.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' });
      }
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
      }
      setHighlightedMsgId(targetId);
      highlightTimerRef.current = window.setTimeout(() => {
        highlightTimerRef.current = null;
        setHighlightedMsgId((prev) => (prev === targetId ? null : prev));
      }, 1500);
    },
    [showNotice]
  );

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const input = e.target;
    const file = input.files?.[0];
    if (!file) {
      input.value = '';
      return;
    }

    if (needsReauth) {
      input.value = '';
      showNotice('error', 'Enter the new group password before sending files.');
      return;
    }
    if (cooldownRemainingSec > 0) {
      input.value = '';
      showNotice('error', `Please wait ${cooldownRemainingSec}s before sending a file.`);
      return;
    }
    if (!settings.allowFiles) {
      input.value = '';
      showNotice('error', 'File uploads are disabled by the group admin.');
      return;
    }
    if (file.size > maxFileBytes) {
      input.value = '';
      showNotice('error', `File exceeds this group's limit (max ${settings.maxFileMb} MB).`);
      return;
    }

    const current = sessionRef.current;
    const cleanName = sanitizeFileName(file.name);
    const mimeType = resolveSafePreviewMimeType(file.type, cleanName);

    setUploadingFile(true);
    try {
      let rawBuf: ArrayBuffer;
      try {
        rawBuf = await file.arrayBuffer();
      } catch {
        throw new Error('Could not read the selected file from this device. Please try picking it again.');
      }

      if (rawBuf.byteLength <= 0) {
        showNotice('error', 'Cannot send an empty file.');
        return;
      }
      if (rawBuf.byteLength > maxFileBytes) {
        showNotice('error', `File exceeds this group's limit (max ${settings.maxFileMb} MB).`);
        return;
      }

      const fileSize = rawBuf.byteLength;
      const encBlob = await encryptBytesRaw(current.key, rawBuf);
      const metaObj = { name: cleanName, mimeType, size: fileSize };
      const encMeta = await encryptText(current.key, JSON.stringify(metaObj));

      const uploaded = await uploadEncryptedFileBytes(
        current.server,
        current.roomId,
        current.memberToken,
        {
          encryptedBytes: encBlob.encryptedBytes,
          iv: encBlob.iv,
          metaCiphertext: encMeta.ciphertext,
          metaIv: encMeta.iv,
          sizeBytes: fileSize,
        }
      );

      const replyRef = replyingTo ? buildReplyPreview(replyingTo) : undefined;
      const payload: DecryptedMessagePayload = {
        text: cleanName,
        senderNick: current.nick,
        senderSessionId: current.sessionId,
        sentAt: new Date().toISOString(),
        fileMeta: metaObj,
        ...(replyRef ? { replyTo: replyRef } : {}),
      };
      const encMsg = await encryptText(current.key, JSON.stringify(payload));
      const record = await sendEncryptedMessage(current.server, current.roomId, current.memberToken, {
        senderSessionId: current.sessionId,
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

      setReplyingTo(null);
      setSendAnimKey((k) => k + 1);
      knownMessageIdsRef.current.add(record.id);
      const sentKind = getMediaKind(mimeType, cleanName);
      if (isViewableInModal(sentKind)) {
        const localBlobUrl = URL.createObjectURL(new Blob([rawBuf], { type: mimeType }));
        attemptedPreviewIdsRef.current.add(record.id);
        previewMetaRef.current.set(record.id, { name: cleanName, mimeType });
        setPreviewUrls((prev) => {
          if (prev[record.id]) URL.revokeObjectURL(prev[record.id]);
          return { ...prev, [record.id]: localBlobUrl };
        });
      }
      const localView: ChatMessageView = {
        id: record.id,
        senderSessionId: record.senderSessionId,
        senderNick: current.nick,
        messageType: 'file',
        text: cleanName,
        fileId: uploaded.fileId,
        fileMeta: metaObj,
        replyTo: replyRef,
        createdAt: record.createdAt,
        expiresAt: record.expiresAt,
      };
      let keyCache = decryptCacheRef.current.get(current.key);
      if (!keyCache) {
        keyCache = new Map();
        decryptCacheRef.current.set(current.key, keyCache);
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
      // Clear after reading so Android content:// handles remain valid during arrayBuffer()
      input.value = '';
      setUploadingFile(false);
    }
  };

  const decryptFileToPreviewUrl = useCallback(async (msg: ChatMessageView): Promise<string | null> => {
    if (!msg.fileId) return null;
    const existing = previewUrlsRef.current[msg.id];
    if (existing) return existing;

    const inflight = pendingPreviewPromisesRef.current.get(msg.id);
    if (inflight) return inflight;

    const task = (async (): Promise<string | null> => {
      setLoadingPreviewIds((prev) => (prev[msg.id] ? prev : { ...prev, [msg.id]: true }));
      try {
        const encFile = await downloadEncryptedFileBytes(
          sessionRef.current.server,
          sessionRef.current.roomId,
          msg.fileId!,
          sessionRef.current.memberToken
        );
        const plainBytes = await decryptBytesRaw(
          sessionRef.current.key,
          encFile.encryptedBytes,
          encFile.iv
        );
        const metaJson = await decryptText(
          sessionRef.current.key,
          encFile.metaCiphertext,
          encFile.metaIv
        );
        const meta = JSON.parse(metaJson) as { name?: string; mimeType?: string };
        const resolvedName = sanitizeFileName(meta.name || msg.fileMeta?.name || msg.text || 'file');
        const mimeType = resolveSafePreviewMimeType(
          meta.mimeType || msg.fileMeta?.mimeType,
          resolvedName
        );
        const blobUrl = URL.createObjectURL(new Blob([plainBytes], { type: mimeType }));

        let finalUrl = blobUrl;
        previewMetaRef.current.set(msg.id, { name: resolvedName, mimeType });
        setPreviewUrls((prev) => {
          if (prev[msg.id]) {
            URL.revokeObjectURL(blobUrl);
            finalUrl = prev[msg.id];
            return prev;
          }
          return { ...prev, [msg.id]: blobUrl };
        });
        return finalUrl;
      } catch {
        return null;
      } finally {
        pendingPreviewPromisesRef.current.delete(msg.id);
        setLoadingPreviewIds((prev) => {
          if (!prev[msg.id]) return prev;
          const next = { ...prev };
          delete next[msg.id];
          return next;
        });
      }
    })();

    pendingPreviewPromisesRef.current.set(msg.id, task);
    return task;
  }, []);

  const handlePreviewMedia = useCallback(
    async (msg: ChatMessageView) => {
      attemptedPreviewIdsRef.current.add(msg.id);
      const url = await decryptFileToPreviewUrl(msg);
      if (!url) {
        showNotice('error', 'Failed to decrypt media preview.');
        return;
      }
      const meta = previewMetaRef.current.get(msg.id);
      const kind = getMediaKind(
        meta?.mimeType ?? msg.fileMeta?.mimeType,
        meta?.name ?? msg.fileMeta?.name ?? msg.text
      );
      if (kind === 'image' || kind === 'pdf' || kind === 'video') {
        setViewerMsgId(msg.id);
      }
    },
    [decryptFileToPreviewUrl, showNotice]
  );

  const handleOpenViewer = useCallback((msgId: string) => {
    setViewerMsgId(msgId);
  }, []);

  const handleDownloadFile = useCallback(
    async (msg: ChatMessageView) => {
      if (!msg.fileId) return;
      const cachedMeta = previewMetaRef.current.get(msg.id);
      const fallbackName = sanitizeFileName(cachedMeta?.name || msg.fileMeta?.name || 'file');
      const fallbackMime = resolveSafePreviewMimeType(
        cachedMeta?.mimeType || msg.fileMeta?.mimeType,
        fallbackName
      );
      const existingUrl = previewUrlsRef.current[msg.id];
      if (existingUrl) {
        setDownloadingFileId(msg.id);
        try {
          const result = await saveBlobUrlToDevice(existingUrl, fallbackName, fallbackMime);
          if (result.method === 'android-mediastore') {
            showNotice('info', `Saved to Downloads: ${fallbackName}`);
          }
        } catch (err) {
          showNotice('error', err instanceof Error ? err.message : 'Failed to save file.');
        } finally {
          setDownloadingFileId(null);
        }
        return;
      }

      setDownloadingFileId(msg.id);
      try {
        // Reuse in-flight preview decryption when available to avoid downloading twice
        const inflight = pendingPreviewPromisesRef.current.get(msg.id);
        if (inflight) {
          const url = await inflight;
          if (url) {
            const meta = previewMetaRef.current.get(msg.id);
            const resolvedName = sanitizeFileName(meta?.name || fallbackName);
            const resolvedMime = resolveSafePreviewMimeType(meta?.mimeType || fallbackMime, resolvedName);
            const result = await saveBlobUrlToDevice(url, resolvedName, resolvedMime);
            if (result.method === 'android-mediastore') {
              showNotice('info', `Saved to Downloads: ${resolvedName}`);
            }
            return;
          }
        }

        const encFile = await downloadEncryptedFileBytes(
          sessionRef.current.server,
          sessionRef.current.roomId,
          msg.fileId,
          sessionRef.current.memberToken
        );
        const plainBytes = await decryptBytesRaw(
          sessionRef.current.key,
          encFile.encryptedBytes,
          encFile.iv
        );
        const metaJson = await decryptText(
          sessionRef.current.key,
          encFile.metaCiphertext,
          encFile.metaIv
        );
        const meta = JSON.parse(metaJson) as { name?: string; mimeType?: string };
        const resolvedName = sanitizeFileName(meta.name || msg.fileMeta?.name || 'file');
        const mimeType = resolveSafePreviewMimeType(
          meta.mimeType || msg.fileMeta?.mimeType,
          resolvedName
        );
        const kind = getMediaKind(mimeType, resolvedName);
        const blob = new Blob([plainBytes], { type: mimeType });

        if (isViewableInModal(kind)) {
          const blobUrl = URL.createObjectURL(blob);
          attemptedPreviewIdsRef.current.add(msg.id);
          previewMetaRef.current.set(msg.id, { name: resolvedName, mimeType });
          setPreviewUrls((prev) => {
            if (prev[msg.id]) URL.revokeObjectURL(prev[msg.id]);
            return { ...prev, [msg.id]: blobUrl };
          });
        }

        const result = await saveBlobToDevice(blob, resolvedName, mimeType);
        if (result.method === 'android-mediastore') {
          showNotice('info', `Saved to Downloads: ${resolvedName}`);
        }
      } catch (err) {
        showNotice('error', err instanceof Error ? err.message : 'Failed to decrypt file.');
      } finally {
        setDownloadingFileId(null);
      }
    },
    [showNotice]
  );

  const handleDecision = async (req: JoinRequestRecord, decision: 'approved' | 'rejected') => {
    if (!isAdmin) return;
    try {
      let wrappedKey:
        | { encryptedRoomKey: string; keyWrapIv: string; approverPubkey: string }
        | undefined;
      if (decision === 'approved' && req.isPublicJoin) {
        if (!req.requesterPubkey) {
          showNotice('error', 'Missing applicant public key. Ask them to resend the request.');
          return;
        }
        if (!sessionRef.current.key.extractable) {
          showNotice(
            'error',
            'Your session key is locked in memory. Open Group settings and confirm the group password to approve public applicants.'
          );
          return;
        }
        wrappedKey = await wrapRoomKeyForRequester(
          sessionRef.current.key,
          {
            fingerprint: sessionRef.current.fingerprint,
            roomTitle: roomTitleRef.current,
          },
          req.requesterPubkey
        );
      }

      await decideJoinRequest(
        session.server,
        session.roomId,
        req.id,
        decision,
        authAdminToken,
        wrappedKey
      );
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
        setViewerMsgId((curr) => (curr === msgId ? null : curr));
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
    isPublic: boolean;
    requireApproval: boolean;
    unlockPassword?: string;
    slowModeSeconds: number;
    maxMsgsPerWindow: number;
  }) => {
    let activeKey = sessionRef.current.key;
    let fingerprint = sessionRef.current.fingerprint;
    let unlockedSession: ActiveSession | null = null;
    if (patch.isPublic && !activeKey.extractable && patch.unlockPassword) {
      const derived = await deriveRoomCrypto(patch.unlockPassword, roomSalt, {
        extractable: true,
      });
      await verifyRotatedPassword(
        session.server,
        session.roomId,
        session.memberToken,
        derived.passwordVerifier
      );
      activeKey = derived.key;
      fingerprint = derived.fingerprint;
      unlockedSession = {
        ...sessionRef.current,
        key: derived.key,
        fingerprint: derived.fingerprint,
      };
    }

    let titleCiphertext: string | undefined;
    let titleIv: string | undefined;
    if (patch.roomTitle) {
      const enc = await encryptText(activeKey, patch.roomTitle);
      titleCiphertext = enc.ciphertext;
      titleIv = enc.iv;
    }

    const publicKeyEnvelope =
      patch.isPublic && !patch.requireApproval
        ? await serializePublicKeyEnvelope(activeKey, {
            fingerprint,
            roomTitle: patch.roomTitle ?? roomTitleRef.current,
          })
        : undefined;

    const updated = await updateRoomSettings(session.server, session.roomId, authAdminToken, {
      maxFileMb: patch.maxFileMb,
      allowFiles: patch.allowFiles,
      allowJoins: patch.allowJoins,
      isPublic: patch.isPublic,
      requireApproval: patch.requireApproval,
      publicKeyEnvelope,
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
    }
    if (unlockedSession || patch.roomTitle) {
      onSessionUpdatedRef.current?.({
        ...(unlockedSession ?? sessionRef.current),
        roomTitle: patch.roomTitle ?? roomTitleRef.current,
      });
    }
  };

  const handleRotatePassword = async (newPassword: string, clearMessages: boolean) => {
    const newSalt = randomSaltBase64(16);
    const derived = await deriveRoomCrypto(newPassword, newSalt, {
      extractable: settings.isPublic || sessionRef.current.rememberSession !== false,
    });
    const encTitle = await encryptText(derived.key, roomTitle);
    const publicKeyEnvelope =
      settings.isPublic && settings.requireApproval === false
        ? await serializePublicKeyEnvelope(derived.key, {
            fingerprint: derived.fingerprint,
            roomTitle,
          })
        : undefined;

    const updated = await rotateRoomPassword(session.server, session.roomId, authAdminToken, {
      salt: newSalt,
      passwordVerifier: derived.passwordVerifier,
      titleCiphertext: encTitle.ciphertext,
      titleIv: encTitle.iv,
      clearMessages,
      publicKeyEnvelope,
    });

    const nextVersion = updated.settings?.passwordVersion ?? settings.passwordVersion + 1;
    setRoomSalt(newSalt);
    if (updated.settings) setSettings(updated.settings);
    if (clearMessages) {
      clearEpochRef.current += 1;
      oldestCursorRef.current = null;
      pendingScrollRestoreRef.current = null;
      lastRenderedLastMsgIdRef.current = null;
      setHasMoreOlder(false);
      knownMessageIdsRef.current.clear();
      for (const url of Object.values(previewUrlsRef.current)) URL.revokeObjectURL(url);
      previewMetaRef.current.clear();
      attemptedPreviewIdsRef.current.clear();
      setPreviewUrls({});
      setViewerMsgId(null);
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
    oldestCursorRef.current = null;
    pendingScrollRestoreRef.current = null;
    lastRenderedLastMsgIdRef.current = null;
    setHasMoreOlder(false);
    knownMessageIdsRef.current.clear();
    for (const url of Object.values(previewUrlsRef.current)) URL.revokeObjectURL(url);
    previewMetaRef.current.clear();
    attemptedPreviewIdsRef.current.clear();
    setPreviewUrls({});
    setViewerMsgId(null);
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
    () => messages.filter((m) => !m.reaction && !isExpired(m.expiresAt, nowMs)),
    [messages, nowMs]
  );

  // Auto-decrypt small/medium media previews in background (max 2 concurrent)
  useEffect(() => {
    if (loading || needsReauth || !isActiveTab) return;
    let cancelled = false;

    const queue = visibleMessages.filter((msg) => {
      if (msg.messageType !== 'file' || !msg.fileId || msg.decryptFailed) return false;
      if (previewUrlsRef.current[msg.id]) return false;
      if (attemptedPreviewIdsRef.current.has(msg.id)) return false;
      const kind = getMediaKind(msg.fileMeta?.mimeType, msg.fileMeta?.name ?? msg.text);
      return isAutoPreviewable(kind, msg.fileMeta?.size);
    });

    if (queue.length === 0) return;

    const pump = () => {
      while (!cancelled && activePreviewCountRef.current < 2 && queue.length > 0) {
        const next = queue.shift()!;
        if (previewUrlsRef.current[next.id] || attemptedPreviewIdsRef.current.has(next.id)) {
          continue;
        }
        attemptedPreviewIdsRef.current.add(next.id);
        activePreviewCountRef.current += 1;
        void decryptFileToPreviewUrl(next).finally(() => {
          activePreviewCountRef.current = Math.max(0, activePreviewCountRef.current - 1);
          if (!cancelled) pump();
        });
      }
    };

    pump();
    return () => {
      cancelled = true;
    };
  }, [decryptFileToPreviewUrl, isActiveTab, loading, needsReauth, visibleMessages]);

  const mediaViewerItems: MediaViewerItem[] = useMemo(() => {
    const items: MediaViewerItem[] = [];
    for (const msg of visibleMessages) {
      if (msg.messageType !== 'file' || !msg.fileId) continue;
      const url = previewUrls[msg.id];
      if (!url) continue;
      const cachedMeta = previewMetaRef.current.get(msg.id);
      const name = cachedMeta?.name ?? msg.fileMeta?.name ?? msg.text;
      const mimeType = resolveSafePreviewMimeType(
        cachedMeta?.mimeType ?? msg.fileMeta?.mimeType,
        name
      );
      const kind = getMediaKind(mimeType, name);
      if (!isViewableInModal(kind)) continue;
      items.push({
        id: msg.id,
        url,
        name,
        kind,
        mimeType,
        size: msg.fileMeta?.size,
        senderNick: msg.senderNick,
        timeLabel: formatClockTime(msg.createdAt),
      });
    }
    return items;
  }, [previewUrls, visibleMessages]);

  const handleDownloadViewerItem = useCallback(
    (id: string) => {
      const target = visibleMessages.find((m) => m.id === id);
      if (target) void handleDownloadFile(target);
    },
    [handleDownloadFile, visibleMessages]
  );

  const handleOpenViewerItem = useCallback(
    async (id: string) => {
      const item = mediaViewerItems.find((m) => m.id === id);
      if (!item) return;
      try {
        const result = await openOrShareBlobUrl(item.url, item.name, item.mimeType);
        if (result === 'saved') {
          showNotice('info', `Saved to Downloads: ${item.name}`);
        } else if (result === 'unsupported') {
          showNotice('info', 'Download the file to open it in an external app.');
        }
      } catch (err) {
        showNotice('error', err instanceof Error ? err.message : 'Failed to open file.');
      }
    },
    [mediaViewerItems, showNotice]
  );

  const reactionsByTarget = useMemo(() => {
    const byTarget = new Map<string, Map<string, Map<string, string>>>();
    const reactionEvents = messages
      .filter((m) => m.reaction && !isExpired(m.expiresAt, nowMs))
      .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));

    for (const ev of reactionEvents) {
      const r = ev.reaction!;
      let emojiMap = byTarget.get(r.targetId);
      if (!emojiMap) {
        emojiMap = new Map();
        byTarget.set(r.targetId, emojiMap);
      }
      let senders = emojiMap.get(r.emoji);
      if (!senders) {
        senders = new Map();
        emojiMap.set(r.emoji, senders);
      }
      if (r.action === 'add') {
        senders.set(ev.senderSessionId, ev.senderNick || 'Member');
      } else {
        senders.delete(ev.senderSessionId);
      }
    }

    const result: Record<string, AggregatedReaction[]> = {};
    for (const [targetId, emojiMap] of byTarget.entries()) {
      const list: AggregatedReaction[] = [];
      for (const [emoji, senders] of emojiMap.entries()) {
        if (senders.size === 0) continue;
        list.push({
          emoji,
          count: senders.size,
          reactedByMe: senders.has(session.sessionId),
          reactors: Array.from(senders.values()),
        });
      }
      if (list.length > 0) {
        result[targetId] = list;
      }
    }
    return result;
  }, [messages, nowMs, session.sessionId]);

  const handleToggleReaction = useCallback(
    async (targetId: string, emoji: string) => {
      setOpenReactionPickerId(null);
      if (needsReauth || targetId.startsWith('tmp-')) return;
      if (cooldownRemainingSec > 0) {
        showNotice('error', `Please wait ${cooldownRemainingSec}s before reacting.`);
        return;
      }
      const existing = reactionsByTarget[targetId]?.find((r) => r.emoji === emoji);
      const action: 'add' | 'remove' = existing?.reactedByMe ? 'remove' : 'add';
      const current = sessionRef.current;
      const reactionPayload = { targetId, emoji, action };
      const maxExistingTs = messagesRef.current.reduce(
        (max, m) => Math.max(max, Date.parse(m.createdAt) || 0),
        0
      );
      const nowIso = new Date(Math.max(Date.now(), maxExistingTs + 1)).toISOString();
      const tmpId = `tmp-rx-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

      // Instant optimistic reaction toggle (0ms perceived latency)
      const optimisticEvent: ChatMessageView = {
        id: tmpId,
        senderSessionId: current.sessionId,
        senderNick: current.nick,
        messageType: 'text',
        text: '',
        fileId: null,
        reaction: reactionPayload,
        createdAt: nowIso,
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      };
      setMessages((prev) => [...prev, optimisticEvent]);

      try {
        const payload: DecryptedMessagePayload = {
          text: '',
          senderNick: current.nick,
          senderSessionId: current.sessionId,
          sentAt: nowIso,
          reaction: reactionPayload,
        };
        const { ciphertext, iv } = await encryptText(current.key, JSON.stringify(payload));
        const record = await sendEncryptedMessage(
          current.server,
          current.roomId,
          current.memberToken,
          {
            senderSessionId: current.sessionId,
            messageType: 'text',
            ciphertext,
            iv,
          }
        );

        const sentAtMs = Date.now();
        lastLocalSendMsRef.current = sentAtMs;
        if (!isAdmin && settings.slowModeSeconds > 0) {
          setCooldownUntilMs(sentAtMs + settings.slowModeSeconds * 1000);
        }

        knownMessageIdsRef.current.add(record.id);
        initialMsgIdsRef.current?.add(record.id);
        const confirmedEvent: ChatMessageView = {
          id: record.id,
          senderSessionId: record.senderSessionId,
          senderNick: current.nick,
          messageType: 'text',
          text: '',
          fileId: null,
          reaction: reactionPayload,
          createdAt: record.createdAt,
          expiresAt: record.expiresAt,
        };
        let keyCache = decryptCacheRef.current.get(current.key);
        if (!keyCache) {
          keyCache = new Map();
          decryptCacheRef.current.set(current.key, keyCache);
        }
        keyCache.set(record.id, confirmedEvent);
        setMessages((prev) => {
          const alreadyHasReal = prev.some((m) => m.id === record.id);
          if (alreadyHasReal) {
            return prev.filter((m) => m.id !== tmpId);
          }
          return prev.map((m) => (m.id === tmpId ? confirmedEvent : m));
        });
      } catch (err) {
        // Roll back optimistic reaction on failure
        setMessages((prev) => prev.filter((m) => m.id !== tmpId));
        if (err instanceof SendMessageError && err.retryAfterSeconds && err.retryAfterSeconds > 0) {
          setCooldownUntilMs(Date.now() + err.retryAfterSeconds * 1000);
        }
        showNotice('error', err instanceof Error ? err.message : 'Failed to send reaction.');
      }
    },
    [cooldownRemainingSec, isAdmin, needsReauth, reactionsByTarget, settings.slowModeSeconds, showNotice]
  );

  const handleToggleReactionFromItem = useCallback(
    (id: string, emoji: string) => {
      setSelectedMsgId(null);
      void handleToggleReaction(id, emoji);
    },
    [handleToggleReaction]
  );

  const policySummary = useMemo(() => {
    const parts = [`${members.length} ${members.length === 1 ? 'member' : 'members'}`];
    if (settings.isPublic) parts.push('Public');
    if (settings.requireApproval === false) parts.push('Instant join');
    parts.push(settings.allowFiles ? `Max ${settings.maxFileMb} MB` : 'Files off');
    if (settings.slowModeSeconds > 0) parts.push(`Slow ${settings.slowModeSeconds}s`);
    if (!settings.allowJoins) parts.push('Joins locked');
    return parts.join(' · ');
  }, [members.length, settings]);

  const sidebarContent = (
    <div className="q-glass-sidebar flex flex-col h-full text-[var(--q-ink)] pt-[env(safe-area-inset-top,0px)] lg:pt-0 pb-[env(safe-area-inset-bottom,0px)] lg:pb-0">
      {/* Room header */}
      <div className="px-4 py-4 border-b border-[var(--q-border)] space-y-3 shrink-0">
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-semibold text-[var(--q-ink)] truncate">{roomTitle}</span>
          <button
            type="button"
            onClick={() => setSidebarOpen(false)}
            aria-label="Close sidebar"
            className="lg:hidden p-1.5 rounded-md text-[var(--q-ink-secondary)] hover:text-[var(--q-ink)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="text-[11px] text-[var(--q-ink-muted)]">Group ID</p>
            <p className="text-sm font-mono tabular-nums text-[var(--q-ink)] tracking-wider">
              {formatRoomId(session.roomId)}
            </p>
          </div>
          <button
            type="button"
            onClick={handleCopyRoomId}
            aria-label="Copy 10-digit group ID"
            className="p-2 rounded-md text-[var(--q-ink-secondary)] hover:text-[var(--q-ink)] hover:bg-[var(--q-elevated)] transition-colors shrink-0"
          >
            {copiedId ? <Check className="w-4 h-4 text-[#3ea374]" /> : <Copy className="w-4 h-4" />}
          </button>
        </div>

        <div className="space-y-1.5 pt-2 border-t border-[var(--q-border)] text-[11px] text-[var(--q-ink-muted)]">
          <div className="flex items-center justify-between gap-2">
            <span>Fingerprint</span>
            <span className="font-mono tabular-nums text-[var(--q-ink-secondary)]">{session.fingerprint}</span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span>Session</span>
            <span className="text-[var(--q-ink-secondary)]">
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
              <h2 className="text-xs font-medium text-[var(--q-ink-secondary)]">Pending requests</h2>
              <span className="text-xs font-mono tabular-nums text-[#d2943a]">
                {pendingRequests.length}
              </span>
            </div>

            {pendingRequests.length === 0 ? (
              <p className="px-1.5 text-xs text-[var(--q-ink-muted)]">No pending requests.</p>
            ) : (
              <div className="divide-y divide-[var(--q-border)] border-t border-b border-[var(--q-border)]">
                {pendingRequests.map((req) => (
                  <div key={req.id} className="py-2.5 px-1.5 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0 flex items-center gap-1.5">
                        <span className="text-sm font-medium text-[var(--q-ink)] truncate">{req.nick}</span>
                        {req.isPublicJoin && (
                          <span className="text-[10px] font-medium text-[#3ea374] shrink-0">
                            public
                          </span>
                        )}
                      </div>
                      <span className="text-[11px] font-mono tabular-nums text-[var(--q-ink-muted)] shrink-0">
                        {formatClockTime(req.createdAt)}
                      </span>
                    </div>
                    {req.note && (
                      <p className="text-xs leading-relaxed text-[var(--q-ink-secondary)] bg-[var(--q-canvas)] border border-[var(--q-border)] rounded-md px-2.5 py-1.5 whitespace-pre-wrap break-words">
                        {req.note}
                      </p>
                    )}
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleDecision(req, 'approved')}
                        aria-label={`Approve ${req.nick}`}
                        className="h-9 lg:h-7 inline-flex items-center justify-center gap-1 rounded-md bg-[var(--q-accent)] hover:bg-[var(--q-accent-hover)] text-[var(--q-accent-text)] text-xs font-semibold transition-colors whitespace-nowrap"
                      >
                        <Check className="w-3.5 h-3.5" aria-hidden="true" />
                        Approve
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDecision(req, 'rejected')}
                        aria-label={`Reject ${req.nick}`}
                        className="h-9 lg:h-7 inline-flex items-center justify-center gap-1 rounded-md bg-[var(--q-elevated)] border border-[var(--q-border)] hover:border-[#d85c5c] hover:text-[#f0b4b4] text-xs text-[var(--q-ink-secondary)] transition-colors whitespace-nowrap"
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
            <h2 className="text-xs font-medium text-[var(--q-ink-secondary)]">Members</h2>
            <span className="text-xs font-mono tabular-nums text-[var(--q-ink-muted)]">{members.length}</span>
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
                  className="group flex items-center justify-between gap-2 px-1.5 py-2 rounded-md hover:bg-[var(--q-elevated)] transition-colors"
                >
                  <div className="min-w-0 flex items-center gap-2">
                    <span className="w-6 h-6 rounded-md bg-[var(--q-elevated)] border border-[var(--q-border)] text-[10px] font-semibold text-[var(--q-ink-secondary)] flex items-center justify-center shrink-0">
                      {getNickInitials(member.nick)}
                    </span>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="text-sm text-[var(--q-ink)] truncate">{member.nick}</span>
                        {isSelf && <span className="text-[11px] text-[var(--q-ink-muted)] shrink-0">you</span>}
                      </div>
                      {(member.role === 'admin' || isMuted) && (
                        <div className="flex items-center gap-1.5 text-[11px] text-[var(--q-ink-muted)]">
                          {member.role === 'admin' && (
                            <span className="text-[var(--q-ink-secondary)]">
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
                        className="p-2 lg:p-1.5 rounded text-[var(--q-ink-muted)] hover:text-[var(--q-ink)] hover:bg-[var(--q-border)] transition-colors"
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
                        className={`p-2 lg:p-1.5 rounded transition-colors ${
                          isMuted
                            ? 'text-[#d2943a] hover:text-[var(--q-ink)] hover:bg-[var(--q-border)]'
                            : 'text-[var(--q-ink-muted)] hover:text-[#d2943a] hover:bg-[var(--q-border)]'
                        }`}
                      >
                        {isMuted ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleKick(member)}
                        title="Remove from group"
                        aria-label={`Remove ${member.nick}`}
                        className="p-2 lg:p-1.5 rounded text-[var(--q-ink-muted)] hover:text-[#d85c5c] hover:bg-[var(--q-border)] transition-colors"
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
      <div className="p-3 border-t border-[var(--q-border)] space-y-2 shrink-0">
        {isAdmin && (
          <button
            type="button"
            onClick={() => {
              setSidebarOpen(false);
              setSettingsOpen(true);
            }}
            className="q-glass-control w-full h-9 px-3 inline-flex items-center gap-2 rounded-xl border hover:border-[var(--q-border-strong)] text-xs font-medium text-[var(--q-ink)] transition-colors"
          >
            <Settings className="w-3.5 h-3.5" aria-hidden="true" />
            Group settings
          </button>
        )}
        <button
          type="button"
          disabled={leaving}
          onClick={() => void handleLeaveSelf()}
          className="w-full h-9 px-3 inline-flex items-center gap-2 rounded-xl text-xs font-medium text-[var(--q-ink-secondary)] hover:text-[#f0b4b4] hover:bg-[#d85c5c]/10 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
        >
          <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
          {leaving ? 'Leaving...' : 'Leave this group'}
        </button>
      </div>
    </div>
  );

  return (
    <div className="q-chat-shell flex-1 flex min-w-0 h-full overflow-hidden text-[var(--q-ink)]">
      {/* Desktop room sidebar */}
      <aside className="hidden lg:block w-[264px] border-r border-[var(--q-border)] shrink-0 h-full">
        {sidebarContent}
      </aside>

      {/* Mobile sidebar drawer */}
      {sidebarOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div className="w-[272px] max-w-[85vw] h-full border-r border-[var(--q-border)] shrink-0">
            {sidebarContent}
          </div>
          <div className="q-glass-backdrop flex-1" onClick={() => setSidebarOpen(false)} aria-hidden="true" />
        </div>
      )}

      {/* Full-width main chat pane */}
      <div className="flex-1 flex flex-col min-w-0 min-h-0 h-full overflow-hidden">
        {/* Top bar */}
        <header className="q-glass-header h-14 px-3 sm:px-6 lg:px-7 border-b flex items-center justify-between gap-2 sm:gap-4 shrink-0 z-10">
          <div className="flex items-center gap-2 sm:gap-3 min-w-0">
            <button
              type="button"
              onClick={() => {
                textareaRef.current?.blur();
                setSidebarOpen(true);
              }}
              aria-label="Open group panel"
              className="lg:hidden h-9 w-9 inline-flex items-center justify-center -ml-1 rounded-xl text-[var(--q-ink-secondary)] hover:text-[var(--q-ink)] hover:bg-[var(--q-elevated)] shrink-0"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-baseline gap-2.5 min-w-0">
              <h1 className="text-sm sm:text-[15px] font-semibold text-[var(--q-ink)] truncate">
                {roomTitle}
              </h1>
              <span className="hidden md:inline text-xs text-[var(--q-ink-muted)] truncate whitespace-nowrap tabular-nums">
                {policySummary}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {isAdmin && pendingRequests.length > 0 && (
              <button
                type="button"
                onClick={() => setSidebarOpen(true)}
                className="lg:hidden h-8 px-2 rounded-lg bg-[#d2943a]/15 text-[#e6b364] text-xs font-medium whitespace-nowrap tabular-nums"
              >
                {pendingRequests.length}
              </button>
            )}
            {isAdmin && (
              <button
                type="button"
                onClick={() => setSettingsOpen(true)}
                aria-label="Open group settings"
                className="q-glass-control h-9 w-9 sm:w-auto sm:h-8 sm:px-3 inline-flex items-center justify-center gap-1.5 rounded-xl border hover:border-[var(--q-border-strong)] text-xs text-[var(--q-ink-secondary)] hover:text-[var(--q-ink)] transition-colors whitespace-nowrap shrink-0"
              >
                <Settings className="w-4 h-4 sm:w-3.5 sm:h-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Group settings</span>
              </button>
            )}
            {session.server.mode === 'relay' && (
              <button
                type="button"
                onClick={handleManualPurge}
                aria-label="Purge expired messages"
                className="q-glass-control h-9 w-9 sm:w-auto sm:h-8 sm:px-3 inline-flex items-center justify-center gap-1.5 rounded-xl border hover:border-[var(--q-border-strong)] text-xs text-[var(--q-ink-secondary)] hover:text-[var(--q-ink)] transition-colors whitespace-nowrap shrink-0"
              >
                <Clock className="w-4 h-4 sm:w-3.5 sm:h-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Purge expired</span>
              </button>
            )}
          </div>
        </header>

        {/* Inline notice banner */}
        {notice && (
          <div
            role={notice.kind === 'error' ? 'alert' : 'status'}
            className={`px-4 sm:px-6 lg:px-7 py-2 text-xs border-b border-[var(--q-border)] flex items-center justify-between gap-4 shrink-0 ${
              notice.kind === 'error'
                ? 'bg-[#d85c5c]/10 text-[#f0b4b4]'
                : 'bg-[var(--q-elevated)] text-[var(--q-ink)]'
            }`}
          >
            <span className="min-w-0 flex-1 break-words">{notice.text}</span>
            <button
              type="button"
              onClick={() => setNotice(null)}
              aria-label="Close notification"
              className="p-0.5 text-[var(--q-ink-secondary)] hover:text-[var(--q-ink)] shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Full-width asymmetric chat stream */}
        <main
          ref={streamRef}
          onScroll={handleStreamScroll}
          className="q-chat-stream flex-1 min-h-0 min-w-0 w-full px-4 sm:px-6 lg:px-8 py-5"
          aria-label="Encrypted message stream"
        >
          {loading ? (
            <div className="space-y-4 py-2">
              <div className="flex flex-col items-start gap-2">
                <div className="h-3 w-24 rounded bg-[var(--q-elevated)]" />
                <div className="h-12 w-72 max-w-[82%] rounded-2xl rounded-bl-sm bg-[var(--q-other-bg)]" />
              </div>
              <div className="flex flex-col items-end gap-2">
                <div className="h-11 w-64 max-w-[76%] rounded-2xl rounded-br-sm bg-[var(--q-elevated)]" />
              </div>
            </div>
          ) : visibleMessages.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center gap-3 py-16">
              <Lock className="w-5 h-5 text-[var(--q-ink-muted)]" aria-hidden="true" />
              <div className="space-y-1.5 max-w-md">
                <p className="text-sm font-medium text-[var(--q-ink)]">No messages yet</p>
                <p className="text-xs leading-relaxed text-[var(--q-ink-secondary)]">
                  Share the Group ID (
                  <span className="font-mono text-[var(--q-ink)] tabular-nums">
                    {formatRoomId(session.roomId)}
                  </span>
                  ){settings.isPublic ? ' — anyone can request to join with a note.' : ' and password.'} Messages and files auto-delete after 24 hours.
                </p>
              </div>
            </div>
          ) : (
            <div className="w-full space-y-1">
              {hasMoreOlder && (
                <div className="flex justify-center pb-3">
                  <button
                    type="button"
                    disabled={loadingOlder}
                    onClick={() => void handleLoadOlderMessages()}
                    className="q-glass-control h-8 px-3 inline-flex items-center gap-1.5 rounded-xl border text-xs text-[var(--q-ink-secondary)] hover:text-[var(--q-ink)] hover:border-[var(--q-border-strong)] disabled:opacity-60 transition-colors"
                  >
                    {loadingOlder && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
                    <span>{loadingOlder ? 'Loading older messages...' : 'Load older messages'}</span>
                  </button>
                </div>
              )}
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

                const animateIn =
                  initialMsgIdsRef.current !== null && !initialMsgIdsRef.current.has(msg.id);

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
                    isLoadingPreview={Boolean(loadingPreviewIds[msg.id])}
                    isDownloading={downloadingFileId === msg.id}
                    isHighlighted={highlightedMsgId === msg.id}
                    reactions={reactionsByTarget[msg.id] ?? EMPTY_REACTIONS}
                    reactionPickerOpen={openReactionPickerId === msg.id}
                    mobileActionsOpen={selectedMsgId === msg.id}
                    isFirstMessage={idx === 0}
                    animateIn={animateIn}
                    appearance={appearance}
                    onToggleMobileActions={handleToggleMobileActions}
                    onDelete={handleDeleteMessage}
                    onDownload={handleDownloadFile}
                    onPreviewMedia={handlePreviewMedia}
                    onOpenViewer={handleOpenViewer}
                    onReply={handleReplyFromItem}
                    onToggleReactionPicker={handleToggleReactionPicker}
                    onCloseReactionPicker={handleCloseReactionPicker}
                    onToggleReaction={handleToggleReactionFromItem}
                    onJumpToMessage={handleJumpToMessage}
                  />
                );
              })}
            </div>
          )}
          <div ref={bottomRef} />
        </main>

        {/* Password rotation unlock bar OR full-width desktop composer */}
        {needsReauth ? (
          <footer className="border-t border-[#3a3326] bg-[#16130e] px-3 sm:px-6 lg:px-8 pt-3.5 pb-[max(0.875rem,env(safe-area-inset-bottom))] shrink-0">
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
                  className="flex-1 h-9 px-3 rounded-md bg-[var(--q-canvas)] border border-[#3a3326] text-sm text-[var(--q-ink)] focus:border-[#d2943a] focus:outline-none min-w-0"
                />
                <button
                  type="submit"
                  disabled={reauthBusy || !reauthPassword}
                  className="h-9 px-4 rounded-md bg-[var(--q-accent)] hover:bg-[var(--q-accent-hover)] disabled:opacity-50 text-[var(--q-accent-text)] text-xs font-semibold whitespace-nowrap shrink-0"
                >
                  {reauthBusy ? 'Unlocking...' : 'Unlock'}
                </button>
              </div>
            </form>
            {reauthError && <p className="mt-2 text-xs text-[#f0b4b4]">{reauthError}</p>}
          </footer>
        ) : (
          <footer className="q-glass-composer-wrap px-3 sm:px-6 lg:px-8 pt-2.5 sm:pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] shrink-0 w-full space-y-2 z-10">
            {replyingTo && (
              <div className="q-glass-control q-reply-bar-in flex items-center justify-between gap-3 px-3.5 py-2 rounded-xl border">
                <div className="min-w-0 flex items-start gap-2">
                  <Reply className="w-3.5 h-3.5 mt-0.5 text-[var(--q-ink-secondary)] shrink-0" aria-hidden="true" />
                  <div className="min-w-0">
                    <p className="text-[11px] font-semibold text-[var(--q-ink)] truncate">
                      Replying to {replyingTo.senderNick}
                    </p>
                    <p className="text-xs text-[var(--q-ink-secondary)] truncate">
                      {replyingTo.messageType === 'file' ? 'File: ' : ''}
                      {buildReplyPreview(replyingTo).preview}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setReplyingTo(null)}
                  aria-label="Cancel reply"
                  className="p-1.5 rounded-lg text-[var(--q-ink-muted)] hover:text-[var(--q-ink)] hover:bg-[var(--q-elevated)] transition-colors shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}

            <form
              onSubmit={handleFormSubmit}
              className="q-glass-composer-bar flex items-end gap-2 p-1.5 rounded-2xl border w-full"
            >
              <input
                ref={fileInputRef}
                type="file"
                onChange={handleFileChange}
                className="sr-only"
                tabIndex={-1}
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
                className="h-9 w-9 inline-flex items-center justify-center rounded-xl text-[var(--q-ink-secondary)] hover:text-[var(--q-ink)] hover:bg-[var(--q-ink)]/10 disabled:opacity-40 disabled:cursor-not-allowed transition-colors shrink-0"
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
                onFocus={() => {
                  const stream = streamRef.current;
                  if (!stream) return;
                  const dist = stream.scrollHeight - stream.scrollTop - stream.clientHeight;
                  if (dist < 220) {
                    window.setTimeout(() => {
                      scrollStreamToBottom('auto');
                    }, 180);
                  }
                }}
                style={{
                  fontFamily: getFontById(appearance.fontFamily).stack,
                  fontSize: getFontSizeById(appearance.fontSize).px,
                }}
                placeholder={
                  cooldownRemainingSec > 0
                    ? selfMutedUntilMs > nowMs
                      ? `Muted (${cooldownRemainingSec}s)...`
                      : `Wait ${cooldownRemainingSec}s...`
                    : uploadingFile
                      ? 'Encrypting file...'
                      : replyingTo
                        ? `Reply to ${replyingTo.senderNick}...`
                        : 'Message...'
                }
                aria-label="Encrypted message text"
                className="flex-1 min-h-[36px] max-h-[128px] px-2 py-1.5 bg-transparent leading-snug text-[var(--q-ink)] placeholder:text-[var(--q-ink-muted)] focus:outline-none overflow-y-auto min-w-0 resize-none"
              />

              <button
                type="submit"
                disabled={!draft.trim() || cooldownRemainingSec > 0}
                data-ready={Boolean(draft.trim() && cooldownRemainingSec === 0)}
                aria-label="Send message"
                className="q-send-btn h-9 w-9 sm:w-auto sm:px-3.5 inline-flex items-center justify-center gap-2 rounded-xl bg-[var(--q-accent)] hover:bg-[var(--q-accent-hover)] disabled:opacity-40 disabled:cursor-not-allowed text-[var(--q-accent-text)] font-semibold text-sm shrink-0 whitespace-nowrap tabular-nums"
              >
                <Send
                  key={sendAnimKey}
                  className={`w-4 h-4 ${sendAnimKey > 0 ? 'q-send-icon-launch' : ''}`}
                  aria-hidden="true"
                />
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
          keyExtractable={session.key.extractable}
          onClose={() => setSettingsOpen(false)}
          onSaveSettings={handleSaveSettings}
          onRotatePassword={handleRotatePassword}
          onClearMessages={handleClearMessages}
          onResetLockouts={handleResetLockouts}
          onDestroyRoom={handleDestroyRoom}
        />
      )}

      {/* In-app Encrypted Media Viewer */}
      <MediaViewerModal
        items={mediaViewerItems}
        activeId={viewerMsgId}
        onSelect={setViewerMsgId}
        onDownload={handleDownloadViewerItem}
        onOpenExternal={(id) => void handleOpenViewerItem(id)}
        onClose={() => setViewerMsgId(null)}
      />
    </div>
  );
}
