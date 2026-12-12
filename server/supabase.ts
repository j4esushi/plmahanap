import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { getEnv } from './env.ts';

let cachedAdminClient: SupabaseClient | null = null;
let cachedAdminKeyFingerprint: string | null = null;

export function getSupabaseAdmin(): SupabaseClient | null {
  const env = getEnv();
  if (!env.supabase) return null;

  const fingerprint = `${env.supabase.url}:${env.supabase.serviceRoleKey.slice(0, 12)}`;
  if (!cachedAdminClient || cachedAdminKeyFingerprint !== fingerprint) {
    cachedAdminClient = createClient(env.supabase.url, env.supabase.serviceRoleKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    });
    cachedAdminKeyFingerprint = fingerprint;
  }
  return cachedAdminClient;
}

export function resetSupabaseAdminCache(): void {
  cachedAdminClient = null;
  cachedAdminKeyFingerprint = null;
}

export const SUPABASE_BUCKETS = {
  previews: 'item-previews',
  originals: 'item-originals',
} as const;
