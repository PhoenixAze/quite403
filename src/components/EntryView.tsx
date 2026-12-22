import React, { useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Plus,
  RefreshCw,
  Server,
  ShieldCheck,
  Clock,
} from 'lucide-react';
import type { PublicRoomRecord, ServerConfig } from '../types';
import {
  formatRoomId,
  generateRoomId,
  isSupabaseUrl,
  normalizeServerUrl,
  validateNick,
  validatePassword,
  validateRoomId,
} from '../lib/validation';
import {
  deriveRoomCrypto,
  decryptText,
  encryptText,
  randomSaltBase64,
  randomSessionId,
  randomToken,
} from '../lib/crypto';
import { createRoom, lookupRoom, submitJoinRequest } from '../lib/chatBackend';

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
    key: CryptoKey;
  }) => void;
  onOpenDocs: () => void;
}

const VAULT_IMAGE = '/src/assets/images/sessiz_privacy_vault_1797960399460.jpg';

export function EntryView({ onJoinedPending, onRoomCreated, onOpenDocs }: EntryViewProps) {
  const currentOrigin = typeof window !== 'undefined' ? window.location.origin : '';

  const [mode, setMode] = useState<EntryMode>('join-lookup');
  const [serverUrl, setServerUrl] = useState('');
  const [anonKey, setAnonKey] = useState('');
  const [showAnonField, setShowAnonField] = useState(false);

  // Join flow state
  const [joinRoomId, setJoinRoomId] = useState('');
  const [foundRoom, setFoundRoom] = useState<PublicRoomRecord | null>(null);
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

  const [imageError, setImageError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const needsAnonKey = useMemo(() => {
    if (!serverUrl.trim()) return showAnonField;
    const norm = normalizeServerUrl(serverUrl, currentOrigin);
    if (!norm.valid) return showAnonField;
    return norm.mode === 'supabase' || isSupabaseUrl(norm.url) || showAnonField;
  }, [serverUrl, currentOrigin, showAnonField]);

  const fillBuiltInServer = () => {
    setServerUrl(currentOrigin);
    setAnonKey('');
    setShowAnonField(false);
    setError(null);
  };

  const resetToJoinLookup = () => {
    setMode('join-lookup');
    setError(null);
    setFoundRoom(null);
    setFoundServer(null);
    setJoinPassword('');
  };

  const handleLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const urlCheck = normalizeServerUrl(serverUrl, currentOrigin);
    if (!urlCheck.valid) {
      setError(urlCheck.error ?? 'Düzgün server URL daxil edin.');
      return;
    }
    const idCheck = validateRoomId(joinRoomId);
    if (!idCheck.valid) {
      setError(idCheck.error ?? 'Qrup ID 10 rəqəm olmalıdır.');
      return;
    }
    if (urlCheck.mode === 'supabase' && anonKey.trim().length < 16) {
      setShowAnonField(true);
      setError('Supabase layihəsinin ictimai Anon açarını (anon key) daxil edin.');
      return;
    }

    const config: ServerConfig = {
      mode: urlCheck.mode,
      url: urlCheck.url,
      anonKey: urlCheck.mode === 'supabase' ? anonKey.trim() : undefined,
    };

    setBusy(true);
    try {
      const room = await lookupRoom(config, idCheck.cleaned);
      if (!room) {
        setError('Bu ID ilə qrup tapılmadı. Supabase URL və 10 rəqəmli ID-ni yoxlayın.');
        return;
      }
      setFoundServer(config);
      setFoundRoom(room);
      setMode('join-auth');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Serverlə əlaqə qurula bilmədi.');
    } finally {
      setBusy(false);
    }
  };

  const handleJoinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!foundRoom || !foundServer) return;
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
      // Derive AES key & verifier locally — raw password NEVER leaves this browser
      const derived = await deriveRoomCrypto(joinPassword, foundRoom.salt);
      if (derived.passwordVerifier !== foundRoom.passwordVerifier) {
        setError('Qrup şifrəsi yanlışdır. Yenidən yoxlayın.');
        return;
      }

      let decryptedTitle = `Qrup ${formatRoomId(foundRoom.id)}`;
      try {
        decryptedTitle = await decryptText(derived.key, foundRoom.titleCiphertext, foundRoom.titleIv);
      } catch {
        // Fallback label if title cannot be parsed
      }

      const sessionId = randomSessionId();
      const memberToken = randomToken(32);

      const req = await submitJoinRequest(foundServer, {
        roomId: foundRoom.id,
        sessionId,
        nick: nickCheck.cleaned,
        memberToken,
        passwordVerifier: derived.passwordVerifier,
      });

      onJoinedPending({
        server: foundServer,
        room: foundRoom,
        roomTitle: decryptedTitle,
        requestId: req.id,
        nick: nickCheck.cleaned,
        sessionId,
        memberToken,
        fingerprint: derived.fingerprint,
        key: derived.key,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sorğu göndərilmədi.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const urlCheck = normalizeServerUrl(serverUrl, currentOrigin);
    if (!urlCheck.valid) {
      setError(urlCheck.error ?? 'Düzgün Supabase / Server URL daxil edin.');
      return;
    }
    if (urlCheck.mode === 'supabase' && anonKey.trim().length < 16) {
      setShowAnonField(true);
      setError('Supabase layihəsinin ictimai Anon açarını (anon key) daxil edin.');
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
      setError(pwCheck.error ?? 'Şifrə ən azı 6 simvol olmalıdır.');
      return;
    }
    if (createPassword !== createPasswordConfirm) {
      setError('Şifrələr bir-birinə uyğun deyil.');
      return;
    }

    const config: ServerConfig = {
      mode: urlCheck.mode,
      url: urlCheck.url,
      anonKey: urlCheck.mode === 'supabase' ? anonKey.trim() : undefined,
    };

    setBusy(true);
    try {
      const salt = randomSaltBase64(16);
      const derived = await deriveRoomCrypto(createPassword, salt);
      const titlePlain = createTitle.trim() || `Qrup ${formatRoomId(idCheck.cleaned)}`;
      const encryptedTitle = await encryptText(derived.key, titlePlain);

      const adminToken = randomToken(32);
      const memberToken = randomToken(32);
      const adminSessionId = randomSessionId();

      const room = await createRoom(config, {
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
        server: config,
        room,
        roomTitle: titlePlain,
        nick: nickCheck.cleaned,
        sessionId: adminSessionId,
        memberToken,
        adminToken,
        fingerprint: derived.fingerprint,
        key: derived.key,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Qrup yaradıla bilmədi.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#0f1115] text-[#eceff4] flex flex-col">
      {/* Compact Linux-style single-row top bar */}
      <header className="w-full border-b border-[#262b35] bg-[#15181e]/90 px-6 lg:px-10 h-16 flex items-center justify-between gap-8 shrink-0">
        <a
          href="#top"
          onClick={(e) => {
            e.preventDefault();
            resetToJoinLookup();
          }}
          className="text-lg font-semibold tracking-tight text-[#eceff4] whitespace-nowrap shrink-0"
        >
          Səssiz
        </a>

        <nav className="hidden md:flex items-center gap-6 text-sm text-[#a1a9b8]">
          <button
            type="button"
            onClick={() => {
              setMode('join-lookup');
              setError(null);
            }}
            className={`whitespace-nowrap shrink-0 transition-colors hover:text-[#eceff4] ${
              mode.startsWith('join') ? 'text-[#eceff4] underline underline-offset-8 decoration-[#2f9e8f]' : ''
            }`}
          >
            Qrupa qoşul
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('create');
              setError(null);
            }}
            className={`whitespace-nowrap shrink-0 transition-colors hover:text-[#eceff4] ${
              mode === 'create' ? 'text-[#eceff4] underline underline-offset-8 decoration-[#2f9e8f]' : ''
            }`}
          >
            Qrup yarat
          </button>
          <button
            type="button"
            onClick={onOpenDocs}
            className="whitespace-nowrap shrink-0 transition-colors hover:text-[#eceff4]"
          >
            README və SQL
          </button>
        </nav>

        <button
          type="button"
          onClick={onOpenDocs}
          className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-[#eceff4] bg-[#1c2028] border border-[#262b35] rounded-lg hover:border-[#343b48] transition-colors whitespace-nowrap shrink-0"
        >
          <BookOpen className="w-3.5 h-3.5" aria-hidden="true" />
          Linux Quraşdırma
        </button>
      </header>

      {/* Main 2-column full-viewport desktop layout */}
      <main className="flex-1 w-full max-w-[1280px] mx-auto px-6 lg:px-10 py-10 lg:py-14 grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-stretch">
        {/* Left info & visual column */}
        <section className="lg:col-span-6 flex flex-col justify-between gap-8">
          <div className="space-y-5">
            <p className="text-xs text-[#a1a9b8]">
              Linux masaüstü və veb üçün · Supabase · DM yoxdur
            </p>
            <h1 className="text-3xl sm:text-4xl lg:text-[2.4rem] font-semibold leading-[1.18] tracking-tight text-[#eceff4] [text-wrap:balance]">
              Anonim, <span className="whitespace-nowrap">ucdan-uca</span> şifrələnmiş qrup mesajlaşması.
            </h1>
            <p className="text-[15px] leading-relaxed text-[#a1a9b8] max-w-[54ch]">
              Hesab, telefon nömrəsi və ya şəxsi mesaj (DM) anlayışı yoxdur. Qrupa daxil olmaq üçün server ünvanını, 10 rəqəmli ID-ni, şifrəni bilməli və adminin təsdiqini almalısınız.
            </p>
          </div>

          <div className="relative rounded-xl overflow-hidden border border-[#262b35] bg-[#15181e] aspect-[16/9]">
            {!imageError ? (
              <img
                src={VAULT_IMAGE}
                alt="Qaranlıq minimalist şifrələmə və məxfilik memarlığı"
                referrerPolicy="no-referrer"
                onError={() => setImageError(true)}
                className="w-full h-full object-cover"
              />
            ) : (
              <div className="w-full h-full flex flex-col items-center justify-center gap-3 bg-gradient-to-br from-[#15181e] to-[#0f1115] text-[#768092]">
                <Lock className="w-8 h-8" aria-hidden="true" />
                <span className="text-xs">AES-256-GCM E2E</span>
              </div>
            )}
            <div className="absolute inset-0 bg-gradient-to-t from-[#0f1115]/85 via-transparent to-transparent" />
            <div className="absolute bottom-4 left-5 right-5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#eceff4]/90 font-mono tabular-nums">
              <span>AES-256-GCM</span>
              <span aria-hidden="true" className="text-[#768092]">·</span>
              <span>PBKDF2 120k</span>
              <span aria-hidden="true" className="text-[#768092]">·</span>
              <span>24 saatlıq silinmə</span>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-6 pt-2 border-t border-[#262b35]">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 text-xs font-medium text-[#eceff4]">
                <Lock className="w-3.5 h-3.5 text-[#2f9e8f]" aria-hidden="true" />
                <span>E2E Şifrələmə</span>
              </div>
              <p className="text-xs leading-relaxed text-[#a1a9b8]">
                Mesaj və fayllar cihazda şifrələnir; server yalnız anlaşılmaz kod saxlayır.
              </p>
            </div>
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 text-xs font-medium text-[#eceff4]">
                <ShieldCheck className="w-3.5 h-3.5 text-[#2f9e8f]" aria-hidden="true" />
                <span>Admin Təsdiqi</span>
              </div>
              <p className="text-xs leading-relaxed text-[#a1a9b8]">
                Şifrə doğru olsa belə, admin icazə vermədən qrupa giriş mümkün deyil.
              </p>
            </div>
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 text-xs font-medium text-[#eceff4]">
                <Clock className="w-3.5 h-3.5 text-[#2f9e8f]" aria-hidden="true" />
                <span>24 Saat Qaydası</span>
              </div>
              <p className="text-xs leading-relaxed text-[#a1a9b8]">
                Bütün mesajlar və fayllar 24 saatdan sonra bazadan tamamilə silinir.
              </p>
            </div>
          </div>
        </section>

        {/* Right interactive auth / join / create panel */}
        <section className="lg:col-span-6 flex flex-col justify-center">
          <div className="w-full rounded-xl border border-[#262b35] bg-[#15181e] p-6 sm:p-8 flex flex-col gap-6">
            {/* Step 1: Join via URL & 10-digit ID */}
            {mode === 'join-lookup' && (
              <>
                <div className="space-y-1.5">
                  <h2 className="text-xl font-semibold text-[#eceff4]">Söhbətə qoşul</h2>
                  <p className="text-sm text-[#a1a9b8]">
                    Supabase layihə URL-sini və qrupun 10 rəqəmli ID-sini daxil edin.
                  </p>
                </div>

                <form onSubmit={handleLookup} className="space-y-4">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <label htmlFor="join-url" className="text-xs font-medium text-[#eceff4]">
                        Supabase URL
                      </label>
                      <button
                        type="button"
                        onClick={fillBuiltInServer}
                        className="text-xs text-[#2f9e8f] hover:text-[#38b2a2] transition-colors whitespace-nowrap"
                      >
                        Lokal serveri doldur
                      </button>
                    </div>
                    <input
                      id="join-url"
                      type="url"
                      required
                      value={serverUrl}
                      onChange={(e) => setServerUrl(e.target.value)}
                      placeholder="https://layiheniz.supabase.co"
                      className="w-full h-11 px-3.5 rounded-lg bg-[#0f1115] border border-[#262b35] text-sm text-[#eceff4] placeholder:text-[#768092] focus:border-[#2f9e8f] focus:outline-none transition-colors font-mono"
                    />
                  </div>

                  {needsAnonKey && (
                    <div className="space-y-1.5">
                      <label htmlFor="join-anon" className="text-xs font-medium text-[#eceff4]">
                        Supabase Anon açar (public anon key)
                      </label>
                      <input
                        id="join-anon"
                        type="password"
                        value={anonKey}
                        onChange={(e) => setAnonKey(e.target.value)}
                        placeholder="eyJhbGciOiJIUzI1NiIs..."
                        className="w-full h-11 px-3.5 rounded-lg bg-[#0f1115] border border-[#262b35] text-sm text-[#eceff4] placeholder:text-[#768092] focus:border-[#2f9e8f] focus:outline-none transition-colors font-mono"
                      />
                    </div>
                  )}

                  <div className="space-y-1.5">
                    <label htmlFor="join-room-id" className="text-xs font-medium text-[#eceff4]">
                      Qrup ID (10 rəqəm)
                    </label>
                    <input
                      id="join-room-id"
                      type="text"
                      inputMode="numeric"
                      required
                      maxLength={12}
                      value={joinRoomId}
                      onChange={(e) => setJoinRoomId(e.target.value.replace(/[^\d\s]/g, ''))}
                      placeholder="482 910 3745"
                      className="w-full h-11 px-3.5 rounded-lg bg-[#0f1115] border border-[#262b35] text-base text-[#eceff4] placeholder:text-[#768092] focus:border-[#2f9e8f] focus:outline-none transition-colors font-mono tabular-nums tracking-wider"
                    />
                  </div>

                  {!needsAnonKey && (
                    <button
                      type="button"
                      onClick={() => setShowAnonField(true)}
                      className="inline-flex items-center gap-1.5 text-xs text-[#a1a9b8] hover:text-[#eceff4] transition-colors"
                    >
                      <Server className="w-3.5 h-3.5" aria-hidden="true" />
                      Özəl Supabase anon açarı əlavə et
                    </button>
                  )}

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
                    className="w-full h-11 inline-flex items-center justify-center gap-2 rounded-lg bg-[#2f9e8f] hover:bg-[#38b2a2] disabled:opacity-60 text-[#0b1412] font-semibold text-sm transition-colors whitespace-nowrap"
                  >
                    <span>{busy ? 'Qrup yoxlanılır...' : 'Qrupu yoxla və davam et'}</span>
                    {!busy && <ArrowRight className="w-4 h-4" aria-hidden="true" />}
                  </button>
                </form>

                <div className="pt-5 border-t border-[#262b35] flex flex-col gap-3">
                  <p className="text-xs text-[#a1a9b8]">
                    Mövcud qrupun yoxdursa, öz anonim və şifrəli qrupunu yarat:
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setMode('create');
                      setError(null);
                      if (!serverUrl) setServerUrl(currentOrigin);
                    }}
                    className="w-full h-11 inline-flex items-center justify-center gap-2 rounded-lg bg-[#1c2028] border border-[#262b35] hover:border-[#343b48] text-sm font-medium text-[#eceff4] transition-colors whitespace-nowrap"
                  >
                    <Plus className="w-4 h-4 text-[#2f9e8f]" aria-hidden="true" />
                    Öz söhbətini yarat
                  </button>
                </div>
              </>
            )}

            {/* Step 2: Room exists -> Enter Password & Choose Nick */}
            {mode === 'join-auth' && foundRoom && foundServer && (
              <>
                <div className="flex items-start justify-between gap-4">
                  <div className="space-y-1">
                    <h2 className="text-xl font-semibold text-[#eceff4]">Qrup tapıldı</h2>
                    <p className="text-xs text-[#a1a9b8] font-mono tabular-nums">
                      ID: {formatRoomId(foundRoom.id)} · {foundServer.mode === 'supabase' ? 'Supabase' : 'Lokal Server'}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={resetToJoinLookup}
                    className="inline-flex items-center gap-1.5 text-xs text-[#a1a9b8] hover:text-[#eceff4] transition-colors whitespace-nowrap shrink-0"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
                    Geri
                  </button>
                </div>

                <form onSubmit={handleJoinSubmit} className="space-y-4">
                  <div className="space-y-1.5">
                    <label htmlFor="join-nick" className="text-xs font-medium text-[#eceff4]">
                      Nick (girişdən əvvəl mütləqdir)
                    </label>
                    <input
                      id="join-nick"
                      type="text"
                      required
                      minLength={2}
                      maxLength={24}
                      value={joinNick}
                      onChange={(e) => setJoinNick(e.target.value)}
                      placeholder="məs: qonaq_baku"
                      className="w-full h-11 px-3.5 rounded-lg bg-[#0f1115] border border-[#262b35] text-sm text-[#eceff4] placeholder:text-[#768092] focus:border-[#2f9e8f] focus:outline-none transition-colors"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="join-password" className="text-xs font-medium text-[#eceff4]">
                      Qrup şifrəsi
                    </label>
                    <div className="relative">
                      <input
                        id="join-password"
                        type={showJoinPassword ? 'text' : 'password'}
                        required
                        value={joinPassword}
                        onChange={(e) => setJoinPassword(e.target.value)}
                        placeholder="E2E şifrəsini daxil edin"
                        className="w-full h-11 pl-3.5 pr-11 rounded-lg bg-[#0f1115] border border-[#262b35] text-sm text-[#eceff4] placeholder:text-[#768092] focus:border-[#2f9e8f] focus:outline-none transition-colors"
                      />
                      <button
                        type="button"
                        onClick={() => setShowJoinPassword((v) => !v)}
                        aria-label={showJoinPassword ? 'Şifrəni gizlət' : 'Şifrəni göstər'}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-[#a1a9b8] hover:text-[#eceff4]"
                      >
                        {showJoinPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                    <p className="text-xs text-[#768092]">
                      Şifrə yalnız cihazınızda yoxlanılır və serverə heç vaxt göndərilmir.
                    </p>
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
                    className="w-full h-11 inline-flex items-center justify-center gap-2 rounded-lg bg-[#2f9e8f] hover:bg-[#38b2a2] disabled:opacity-60 text-[#0b1412] font-semibold text-sm transition-colors whitespace-nowrap"
                  >
                    <KeyRound className="w-4 h-4" aria-hidden="true" />
                    <span>{busy ? 'Yoxlanılır...' : 'Admin təsdiqi üçün sorğu göndər'}</span>
                  </button>
                </form>
              </>
            )}

            {/* Create new group */}
            {mode === 'create' && (
              <>
                <div className="flex items-start justify-between gap-4">
                  <div className="space-y-1">
                    <h2 className="text-xl font-semibold text-[#eceff4]">Yeni şifrəli qrup yarat</h2>
                    <p className="text-xs text-[#a1a9b8]">
                      URL və 10 rəqəmli ID ilə yalnız admin təsdiqli anonim qrup qurun.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={resetToJoinLookup}
                    className="inline-flex items-center gap-1.5 text-xs text-[#a1a9b8] hover:text-[#eceff4] transition-colors whitespace-nowrap shrink-0"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
                    Qoşulmaya qayıt
                  </button>
                </div>

                <form onSubmit={handleCreateSubmit} className="space-y-4">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <label htmlFor="create-url" className="text-xs font-medium text-[#eceff4]">
                        Supabase URL
                      </label>
                      <button
                        type="button"
                        onClick={fillBuiltInServer}
                        className="text-xs text-[#2f9e8f] hover:text-[#38b2a2] transition-colors whitespace-nowrap"
                      >
                        Lokal serveri doldur
                      </button>
                    </div>
                    <input
                      id="create-url"
                      type="url"
                      required
                      value={serverUrl}
                      onChange={(e) => setServerUrl(e.target.value)}
                      placeholder="https://layiheniz.supabase.co"
                      className="w-full h-11 px-3.5 rounded-lg bg-[#0f1115] border border-[#262b35] text-sm text-[#eceff4] placeholder:text-[#768092] focus:border-[#2f9e8f] focus:outline-none transition-colors font-mono"
                    />
                  </div>

                  {needsAnonKey && (
                    <div className="space-y-1.5">
                      <label htmlFor="create-anon" className="text-xs font-medium text-[#eceff4]">
                        Supabase Anon açar
                      </label>
                      <input
                        id="create-anon"
                        type="password"
                        value={anonKey}
                        onChange={(e) => setAnonKey(e.target.value)}
                        placeholder="eyJhbGciOiJIUzI1NiIs..."
                        className="w-full h-11 px-3.5 rounded-lg bg-[#0f1115] border border-[#262b35] text-sm text-[#eceff4] placeholder:text-[#768092] focus:border-[#2f9e8f] focus:outline-none transition-colors font-mono"
                      />
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <label htmlFor="create-room-id" className="text-xs font-medium text-[#eceff4]">
                          10 rəqəmli Qrup ID
                        </label>
                        <button
                          type="button"
                          onClick={() => setCreateRoomId(generateRoomId())}
                          aria-label="Yeni 10 rəqəmli ID yarat"
                          className="inline-flex items-center gap-1 text-xs text-[#2f9e8f] hover:text-[#38b2a2]"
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
                        maxLength={12}
                        value={createRoomId}
                        onChange={(e) => setCreateRoomId(e.target.value.replace(/[^\d\s]/g, ''))}
                        className="w-full h-11 px-3.5 rounded-lg bg-[#0f1115] border border-[#262b35] text-sm text-[#eceff4] font-mono tabular-nums tracking-wider focus:border-[#2f9e8f] focus:outline-none"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <label htmlFor="create-nick" className="text-xs font-medium text-[#eceff4]">
                        Admin Nick
                      </label>
                      <input
                        id="create-nick"
                        type="text"
                        required
                        minLength={2}
                        maxLength={24}
                        value={createNick}
                        onChange={(e) => setCreateNick(e.target.value)}
                        placeholder="məs: admin_linus"
                        className="w-full h-11 px-3.5 rounded-lg bg-[#0f1115] border border-[#262b35] text-sm text-[#eceff4] placeholder:text-[#768092] focus:border-[#2f9e8f] focus:outline-none"
                      />
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="create-title" className="text-xs font-medium text-[#eceff4]">
                      Qrup adı (istəyə bağlı, şifrəli saxlanılır)
                    </label>
                    <input
                      id="create-title"
                      type="text"
                      maxLength={40}
                      value={createTitle}
                      onChange={(e) => setCreateTitle(e.target.value)}
                      placeholder="məs: Təhlükəsizlik Komandası"
                      className="w-full h-11 px-3.5 rounded-lg bg-[#0f1115] border border-[#262b35] text-sm text-[#eceff4] placeholder:text-[#768092] focus:border-[#2f9e8f] focus:outline-none"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="space-y-1.5">
                      <label htmlFor="create-password" className="text-xs font-medium text-[#eceff4]">
                        Qrup şifrəsi (E2E açar)
                      </label>
                      <div className="relative">
                        <input
                          id="create-password"
                          type={showCreatePassword ? 'text' : 'password'}
                          required
                          minLength={6}
                          value={createPassword}
                          onChange={(e) => setCreatePassword(e.target.value)}
                          placeholder="Ən azı 6 simvol"
                          className="w-full h-11 pl-3.5 pr-10 rounded-lg bg-[#0f1115] border border-[#262b35] text-sm text-[#eceff4] placeholder:text-[#768092] focus:border-[#2f9e8f] focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => setShowCreatePassword((v) => !v)}
                          aria-label={showCreatePassword ? 'Şifrəni gizlət' : 'Şifrəni göstər'}
                          className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 text-[#a1a9b8] hover:text-[#eceff4]"
                        >
                          {showCreatePassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                        </button>
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <label htmlFor="create-password-confirm" className="text-xs font-medium text-[#eceff4]">
                        Şifrənin təkrarı
                      </label>
                      <input
                        id="create-password-confirm"
                        type={showCreatePassword ? 'text' : 'password'}
                        required
                        minLength={6}
                        value={createPasswordConfirm}
                        onChange={(e) => setCreatePasswordConfirm(e.target.value)}
                        placeholder="Şifrəni təsdiqləyin"
                        className="w-full h-11 px-3.5 rounded-lg bg-[#0f1115] border border-[#262b35] text-sm text-[#eceff4] placeholder:text-[#768092] focus:border-[#2f9e8f] focus:outline-none"
                      />
                    </div>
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
                    className="w-full h-11 inline-flex items-center justify-center gap-2 rounded-lg bg-[#2f9e8f] hover:bg-[#38b2a2] disabled:opacity-60 text-[#0b1412] font-semibold text-sm transition-colors whitespace-nowrap"
                  >
                    <Lock className="w-4 h-4" aria-hidden="true" />
                    <span>{busy ? 'Qrup yaradılır...' : 'Qrupu yarat və daxil ol'}</span>
                  </button>
                </form>
              </>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
