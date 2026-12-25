import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Eye,
  EyeOff,
  RefreshCw,
} from 'lucide-react';
import type { PublicRoomRecord, RoomLookupRecord, ServerConfig } from '../types';
import {
  formatRoomId,
  generateRoomId,
  getPasswordStrength,
  MIN_PASSWORD_LENGTH,
  validateNick,
  validatePassword,
  validateRoomId,
} from '../lib/validation';
import {
  decryptText,
  deriveRoomCrypto,
  encryptText,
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
  onCancel?: () => void;
  onOpenExistingRoom?: (roomId: string) => void;
  onJoinedPending: (data: {
    server: ServerConfig;
    room: PublicRoomRecord;
    roomTitle: string;
    requestId: string;
    nick: string;
    sessionId: string;
    memberToken: string;
    fingerprint: string;
    expiresAt?: string;
    rememberSession: boolean;
    key: CryptoKey;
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
  onCancel,
  onOpenExistingRoom,
  onJoinedPending,
  onRoomCreated,
}: EntryViewProps) {
  const [mode, setMode] = useState<EntryMode>('join-lookup');
  const [hasReadReadme, setHasReadReadme] = useState(initialReadmeAcknowledged);
  const [readmeOpen, setReadmeOpen] = useState(false);

  // Join flow state (Group ID -> Nick + Password -> Admin Approval)
  const [joinRoomId, setJoinRoomId] = useState('');
  const [foundRoom, setFoundRoom] = useState<RoomLookupRecord | null>(null);
  const [foundServer, setFoundServer] = useState<ServerConfig | null>(null);
  const [joinPassword, setJoinPassword] = useState('');
  const [joinNick, setJoinNick] = useState('');
  const [showJoinPassword, setShowJoinPassword] = useState(false);

  // Create flow state
  const [createRoomId, setCreateRoomId] = useState(() => generateRoomId());
  const [createTitle, setCreateTitle] = useState('');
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

  const switchMode = (next: EntryMode) => {
    if (!hasReadReadme) return;
    setMode(next);
    setError(null);
    setLockedUntilMs(null);
    if (next === 'join-lookup') {
      setFoundRoom(null);
      setFoundServer(null);
      setJoinPassword('');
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
    if (!joinPassword) {
      setError('Enter the group password.');
      return;
    }

    setBusy(true);
    try {
      const derived = await deriveRoomCrypto(joinPassword, foundRoom.salt, {
        extractable: rememberSession,
      });

      const sessionId = randomSessionId();
      const memberToken = randomToken(32);

      const { request, room } = await submitJoinRequest(foundServer, {
        roomId: foundRoom.id,
        sessionId,
        nick: nickCheck.cleaned,
        memberToken,
        passwordVerifier: derived.passwordVerifier,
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
        sessionId,
        memberToken,
        fingerprint: derived.fingerprint,
        expiresAt: request.expiresAt,
        rememberSession,
        key: derived.key,
      });
    } catch (err) {
      if (err instanceof JoinRequestError && err.code === 'locked_out' && err.lockedUntil) {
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
    const pwCheck = validatePassword(createPassword);
    if (!pwCheck.valid) {
      setError(pwCheck.error ?? `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }
    if (createPassword !== createPasswordConfirm) {
      setError('Passwords do not match.');
      return;
    }

    setBusy(true);
    try {
      const salt = randomSaltBase64(16);
      const derived = await deriveRoomCrypto(createPassword, salt, {
        extractable: rememberSession,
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
    'w-full h-11 px-3.5 rounded-md bg-[#0c0c0e] border border-[#26262e] text-sm text-[#ededef] placeholder:text-[#55555e] focus:border-[#6c6c76] focus:outline-none disabled:cursor-not-allowed transition-colors';

  return (
    <div className="min-h-full bg-[#0c0c0e] text-[#ededef] grid lg:grid-cols-[1.08fr_0.92fr]">
      {/* Left editorial column */}
      <section className="hidden lg:flex flex-col justify-between px-12 xl:px-16 py-10 border-r border-[#232329] bg-[#0c0c0e]">
        <header>
          <span className="text-lg font-semibold tracking-tight text-[#ededef] select-none">
            Quite
          </span>
        </header>

        <div className="max-w-[500px] space-y-10">
          <div className="space-y-4">
            <h1
              className="text-4xl xl:text-[42px] font-semibold tracking-[-0.03em] leading-[1.12] text-[#ededef]"
              style={{ textWrap: 'balance' }}
            >
              Private group rooms that vanish after 24 hours.
            </h1>
            <p className="text-[15px] leading-relaxed text-[#9a9aa4] max-w-[44ch]">
              No accounts, no phone numbers, no direct messages. Share a 10-digit room ID and
              password, approve who enters, and let every message expire automatically.
            </p>
          </div>

          <dl className="divide-y divide-[#232329] border-t border-b border-[#232329] text-sm">
            <div className="py-3.5 flex items-baseline justify-between gap-6">
              <dt className="text-[#6c6c76]">Encryption</dt>
              <dd className="text-[#ededef] font-medium">Device-side AES-256-GCM</dd>
            </div>
            <div className="py-3.5 flex items-baseline justify-between gap-6">
              <dt className="text-[#6c6c76]">Access control</dt>
              <dd className="text-[#ededef] font-medium">Password and admin approval</dd>
            </div>
            <div className="py-3.5 flex items-baseline justify-between gap-6">
              <dt className="text-[#6c6c76]">Retention</dt>
              <dd className="text-[#ededef] font-medium tabular-nums">24-hour automatic purge</dd>
            </div>
          </dl>
        </div>

        <footer className="text-xs text-[#6c6c76]">
          Quite — Anonymous group messaging
        </footer>
      </section>

      {/* Right entry workspace */}
      <main className="min-h-full lg:min-h-0 flex flex-col justify-between bg-[#111114] px-6 sm:px-10 py-8 lg:py-10">
        <header className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <span className="lg:hidden text-lg font-semibold tracking-tight text-[#ededef] select-none">
              Quite
            </span>
            {hasOpenRooms && onCancel && (
              <button
                type="button"
                onClick={onCancel}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-[#9a9aa4] hover:text-[#ededef] transition-colors whitespace-nowrap"
              >
                <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
                Back to groups
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={() => setReadmeOpen(true)}
            className={`text-xs font-semibold tracking-wider underline underline-offset-4 transition-colors whitespace-nowrap shrink-0 ${
              hasReadReadme
                ? 'text-[#9a9aa4] hover:text-[#ededef]'
                : 'text-[#ededef] hover:text-white'
            }`}
          >
            READ ME !
          </button>
        </header>

        <div className="w-full max-w-[400px] mx-auto py-10 space-y-6">
          <div className="space-y-1.5">
            <h2 className="text-2xl font-semibold tracking-[-0.02em] text-[#ededef]">
              {mode === 'create'
                ? 'Create a group'
                : mode === 'join-auth'
                  ? 'Request access'
                  : 'Enter a group'}
            </h2>
            <p className="text-sm text-[#9a9aa4]">
              {mode === 'create'
                ? 'Generate a 10-digit ID and set a shared encryption password.'
                : mode === 'join-auth'
                  ? 'Enter your nickname and the group password to wait for approval.'
                  : 'Join an existing group by ID or start a new encrypted room.'}
            </p>
          </div>

          {!hasReadReadme && (
            <div
              role="region"
              aria-label="Notice required before entry"
              className="rounded-md border border-[#3a3326] bg-[#181510] px-4 py-3 text-xs leading-relaxed text-[#d9c39b] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5"
            >
              <span>Entry is locked until you read the disclaimer notice.</span>
              <button
                type="button"
                onClick={() => setReadmeOpen(true)}
                className="text-[#ededef] font-semibold underline underline-offset-4 hover:text-white whitespace-nowrap shrink-0 text-left sm:text-right"
              >
                Open READ ME !
              </button>
            </div>
          )}

          <fieldset
            disabled={!hasReadReadme}
            aria-disabled={!hasReadReadme}
            className={`space-y-6 border-0 p-0 m-0 min-w-0 transition-opacity duration-200 ${
              hasReadReadme ? 'opacity-100' : 'opacity-40 select-none'
            }`}
          >
            {/* Clean underline mode tabs */}
            {mode !== 'join-auth' && (
              <div
                role="tablist"
                aria-label="Entry mode"
                className="flex items-center gap-6 border-b border-[#232329]"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={isJoinTab}
                  disabled={!hasReadReadme}
                  onClick={() => switchMode('join-lookup')}
                  className={`pb-2.5 -mb-px text-sm font-medium border-b-2 transition-colors whitespace-nowrap disabled:cursor-not-allowed ${
                    isJoinTab
                      ? 'border-[#ededef] text-[#ededef]'
                      : 'border-transparent text-[#6c6c76] hover:text-[#9a9aa4]'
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
                  className={`pb-2.5 -mb-px text-sm font-medium border-b-2 transition-colors whitespace-nowrap disabled:cursor-not-allowed ${
                    mode === 'create'
                      ? 'border-[#ededef] text-[#ededef]'
                      : 'border-transparent text-[#6c6c76] hover:text-[#9a9aa4]'
                  }`}
                >
                  Create group
                </button>
              </div>
            )}

            {/* Join step 1: Room ID lookup */}
            {mode === 'join-lookup' && (
              <form onSubmit={handleLookup} className="space-y-4">
                <div className="space-y-1.5">
                  <label htmlFor="join-room-id" className="block text-xs font-medium text-[#9a9aa4]">
                    Group ID (10 digits)
                  </label>
                  <input
                    id="join-room-id"
                    type="text"
                    inputMode="numeric"
                    required
                    disabled={!hasReadReadme}
                    maxLength={14}
                    value={joinRoomId}
                    onChange={(e) => setJoinRoomId(e.target.value.replace(/[^\d\s]/g, ''))}
                    placeholder="482 910 3745"
                    className="w-full h-11 px-3.5 rounded-md bg-[#0c0c0e] border border-[#26262e] text-base text-[#ededef] placeholder:text-[#55555e] focus:border-[#6c6c76] focus:outline-none disabled:cursor-not-allowed transition-colors font-mono tabular-nums tracking-wider"
                  />
                </div>

                {error && (
                  <div
                    role="alert"
                    className="rounded-md border border-[#d85c5c]/40 bg-[#d85c5c]/10 px-3.5 py-2.5 text-xs text-[#f0b4b4]"
                  >
                    {error}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={!hasReadReadme || busy}
                  className="w-full h-11 inline-flex items-center justify-center gap-2 rounded-md bg-[#ededef] hover:bg-white disabled:opacity-50 disabled:cursor-not-allowed text-[#0c0c0e] font-semibold text-sm transition-colors whitespace-nowrap"
                >
                  <span>{busy ? 'Checking...' : 'Continue'}</span>
                  {!busy && <ArrowRight className="w-4 h-4" aria-hidden="true" />}
                </button>
              </form>
            )}

            {/* Join step 2: Nick + Password */}
            {mode === 'join-auth' && foundRoom && foundServer && (
              <div className="space-y-5">
                <div className="flex items-center justify-between gap-4 pb-3 border-b border-[#232329]">
                  <div className="space-y-0.5">
                    <p className="text-xs text-[#6c6c76]">Group ID</p>
                    <p className="text-base font-mono tabular-nums text-[#ededef] tracking-wider">
                      {formatRoomId(foundRoom.id)}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={!hasReadReadme}
                    onClick={() => switchMode('join-lookup')}
                    className="inline-flex items-center gap-1.5 text-xs text-[#9a9aa4] hover:text-[#ededef] disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
                    Back
                  </button>
                </div>

                <form onSubmit={handleJoinSubmit} className="space-y-4">
                  <div className="space-y-1.5">
                    <label htmlFor="join-nick" className="block text-xs font-medium text-[#9a9aa4]">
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
                      placeholder="Enter your nickname"
                      className={inputClass}
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="join-password" className="block text-xs font-medium text-[#9a9aa4]">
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
                        placeholder="Enter password"
                        className={`${inputClass} pr-10`}
                      />
                      <button
                        type="button"
                        disabled={!hasReadReadme}
                        onClick={() => setShowJoinPassword((v) => !v)}
                        aria-label={showJoinPassword ? 'Hide password' : 'Show password'}
                        className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 text-[#6c6c76] hover:text-[#ededef] disabled:cursor-not-allowed"
                      >
                        {showJoinPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>

                  <label className="flex items-center gap-2.5 text-xs text-[#9a9aa4] cursor-pointer select-none">
                    <input
                      type="checkbox"
                      disabled={!hasReadReadme}
                      checked={rememberSession}
                      onChange={(e) => setRememberSession(e.target.checked)}
                      className="w-3.5 h-3.5 rounded border-[#2a2a32] bg-[#0c0c0e] accent-[#ededef]"
                    />
                    <span>Remember session on this device (off = RAM only, clears on close)</span>
                  </label>

                  {error && (
                    <div
                      role="alert"
                      className="rounded-md border border-[#d85c5c]/40 bg-[#d85c5c]/10 px-3.5 py-2.5 text-xs text-[#f0b4b4] space-y-1"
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
                    className="w-full h-11 inline-flex items-center justify-center gap-2 rounded-md bg-[#ededef] hover:bg-white disabled:opacity-50 disabled:cursor-not-allowed text-[#0c0c0e] font-semibold text-sm transition-colors whitespace-nowrap"
                  >
                    <span>
                      {isLockedOut
                        ? `Locked (${formatLockout(lockoutRemainingMs)})`
                        : busy
                          ? 'Checking...'
                          : 'Send request'}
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
                    <label htmlFor="create-room-id" className="text-xs font-medium text-[#9a9aa4]">
                      Group ID (10 digits)
                    </label>
                    <button
                      type="button"
                      disabled={!hasReadReadme}
                      onClick={() => setCreateRoomId(generateRoomId())}
                      aria-label="Generate a new 10-digit ID"
                      className="inline-flex items-center gap-1 text-xs text-[#9a9aa4] hover:text-[#ededef] disabled:cursor-not-allowed transition-colors"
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
                    value={createRoomId}
                    onChange={(e) => setCreateRoomId(e.target.value.replace(/[^\d\s]/g, ''))}
                    className={`${inputClass} font-mono tabular-nums tracking-wider`}
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div className="space-y-1.5">
                    <label htmlFor="create-nick" className="block text-xs font-medium text-[#9a9aa4]">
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
                    <label htmlFor="create-title" className="block text-xs font-medium text-[#9a9aa4]">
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

                <div className="space-y-1.5">
                  <label htmlFor="create-password" className="block text-xs font-medium text-[#9a9aa4]">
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
                      className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 text-[#6c6c76] hover:text-[#ededef] disabled:cursor-not-allowed"
                    >
                      {showCreatePassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                  {createPassword && (
                    <p
                      className={`text-[11px] ${
                        passwordStrength.level === 'strong'
                          ? 'text-[#3ea374]'
                          : passwordStrength.level === 'medium'
                            ? 'text-[#d2943a]'
                            : 'text-[#d85c5c]'
                      }`}
                    >
                      {passwordStrength.label}
                    </p>
                  )}
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="create-password-confirm" className="block text-xs font-medium text-[#9a9aa4]">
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
                    placeholder="Confirm password"
                    className={inputClass}
                  />
                </div>

                <label className="flex items-center gap-2.5 text-xs text-[#9a9aa4] cursor-pointer select-none">
                  <input
                    type="checkbox"
                    disabled={!hasReadReadme}
                    checked={rememberSession}
                    onChange={(e) => setRememberSession(e.target.checked)}
                    className="w-3.5 h-3.5 rounded border-[#2a2a32] bg-[#0c0c0e] accent-[#ededef]"
                  />
                  <span>Remember session on this device (off = RAM only, clears on close)</span>
                </label>

                {error && (
                  <div
                    role="alert"
                    className="rounded-md border border-[#d85c5c]/40 bg-[#d85c5c]/10 px-3.5 py-2.5 text-xs text-[#f0b4b4]"
                  >
                    {error}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={!hasReadReadme || busy}
                  className="w-full h-11 inline-flex items-center justify-center gap-2 rounded-md bg-[#ededef] hover:bg-white disabled:opacity-50 disabled:cursor-not-allowed text-[#0c0c0e] font-semibold text-sm transition-colors whitespace-nowrap"
                >
                  <span>{busy ? 'Creating...' : 'Create group'}</span>
                </button>
              </form>
            )}
          </fieldset>
        </div>

        <footer className="flex items-center justify-between gap-4 text-xs text-[#6c6c76]">
          <span>
            {hasReadReadme ? 'Notice acknowledged' : 'Read notice to unlock'}
          </span>
          <button
            type="button"
            onClick={() => setReadmeOpen(true)}
            className="hover:text-[#ededef] underline underline-offset-4 transition-colors whitespace-nowrap"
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
