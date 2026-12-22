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
      return { config: null, error: 'Tətbiqdəki Supabase URL düzgün deyil.' };
    }
    return {
      config: {
        mode: 'supabase',
        url: norm.url,
        anonKey: envAnonKey,
      },
    };
  }

  // Web preview fallback when .env is not configured yet (never used inside quite:// desktop app)
  if (
    typeof window !== 'undefined' &&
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
      'Supabase bağlantısı qurulmayıb. layihə qovluğunda .env faylına VITE_SUPABASE_URL və VITE_SUPABASE_ANON_KEY yazıb "bash install.sh" yenidən icra edin.',
  };
}
