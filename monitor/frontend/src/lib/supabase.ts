import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export const SUPABASE_PROJECT_REF = 'lpbkwfywwwyfbxinkuxd';
export const SUPABASE_PROJECT_URL =
  ((import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim()) ||
  `https://${SUPABASE_PROJECT_REF}.supabase.co`;

const LOCAL_KEY_STORAGE = 'tradingx_supabase_publishable_key_v1';

let cachedClient: SupabaseClient | null = null;
let cachedKey = '';

export function getConfiguredSupabasePublishableKey(): string {
  const fromEnv =
    ((import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined)?.trim()) ||
    ((import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim()) ||
    '';
  if (fromEnv) return fromEnv;

  try {
    return localStorage.getItem(LOCAL_KEY_STORAGE)?.trim() || '';
  } catch {
    return '';
  }
}

export function isPublishableKeyFromEnv(): boolean {
  return Boolean(
    ((import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined)?.trim()) ||
      ((import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim()),
  );
}

export function saveLocalSupabasePublishableKey(key: string): void {
  const clean = key.trim();
  if (!clean) {
    localStorage.removeItem(LOCAL_KEY_STORAGE);
  } else {
    localStorage.setItem(LOCAL_KEY_STORAGE, clean);
  }
  cachedClient = null;
  cachedKey = '';
}

export function getSupabaseClient(): SupabaseClient | null {
  const key = getConfiguredSupabasePublishableKey();
  if (!key) return null;

  if (cachedClient && cachedKey === key) {
    return cachedClient;
  }

  cachedKey = key;
  cachedClient = createClient(SUPABASE_PROJECT_URL, key, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    },
  });
  return cachedClient;
}
