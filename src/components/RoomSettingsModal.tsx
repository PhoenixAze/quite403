import React, { useEffect, useRef, useState } from 'react';
import {
  Eye,
  EyeOff,
  Info,
  KeyRound,
  Lock,
  RefreshCw,
  ShieldAlert,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import type { RoomSettings } from '../types';
import {
  getPasswordStrength,
  MAX_FILE_MB,
  MAX_MSGS_PER_WINDOW,
  MIN_FILE_MB,
  MIN_PASSWORD_LENGTH,
  MIN_MSGS_PER_WINDOW,
  validatePassword,
} from '../lib/validation';

type SettingsTab = 'general' | 'antiflood' | 'security';

interface RoomSettingsModalProps {
  open: boolean;
  roomTitle: string;
  settings: RoomSettings;
  isOwner: boolean;
  keyExtractable?: boolean;
  onClose: () => void;
  onSaveSettings: (patch: {
    roomTitle?: string;
    maxFileMb: number;
    allowFiles: boolean;
    allowJoins: boolean;
    isPublic: boolean;
    requireApproval: boolean;
    unlockPassword?: string;
    slowModeSeconds: number;
    maxMsgsPerWindow: number;
  }) => Promise<void>;
  onRotatePassword: (newPassword: string, clearMessages: boolean) => Promise<void>;
  onClearMessages: () => Promise<void>;
  onResetLockouts: () => Promise<void>;
  onDestroyRoom: () => Promise<void>;
}

const SLOW_MODE_OPTIONS = [0, 1, 2, 5, 10, 30, 60];

export function RoomSettingsModal({
  open,
  roomTitle,
  settings,
  isOwner,
  keyExtractable = true,
  onClose,
  onSaveSettings,
  onRotatePassword,
  onClearMessages,
  onResetLockouts,
  onDestroyRoom,
}: RoomSettingsModalProps) {
  const [tab, setTab] = useState<SettingsTab>('general');
  const [title, setTitle] = useState(roomTitle);
  const [maxFileMb, setMaxFileMb] = useState(settings.maxFileMb);
  const [allowFiles, setAllowFiles] = useState(settings.allowFiles);
  const [allowJoins, setAllowJoins] = useState(settings.allowJoins);
  const [isPublic, setIsPublic] = useState(settings.isPublic);
  const [requireApproval, setRequireApproval] = useState(settings.requireApproval !== false);
  const [approvalInfoOpen, setApprovalInfoOpen] = useState(false);
  const [unlockPassword, setUnlockPassword] = useState('');
  const [slowModeSeconds, setSlowModeSeconds] = useState(settings.slowModeSeconds);
  const [maxMsgsPerWindow, setMaxMsgsPerWindow] = useState(settings.maxMsgsPerWindow);

  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [wipeOnRotate, setWipeOnRotate] = useState(true);

  const [confirmClear, setConfirmClear] = useState(false);
  const [confirmDestroy, setConfirmDestroy] = useState(false);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const wasOpenRef = useRef(false);

  useEffect(() => {
    const justOpened = open && !wasOpenRef.current;
    wasOpenRef.current = open;
    if (!justOpened) return;
    setTitle(roomTitle);
    setMaxFileMb(settings.maxFileMb);
    setAllowFiles(settings.allowFiles);
    setAllowJoins(settings.allowJoins);
    setIsPublic(settings.isPublic);
    setRequireApproval(settings.requireApproval !== false);
    setApprovalInfoOpen(false);
    setUnlockPassword('');
    setSlowModeSeconds(settings.slowModeSeconds);
    setMaxMsgsPerWindow(settings.maxMsgsPerWindow);
    setNewPassword('');
    setConfirmPassword('');
    setError(null);
    setSuccess(null);
    setConfirmClear(false);
    setConfirmDestroy(false);
  }, [open, roomTitle, settings]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const pwStrength = getPasswordStrength(newPassword);

  const handleSaveGeneral = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    const cleanedTitle = title.trim();
    if (!cleanedTitle) {
      setError('Group name cannot be empty.');
      return;
    }
    const needsKeyUnlock = isPublic && !keyExtractable;
    if (needsKeyUnlock && !unlockPassword) {
      setError('Enter the current group password to enable public join requests from a memory-only session.');
      return;
    }
    setBusy(true);
    try {
      await onSaveSettings({
        roomTitle: cleanedTitle !== roomTitle ? cleanedTitle : undefined,
        maxFileMb,
        allowFiles,
        allowJoins,
        isPublic,
        requireApproval,
        unlockPassword: needsKeyUnlock ? unlockPassword : undefined,
        slowModeSeconds,
        maxMsgsPerWindow,
      });
      setUnlockPassword('');
      setSuccess('Settings saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save settings.');
    } finally {
      setBusy(false);
    }
  };

  const handleRotatePw = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    const check = validatePassword(newPassword);
    if (!check.valid) {
      setError(check.error ?? `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    setBusy(true);
    try {
      await onRotatePassword(newPassword, wipeOnRotate);
      setNewPassword('');
      setConfirmPassword('');
      setSuccess('Group password changed. Share the new password with members.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to change password.');
    } finally {
      setBusy(false);
    }
  };

  const handleClear = async () => {
    setError(null);
    setSuccess(null);
    setBusy(true);
    try {
      await onClearMessages();
      setConfirmClear(false);
      setSuccess('All messages and files cleared.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to clear messages.');
    } finally {
      setBusy(false);
    }
  };

  const handleResetLock = async () => {
    setError(null);
    setSuccess(null);
    setBusy(true);
    try {
      await onResetLockouts();
      setSuccess('Failed login lockouts cleared.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to reset lockouts.');
    } finally {
      setBusy(false);
    }
  };

  const handleDestroy = async () => {
    setError(null);
    setBusy(true);
    try {
      await onDestroyRoom();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete group.');
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-2.5 sm:p-4"
      role="presentation"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="room-settings-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[560px] max-h-[90dvh] flex flex-col rounded-xl border border-[#2a2a32] bg-[#111114] text-[#ededef] overflow-hidden"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-4 px-4 sm:px-6 py-3.5 sm:py-4 border-b border-[#232329] shrink-0">
          <div className="min-w-0">
            <h2 id="room-settings-title" className="text-base font-semibold text-[#ededef]">
              Group settings
            </h2>
            <p className="text-xs text-[#6c6c76] truncate">
              {roomTitle} · Key v{settings.passwordVersion}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close group settings"
            className="p-1.5 rounded-md text-[#9a9aa4] hover:text-[#ededef] hover:bg-[#1a1a20] transition-colors shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex items-center gap-4 sm:gap-6 px-4 sm:px-6 border-b border-[#232329] shrink-0 overflow-x-auto no-scrollbar">
          <button
            type="button"
            onClick={() => {
              setTab('general');
              setError(null);
              setSuccess(null);
            }}
            className={`py-3 -mb-px text-xs font-medium border-b-2 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
              tab === 'general'
                ? 'border-[#ededef] text-[#ededef]'
                : 'border-transparent text-[#6c6c76] hover:text-[#9a9aa4]'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
            General
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('antiflood');
              setError(null);
              setSuccess(null);
            }}
            className={`py-3 -mb-px text-xs font-medium border-b-2 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
              tab === 'antiflood'
                ? 'border-[#ededef] text-[#ededef]'
                : 'border-transparent text-[#6c6c76] hover:text-[#9a9aa4]'
            }`}
          >
            <ShieldAlert className="w-3.5 h-3.5" aria-hidden="true" />
            Anti-flood
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('security');
              setError(null);
              setSuccess(null);
            }}
            className={`py-3 -mb-px text-xs font-medium border-b-2 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
              tab === 'security'
                ? 'border-[#ededef] text-[#ededef]'
                : 'border-transparent text-[#6c6c76] hover:text-[#9a9aa4]'
            }`}
          >
            <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
            Security
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto px-4 sm:px-6 pt-4 sm:pt-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] space-y-5">
          {error && (
            <div role="alert" className="rounded-md border border-[#d85c5c]/40 bg-[#d85c5c]/10 px-3.5 py-2.5 text-xs text-[#f0b4b4]">
              {error}
            </div>
          )}
          {success && (
            <div role="status" className="rounded-md border border-[#3ea374]/40 bg-[#3ea374]/10 px-3.5 py-2.5 text-xs text-[#9de0bf]">
              {success}
            </div>
          )}

          {tab === 'general' && (
            <form onSubmit={handleSaveGeneral} className="space-y-5">
              <div className="space-y-1.5">
                <label htmlFor="settings-room-title" className="block text-xs font-medium text-[#9a9aa4]">
                  Group name
                </label>
                <input
                  id="settings-room-title"
                  type="text"
                  maxLength={40}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="w-full h-10 px-3.5 rounded-md bg-[#0c0c0e] border border-[#26262e] text-sm text-[#ededef] focus:border-[#6c6c76] focus:outline-none"
                />
              </div>

              <div className="space-y-3 pt-2 border-t border-[#1e1e24]">
                <label className="flex items-center justify-between gap-4 cursor-pointer">
                  <div>
                    <p className="text-sm text-[#ededef]">Allow file uploads</p>
                    <p className="text-xs text-[#6c6c76]">Members can share encrypted files and images.</p>
                  </div>
                  <input
                    type="checkbox"
                    checked={allowFiles}
                    onChange={(e) => setAllowFiles(e.target.checked)}
                    className="w-4 h-4 accent-[#ededef]"
                  />
                </label>

                <div className={`space-y-2.5 ${allowFiles ? '' : 'opacity-40 pointer-events-none'}`}>
                  <div className="flex items-center justify-between gap-3 text-xs">
                    <label htmlFor="settings-file-mb" className="text-[#9a9aa4] font-medium">
                      Max file size limit (1–{MAX_FILE_MB} MB)
                    </label>
                    <div className="flex items-center gap-1.5">
                      <input
                        type="number"
                        min={MIN_FILE_MB}
                        max={MAX_FILE_MB}
                        value={maxFileMb}
                        onChange={(e) => {
                          const val = Number(e.target.value);
                          if (!Number.isNaN(val)) {
                            setMaxFileMb(Math.max(MIN_FILE_MB, Math.min(MAX_FILE_MB, Math.round(val))));
                          }
                        }}
                        aria-label="Max file size in MB"
                        className="w-16 h-7 px-2 rounded-md bg-[#0c0c0e] border border-[#26262e] text-right font-mono tabular-nums text-xs text-[#ededef] focus:border-[#6c6c76] focus:outline-none"
                      />
                      <span className="font-mono text-[#9a9aa4]">MB</span>
                    </div>
                  </div>
                  <input
                    id="settings-file-mb"
                    type="range"
                    min={MIN_FILE_MB}
                    max={MAX_FILE_MB}
                    step={1}
                    value={maxFileMb}
                    onChange={(e) => setMaxFileMb(Number(e.target.value))}
                    className="w-full accent-[#ededef]"
                  />
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    {[5, 10, 25, 50, 100].map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setMaxFileMb(preset)}
                        className={`h-6 px-2.5 rounded text-[11px] font-mono tabular-nums border transition-colors ${
                          maxFileMb === preset
                            ? 'bg-[#ededef] text-[#0c0c0e] border-[#ededef] font-semibold'
                            : 'bg-[#0c0c0e] text-[#9a9aa4] border-[#26262e] hover:border-[#40404c] hover:text-[#ededef]'
                        }`}
                      >
                        {preset} MB
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="pt-2 border-t border-[#1e1e24] space-y-3">
                <label className="flex items-center justify-between gap-4 cursor-pointer">
                  <div>
                    <p className="text-sm text-[#ededef]">Allow new join requests</p>
                    <p className="text-xs text-[#6c6c76]">Turn off to lock the group from new entrants.</p>
                  </div>
                  <input
                    type="checkbox"
                    checked={allowJoins}
                    onChange={(e) => setAllowJoins(e.target.checked)}
                    className="w-4 h-4 accent-[#ededef]"
                  />
                </label>

                <label className="flex items-center justify-between gap-4 cursor-pointer pt-2 border-t border-[#1a1a20]">
                  <div>
                    <p className="text-sm text-[#ededef]">Public group (no password required)</p>
                    <p className="text-xs text-[#6c6c76]">
                      {requireApproval
                        ? 'Anyone with the 10-digit ID can request to join using just a nickname and note. You still approve every request.'
                        : 'Anyone with the 10-digit ID can join instantly with just a nickname.'}
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={isPublic}
                    onChange={(e) => setIsPublic(e.target.checked)}
                    className="w-4 h-4 accent-[#ededef] shrink-0"
                  />
                </label>

                <div className="pt-2 border-t border-[#1a1a20] space-y-2">
                  <div className="flex items-center justify-between gap-4">
                    <div>
                      <div className="flex items-center gap-1.5">
                        <p className="text-sm text-[#ededef]">Approval system</p>
                        <button
                          type="button"
                          onClick={() => setApprovalInfoOpen((v) => !v)}
                          aria-expanded={approvalInfoOpen}
                          aria-label="What is the approval system?"
                          title="What is the approval system?"
                          className={`p-0.5 rounded-full transition-colors ${
                            approvalInfoOpen ? 'text-[#ededef]' : 'text-[#6c6c76] hover:text-[#ededef]'
                          }`}
                        >
                          <Info className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      </div>
                      <p className="text-xs text-[#6c6c76]">
                        {requireApproval
                          ? 'New members wait for admin approval before entering.'
                          : 'New members enter immediately without waiting for approval.'}
                      </p>
                    </div>
                    <input
                      type="checkbox"
                      aria-label="Enable approval system"
                      checked={requireApproval}
                      onChange={(e) => setRequireApproval(e.target.checked)}
                      className="w-4 h-4 accent-[#ededef] shrink-0"
                    />
                  </div>
                  {approvalInfoOpen && (
                    <p className="text-xs leading-relaxed text-[#9a9aa4] rounded-md border border-[#26262e] bg-[#0c0c0e] px-3 py-2">
                      <span className="text-[#ededef] font-medium">On:</span> every new entrant waits in the waiting room until an admin approves them.{' '}
                      <span className="text-[#ededef] font-medium">Off:</span> anyone who meets the access rule (password for private, or Group ID for public) enters the chat instantly.
                    </p>
                  )}
                </div>

                {isPublic && !keyExtractable && (
                  <div className="space-y-1.5 rounded-md border border-[#3a3326] bg-[#181510] p-3">
                    <label htmlFor="settings-unlock-pw" className="block text-xs text-[#d9c39b]">
                      Confirm current group password to enable secure key delivery for public applicants
                    </label>
                    <input
                      id="settings-unlock-pw"
                      type="password"
                      value={unlockPassword}
                      onChange={(e) => setUnlockPassword(e.target.value)}
                      placeholder="Current group password"
                      className="w-full h-9 px-3 rounded-md bg-[#0c0c0e] border border-[#3a3326] text-xs text-[#ededef] focus:border-[#d2943a] focus:outline-none"
                    />
                  </div>
                )}

                {!isPublic && settings.isPublic && (
                  <p className="text-xs text-[#9a9aa4]">
                    Switching to private requires applicants to enter the password. If this group was created as public, set a custom password under <span className="text-[#ededef]">Security</span>.
                  </p>
                )}
              </div>

              <div className="flex justify-end pt-2">
                <button
                  type="submit"
                  disabled={busy}
                  className="h-9 px-5 rounded-md bg-[#ededef] hover:bg-white disabled:opacity-50 text-[#0c0c0e] text-xs font-semibold transition-colors whitespace-nowrap"
                >
                  {busy ? 'Saving...' : 'Save settings'}
                </button>
              </div>
            </form>
          )}

          {tab === 'antiflood' && (
            <form onSubmit={handleSaveGeneral} className="space-y-5">
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-medium text-[#9a9aa4]">Slow mode cooldown</label>
                  <span className="text-xs font-mono tabular-nums text-[#ededef]">
                    {slowModeSeconds === 0 ? 'Off' : `${slowModeSeconds}s`}
                  </span>
                </div>
                <p className="text-xs text-[#6c6c76]">
                  Minimum wait between consecutive messages per member. Admins bypass slow mode.
                </p>
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {SLOW_MODE_OPTIONS.map((sec) => (
                    <button
                      key={sec}
                      type="button"
                      onClick={() => setSlowModeSeconds(sec)}
                      className={`h-8 px-3 rounded-md text-xs font-mono tabular-nums border transition-colors ${
                        slowModeSeconds === sec
                          ? 'bg-[#ededef] text-[#0c0c0e] border-[#ededef] font-semibold'
                          : 'bg-[#0c0c0e] text-[#9a9aa4] border-[#26262e] hover:border-[#40404c] hover:text-[#ededef]'
                      }`}
                    >
                      {sec === 0 ? 'Off' : `${sec}s`}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-2 pt-3 border-t border-[#1e1e24]">
                <div className="flex items-center justify-between text-xs">
                  <label htmlFor="settings-burst-limit" className="text-[#9a9aa4] font-medium">
                    Burst limit (messages per 10 seconds)
                  </label>
                  <span className="font-mono tabular-nums text-[#ededef]">{maxMsgsPerWindow} msgs</span>
                </div>
                <p className="text-xs text-[#6c6c76]">
                  If a member exceeds this limit repeatedly, they are automatically muted for 30 seconds.
                </p>
                <input
                  id="settings-burst-limit"
                  type="range"
                  min={MIN_MSGS_PER_WINDOW}
                  max={MAX_MSGS_PER_WINDOW}
                  step={1}
                  value={maxMsgsPerWindow}
                  onChange={(e) => setMaxMsgsPerWindow(Number(e.target.value))}
                  className="w-full accent-[#ededef]"
                />
                <div className="flex justify-between text-[11px] font-mono tabular-nums text-[#6c6c76]">
                  <span>{MIN_MSGS_PER_WINDOW} (strict)</span>
                  <span>10</span>
                  <span>{MAX_MSGS_PER_WINDOW} (relaxed)</span>
                </div>
              </div>

              <div className="flex justify-end pt-2">
                <button
                  type="submit"
                  disabled={busy}
                  className="h-9 px-5 rounded-md bg-[#ededef] hover:bg-white disabled:opacity-50 text-[#0c0c0e] text-xs font-semibold transition-colors whitespace-nowrap"
                >
                  {busy ? 'Saving...' : 'Save anti-flood rules'}
                </button>
              </div>
            </form>
          )}

          {tab === 'security' && (
            <div className="space-y-6">
              {/* Rotate password */}
              <form onSubmit={handleRotatePw} className="space-y-3.5">
                <div className="space-y-1">
                  <h3 className="text-sm font-medium text-[#ededef]">Change group password</h3>
                  <p className="text-xs text-[#6c6c76]">
                    Generates a new encryption key and salt. Existing members will be prompted to enter the new password.
                  </p>
                </div>

                <div className="relative">
                  <input
                    type={showPw ? 'text' : 'password'}
                    value={newPassword}
                    minLength={MIN_PASSWORD_LENGTH}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder={`New password (min ${MIN_PASSWORD_LENGTH} chars)`}
                    className="w-full h-10 px-3.5 pr-10 rounded-md bg-[#0c0c0e] border border-[#26262e] text-sm text-[#ededef] focus:border-[#6c6c76] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPw((v) => !v)}
                    aria-label={showPw ? 'Hide password' : 'Show password'}
                    className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 text-[#6c6c76] hover:text-[#ededef]"
                  >
                    {showPw ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                {newPassword && (
                  <p
                    className={`text-[11px] ${
                      pwStrength.level === 'strong'
                        ? 'text-[#3ea374]'
                        : pwStrength.level === 'medium'
                          ? 'text-[#d2943a]'
                          : 'text-[#d85c5c]'
                    }`}
                  >
                    {pwStrength.label}
                  </p>
                )}

                <input
                  type={showPw ? 'text' : 'password'}
                  value={confirmPassword}
                  minLength={MIN_PASSWORD_LENGTH}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Confirm new password"
                  className="w-full h-10 px-3.5 rounded-md bg-[#0c0c0e] border border-[#26262e] text-sm text-[#ededef] focus:border-[#6c6c76] focus:outline-none"
                />

                <label className="flex items-center gap-2 text-xs text-[#9a9aa4] cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={wipeOnRotate}
                    onChange={(e) => setWipeOnRotate(e.target.checked)}
                    className="w-3.5 h-3.5 accent-[#ededef]"
                  />
                  <span>Clear old messages when rotating key (recommended)</span>
                </label>

                <button
                  type="submit"
                  disabled={busy || !newPassword || !confirmPassword}
                  className="h-9 px-4 rounded-md bg-[#ededef] hover:bg-white disabled:opacity-40 text-[#0c0c0e] text-xs font-semibold transition-colors whitespace-nowrap"
                >
                  {busy ? 'Rotating key...' : 'Update password'}
                </button>
              </form>

              {/* Maintenance actions */}
              <div className="pt-4 border-t border-[#1e1e24] space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-4">
                  <div>
                    <p className="text-sm text-[#ededef]">Reset failed login lockouts</p>
                    <p className="text-xs text-[#6c6c76]">Unlock friends who hit 5 wrong password attempts.</p>
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleResetLock}
                    className="h-9 sm:h-8 px-3 self-start sm:self-auto inline-flex items-center gap-1.5 rounded-md border border-[#2a2a32] bg-[#17171b] hover:border-[#40404c] text-xs text-[#ededef] whitespace-nowrap shrink-0"
                  >
                    <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                    Reset
                  </button>
                </div>

                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-4 pt-2 border-t border-[#1a1a20]">
                  <div>
                    <p className="text-sm text-[#ededef]">Clear all messages &amp; files</p>
                    <p className="text-xs text-[#6c6c76]">Wipes chat history while keeping members inside.</p>
                  </div>
                  {!confirmClear ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setConfirmClear(true)}
                      className="h-8 px-3 rounded-md border border-[#d85c5c]/40 text-xs text-[#f0b4b4] hover:bg-[#d85c5c]/10 whitespace-nowrap shrink-0"
                    >
                      Clear chat
                    </button>
                  ) : (
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={handleClear}
                        className="h-8 px-3 rounded-md bg-[#d85c5c] hover:bg-[#e16b6b] text-xs text-white font-medium"
                      >
                        Confirm
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmClear(false)}
                        className="h-8 px-2.5 rounded-md bg-[#17171b] text-xs text-[#9a9aa4]"
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                </div>

                {isOwner && (
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-4 pt-3 border-t border-[#1a1a20]">
                    <div>
                      <p className="text-sm text-[#f0b4b4]">Delete group permanently</p>
                      <p className="text-xs text-[#6c6c76]">Removes the room, all members, messages, and files.</p>
                    </div>
                    {!confirmDestroy ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setConfirmDestroy(true)}
                        className="h-8 px-3 inline-flex items-center gap-1.5 rounded-md border border-[#d85c5c]/50 text-xs text-[#d85c5c] hover:bg-[#d85c5c]/10 whitespace-nowrap shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                        Delete
                      </button>
                    ) : (
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={handleDestroy}
                          className="h-8 px-3 rounded-md bg-[#d85c5c] hover:bg-[#e16b6b] text-xs text-white font-medium"
                        >
                          Delete now
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDestroy(false)}
                          className="h-8 px-2.5 rounded-md bg-[#17171b] text-xs text-[#9a9aa4]"
                        >
                          Cancel
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {!isOwner && (
                  <div className="flex items-center gap-2 pt-3 border-t border-[#1a1a20] text-xs text-[#6c6c76]">
                    <Lock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>Only the group founder can permanently delete this group.</span>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
