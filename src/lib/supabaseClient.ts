import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export interface SupabaseEnvStatus {
  configured: boolean;
  missing: string[];
  url: string;
  anonKey: string;
}

export function getSupabaseEnvStatus(): SupabaseEnvStatus {
  const url = (import.meta.env.VITE_SUPABASE_URL ?? '').trim();
  const anonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY ?? '').trim();
  const missing: string[] = [];

  if (!url) missing.push('VITE_SUPABASE_URL');
  if (!anonKey) missing.push('VITE_SUPABASE_ANON_KEY');

  return {
    configured: missing.length === 0,
    missing,
    url,
    anonKey,
  };
}

export function createSignallingClient(): SupabaseClient {
  const status = getSupabaseEnvStatus();
  if (!status.configured) {
    throw new Error(`Missing environment variables: ${status.missing.join(', ')}`);
  }

  return createClient(status.url, status.anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}
