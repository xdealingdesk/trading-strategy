export interface ConnectionConfig {
  apiBaseUrl: string;
  apiKey: string;
}

const STORAGE_KEY = 'quant_monitor_connection_v1';

export function loadConnectionConfig(): ConnectionConfig {
  const envDefault = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.trim() ?? '';
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<ConnectionConfig>;
      return {
        apiBaseUrl: typeof parsed.apiBaseUrl === 'string' ? parsed.apiBaseUrl.trim() : envDefault,
        apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey.trim() : '',
      };
    }
  } catch {
    // Fallback to env default
  }
  return { apiBaseUrl: envDefault, apiKey: '' };
}

export function saveConnectionConfig(cfg: ConnectionConfig): void {
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({
      apiBaseUrl: cfg.apiBaseUrl.trim().replace(/\/+$/, ''),
      apiKey: cfg.apiKey.trim(),
    }),
  );
}

export function buildApiUrl(path: string, baseUrl: string): string {
  const cleanBase = baseUrl.trim().replace(/\/+$/, '');
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  return cleanBase ? `${cleanBase}${cleanPath}` : cleanPath;
}
