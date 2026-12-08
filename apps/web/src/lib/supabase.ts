import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export interface SupabaseConfig { url: string | undefined; anonKey: string | undefined }

/**
 * Where the backend lives. A container image is built once and deployed to several environments
 * (staging, PR previews), so `/config.js` can set `window.__APP_CONFIG__` at run time (written by the
 * nginx entrypoint, see deploy/web). Empty or missing values fall back to the build-time Vite env,
 * which is how local dev and static hosting (Cloudflare Pages) configure it.
 */
export function resolveSupabaseConfig(
  runtime: { supabaseUrl?: string; supabaseAnonKey?: string } | undefined,
  env: { VITE_SUPABASE_URL?: string; VITE_SUPABASE_ANON_KEY?: string },
): SupabaseConfig {
  const pick = (a?: string, b?: string) => (a?.trim() || b?.trim() || undefined);
  return {
    url: pick(runtime?.supabaseUrl, env.VITE_SUPABASE_URL)?.replace(/\/+$/, ''),
    anonKey: pick(runtime?.supabaseAnonKey, env.VITE_SUPABASE_ANON_KEY),
  };
}

const { url, anonKey } = resolveSupabaseConfig(
  (globalThis as { __APP_CONFIG__?: { supabaseUrl?: string; supabaseAnonKey?: string } }).__APP_CONFIG__,
  import.meta.env as { VITE_SUPABASE_URL?: string; VITE_SUPABASE_ANON_KEY?: string },
);

/** Demo mode: no Supabase configured → the app runs on built-in sample data. */
export const isDemo = !url || !anonKey;

export const supabase: SupabaseClient | null = isDemo
  ? null
  : createClient(url!, anonKey!, {
      auth: { flowType: 'pkce', persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    });

export const functionsUrl = url ? `${url}/functions/v1` : '';
