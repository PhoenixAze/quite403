import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Eye, EyeOff, Palette, RefreshCw } from 'lucide-react';
import type { PublicRoomRecord, RoomLookupRecord, ServerConfig } from '../types';
import {
  formatRoomId,
  generateRoomId,
  getPasswordStrength,
  MAX_JOIN_NOTE_LENGTH,
  MIN_PASSWORD_LENGTH,
  sanitizeJoinNote,
  validateNick,
  validatePassword,
  validateRoomId,
} from '../lib/validation';
import {
  decryptText,
  deriveRoomCrypto,
  encryptText,
  generateJoinKeyPair,
  randomSaltBase64,
  randomSessionId,
  randomToken,
} from '../lib/crypto';
import { resolveAppServerConfig } from '../lib/appConfig';
import { createRoom, JoinRequestError, lookupRoom, submitJoinRequest } from '../lib/chatBackend';
import { ReadmeModal } from './ReadmeModal';
import { AboutModal } from './AboutModal';

export type EntryMode = 'join-lookup' | 'join-auth' | 'create';

interface EntryViewProps {
  initialReadmeAcknowledged?: boolean;
  hasOpenRooms?: boolean;
  existingRoomIds?: string[];
  onReadmeAcknowledged?: () => void;
  onOpenAppearance?: () => void;
  onCancel?: () => void;
  onOpenExistingRoom?: (roomId: string) => void;
  onJoinedPending: (data: {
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
    rememberSession: boolean;
    key?: CryptoKey;
  }) => void;
  onRoomCreated: (data: {
    server: ServerConfig;
    room: PublicRoomRecord;
    roomTitle: string;
    nick: string;
    sessionId: string;
    memberToken: string;
    adminToken: string;
    fingerprint: string;
    rememberSession: boolean;
    key: CryptoKey;
  }) => void;
}

export function EntryView({
  initialReadmeAcknowledged = false,
  hasOpenRooms = false,
  existingRoomIds = [],
  onReadmeAcknowledged,
  onOpenAppearance,
  onCancel,
  onOpenExistingRoom,
  onJoinedPending,
  onRoomCreated,
}: EntryViewProps) {
  const [mode, setMode] = useState<EntryMode>('join-lookup');
  const [hasReadReadme, setHasReadReadme] = useState(initialReadmeAcknowledged);
  const [readmeOpen, setReadmeOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const pointerRef = useRef<HTMLDivElement | null>(null);
  const pointerRafRef = useRef<number | null>(null);
  const pointerPosRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });

  // Join flow state (Group ID -> Nick + Password/Public + Optional Note -> Admin Approval)
  const [joinRoomId, setJoinRoomId] = useState('');
  const [foundRoom, setFoundRoom] = useState<RoomLookupRecord | null>(null);
  const [foundServer, setFoundServer] = useState<ServerConfig | null>(null);
  const [joinPassword, setJoinPassword] = useState('');
  const [joinNick, setJoinNick] = useState('');
  const [joinNote, setJoinNote] = useState('');
  const [showJoinPassword, setShowJoinPassword] = useState(false);

  // Create flow state
  const [createRoomId, setCreateRoomId] = useState(() => generateRoomId());
  const [createTitle, setCreateTitle] = useState('');
  const [createIsPublic, setCreateIsPublic] = useState(false);
  const [createPassword, setCreatePassword] = useState('');
  const [createPasswordConfirm, setCreatePasswordConfirm] = useState('');
  const [createNick, setCreateNick] = useState('');
  const [showCreatePassword, setShowCreatePassword] = useState(false);
  const [rememberSession, setRememberSession] = useState(true);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lockedUntilMs, setLockedUntilMs] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const passwordStrength = getPasswordStrength(createPassword);
  const lockoutRemainingMs = lockedUntilMs ? Math.max(0, lockedUntilMs - nowMs) : 0;
  const isLockedOut = lockoutRemainingMs > 0;
  const joinDigitsCount = joinRoomId.replace(/\D/g, '').length;

  useEffect(() => {
    if (!lockedUntilMs) return;
    const update = () => {
      const current = Date.now();
      setNowMs(current);
      if (current >= lockedUntilMs) {
        setLockedUntilMs(null);
      }
    };
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [lockedUntilMs]);

  useEffect(() => {
    return () => {
      if (pointerRafRef.current !== null) {
        window.cancelAnimationFrame(pointerRafRef.current);
      }
    };
  }, []);

  const formatLockout = (ms: number): string => {
    const totalSeconds = Math.ceil(ms / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  };

  const formatTypedRoomId = (raw: string): string => {
    const digits = raw.replace(/\D/g, '').slice(0, 10);
    if (digits.length <= 3) return digits;
    if (digits.length <= 6) return `${digits.slice(0, 3)} ${digits.slice(3)}`;
    return `${digits.slice(0, 3)} ${digits.slice(3, 6)} ${digits.slice(6)}`;
  };

  const switchMode = (next: EntryMode) => {
    if (!hasReadReadme) return;
    setMode(next);
    setError(null);
    setLockedUntilMs(null);
    if (next === 'join-lookup') {
      setFoundRoom(null);
      setFoundServer(null);
      setJoinPassword('');
      setJoinNote('');
    }
  };

  const handleLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!hasReadReadme) return;
    setError(null);

    const resolved = resolveAppServerConfig();
    if (!resolved.config) {
      setError(resolved.error ?? 'Supabase connection is not configured.');
      return;
    }

    const idCheck = validateRoomId(joinRoomId);
    if (!idCheck.valid) {
      setError(idCheck.error ?? 'Group ID must be exactly 10 digits.');
      return;
    }

    if (existingRoomIds.includes(idCheck.cleaned)) {
      onOpenExistingRoom?.(idCheck.cleaned);
      return;
    }

    setBusy(true);
    try {
      const room = await lookupRoom(resolved.config, idCheck.cleaned);
      if (!room) {
        setError('No group found with this ID.');
        return;
      }
      if (room.allowJoins === false) {
        setError('The admin has temporarily paused new joins for this group.');
        return;
      }
      setFoundServer(resolved.config);
      setFoundRoom(room);
      setMode('join-auth');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'An error occurred while looking up the group.');
    } finally {
      setBusy(false);
    }
  };

  const handleJoinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!hasReadReadme || !foundRoom || !foundServer || isLockedOut) return;
    setError(null);

    const nickCheck = validateNick(joinNick);
    if (!nickCheck.valid) {
      setError(nickCheck.error ?? 'Choose a valid nickname.');
      return;
    }

    const cleanedNote = sanitizeJoinNote(joinNote);
    const isPublicRoom = Boolean(foundRoom.isPublic);

    if (!isPublicRoom && !joinPassword) {
      setError('Enter the group password.');
      return;
    }

    setBusy(true);
    try {
      const sessionId = randomSessionId();
      const memberToken = randomToken(32);

      if (isPublicRoom) {
        const keyPair = await generateJoinKeyPair();
        const { request, room } = await submitJoinRequest(foundServer, {
          roomId: foundRoom.id,
          sessionId,
          nick: nickCheck.cleaned,
          memberToken,
          note: cleanedNote,
          requesterPubkey: keyPair.publicKeyJwk,
        });

        setLockedUntilMs(null);
        onJoinedPending({
          server: foundServer,
          room,
          roomTitle: `Group ${formatRoomId(room.id)}`,
          requestId: request.id,
          nick: nickCheck.cleaned,
          note: cleanedNote || undefined,
          isPublicJoin: true,
          requesterPrivateKeyJwk: keyPair.privateKeyJwk,
          sessionId,
          memberToken,
          fingerprint: 'Pending',
          expiresAt: request.expiresAt,
          rememberSession,
        });
        return;
      }

      const derived = await deriveRoomCrypto(joinPassword, foundRoom.salt, {
        extractable: rememberSession,
      });

      const { request, room } = await submitJoinRequest(foundServer, {
        roomId: foundRoom.id,
        sessionId,
        nick: nickCheck.cleaned,
        memberToken,
        passwordVerifier: derived.passwordVerifier,
        note: cleanedNote,
      });

      let decryptedTitle = `Group ${formatRoomId(room.id)}`;
      try {
        decryptedTitle = await decryptText(derived.key, room.titleCiphertext, room.titleIv);
      } catch {
        // Fallback title
      }

      setLockedUntilMs(null);
      onJoinedPending({
        server: foundServer,
        room,
        roomTitle: decryptedTitle,
        requestId: request.id,
        nick: nickCheck.cleaned,
        note: cleanedNote || undefined,
        isPublicJoin: false,
        sessionId,
        memberToken,
        fingerprint: derived.fingerprint,
        expiresAt: request.expiresAt,
        rememberSession,
        key: derived.key,
      });
    } catch (err) {
      if (err instanceof JoinRequestError && err.code === 'password_required') {
        setFoundRoom((prev) => (prev ? { ...prev, isPublic: false } : prev));
      } else if (err instanceof JoinRequestError && err.code === 'locked_out' && err.lockedUntil) {
        const parsed = Date.parse(err.lockedUntil);
        if (!Number.isNaN(parsed) && parsed > Date.now()) {
          setLockedUntilMs(parsed);
          setNowMs(Date.now());
        }
      }
      setError(err instanceof Error ? err.message : 'Failed to send join request.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!hasReadReadme) return;
    setError(null);

    const resolved = resolveAppServerConfig();
    if (!resolved.config) {
      setError(resolved.error ?? 'Supabase connection is not configured.');
      return;
    }

    const idCheck = validateRoomId(createRoomId);
    if (!idCheck.valid) {
      setError(idCheck.error ?? 'Enter a 10-digit group ID.');
      return;
    }
    const nickCheck = validateNick(createNick);
    if (!nickCheck.valid) {
      setError(nickCheck.error ?? 'Choose a nickname for the admin.');
      return;
    }
    if (!createIsPublic) {
      const pwCheck = validatePassword(createPassword);
      if (!pwCheck.valid) {
        setError(pwCheck.error ?? `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
        return;
      }
      if (createPassword !== createPasswordConfirm) {
        setError('Passwords do not match.');
        return;
      }
    }

    setBusy(true);
    try {
      const salt = randomSaltBase64(16);
      // Public rooms always use an extractable key so admins can wrap it via ECDH for approved applicants.
      const effectiveSecret = createIsPublic ? randomToken(32) : createPassword;
      const derived = await deriveRoomCrypto(effectiveSecret, salt, {
        extractable: createIsPublic || rememberSession,
      });
      const titlePlain = createTitle.trim() || `Group ${formatRoomId(idCheck.cleaned)}`;
      const encryptedTitle = await encryptText(derived.key, titlePlain);

      const adminToken = randomToken(32);
      const memberToken = randomToken(32);
      const adminSessionId = randomSessionId();

      const room = await createRoom(resolved.config, {
        id: idCheck.cleaned,
        titleCiphertext: encryptedTitle.ciphertext,
        titleIv: encryptedTitle.iv,
        salt,
        passwordVerifier: derived.passwordVerifier,
        adminToken,
        memberToken,
        adminSessionId,
        adminNick: nickCheck.cleaned,
        isPublic: createIsPublic,
      });

      onRoomCreated({
        server: resolved.config,
        room,
        roomTitle: titlePlain,
        nick: nickCheck.cleaned,
        sessionId: adminSessionId,
        memberToken,
        adminToken,
        fingerprint: derived.fingerprint,
        rememberSession,
        key: derived.key,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create group.');
    } finally {
      setBusy(false);
    }
  };

  const isJoinTab = mode !== 'create';
  const inputClass =
    'q-entry-input w-full h-10 px-3 rounded-lg border border-[var(--q-border)] text-sm text-[var(--q-ink)] placeholder:text-[var(--q-ink-muted)] focus:border-[var(--q-border-strong)] focus:outline-none disabled:cursor-not-allowed transition-colors';

  const strengthLevelIndex =
    passwordStrength.level === 'strong' ? 3 : passwordStrength.level === 'medium' ? 2 : 1;

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'mouse') return;
    const rootEl = rootRef.current;
    const spotEl = pointerRef.current;
    if (!rootEl || !spotEl) return;
    const rect = rootEl.getBoundingClientRect();
    pointerPosRef.current = {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    };
    if (pointerRafRef.current !== null) return;
    pointerRafRef.current = window.requestAnimationFrame(() => {
      pointerRafRef.current = null;
      const el = pointerRef.current;
      if (!el) return;
      const { x, y } = pointerPosRef.current;
      el.style.opacity = '1';
      el.style.transform = `translate3d(${(x - 280).toFixed(1)}px, ${(y - 280).toFixed(1)}px, 0)`;
    });
  };

  const handlePointerLeave = () => {
    const spotEl = pointerRef.current;
    if (spotEl) {
      spotEl.style.opacity = '0';
    }
  };

  return (
    <div
      ref={rootRef}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      className={`relative min-h-full overflow-hidden bg-[var(--q-canvas)] text-[var(--q-ink)] flex flex-col px-4 sm:px-6 ${
        hasOpenRooms
          ? 'py-4 sm:py-5 pb-[max(1.25rem,env(safe-area-inset-bottom))]'
          : 'pt-[max(1.25rem,env(safe-area-inset-top))] pb-[max(1.25rem,env(safe-area-inset-bottom))]'
      }`}
    >
      {/* Lightweight compositor-only ambient background motion */}
      <div
        aria-hidden="true"
        className="q-ambient-layer pointer-events-none select-none absolute inset-0 overflow-hidden z-0"
      >
        <div className="q-ambient-sweep absolute top-1/2 left-1/2 w-[1080px] h-[1080px]" />
        <div className="q-ambient-orb-a absolute -top-52 left-1/2 -ml-[460px] w-[760px] h-[760px]" />
        <div className="q-ambient-orb-b absolute -bottom-60 right-1/2 -mr-[480px] w-[820px] h-[820px]" />
        <div className="q-ambient-orb-c absolute top-1/2 left-1/2 -ml-[360px] -mt-[360px] w-[720px] h-[720px]" />
        <div
          ref={pointerRef}
          className="q-ambient-pointer absolute top-0 left-0 w-[560px] h-[560px] opacity-0"
        />
      </div>

      {/* Minimal top utility row */}
      <header className="relative z-10 w-full flex items-center justify-between gap-4 shrink-0">
        <div className="min-w-0">
          {hasOpenRooms && onCancel && (
            <button
              type="button"
              onClick={onCancel}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--q-ink-secondary)] hover:text-[var(--q-ink)] transition-colors whitespace-nowrap"
            >
              <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
              Back to groups
            </button>
          )}
        </div>

        {onOpenAppearance && (
          <button
            type="button"
            onClick={onOpenAppearance}
            aria-label="Open appearance settings"
            title="Theme & font"
            className="h-8 w-8 inline-flex items-center justify-center rounded-lg border border-[var(--q-border)] bg-[var(--q-surface)]/85 text-[var(--q-ink-secondary)] hover:text-[var(--q-ink)] hover:border-[var(--q-border-strong)] transition-colors shrink-0"
          >
            <Palette className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        )}
      </header>

      {/* Compact centered entry window */}
      <main className="relative z-10 flex-1 flex flex-col items-center justify-center py-6">
        <div className="w-full max-w-[376px]">
          <section
            aria-label="Group entry"
            className="q-entry-glass rounded-xl border p-5 space-y-4"
          >
            {/* Compact disclaimer gate row */}
            {!hasReadReadme && (
              <div
                role="region"
                aria-label="Notice required before entry"
                className="flex items-center justify-between gap-3 pb-3.5 border-b border-[var(--q-border)] text-xs"
              >
                <span className="text-[var(--q-ink-secondary)]">
                  Accept the notice to unlock entry.
                </span>
                <button
                  type="button"
                  onClick={() => setReadmeOpen(true)}
                  className="text-[var(--q-ink)] font-semibold underline underline-offset-4 hover:opacity-80 transition-opacity whitespace-nowrap shrink-0"
                >
                  Open
                </button>
              </div>
            )}

            <fieldset
              disabled={!hasReadReadme}
              aria-disabled={!hasReadReadme}
              className={`space-y-4 border-0 p-0 m-0 min-w-0 transition-opacity duration-150 ${
                hasReadReadme ? 'opacity-100' : 'opacity-45 select-none'
              }`}
            >
              {/* Segmented mode switcher */}
              {mode !== 'join-auth' && (
                <div
                  role="tablist"
                  aria-label="Entry mode"
                  className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-[var(--q-canvas)] border border-[var(--q-border)]"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={isJoinTab}
                    disabled={!hasReadReadme}
                    onClick={() => switchMode('join-lookup')}
                    className={`h-8 rounded-md text-xs font-semibold transition-colors whitespace-nowrap disabled:cursor-not-allowed ${
                      isJoinTab
                        ? 'bg-[var(--q-elevated)] text-[var(--q-ink)] border border-[var(--q-border-strong)]'
                        : 'border border-transparent text-[var(--q-ink-muted)] hover:text-[var(--q-ink-secondary)]'
                    }`}
                  >
                    Join
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={mode === 'create'}
                    disabled={!hasReadReadme}
                    onClick={() => switchMode('create')}
                    className={`h-8 rounded-md text-xs font-semibold transition-colors whitespace-nowrap disabled:cursor-not-allowed ${
                      mode === 'create'
                        ? 'bg-[var(--q-elevated)] text-[var(--q-ink)] border border-[var(--q-border-strong)]'
                        : 'border border-transparent text-[var(--q-ink-muted)] hover:text-[var(--q-ink-secondary)]'
                    }`}
                  >
                    Create
                  </button>
                </div>
              )}

              {/* Join step 1: Room ID lookup */}
              {mode === 'join-lookup' && (
                <form onSubmit={handleLookup} className="space-y-3.5">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor="join-room-id"
                        className="text-xs font-medium text-[var(--q-ink-secondary)]"
                      >
                        Room ID
                      </label>
                      <span className="text-[11px] font-mono tabular-nums text-[var(--q-ink-muted)]">
                        {joinDigitsCount}/10
                      </span>
                    </div>
                    <input
                      id="join-room-id"
                      type="text"
                      inputMode="numeric"
                      required
                      disabled={!hasReadReadme}
                      maxLength={14}
                      value={joinRoomId}
                      onChange={(e) => setJoinRoomId(formatTypedRoomId(e.target.value))}
                      placeholder="482 910 3745"
                      className="q-entry-input w-full h-11 px-3.5 rounded-lg border border-[var(--q-border)] text-base text-[var(--q-ink)] placeholder:text-[var(--q-ink-muted)]/60 focus:border-[var(--q-border-strong)] focus:outline-none disabled:cursor-not-allowed transition-colors font-mono tabular-nums tracking-[0.14em]"
                    />
                  </div>

                  {error && (
                    <div
                      role="alert"
                      className="rounded-lg border border-[#d85c5c]/40 bg-[#d85c5c]/10 px-3 py-2 text-xs text-[#f0b4b4]"
                    >
                      {error}
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={!hasReadReadme || busy}
                    className="w-full h-10 inline-flex items-center justify-center gap-1.5 rounded-lg bg-[var(--q-accent)] hover:bg-[var(--q-accent-hover)] disabled:opacity-50 disabled:cursor-not-allowed text-[var(--q-accent-text)] font-semibold text-sm transition-colors whitespace-nowrap"
                  >
                    <span>{busy ? 'Checking...' : 'Continue'}</span>
                    {!busy && <ArrowRight className="w-4 h-4" aria-hidden="true" />}
                  </button>
                </form>
              )}

              {/* Join step 2: Nick + Password (private) or Public Request + Optional Note */}
              {mode === 'join-auth' && foundRoom && foundServer && (
                <div className="space-y-3.5">
                  <div className="flex items-center justify-between gap-3 pb-3 border-b border-[var(--q-border)]">
                    <div className="min-w-0">
                      <p className="text-sm font-mono tabular-nums text-[var(--q-ink)] tracking-[0.1em]">
                        {formatRoomId(foundRoom.id)}
                      </p>
                      <p className="text-[11px] text-[var(--q-ink-muted)]">
                        {foundRoom.isPublic
                          ? 'Public · No password required'
                          : 'Private · Password required'}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={!hasReadReadme}
                      onClick={() => switchMode('join-lookup')}
                      className="inline-flex items-center gap-1 text-xs text-[var(--q-ink-secondary)] hover:text-[var(--q-ink)] disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
                      Change
                    </button>
                  </div>

                  <form onSubmit={handleJoinSubmit} className="space-y-3">
                    <div className="space-y-1.5">
                      <label
                        htmlFor="join-nick"
                        className="block text-xs font-medium text-[var(--q-ink-secondary)]"
                      >
                        Nickname
                      </label>
                      <input
                        id="join-nick"
                        type="text"
                        required
                        disabled={!hasReadReadme}
                        minLength={2}
                        maxLength={24}
                        value={joinNick}
                        onChange={(e) => setJoinNick(e.target.value)}
                        placeholder="Display name"
                        className={inputClass}
                      />
                    </div>

                    {!foundRoom.isPublic && (
                      <div className="space-y-1.5">
                        <label
                          htmlFor="join-password"
                          className="block text-xs font-medium text-[var(--q-ink-secondary)]"
                        >
                          Password
                        </label>
                        <div className="relative">
                          <input
                            id="join-password"
                            type={showJoinPassword ? 'text' : 'password'}
                            required
                            disabled={!hasReadReadme}
                            value={joinPassword}
                            onChange={(e) => setJoinPassword(e.target.value)}
                            placeholder="Room password"
                            className={`${inputClass} pr-10`}
                          />
                          <button
                            type="button"
                            disabled={!hasReadReadme}
                            onClick={() => setShowJoinPassword((v) => !v)}
                            aria-label={showJoinPassword ? 'Hide password' : 'Show password'}
                            className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1.5 text-[var(--q-ink-muted)] hover:text-[var(--q-ink)] disabled:cursor-not-allowed transition-colors"
                          >
                            {showJoinPassword ? (
                              <EyeOff className="w-4 h-4" />
                            ) : (
                              <Eye className="w-4 h-4" />
                            )}
                          </button>
                        </div>
                      </div>
                    )}

                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <label
                          htmlFor="join-note"
                          className="text-xs font-medium text-[var(--q-ink-secondary)]"
                        >
                          Note <span className="text-[var(--q-ink-muted)] font-normal">(optional)</span>
                        </label>
                        <span className="text-[11px] font-mono tabular-nums text-[var(--q-ink-muted)]">
                          {joinNote.length}/{MAX_JOIN_NOTE_LENGTH}
                        </span>
                      </div>
                      <textarea
                        id="join-note"
                        rows={2}
                        disabled={!hasReadReadme}
                        maxLength={MAX_JOIN_NOTE_LENGTH}
                        value={joinNote}
                        onChange={(e) => setJoinNote(e.target.value)}
                        placeholder="Short note for the admin"
                        className="q-entry-input w-full px-3 py-2 rounded-lg border border-[var(--q-border)] text-sm leading-snug text-[var(--q-ink)] placeholder:text-[var(--q-ink-muted)] focus:border-[var(--q-border-strong)] focus:outline-none disabled:cursor-not-allowed transition-colors resize-none"
                      />
                    </div>

                    <label className="flex items-center gap-2 pt-0.5 text-xs text-[var(--q-ink-secondary)] cursor-pointer select-none">
                      <input
                        type="checkbox"
                        disabled={!hasReadReadme}
                        checked={rememberSession}
                        onChange={(e) => setRememberSession(e.target.checked)}
                        className="w-3.5 h-3.5 rounded accent-[var(--q-accent)] shrink-0"
                      />
                      <span>Remember on this device</span>
                    </label>

                    {error && (
                      <div
                        role="alert"
                        className="rounded-lg border border-[#d85c5c]/40 bg-[#d85c5c]/10 px-3 py-2 text-xs text-[#f0b4b4] space-y-1"
                      >
                        <p>{error}</p>
                        {isLockedOut && (
                          <p className="font-mono tabular-nums text-[#f7d0d0]">
                            Try again in: {formatLockout(lockoutRemainingMs)}
                          </p>
                        )}
                      </div>
                    )}

                    <button
                      type="submit"
                      disabled={!hasReadReadme || busy || isLockedOut}
                      className="w-full h-10 inline-flex items-center justify-center rounded-lg bg-[var(--q-accent)] hover:bg-[var(--q-accent-hover)] disabled:opacity-50 disabled:cursor-not-allowed text-[var(--q-accent-text)] font-semibold text-sm transition-colors whitespace-nowrap"
                    >
                      {isLockedOut
                        ? `Locked (${formatLockout(lockoutRemainingMs)})`
                        : busy
                          ? 'Sending...'
                          : 'Request to join'}
                    </button>
                  </form>
                </div>
              )}

              {/* Create new group */}
              {mode === 'create' && (
                <form onSubmit={handleCreateSubmit} className="space-y-3">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor="create-room-id"
                        className="text-xs font-medium text-[var(--q-ink-secondary)]"
                      >
                        Room ID
                      </label>
                      <button
                        type="button"
                        disabled={!hasReadReadme}
                        onClick={() => setCreateRoomId(generateRoomId())}
                        aria-label="Generate a new 10-digit ID"
                        className="inline-flex items-center gap-1 text-[11px] text-[var(--q-ink-secondary)] hover:text-[var(--q-ink)] disabled:cursor-not-allowed transition-colors"
                      >
                        <RefreshCw className="w-3 h-3" aria-hidden="true" />
                        New ID
                      </button>
                    </div>
                    <input
                      id="create-room-id"
                      type="text"
                      inputMode="numeric"
                      required
                      disabled={!hasReadReadme}
                      maxLength={14}
                      value={formatTypedRoomId(createRoomId)}
                      onChange={(e) => setCreateRoomId(e.target.value.replace(/\D/g, '').slice(0, 10))}
                      className={`${inputClass} font-mono tabular-nums tracking-[0.14em]`}
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-2.5">
                    <div className="space-y-1.5">
                      <label
                        htmlFor="create-nick"
                        className="block text-xs font-medium text-[var(--q-ink-secondary)]"
                      >
                        Nickname
                      </label>
                      <input
                        id="create-nick"
                        type="text"
                        required
                        disabled={!hasReadReadme}
                        minLength={2}
                        maxLength={24}
                        value={createNick}
                        onChange={(e) => setCreateNick(e.target.value)}
                        placeholder="Admin"
                        className={inputClass}
                      />
                    </div>

                    <div className="space-y-1.5">
                      <label
                        htmlFor="create-title"
                        className="block text-xs font-medium text-[var(--q-ink-secondary)]"
                      >
                        Name
                      </label>
                      <input
                        id="create-title"
                        type="text"
                        disabled={!hasReadReadme}
                        maxLength={40}
                        value={createTitle}
                        onChange={(e) => setCreateTitle(e.target.value)}
                        placeholder="Optional"
                        className={inputClass}
                      />
                    </div>
                  </div>

                  {/* Compact access toggle */}
                  <div className="space-y-1.5">
                    <span className="block text-xs font-medium text-[var(--q-ink-secondary)]">
                      Access
                    </span>
                    <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-[var(--q-canvas)] border border-[var(--q-border)]">
                      <button
                        type="button"
                        disabled={!hasReadReadme}
                        aria-pressed={!createIsPublic}
                        onClick={() => {
                          setCreateIsPublic(false);
                          setError(null);
                        }}
                        className={`h-8 rounded-md text-xs font-medium transition-colors whitespace-nowrap disabled:cursor-not-allowed ${
                          !createIsPublic
                            ? 'bg-[var(--q-elevated)] text-[var(--q-ink)] border border-[var(--q-border-strong)]'
                            : 'border border-transparent text-[var(--q-ink-muted)] hover:text-[var(--q-ink-secondary)]'
                        }`}
                      >
                        Private
                      </button>
                      <button
                        type="button"
                        disabled={!hasReadReadme}
                        aria-pressed={createIsPublic}
                        onClick={() => {
                          setCreateIsPublic(true);
                          setError(null);
                        }}
                        className={`h-8 rounded-md text-xs font-medium transition-colors whitespace-nowrap disabled:cursor-not-allowed ${
                          createIsPublic
                            ? 'bg-[var(--q-elevated)] text-[var(--q-ink)] border border-[var(--q-border-strong)]'
                            : 'border border-transparent text-[var(--q-ink-muted)] hover:text-[var(--q-ink-secondary)]'
                        }`}
                      >
                        Public
                      </button>
                    </div>
                  </div>

                  {createIsPublic ? (
                    <p className="text-[11px] leading-relaxed text-[var(--q-ink-muted)]">
                      No password. Members request entry and you approve them.
                    </p>
                  ) : (
                    <div className="space-y-2.5">
                      <div className="space-y-1.5">
                        <label
                          htmlFor="create-password"
                          className="block text-xs font-medium text-[var(--q-ink-secondary)]"
                        >
                          Password
                        </label>
                        <div className="relative">
                          <input
                            id="create-password"
                            type={showCreatePassword ? 'text' : 'password'}
                            required
                            disabled={!hasReadReadme}
                            minLength={MIN_PASSWORD_LENGTH}
                            value={createPassword}
                            onChange={(e) => setCreatePassword(e.target.value)}
                            placeholder={`Min ${MIN_PASSWORD_LENGTH} characters`}
                            className={`${inputClass} pr-10`}
                          />
                          <button
                            type="button"
                            disabled={!hasReadReadme}
                            onClick={() => setShowCreatePassword((v) => !v)}
                            aria-label={showCreatePassword ? 'Hide password' : 'Show password'}
                            className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1.5 text-[var(--q-ink-muted)] hover:text-[var(--q-ink)] disabled:cursor-not-allowed transition-colors"
                          >
                            {showCreatePassword ? (
                              <EyeOff className="w-4 h-4" />
                            ) : (
                              <Eye className="w-4 h-4" />
                            )}
                          </button>
                        </div>
                        {createPassword && (
                          <div className="flex items-center gap-2 pt-0.5">
                            <div className="flex-1 grid grid-cols-3 gap-1">
                              {[1, 2, 3].map((step) => {
                                const active = step <= strengthLevelIndex;
                                const barColor =
                                  passwordStrength.level === 'strong'
                                    ? 'bg-[#3ea374]'
                                    : passwordStrength.level === 'medium'
                                      ? 'bg-[#d2943a]'
                                      : 'bg-[#d85c5c]';
                                return (
                                  <span
                                    key={step}
                                    className={`h-1 rounded-full transition-colors ${
                                      active ? barColor : 'bg-[var(--q-border)]'
                                    }`}
                                  />
                                );
                              })}
                            </div>
                            <span
                              className={`text-[11px] whitespace-nowrap ${
                                passwordStrength.level === 'strong'
                                  ? 'text-[#52b886]'
                                  : passwordStrength.level === 'medium'
                                    ? 'text-[#dfb064]'
                                    : 'text-[#e58585]'
                              }`}
                            >
                              {passwordStrength.label}
                            </span>
                          </div>
                        )}
                      </div>

                      <div className="space-y-1.5">
                        <label
                          htmlFor="create-password-confirm"
                          className="block text-xs font-medium text-[var(--q-ink-secondary)]"
                        >
                          Confirm password
                        </label>
                        <input
                          id="create-password-confirm"
                          type={showCreatePassword ? 'text' : 'password'}
                          required
                          disabled={!hasReadReadme}
                          minLength={MIN_PASSWORD_LENGTH}
                          value={createPasswordConfirm}
                          onChange={(e) => setCreatePasswordConfirm(e.target.value)}
                          placeholder="Repeat password"
                          className={inputClass}
                        />
                      </div>
                    </div>
                  )}

                  <label className="flex items-center gap-2 pt-0.5 text-xs text-[var(--q-ink-secondary)] cursor-pointer select-none">
                    <input
                      type="checkbox"
                      disabled={!hasReadReadme}
                      checked={rememberSession}
                      onChange={(e) => setRememberSession(e.target.checked)}
                      className="w-3.5 h-3.5 rounded accent-[var(--q-accent)] shrink-0"
                    />
                    <span>Remember on this device</span>
                  </label>

                  {error && (
                    <div
                      role="alert"
                      className="rounded-lg border border-[#d85c5c]/40 bg-[#d85c5c]/10 px-3 py-2 text-xs text-[#f0b4b4]"
                    >
                      {error}
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={!hasReadReadme || busy}
                    className="w-full h-10 inline-flex items-center justify-center rounded-lg bg-[var(--q-accent)] hover:bg-[var(--q-accent-hover)] disabled:opacity-50 disabled:cursor-not-allowed text-[var(--q-accent-text)] font-semibold text-sm transition-colors whitespace-nowrap"
                  >
                    {busy ? 'Creating...' : 'Create room'}
                  </button>
                </form>
              )}
            </fieldset>
          </section>

          {/* Quiet info links below the compact card */}
          <footer className="mt-4 flex items-center justify-center gap-3 text-xs text-[var(--q-ink-muted)]">
            <button
              type="button"
              onClick={() => setAboutOpen(true)}
              className="hover:text-[var(--q-ink)] underline underline-offset-4 transition-colors whitespace-nowrap"
            >
              About Us
            </button>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              onClick={() => setReadmeOpen(true)}
              className={`underline underline-offset-4 transition-colors whitespace-nowrap ${
                hasReadReadme
                  ? 'hover:text-[var(--q-ink)]'
                  : 'text-[var(--q-ink)] font-medium hover:opacity-80'
              }`}
            >
              READ ME !
            </button>
          </footer>
        </div>
      </main>

      <AboutModal open={aboutOpen} onClose={() => setAboutOpen(false)} />

      <ReadmeModal
        open={readmeOpen}
        acknowledged={hasReadReadme}
        onAcknowledge={() => {
          setHasReadReadme(true);
          onReadmeAcknowledged?.();
          setReadmeOpen(false);
        }}
        onClose={() => setReadmeOpen(false)}
      />
    </div>
  );
}
