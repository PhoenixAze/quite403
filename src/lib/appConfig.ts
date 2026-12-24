import type { ServerConfig } from '../types';
import { normalizeServerUrl } from './validation';

/**
 * Resolves the single built-in backend configuration from Vite env vars
 * (.env -> VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY), so users only need
 * the 10-digit group ID and password.
 */
export function resolveAppServerConfig(): { config: ServerConfig | null; error?: string } {
  const envUrl = String(import.meta.env.VITE_SUPABASE_URL ?? '').trim();
  const envAnonKey = String(import.meta.env.VITE_SUPABASE_ANON_KEY ?? '').trim();

  if (envUrl && envAnonKey) {
    const norm = normalizeServerUrl(envUrl);
    if (!norm.valid) {
      return { config: null, error: 'The configured Supabase URL is invalid.' };
    }
    return {
      config: {
        mode: 'supabase',
        url: norm.url,
        anonKey: envAnonKey,
      },
    };
  }

  const isTauri =
    typeof window !== 'undefined' &&
    (window.location.protocol === 'tauri:' ||
      window.location.hostname === 'tauri.localhost' ||
      window.location.hostname.endsWith('.tauri.localhost'));

  // Web preview fallback when .env is not configured yet (never used inside desktop/mobile apps)
  if (
    typeof window !== 'undefined' &&
    !isTauri &&
    (window.location.protocol === 'http:' || window.location.protocol === 'https:')
  ) {
    return {
      config: {
        mode: 'relay',
        url: window.location.origin,
      },
    };
  }

  return {
    config: null,
    error:
      'Supabase connection is not configured. Add VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY to your .env file and rebuild the app.',
  };
}
