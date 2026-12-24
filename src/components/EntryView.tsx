import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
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

export type EntryMode = 'join-lookup' | 'join-auth' | 'create';

interface EntryViewProps {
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

export function EntryView({ onJoinedPending, onRoomCreated }: EntryViewProps) {
  const [mode, setMode] = useState<EntryMode>('join-lookup');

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
    setError(null);

    const resolved = resolveAppServerConfig();
    if (!resolved.config) {
      setError(resolved.error ?? 'Supabase bağlantısı qurulmayıb.');
      return;
    }

    const idCheck = validateRoomId(joinRoomId);
    if (!idCheck.valid) {
      setError(idCheck.error ?? 'Qrup ID dəqiq 10 rəqəm olmalıdır.');
      return;
    }

    setBusy(true);
    try {
      const room = await lookupRoom(resolved.config, idCheck.cleaned);
      if (!room) {
        setError('Bu ID ilə qrup tapılmadı.');
        return;
      }
      setFoundServer(resolved.config);
      setFoundRoom(room);
      setMode('join-auth');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Qrup yoxlanarkən xəta baş verdi.');
    } finally {
      setBusy(false);
    }
  };

  const handleJoinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!foundRoom || !foundServer || isLockedOut) return;
    setError(null);

    const nickCheck = validateNick(joinNick);
    if (!nickCheck.valid) {
      setError(nickCheck.error ?? 'Düzgün nick seçin.');
      return;
    }
    if (!joinPassword) {
      setError('Qrup şifrəsini daxil edin.');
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

      let decryptedTitle = `Qrup ${formatRoomId(room.id)}`;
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
      setError(err instanceof Error ? err.message : 'Sorğu göndərilmədi.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const resolved = resolveAppServerConfig();
    if (!resolved.config) {
      setError(resolved.error ?? 'Supabase bağlantısı qurulmayıb.');
      return;
    }

    const idCheck = validateRoomId(createRoomId);
    if (!idCheck.valid) {
      setError(idCheck.error ?? '10 rəqəmli qrup ID daxil edin.');
      return;
    }
    const nickCheck = validateNick(createNick);
    if (!nickCheck.valid) {
      setError(nickCheck.error ?? 'Admin üçün nick seçin.');
      return;
    }
    const pwCheck = validatePassword(createPassword);
    if (!pwCheck.valid) {
      setError(pwCheck.error ?? `Şifrə ən azı ${MIN_PASSWORD_LENGTH} simvol olmalıdır.`);
      return;
    }
    if (createPassword !== createPasswordConfirm) {
      setError('Şifrələr bir-birinə uyğun deyil.');
      return;
    }

    setBusy(true);
    try {
      const salt = randomSaltBase64(16);
      const derived = await deriveRoomCrypto(createPassword, salt, {
        extractable: rememberSession,
      });
      const titlePlain = createTitle.trim() || `Qrup ${formatRoomId(idCheck.cleaned)}`;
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
      setError(err instanceof Error ? err.message : 'Qrup yaradıla bilmədi.');
    } finally {
      setBusy(false);
    }
  };

  const isJoinTab = mode !== 'create';

  return (
    <div className="min-h-screen bg-[#0f1115] text-[#eceff4] flex flex-col items-center justify-center px-5 py-10 relative overflow-hidden">
      {/* Subtle ambient glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 bg-[radial-gradient(ellipse_at_top,rgba(47,158,143,0.10),transparent_55%)]"
      />

      <div className="relative z-10 w-full max-w-[440px] flex flex-col items-center gap-6">
        {/* Compact brand mark */}
        <div className="flex items-center gap-2.5 select-none">
          <div className="w-9 h-9 rounded-xl bg-[#15181e] border border-[#262b35] flex items-center justify-center shadow-sm">
            <Lock className="w-4 h-4 text-[#2f9e8f]" aria-hidden="true" />
          </div>
          <span className="text-2xl font-semibold tracking-tight text-[#eceff4]">Quite</span>
        </div>

        {/* Main entry card */}
        <main className="w-full rounded-2xl border border-[#262b35] bg-[#15181e]/95 p-6 sm:p-7 shadow-[0_20px_50px_-24px_rgba(0,0,0,0.8)] flex flex-col gap-6">
          {/* Segmented mode switch */}
          {mode !== 'join-auth' && (
            <div
              role="tablist"
              aria-label="Giriş rejimi"
              className="grid grid-cols-2 p-1 rounded-xl bg-[#0f1115] border border-[#262b35]"
            >
              <button
                type="button"
                role="tab"
                aria-selected={isJoinTab}
                onClick={() => switchMode('join-lookup')}
                className={`h-9 rounded-lg text-sm font-medium transition-colors ${
                  isJoinTab
                    ? 'bg-[#1c2028] text-[#eceff4] shadow-sm'
                    : 'text-[#768092] hover:text-[#a1a9b8]'
                }`}
              >
                Qrupa qoşul
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'create'}
                onClick={() => switchMode('create')}
                className={`h-9 rounded-lg text-sm font-medium transition-colors ${
                  mode === 'create'
                    ? 'bg-[#1c2028] text-[#eceff4] shadow-sm'
                    : 'text-[#768092] hover:text-[#a1a9b8]'
                }`}
              >
                Qrup yarat
              </button>
            </div>
          )}

          {/* Join step 1: Room ID lookup */}
          {mode === 'join-lookup' && (
            <form onSubmit={handleLookup} className="space-y-4">
              <div className="space-y-1.5">
                <label htmlFor="join-room-id" className="text-xs font-medium text-[#a1a9b8]">
                  Qrup ID (10 rəqəm)
                </label>
                <input
                  id="join-room-id"
                  type="text"
                  inputMode="numeric"
                  required
                  autoFocus
                  maxLength={14}
                  value={joinRoomId}
                  onChange={(e) => setJoinRoomId(e.target.value.replace(/[^\d\s]/g, ''))}
                  placeholder="482 910 3745"
                  className="w-full h-12 px-4 rounded-xl bg-[#0f1115] border border-[#262b35] text-lg text-[#eceff4] placeholder:text-[#4e5666] focus:border-[#2f9e8f] focus:outline-none transition-colors font-mono tabular-nums tracking-wider"
                />
              </div>

              {error && (
                <div
                  role="alert"
                  className="rounded-lg border border-[#d95a5a]/40 bg-[#d95a5a]/10 px-3.5 py-2.5 text-xs text-[#f2b3b3]"
                >
                  {error}
                </div>
              )}

              <button
                type="submit"
                disabled={busy}
                className="w-full h-11 inline-flex items-center justify-center gap-2 rounded-xl bg-[#2f9e8f] hover:bg-[#38b2a2] disabled:opacity-60 text-[#0b1412] font-semibold text-sm transition-colors whitespace-nowrap"
              >
                <span>{busy ? 'Yoxlanılır...' : 'Davam et'}</span>
                {!busy && <ArrowRight className="w-4 h-4" aria-hidden="true" />}
              </button>
            </form>
          )}

          {/* Join step 2: Nick + Password */}
          {mode === 'join-auth' && foundRoom && foundServer && (
            <div className="space-y-5">
              <div className="flex items-center justify-between gap-4 pb-3 border-b border-[#262b35]">
                <div className="space-y-0.5">
                  <p className="text-xs text-[#768092]">Qrup ID</p>
                  <p className="text-base font-mono tabular-nums text-[#eceff4] tracking-wider">
                    {formatRoomId(foundRoom.id)}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => switchMode('join-lookup')}
                  className="inline-flex items-center gap-1.5 text-xs text-[#a1a9b8] hover:text-[#eceff4] transition-colors whitespace-nowrap shrink-0"
                >
                  <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
                  Geri
                </button>
              </div>

              <form onSubmit={handleJoinSubmit} className="space-y-4">
                <div className="space-y-1.5">
                  <label htmlFor="join-nick" className="text-xs font-medium text-[#a1a9b8]">
                    Nick
                  </label>
                  <input
                    id="join-nick"
                    type="text"
                    required
                    autoFocus
                    minLength={2}
                    maxLength={24}
                    value={joinNick}
                    onChange={(e) => setJoinNick(e.target.value)}
                    placeholder="Nick daxil edin"
                    className="w-full h-11 px-3.5 rounded-xl bg-[#0f1115] border border-[#262b35] text-sm text-[#eceff4] placeholder:text-[#4e5666] focus:border-[#2f9e8f] focus:outline-none transition-colors"
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="join-password" className="text-xs font-medium text-[#a1a9b8]">
                    Qrup şifrəsi
                  </label>
                  <div className="relative">
                    <input
                      id="join-password"
                      type={showJoinPassword ? 'text' : 'password'}
                      required
                      value={joinPassword}
                      onChange={(e) => setJoinPassword(e.target.value)}
                      placeholder="Şifrəni daxil edin"
                      className="w-full h-11 pl-3.5 pr-11 rounded-xl bg-[#0f1115] border border-[#262b35] text-sm text-[#eceff4] placeholder:text-[#4e5666] focus:border-[#2f9e8f] focus:outline-none transition-colors"
                    />
                    <button
                      type="button"
                      onClick={() => setShowJoinPassword((v) => !v)}
                      aria-label={showJoinPassword ? 'Şifrəni gizlət' : 'Şifrəni göstər'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-[#768092] hover:text-[#eceff4]"
                    >
                      {showJoinPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <label className="flex items-center gap-2.5 text-xs text-[#a1a9b8] cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={rememberSession}
                    onChange={(e) => setRememberSession(e.target.checked)}
                    className="w-3.5 h-3.5 rounded border-[#262b35] bg-[#0f1115] accent-[#2f9e8f]"
                  />
                  <span>Sessiyanı bu cihazda saxla</span>
                </label>

                {error && (
                  <div
                    role="alert"
                    className="rounded-lg border border-[#d95a5a]/40 bg-[#d95a5a]/10 px-3.5 py-2.5 text-xs text-[#f2b3b3] space-y-1"
                  >
                    <p>{error}</p>
                    {isLockedOut && (
                      <p className="font-mono tabular-nums text-[#f7d0d0]">
                        Yenidən cəhd: {formatLockout(lockoutRemainingMs)}
                      </p>
                    )}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={busy || isLockedOut}
                  className="w-full h-11 inline-flex items-center justify-center gap-2 rounded-xl bg-[#2f9e8f] hover:bg-[#38b2a2] disabled:opacity-60 text-[#0b1412] font-semibold text-sm transition-colors whitespace-nowrap"
                >
                  <KeyRound className="w-4 h-4" aria-hidden="true" />
                  <span>
                    {isLockedOut
                      ? `Bloklanıb (${formatLockout(lockoutRemainingMs)})`
                      : busy
                        ? 'Yoxlanılır...'
                        : 'Sorğu göndər'}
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
                  <label htmlFor="create-room-id" className="text-xs font-medium text-[#a1a9b8]">
                    Qrup ID (10 rəqəm)
                  </label>
                  <button
                    type="button"
                    onClick={() => setCreateRoomId(generateRoomId())}
                    aria-label="Yeni 10 rəqəmli ID yarat"
                    className="inline-flex items-center gap-1 text-xs text-[#2f9e8f] hover:text-[#38b2a2] transition-colors"
                  >
                    <RefreshCw className="w-3 h-3" aria-hidden="true" />
                    Yenilə
                  </button>
                </div>
                <input
                  id="create-room-id"
                  type="text"
                  inputMode="numeric"
                  required
                  maxLength={14}
                  value={createRoomId}
                  onChange={(e) => setCreateRoomId(e.target.value.replace(/[^\d\s]/g, ''))}
                  className="w-full h-11 px-3.5 rounded-xl bg-[#0f1115] border border-[#262b35] text-sm text-[#eceff4] font-mono tabular-nums tracking-wider focus:border-[#2f9e8f] focus:outline-none transition-colors"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div className="space-y-1.5">
                  <label htmlFor="create-nick" className="text-xs font-medium text-[#a1a9b8]">
                    Nick
                  </label>
                  <input
                    id="create-nick"
                    type="text"
                    required
                    minLength={2}
                    maxLength={24}
                    value={createNick}
                    onChange={(e) => setCreateNick(e.target.value)}
                    placeholder="Admin nick"
                    className="w-full h-11 px-3.5 rounded-xl bg-[#0f1115] border border-[#262b35] text-sm text-[#eceff4] placeholder:text-[#4e5666] focus:border-[#2f9e8f] focus:outline-none transition-colors"
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="create-title" className="text-xs font-medium text-[#a1a9b8]">
                    Qrup adı
                  </label>
                  <input
                    id="create-title"
                    type="text"
                    maxLength={40}
                    value={createTitle}
                    onChange={(e) => setCreateTitle(e.target.value)}
                    placeholder="İstəyə bağlı"
                    className="w-full h-11 px-3.5 rounded-xl bg-[#0f1115] border border-[#262b35] text-sm text-[#eceff4] placeholder:text-[#4e5666] focus:border-[#2f9e8f] focus:outline-none transition-colors"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label htmlFor="create-password" className="text-xs font-medium text-[#a1a9b8]">
                  Şifrə
                </label>
                <div className="relative">
                  <input
                    id="create-password"
                    type={showCreatePassword ? 'text' : 'password'}
                    required
                    minLength={MIN_PASSWORD_LENGTH}
                    value={createPassword}
                    onChange={(e) => setCreatePassword(e.target.value)}
                    placeholder={`Ən azı ${MIN_PASSWORD_LENGTH} simvol`}
                    className="w-full h-11 pl-3.5 pr-10 rounded-xl bg-[#0f1115] border border-[#262b35] text-sm text-[#eceff4] placeholder:text-[#4e5666] focus:border-[#2f9e8f] focus:outline-none transition-colors"
                  />
                  <button
                    type="button"
                    onClick={() => setShowCreatePassword((v) => !v)}
                    aria-label={showCreatePassword ? 'Şifrəni gizlət' : 'Şifrəni göstər'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-[#768092] hover:text-[#eceff4]"
                  >
                    {showCreatePassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                {createPassword && (
                  <p
                    className={`text-[11px] ${
                      passwordStrength.level === 'strong'
                        ? 'text-[#38b2a2]'
                        : passwordStrength.level === 'medium'
                          ? 'text-[#d98a2b]'
                          : 'text-[#d95a5a]'
                    }`}
                  >
                    {passwordStrength.label}
                  </p>
                )}
              </div>

              <div className="space-y-1.5">
                <label htmlFor="create-password-confirm" className="text-xs font-medium text-[#a1a9b8]">
                  Şifrənin təkrarı
                </label>
                <input
                  id="create-password-confirm"
                  type={showCreatePassword ? 'text' : 'password'}
                  required
                  minLength={MIN_PASSWORD_LENGTH}
                  value={createPasswordConfirm}
                  onChange={(e) => setCreatePasswordConfirm(e.target.value)}
                  placeholder="Şifrəni təsdiqləyin"
                  className="w-full h-11 px-3.5 rounded-xl bg-[#0f1115] border border-[#262b35] text-sm text-[#eceff4] placeholder:text-[#4e5666] focus:border-[#2f9e8f] focus:outline-none transition-colors"
                />
              </div>

              <label className="flex items-center gap-2.5 text-xs text-[#a1a9b8] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={rememberSession}
                  onChange={(e) => setRememberSession(e.target.checked)}
                  className="w-3.5 h-3.5 rounded border-[#262b35] bg-[#0f1115] accent-[#2f9e8f]"
                />
                <span>Sessiyanı bu cihazda saxla</span>
              </label>

              {error && (
                <div
                  role="alert"
                  className="rounded-lg border border-[#d95a5a]/40 bg-[#d95a5a]/10 px-3.5 py-2.5 text-xs text-[#f2b3b3]"
                >
                  {error}
                </div>
              )}

              <button
                type="submit"
                disabled={busy}
                className="w-full h-11 inline-flex items-center justify-center gap-2 rounded-xl bg-[#2f9e8f] hover:bg-[#38b2a2] disabled:opacity-60 text-[#0b1412] font-semibold text-sm transition-colors whitespace-nowrap"
              >
                <Lock className="w-4 h-4" aria-hidden="true" />
                <span>{busy ? 'Yaradılır...' : 'Qrup yarat'}</span>
              </button>
            </form>
          )}
        </main>

        {/* Minimal subtle technical line */}
        <p className="text-[11px] font-mono tracking-wide text-[#5c6577] select-none">
          AES-256-GCM · E2E · 24s
        </p>
      </div>
    </div>
  );
}
