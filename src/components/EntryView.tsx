import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Eye,
  EyeOff,
  Lock,
  Palette,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import entryBackdrop from '../assets/images/entry_vault_backdrop_1798311947537.jpg';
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
  const [backdropFailed, setBackdropFailed] = useState(false);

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
    'w-full h-11 px-3.5 rounded-lg bg-[var(--q-canvas)] border border-[var(--q-border)] text-sm text-[var(--q-ink)] placeholder:text-[var(--q-ink-muted)] focus:border-[var(--q-border-strong)] focus:outline-none disabled:cursor-not-allowed transition-colors';

  const strengthLevelIndex =
    passwordStrength.level === 'strong' ? 3 : passwordStrength.level === 'medium' ? 2 : 1;

  return (
    <div className="min-h-full bg-[var(--q-canvas)] text-[var(--q-ink)] grid lg:grid-cols-[1.06fr_0.94fr] items-stretch">
      {/* Left atmospheric editorial column */}
      <section className="relative hidden lg:flex flex-col justify-between px-12 xl:px-16 py-10 border-r border-[var(--q-border)] overflow-hidden bg-[var(--q-canvas)]">
        {/* Background photography with smooth dark tonal scrim */}
        {!backdropFailed && (
          <img
            src={entryBackdrop}
            alt=""
            aria-hidden="true"
            referrerPolicy="no-referrer"
            onError={() => setBackdropFailed(true)}
            className="pointer-events-none select-none absolute inset-0 w-full h-full object-cover object-center opacity-55"
          />
        )}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0"
          style={{
            background:
              'linear-gradient(180deg, color-mix(in srgb, var(--q-canvas) 62%, transparent) 0%, color-mix(in srgb, var(--q-canvas) 76%, transparent) 46%, color-mix(in srgb, var(--q-canvas) 95%, transparent) 84%, var(--q-canvas) 100%)',
          }}
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0"
          style={{
            background:
              'linear-gradient(90deg, color-mix(in srgb, var(--q-canvas) 45%, transparent) 0%, transparent 55%, color-mix(in srgb, var(--q-canvas) 55%, transparent) 100%)',
          }}
        />

        {/* Brand mark */}
        <header className="relative z-10 flex items-center justify-between">
          <span className="text-lg font-semibold tracking-[-0.02em] text-[var(--q-ink)] select-none whitespace-nowrap">
            Quite
          </span>
        </header>

        {/* Hero statement & specification ledger */}
        <div className="relative z-10 max-w-[500px] space-y-10 py-10">
          <div className="space-y-4">
            <p className="text-xs font-medium tracking-[0.04em] text-[var(--q-ink-secondary)]">
              End-to-end encrypted group rooms
            </p>
            <h1
              className="text-4xl xl:text-[44px] font-semibold tracking-[-0.03em] leading-[1.1] text-[var(--q-ink)]"
              style={{ textWrap: 'balance' }}
            >
              Quiet rooms that vanish after 24 hours.
            </h1>
            <p className="text-[15px] leading-relaxed text-[var(--q-ink-secondary)] max-w-[44ch]">
              No accounts, no phone numbers, and no direct messages. Share a 10-digit room ID,
              approve every member who asks to enter, and let history clear itself automatically.
            </p>
          </div>

          <dl className="divide-y divide-[var(--q-border)] border-t border-b border-[var(--q-border)] text-sm">
            <div className="py-3.5 flex items-baseline justify-between gap-6">
              <dt className="text-[var(--q-ink-muted)] tabular-nums">01. Encryption</dt>
              <dd className="text-[var(--q-ink)] font-medium">Local AES-256-GCM</dd>
            </div>
            <div className="py-3.5 flex items-baseline justify-between gap-6">
              <dt className="text-[var(--q-ink-muted)] tabular-nums">02. Entry policy</dt>
              <dd className="text-[var(--q-ink)] font-medium">Private or public with approval</dd>
            </div>
            <div className="py-3.5 flex items-baseline justify-between gap-6">
              <dt className="text-[var(--q-ink-muted)] tabular-nums">03. Retention</dt>
              <dd className="text-[var(--q-ink)] font-medium tabular-nums">24-hour automatic purge</dd>
            </div>
            <div className="py-3.5 flex items-baseline justify-between gap-6">
              <dt className="text-[var(--q-ink-muted)] tabular-nums">04. Identity</dt>
              <dd className="text-[var(--q-ink)] font-medium">Temporary nickname only</dd>
            </div>
          </dl>
        </div>

        <footer className="relative z-10 flex items-center gap-3 text-xs text-[var(--q-ink-muted)]">
          <span>Quite</span>
          <span aria-hidden="true">·</span>
          <span>Anonymous group messaging</span>
        </footer>
      </section>

      {/* Right entry workspace */}
      <main className="min-h-full lg:min-h-0 flex flex-col justify-between bg-[var(--q-surface)] px-6 sm:px-10 lg:px-12 py-7 lg:py-10">
        {/* Clean single-row utility header */}
        <header className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <span className="lg:hidden text-lg font-semibold tracking-[-0.02em] text-[var(--q-ink)] select-none whitespace-nowrap shrink-0">
              Quite
            </span>
            {hasOpenRooms && onCancel && (
              <button
                type="button"
                onClick={onCancel}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--q-ink-secondary)] hover:text-[var(--q-ink)] transition-colors whitespace-nowrap shrink-0"
              >
                <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
                Back to groups
              </button>
            )}
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {onOpenAppearance && (
              <button
                type="button"
                onClick={onOpenAppearance}
                aria-label="Open appearance settings"
                title="Theme & font"
                className="h-8 w-8 inline-flex items-center justify-center rounded-lg border border-[var(--q-border)] bg-[var(--q-canvas)] text-[var(--q-ink-secondary)] hover:text-[var(--q-ink)] hover:border-[var(--q-border-strong)] transition-colors shrink-0"
              >
                <Palette className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setReadmeOpen(true)}
              className={`text-xs font-semibold tracking-wide underline underline-offset-4 transition-colors whitespace-nowrap shrink-0 ${
                hasReadReadme
                  ? 'text-[var(--q-ink-secondary)] hover:text-[var(--q-ink)]'
                  : 'text-[var(--q-ink)] hover:opacity-80'
              }`}
            >
              READ ME !
            </button>
          </div>
        </header>

        {/* Centered entry card area (single elevation surface hierarchy) */}
        <div className="w-full max-w-[420px] mx-auto py-8 sm:py-10 space-y-6">
          {/* Mobile intro headline */}
          <div className="lg:hidden space-y-1.5 pb-1">
            <h1 className="text-2xl font-semibold tracking-[-0.025em] text-[var(--q-ink)] leading-tight">
              Quiet rooms that vanish after 24 hours.
            </h1>
            <p className="text-xs leading-relaxed text-[var(--q-ink-muted)]">
              End-to-end encrypted · No accounts · Admin-approved entry
            </p>
          </div>

          {/* Step heading */}
          <div className="space-y-1.5">
            <h2 className="hidden lg:block text-[26px] font-semibold tracking-[-0.025em] leading-tight text-[var(--q-ink)]">
              {mode === 'create'
                ? 'Create a group'
                : mode === 'join-auth'
                  ? 'Request access'
                  : 'Enter a group'}
            </h2>
            <p className="text-sm leading-relaxed text-[var(--q-ink-secondary)]">
              {mode === 'create'
                ? createIsPublic
                  ? 'Generate a 10-digit ID. Anyone with it can send a join request with a note.'
                  : 'Generate a 10-digit ID and protect it with a shared encryption password.'
                : mode === 'join-auth'
                  ? foundRoom?.isPublic
                    ? 'This group is public. No password is needed — add your nickname and an optional note.'
                    : 'Enter your nickname, the shared password, and an optional note for the admin.'
                  : 'Join an existing room by 10-digit ID or start a new encrypted group.'}
            </p>
          </div>

          {/* Disclaimer gate banner */}
          {!hasReadReadme && (
            <div
              role="region"
              aria-label="Notice required before entry"
              className="rounded-xl border border-[#4a3f2d] bg-[#17130d] px-4 py-3.5 text-xs leading-relaxed text-[#e2c99d] flex items-center justify-between gap-3"
            >
              <div className="flex items-start gap-2.5 min-w-0">
                <ShieldCheck className="w-4 h-4 text-[#d2943a] shrink-0 mt-0.5" aria-hidden="true" />
                <span>Read and accept the disclaimer notice to unlock group entry.</span>
              </div>
              <button
                type="button"
                onClick={() => setReadmeOpen(true)}
                className="h-8 px-3 rounded-md bg-[var(--q-accent)] hover:bg-[var(--q-accent-hover)] text-[var(--q-accent-text)] text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
              >
                Open notice
              </button>
            </div>
          )}

          <fieldset
            disabled={!hasReadReadme}
            aria-disabled={!hasReadReadme}
            className={`space-y-5 border-0 p-0 m-0 min-w-0 transition-opacity duration-200 ${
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
                  className={`h-9 rounded-md text-xs font-semibold transition-colors whitespace-nowrap disabled:cursor-not-allowed ${
                    isJoinTab
                      ? 'bg-[var(--q-elevated)] text-[var(--q-ink)] border border-[var(--q-border-strong)]'
                      : 'border border-transparent text-[var(--q-ink-muted)] hover:text-[var(--q-ink-secondary)]'
                  }`}
                >
                  Join group
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'create'}
                  disabled={!hasReadReadme}
                  onClick={() => switchMode('create')}
                  className={`h-9 rounded-md text-xs font-semibold transition-colors whitespace-nowrap disabled:cursor-not-allowed ${
                    mode === 'create'
                      ? 'bg-[var(--q-elevated)] text-[var(--q-ink)] border border-[var(--q-border-strong)]'
                      : 'border border-transparent text-[var(--q-ink-muted)] hover:text-[var(--q-ink-secondary)]'
                  }`}
                >
                  Create group
                </button>
              </div>
            )}

            {/* Join step 1: Room ID lookup */}
            {mode === 'join-lookup' && (
              <form onSubmit={handleLookup} className="space-y-4">
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="join-room-id"
                      className="text-xs font-medium text-[var(--q-ink-secondary)]"
                    >
                      Group ID
                    </label>
                    <span className="text-[11px] font-mono tabular-nums text-[var(--q-ink-muted)]">
                      {joinDigitsCount}/10 digits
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
                    className="w-full h-12 px-4 rounded-lg bg-[var(--q-canvas)] border border-[var(--q-border)] text-lg text-[var(--q-ink)] placeholder:text-[var(--q-ink-muted)]/60 focus:border-[var(--q-border-strong)] focus:outline-none disabled:cursor-not-allowed transition-colors font-mono tabular-nums tracking-[0.14em]"
                  />
                  <p className="text-xs text-[var(--q-ink-muted)]">
                    Private rooms ask for a password next. Public rooms only need a nickname and optional note.
                  </p>
                </div>

                {error && (
                  <div
                    role="alert"
                    className="rounded-lg border border-[#d85c5c]/40 bg-[#d85c5c]/10 px-3.5 py-2.5 text-xs text-[#f0b4b4]"
                  >
                    {error}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={!hasReadReadme || busy}
                  className="w-full h-11 inline-flex items-center justify-center gap-2 rounded-lg bg-[var(--q-accent)] hover:bg-[var(--q-accent-hover)] disabled:opacity-50 disabled:cursor-not-allowed text-[var(--q-accent-text)] font-semibold text-sm transition-colors whitespace-nowrap"
                >
                  <span>{busy ? 'Checking...' : 'Continue'}</span>
                  {!busy && <ArrowRight className="w-4 h-4" aria-hidden="true" />}
                </button>
              </form>
            )}

            {/* Join step 2: Nick + Password (private) or Public Request + Optional Note */}
            {mode === 'join-auth' && foundRoom && foundServer && (
              <div className="space-y-5">
                <div className="flex items-center justify-between gap-4 px-4 py-3 rounded-lg bg-[var(--q-canvas)] border border-[var(--q-border)]">
                  <div className="space-y-0.5 min-w-0">
                    <div className="flex items-center gap-2 text-xs text-[var(--q-ink-muted)]">
                      <span>Group ID</span>
                      <span aria-hidden="true">·</span>
                      <span
                        className={
                          foundRoom.isPublic
                            ? 'text-[#52b886] font-medium'
                            : 'text-[var(--q-ink-secondary)]'
                        }
                      >
                        {foundRoom.isPublic ? 'Public' : 'Private'}
                      </span>
                    </div>
                    <p className="text-base font-mono tabular-nums text-[var(--q-ink)] tracking-[0.12em]">
                      {formatRoomId(foundRoom.id)}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={!hasReadReadme}
                    onClick={() => switchMode('join-lookup')}
                    className="h-8 px-2.5 inline-flex items-center gap-1.5 rounded-md border border-[var(--q-border)] hover:border-[var(--q-border-strong)] text-xs text-[var(--q-ink-secondary)] hover:text-[var(--q-ink)] disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
                    Change
                  </button>
                </div>

                {foundRoom.isPublic && (
                  <p className="rounded-lg border border-[#3ea374]/30 bg-[#3ea374]/8 px-3.5 py-2.5 text-xs leading-relaxed text-[var(--q-ink-secondary)]">
                    No password required. Once the admin approves your request, the encryption key
                    is delivered securely to your device.
                  </p>
                )}

                <form onSubmit={handleJoinSubmit} className="space-y-4">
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
                      placeholder="Choose a display name"
                      className={inputClass}
                    />
                  </div>

                  {!foundRoom.isPublic && (
                    <div className="space-y-1.5">
                      <label
                        htmlFor="join-password"
                        className="block text-xs font-medium text-[var(--q-ink-secondary)]"
                      >
                        Group password
                      </label>
                      <div className="relative">
                        <input
                          id="join-password"
                          type={showJoinPassword ? 'text' : 'password'}
                          required
                          disabled={!hasReadReadme}
                          value={joinPassword}
                          onChange={(e) => setJoinPassword(e.target.value)}
                          placeholder="Enter shared password"
                          className={`${inputClass} pr-10`}
                        />
                        <button
                          type="button"
                          disabled={!hasReadReadme}
                          onClick={() => setShowJoinPassword((v) => !v)}
                          aria-label={showJoinPassword ? 'Hide password' : 'Show password'}
                          className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 text-[var(--q-ink-muted)] hover:text-[var(--q-ink)] disabled:cursor-not-allowed transition-colors"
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
                        Join note{' '}
                        <span className="text-[var(--q-ink-muted)] font-normal">(optional)</span>
                      </label>
                      <span className="text-[11px] font-mono tabular-nums text-[var(--q-ink-muted)]">
                        {joinNote.length}/{MAX_JOIN_NOTE_LENGTH}
                      </span>
                    </div>
                    <textarea
                      id="join-note"
                      rows={3}
                      disabled={!hasReadReadme}
                      maxLength={MAX_JOIN_NOTE_LENGTH}
                      value={joinNote}
                      onChange={(e) => setJoinNote(e.target.value)}
                      placeholder="Who you are, why you're joining, or a note for the admin"
                      className="w-full px-3.5 py-2.5 rounded-lg bg-[var(--q-canvas)] border border-[var(--q-border)] text-sm leading-snug text-[var(--q-ink)] placeholder:text-[var(--q-ink-muted)] focus:border-[var(--q-border-strong)] focus:outline-none disabled:cursor-not-allowed transition-colors resize-none"
                    />
                  </div>

                  <label className="flex items-start gap-2.5 rounded-lg border border-[var(--q-border)] bg-[var(--q-canvas)] px-3.5 py-2.5 text-xs text-[var(--q-ink-secondary)] cursor-pointer select-none hover:border-[var(--q-border-strong)] transition-colors">
                    <input
                      type="checkbox"
                      disabled={!hasReadReadme}
                      checked={rememberSession}
                      onChange={(e) => setRememberSession(e.target.checked)}
                      className="w-3.5 h-3.5 mt-0.5 rounded accent-[var(--q-accent)] shrink-0"
                    />
                    <span className="leading-snug">
                      <span className="text-[var(--q-ink)] font-medium block">
                        Remember on this device
                      </span>
                      <span className="text-[var(--q-ink-muted)]">
                        Turn off for RAM-only session cleared when closed.
                      </span>
                    </span>
                  </label>

                  {error && (
                    <div
                      role="alert"
                      className="rounded-lg border border-[#d85c5c]/40 bg-[#d85c5c]/10 px-3.5 py-2.5 text-xs text-[#f0b4b4] space-y-1"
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
                    className="w-full h-11 inline-flex items-center justify-center gap-2 rounded-lg bg-[var(--q-accent)] hover:bg-[var(--q-accent-hover)] disabled:opacity-50 disabled:cursor-not-allowed text-[var(--q-accent-text)] font-semibold text-sm transition-colors whitespace-nowrap"
                  >
                    <span>
                      {isLockedOut
                        ? `Locked (${formatLockout(lockoutRemainingMs)})`
                        : busy
                          ? 'Sending...'
                          : 'Send join request'}
                    </span>
                  </button>
                </form>
              </div>
            )}

            {/* Create new group */}
            {mode === 'create' && (
              <form onSubmit={handleCreateSubmit} className="space-y-4">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="create-room-id"
                      className="text-xs font-medium text-[var(--q-ink-secondary)]"
                    >
                      Group ID (10 digits)
                    </label>
                    <button
                      type="button"
                      disabled={!hasReadReadme}
                      onClick={() => setCreateRoomId(generateRoomId())}
                      aria-label="Generate a new 10-digit ID"
                      className="inline-flex items-center gap-1 text-xs text-[var(--q-ink-secondary)] hover:text-[var(--q-ink)] disabled:cursor-not-allowed transition-colors"
                    >
                      <RefreshCw className="w-3 h-3" aria-hidden="true" />
                      Regenerate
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
                    className={`${inputClass} font-mono tabular-nums tracking-[0.14em] text-base`}
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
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
                      placeholder="Admin nickname"
                      className={inputClass}
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor="create-title"
                      className="block text-xs font-medium text-[var(--q-ink-secondary)]"
                    >
                      Group name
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

                {/* Access type selector */}
                <div className="space-y-1.5">
                  <span className="block text-xs font-medium text-[var(--q-ink-secondary)]">
                    Room access
                  </span>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={!hasReadReadme}
                      aria-pressed={!createIsPublic}
                      onClick={() => {
                        setCreateIsPublic(false);
                        setError(null);
                      }}
                      className={`px-3 py-2.5 rounded-lg border text-left transition-colors disabled:cursor-not-allowed ${
                        !createIsPublic
                          ? 'border-[var(--q-accent)] bg-[var(--q-elevated)] text-[var(--q-ink)]'
                          : 'border-[var(--q-border)] bg-[var(--q-canvas)] text-[var(--q-ink-secondary)] hover:border-[var(--q-border-strong)]'
                      }`}
                    >
                      <span className="flex items-center justify-between text-xs font-semibold">
                        <span>Private</span>
                        {!createIsPublic && <Check className="w-3.5 h-3.5" aria-hidden="true" />}
                      </span>
                      <span className="block text-[11px] text-[var(--q-ink-muted)] mt-0.5 leading-snug">
                        Password + approval
                      </span>
                    </button>

                    <button
                      type="button"
                      disabled={!hasReadReadme}
                      aria-pressed={createIsPublic}
                      onClick={() => {
                        setCreateIsPublic(true);
                        setError(null);
                      }}
                      className={`px-3 py-2.5 rounded-lg border text-left transition-colors disabled:cursor-not-allowed ${
                        createIsPublic
                          ? 'border-[var(--q-accent)] bg-[var(--q-elevated)] text-[var(--q-ink)]'
                          : 'border-[var(--q-border)] bg-[var(--q-canvas)] text-[var(--q-ink-secondary)] hover:border-[var(--q-border-strong)]'
                      }`}
                    >
                      <span className="flex items-center justify-between text-xs font-semibold">
                        <span>Public</span>
                        {createIsPublic && <Check className="w-3.5 h-3.5" aria-hidden="true" />}
                      </span>
                      <span className="block text-[11px] text-[var(--q-ink-muted)] mt-0.5 leading-snug">
                        ID + note + approval
                      </span>
                    </button>
                  </div>
                </div>

                {createIsPublic ? (
                  <p className="rounded-lg border border-[#3ea374]/30 bg-[#3ea374]/8 px-3.5 py-2.5 text-xs leading-relaxed text-[var(--q-ink-secondary)]">
                    Anyone with the 10-digit ID can request entry with a nickname and note. You
                    still approve every member and keys are shared end-to-end.
                  </p>
                ) : (
                  <div className="space-y-3.5">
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
                          placeholder={`At least ${MIN_PASSWORD_LENGTH} characters`}
                          className={`${inputClass} pr-10`}
                        />
                        <button
                          type="button"
                          disabled={!hasReadReadme}
                          onClick={() => setShowCreatePassword((v) => !v)}
                          aria-label={showCreatePassword ? 'Hide password' : 'Show password'}
                          className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 text-[var(--q-ink-muted)] hover:text-[var(--q-ink)] disabled:cursor-not-allowed transition-colors"
                        >
                          {showCreatePassword ? (
                            <EyeOff className="w-4 h-4" />
                          ) : (
                            <Eye className="w-4 h-4" />
                          )}
                        </button>
                      </div>
                      {createPassword && (
                        <div className="space-y-1.5 pt-0.5">
                          <div className="grid grid-cols-3 gap-1">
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
                          <p
                            className={`text-[11px] ${
                              passwordStrength.level === 'strong'
                                ? 'text-[#52b886]'
                                : passwordStrength.level === 'medium'
                                  ? 'text-[#dfb064]'
                                  : 'text-[#e58585]'
                            }`}
                          >
                            {passwordStrength.label}
                          </p>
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

                <label className="flex items-start gap-2.5 rounded-lg border border-[var(--q-border)] bg-[var(--q-canvas)] px-3.5 py-2.5 text-xs text-[var(--q-ink-secondary)] cursor-pointer select-none hover:border-[var(--q-border-strong)] transition-colors">
                  <input
                    type="checkbox"
                    disabled={!hasReadReadme}
                    checked={rememberSession}
                    onChange={(e) => setRememberSession(e.target.checked)}
                    className="w-3.5 h-3.5 mt-0.5 rounded accent-[var(--q-accent)] shrink-0"
                  />
                  <span className="leading-snug">
                    <span className="text-[var(--q-ink)] font-medium block">
                      Remember on this device
                    </span>
                    <span className="text-[var(--q-ink-muted)]">
                      Turn off for RAM-only session cleared when closed.
                    </span>
                  </span>
                </label>

                {error && (
                  <div
                    role="alert"
                    className="rounded-lg border border-[#d85c5c]/40 bg-[#d85c5c]/10 px-3.5 py-2.5 text-xs text-[#f0b4b4]"
                  >
                    {error}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={!hasReadReadme || busy}
                  className="w-full h-11 inline-flex items-center justify-center gap-2 rounded-lg bg-[var(--q-accent)] hover:bg-[var(--q-accent-hover)] disabled:opacity-50 disabled:cursor-not-allowed text-[var(--q-accent-text)] font-semibold text-sm transition-colors whitespace-nowrap"
                >
                  <Lock className="w-4 h-4" aria-hidden="true" />
                  <span>{busy ? 'Creating...' : 'Create encrypted group'}</span>
                </button>
              </form>
            )}
          </fieldset>
        </div>

        {/* Quiet footer */}
        <footer className="flex items-center justify-between gap-4 text-xs text-[var(--q-ink-muted)]">
          <span>{hasReadReadme ? 'Notice acknowledged' : 'Read notice to unlock'}</span>
          <button
            type="button"
            onClick={() => setReadmeOpen(true)}
            className="hover:text-[var(--q-ink)] underline underline-offset-4 transition-colors whitespace-nowrap"
          >
            READ ME !
          </button>
        </footer>
      </main>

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
