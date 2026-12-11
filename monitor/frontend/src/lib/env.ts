/**
 * Runtime configuration.
 *
 * Everything comes from build-time VITE_* variables. There are no hard-coded fallbacks and nothing is read
 * from localStorage. VITE_* values are bundled into the browser JavaScript, so only public values belong
 * here (API origin, Supabase project URL, Supabase publishable key). Never put a service-role key or any
 * other secret into a VITE_* variable.
 */

function clean(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function parseHttpUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : null;
  } catch {
    return null;
  }
}

function isLoopback(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}

const isProd = import.meta.env.PROD;
const problems: string[] = [];

// ---- API origin -------------------------------------------------------------------------------------
// Development: may be empty, requests then go through the Vite dev proxy (/api, /hub).
// Production: required, must be an absolute HTTPS origin.
let apiBaseUrl = clean(import.meta.env.VITE_API_BASE_URL).replace(/\/+$/, '');
if (apiBaseUrl) {
  const parsed = parseHttpUrl(apiBaseUrl);
  if (!parsed) {
    problems.push('VITE_API_BASE_URL 不是合法的 http(s) 地址');
    apiBaseUrl = '';
  } else if (isProd && parsed.protocol !== 'https:' && !isLoopback(parsed.hostname)) {
    problems.push('VITE_API_BASE_URL 在生产环境必须使用 HTTPS');
  }
} else if (isProd) {
  problems.push('缺少 VITE_API_BASE_URL（后端 API 地址）');
}

// ---- Supabase auth ----------------------------------------------------------------------------------
const supabaseUrl = clean(import.meta.env.VITE_SUPABASE_URL).replace(/\/+$/, '');
const supabaseKey =
  clean(import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY) || clean(import.meta.env.VITE_SUPABASE_ANON_KEY);

if (supabaseUrl && !parseHttpUrl(supabaseUrl)) {
  problems.push('VITE_SUPABASE_URL 不是合法的 http(s) 地址');
}
if (supabaseUrl && !supabaseKey) {
  problems.push('缺少 VITE_SUPABASE_PUBLISHABLE_KEY（已配置 VITE_SUPABASE_URL）');
}
if (!supabaseUrl && supabaseKey) {
  problems.push('缺少 VITE_SUPABASE_URL（已配置 VITE_SUPABASE_PUBLISHABLE_KEY）');
}
if (isProd && !supabaseUrl && !supabaseKey) {
  problems.push('缺少 VITE_SUPABASE_URL 与 VITE_SUPABASE_PUBLISHABLE_KEY（登录服务）');
}

const authConfigured = Boolean(supabaseUrl && supabaseKey && parseHttpUrl(supabaseUrl));

export const appEnv = Object.freeze({
  isProd,
  /** '' in development means "same origin through the Vite proxy". */
  apiBaseUrl,
  supabaseUrl,
  supabaseKey,
  /** false only in development without Supabase variables: the app runs read-only, sign-in is disabled. */
  authConfigured,
});

/** Human readable configuration problems. Non-empty means the app must not start (see main.tsx). */
export const envProblems: readonly string[] = Object.freeze(problems);
