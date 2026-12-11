/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Absolute origin of the backend API. Empty in development = Vite dev proxy. */
  readonly VITE_API_BASE_URL?: string;
  readonly VITE_SUPABASE_URL?: string;
  /** Supabase publishable (public) key. Never a service-role key. */
  readonly VITE_SUPABASE_PUBLISHABLE_KEY?: string;
  /** Legacy name of the publishable key, still accepted. */
  readonly VITE_SUPABASE_ANON_KEY?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
