import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const AUTH_URL =
  ((import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim()) ||
  'https://lpbkwfywwwyfbxinkuxd.supabase.co';

const AUTH_KEY =
  ((import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined)?.trim()) ||
  ((import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim()) ||
  '';

let cachedClient: SupabaseClient | null = null;

export function getAuthClient(): SupabaseClient | null {
  if (!AUTH_URL || !AUTH_KEY) return null;
  if (!cachedClient) {
    cachedClient = createClient(AUTH_URL, AUTH_KEY, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    });
  }
  return cachedClient;
}
