import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { appEnv } from './env';

let cachedClient: SupabaseClient | null = null;

/**
 * Supabase auth client, configured from environment variables only (see env.ts).
 * Returns null when auth is not configured (development without Supabase variables).
 */
export function getAuthClient(): SupabaseClient | null {
  if (!appEnv.authConfigured) return null;
  if (!cachedClient) {
    cachedClient = createClient(appEnv.supabaseUrl, appEnv.supabaseKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        // Picks up the tokens of e-mail links (sign-up confirmation, password recovery).
        detectSessionInUrl: true,
      },
    });
  }
  return cachedClient;
}
