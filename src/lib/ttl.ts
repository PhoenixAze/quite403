export const TTL_HOURS = 24;
export const TTL_MS = TTL_HOURS * 60 * 60 * 1000;

export function isExpired(expiresAt: string, nowMs: number = Date.now()): boolean {
  const exp = Date.parse(expiresAt);
  if (Number.isNaN(exp)) return true;
  return exp <= nowMs;
}

export function getRemainingMs(expiresAt: string, nowMs: number = Date.now()): number {
  const exp = Date.parse(expiresAt);
  if (Number.isNaN(exp)) return 0;
  return Math.max(0, exp - nowMs);
}

export function formatRemainingTtl(expiresAt: string, nowMs: number = Date.now()): string {
  const ms = getRemainingMs(expiresAt, nowMs);
  if (ms <= 0) return 'silindi';
  const totalSeconds = Math.ceil(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (hours > 0) {
    return `${hours}s ${String(minutes).padStart(2, '0')}d`;
  }
  if (minutes > 0) {
    return `${minutes}d ${String(seconds).padStart(2, '0')}sn`;
  }
  return `${seconds}sn`;
}

export function isExpiringSoon(expiresAt: string, nowMs: number = Date.now()): boolean {
  const ms = getRemainingMs(expiresAt, nowMs);
  return ms > 0 && ms <= 60 * 60 * 1000; // <= 1 hour remaining
}

export function formatClockTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '--:--';
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}
