import { appEnv } from './env';

export type ApiErrorKind = 'network' | 'timeout' | 'http' | 'parse';

/** Error of every API call. `message` is safe to show to the user (server `{ error }` text when present). */
export class ApiError extends Error {
  readonly status: number;
  readonly kind: ApiErrorKind;

  constructor(message: string, status: number, kind: ApiErrorKind) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.kind = kind;
  }

  get isUnauthorized(): boolean {
    return this.status === 401;
  }

  get isForbidden(): boolean {
    return this.status === 403;
  }

  get isNotFound(): boolean {
    return this.status === 404;
  }
}

/** Text for the user from any thrown value. */
export function errorMessage(err: unknown, fallback = '请求失败，请稍后重试'): string {
  if (err instanceof ApiError) return err.message || fallback;
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

// ---- access token -----------------------------------------------------------------------------------
// The token is deliberately NOT part of any react-query key or React state that views depend on:
// it rotates about once an hour and must never invalidate caches or restart connections.

type TokenProvider = () => string | null | Promise<string | null>;

let tokenProvider: TokenProvider = () => null;

/** Registered once by the auth layer. */
export function setAccessTokenProvider(provider: TokenProvider): void {
  tokenProvider = provider;
}

/** Current access token (refreshed by the auth layer when it is about to expire), or null when signed out. */
export async function getAccessToken(): Promise<string | null> {
  try {
    return (await tokenProvider()) || null;
  } catch {
    return null;
  }
}

export function apiUrl(path: string): string {
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  return `${appEnv.apiBaseUrl}${cleanPath}`;
}

const DEFAULT_TIMEOUT_MS = 20_000;

function defaultMessageForStatus(status: number): string {
  switch (status) {
    case 400:
      return '请求被拒绝，请检查输入';
    case 401:
      return '登录已失效，请重新登录';
    case 403:
      return '没有权限执行该操作';
    case 404:
      return '接口不存在或功能未开放';
    case 409:
      return '状态已变化，请刷新后重试';
    case 429:
      return '操作过于频繁，请稍后再试';
    default:
      return status >= 500 ? `服务暂时不可用 (HTTP ${status})` : `请求失败 (HTTP ${status})`;
  }
}

async function readErrorMessage(res: Response): Promise<string> {
  const fallback = defaultMessageForStatus(res.status);
  let text = '';
  try {
    text = await res.text();
  } catch {
    return fallback;
  }
  if (!text) return fallback;
  try {
    const parsed = JSON.parse(text) as { error?: unknown; message?: unknown; title?: unknown };
    const candidate = [parsed.error, parsed.message, parsed.title].find(
      (v): v is string => typeof v === 'string' && v.trim().length > 0,
    );
    if (candidate) return candidate.trim().slice(0, 400);
  } catch {
    // Not JSON (for example an HTML error page of a proxy): never show raw markup to the user.
  }
  return fallback;
}

export interface RequestOptions extends Omit<RequestInit, 'body'> {
  /** Serialised as JSON. */
  json?: unknown;
  timeoutMs?: number;
}

/** JSON request with bearer token, timeout and uniform errors. Resolves `undefined` for empty bodies. */
export async function requestJson<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { json, timeoutMs = DEFAULT_TIMEOUT_MS, signal: callerSignal, headers: callerHeaders, ...rest } = options;

  const headers = new Headers(callerHeaders);
  headers.set('Accept', 'application/json');
  if (json !== undefined) headers.set('Content-Type', 'application/json');
  const token = await getAccessToken();
  if (token) headers.set('Authorization', `Bearer ${token}`);

  const controller = new AbortController();
  let timedOut = false;
  const timer = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onCallerAbort = () => controller.abort();
  if (callerSignal) {
    if (callerSignal.aborted) controller.abort();
    else callerSignal.addEventListener('abort', onCallerAbort, { once: true });
  }

  let res: Response;
  try {
    res = await fetch(apiUrl(path), {
      ...rest,
      headers,
      body: json !== undefined ? JSON.stringify(json) : undefined,
      signal: controller.signal,
    });
  } catch (err) {
    if (timedOut) throw new ApiError('请求超时，请检查网络后重试', 0, 'timeout');
    if (callerSignal?.aborted) throw err;
    throw new ApiError('无法连接服务器，请检查网络后重试', 0, 'network');
  } finally {
    window.clearTimeout(timer);
    callerSignal?.removeEventListener('abort', onCallerAbort);
  }

  if (!res.ok) {
    if (res.status === 401) {
      // Localised and specific: a visitor who never signed in must not be told that a session "expired".
      throw new ApiError(token ? '登录已失效，请重新登录' : '请先登录后再使用该功能', 401, 'http');
    }
    throw new ApiError(await readErrorMessage(res), res.status, 'http');
  }

  if (res.status === 204) return undefined as T;
  const text = await res.text();
  if (!text) return undefined as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    // Typically an HTML page served by a misconfigured proxy / SPA fallback instead of the API.
    throw new ApiError('服务返回了无法解析的响应，请检查 API 地址配置', res.status, 'parse');
  }
}
