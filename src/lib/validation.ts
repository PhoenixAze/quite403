export const ROOM_ID_REGEX = /^\d{10}$/;
export const MAX_MESSAGE_LENGTH = 4000;
export const MAX_RELAY_FILE_BYTES = 100 * 1024 * 1024; // 100 MB
export const MAX_SUPABASE_FILE_BYTES = 100 * 1024 * 1024; // 100 MB
export const MIN_FILE_MB = 1;
export const MAX_FILE_MB = 100;
export const MAX_SLOW_MODE_SECONDS = 60;
export const MIN_MSGS_PER_WINDOW = 2;
export const MAX_MSGS_PER_WINDOW = 20;
export const MAX_JOIN_NOTE_LENGTH = 280;

export function sanitizeJoinNote(raw: string): string {
  return raw
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim()
    .slice(0, MAX_JOIN_NOTE_LENGTH);
}

export function validateRoomId(raw: string): { valid: boolean; cleaned: string; error?: string } {
  const cleaned = raw.replace(/\s+/g, '');
  if (!cleaned) {
    return { valid: false, cleaned, error: 'Please enter a 10-digit group ID.' };
  }
  if (!/^\d+$/.test(cleaned)) {
    return { valid: false, cleaned, error: 'Group ID must contain only digits.' };
  }
  if (cleaned.length !== 10) {
    return { valid: false, cleaned, error: 'Group ID must be exactly 10 digits.' };
  }
  return { valid: true, cleaned };
}

export function formatRoomId(id: string): string {
  const digits = id.replace(/\D/g, '').slice(0, 10);
  if (digits.length <= 3) return digits;
  if (digits.length <= 6) return `${digits.slice(0, 3)} ${digits.slice(3)}`;
  return `${digits.slice(0, 3)} ${digits.slice(3, 6)} ${digits.slice(6)}`;
}

export function generateRoomId(cryptoObj: Crypto = globalThis.crypto): string {
  const bytes = new Uint8Array(10);
  cryptoObj.getRandomValues(bytes);
  // First digit 1-9 so it is always visually clean 10 digits without leading zero ambiguity
  let out = String((bytes[0] % 9) + 1);
  for (let i = 1; i < 10; i++) {
    out += String(bytes[i] % 10);
  }
  return out;
}

export function normalizeNickKey(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function validateNick(raw: string): { valid: boolean; cleaned: string; error?: string } {
  const cleaned = raw.trim().replace(/\s+/g, ' ');
  if (cleaned.length < 2) {
    return { valid: false, cleaned, error: 'Nickname must be at least 2 characters.' };
  }
  if (cleaned.length > 24) {
    return { valid: false, cleaned, error: 'Nickname can be at most 24 characters.' };
  }
  return { valid: true, cleaned };
}

export const MIN_PASSWORD_LENGTH = 10;

export function validatePassword(raw: string): { valid: boolean; error?: string } {
  if (raw.length < MIN_PASSWORD_LENGTH) {
    return { valid: false, error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters.` };
  }
  if (raw.length > 128) {
    return { valid: false, error: 'Password can be at most 128 characters.' };
  }
  return { valid: true };
}

export function getPasswordStrength(raw: string): {
  level: 'weak' | 'medium' | 'strong';
  label: string;
} {
  if (!raw) return { level: 'weak', label: '' };
  let score = 0;
  if (raw.length >= 10) score += 1;
  if (raw.length >= 14) score += 1;
  if (/[a-z]/.test(raw) && /[A-Z]/.test(raw)) score += 1;
  if (/\d/.test(raw)) score += 1;
  if (/[^a-zA-Z0-9]/.test(raw)) score += 1;

  if (score >= 4 && raw.length >= 12) {
    return { level: 'strong', label: 'Strong password' };
  }
  if (score >= 2 && raw.length >= 10) {
    return { level: 'medium', label: 'Medium password' };
  }
  return { level: 'weak', label: 'Weak password — choose something longer and more complex' };
}

export function isSupabaseUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.hostname.endsWith('.supabase.co') || parsed.hostname.endsWith('.supabase.in');
  } catch {
    return false;
  }
}

export function normalizeServerUrl(
  raw: string,
  currentOrigin?: string
): { valid: boolean; url: string; mode: 'supabase' | 'relay'; error?: string } {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) {
    return { valid: false, url: '', mode: 'supabase', error: 'Server / Supabase URL is required.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, url: '', mode: 'supabase', error: 'Enter a valid URL (e.g., https://project.supabase.co).' };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { valid: false, url: '', mode: 'supabase', error: 'Only https:// and http:// URLs are allowed.' };
  }

  const normalized = `${parsed.protocol}//${parsed.host}${parsed.pathname === '/' ? '' : parsed.pathname}`.replace(/\/+$/, '');
  const isLocalOrigin =
    (currentOrigin && normalized === currentOrigin.replace(/\/+$/, '')) ||
    parsed.hostname === 'localhost' ||
    parsed.hostname === '127.0.0.1';

  if (isSupabaseUrl(normalized)) {
    return { valid: true, url: normalized, mode: 'supabase' };
  }
  if (isLocalOrigin) {
    return { valid: true, url: normalized, mode: 'relay' };
  }
  // Any non-local HTTPS URL with anon key is treated as a self-hosted Supabase server
  return { valid: true, url: normalized, mode: 'supabase' };
}

export function sanitizeFileName(name: string): string {
  const base = name.split(/[/\\]/).pop() ?? 'file';
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return cleaned.slice(0, 120) || 'file';
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function getNickInitials(nick: string): string {
  const clean = nick.trim();
  if (!clean) return '?';
  const parts = clean.split(/[\s_-]+/).filter(Boolean);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase();
}
