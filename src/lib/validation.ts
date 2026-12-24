export const ROOM_ID_REGEX = /^\d{10}$/;
export const MAX_MESSAGE_LENGTH = 4000;
export const MAX_RELAY_FILE_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_SUPABASE_FILE_BYTES = 10 * 1024 * 1024; // 10 MB

export function validateRoomId(raw: string): { valid: boolean; cleaned: string; error?: string } {
  const cleaned = raw.replace(/\s+/g, '');
  if (!cleaned) {
    return { valid: false, cleaned, error: '10 rəqəmli qrup ID daxil edilməlidir.' };
  }
  if (!/^\d+$/.test(cleaned)) {
    return { valid: false, cleaned, error: 'Qrup ID yalnız rəqəmlərdən ibarət olmalıdır.' };
  }
  if (cleaned.length !== 10) {
    return { valid: false, cleaned, error: 'Qrup ID dəqiq 10 rəqəm olmalıdır.' };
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

export function validateNick(raw: string): { valid: boolean; cleaned: string; error?: string } {
  const cleaned = raw.trim().replace(/\s+/g, ' ');
  if (cleaned.length < 2) {
    return { valid: false, cleaned, error: 'Nick ən azı 2 simvol olmalıdır.' };
  }
  if (cleaned.length > 24) {
    return { valid: false, cleaned, error: 'Nick ən çox 24 simvol ola bilər.' };
  }
  return { valid: true, cleaned };
}

export const MIN_PASSWORD_LENGTH = 10;

export function validatePassword(raw: string): { valid: boolean; error?: string } {
  if (raw.length < MIN_PASSWORD_LENGTH) {
    return { valid: false, error: `Şifrə ən azı ${MIN_PASSWORD_LENGTH} simvol olmalıdır.` };
  }
  if (raw.length > 128) {
    return { valid: false, error: 'Şifrə ən çox 128 simvol ola bilər.' };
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
    return { level: 'strong', label: 'Güclü şifrə' };
  }
  if (score >= 2 && raw.length >= 10) {
    return { level: 'medium', label: 'Orta şifrə' };
  }
  return { level: 'weak', label: 'Zəif şifrə — daha uzun və qarışıq seçin' };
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
    return { valid: false, url: '', mode: 'supabase', error: 'Server / Supabase URL daxil edilməlidir.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, url: '', mode: 'supabase', error: 'Düzgün URL daxil edin (məs: https://layihe.supabase.co).' };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { valid: false, url: '', mode: 'supabase', error: 'Yalnız https:// və ya http:// ünvanları qəbul olunur.' };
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
  const base = name.split(/[/\\]/).pop() ?? 'fayl';
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return cleaned.slice(0, 120) || 'fayl';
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
