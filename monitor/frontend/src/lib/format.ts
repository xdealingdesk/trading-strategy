const DASH = '—';

function finite(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function fmtUsd(value: number | null | undefined, signed = false): string {
  if (!finite(value)) return DASH;
  const abs = Math.abs(value);
  const formatted = abs.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  if (value < 0) return `-$${formatted}`;
  if (signed && value > 0) return `+$${formatted}`;
  return `$${formatted}`;
}

export function fmtCompactUsd(value: number | null | undefined): string {
  if (!finite(value)) return DASH;
  const sign = value < 0 ? '-' : '';
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) return `${sign}$${(abs / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `${sign}$${(abs / 1_000).toFixed(1)}K`;
  return `${sign}$${abs.toFixed(0)}`;
}

export function fmtPct(value: number | null | undefined, signed = true): string {
  if (!finite(value)) return DASH;
  const prefix = signed && value > 0 ? '+' : '';
  return `${prefix}${value.toFixed(2)}%`;
}

/** Plain number with thousands separators. */
export function fmtNum(value: number | null | undefined, fractionDigits = 0): string {
  if (!finite(value)) return DASH;
  return value.toLocaleString('en-US', {
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  });
}

/**
 * Price with the instrument's own number of digits (CfdMarketTickerDto.digits). When the digits are not
 * known (a symbol that is not an arena market) the precision is derived from the magnitude of the price.
 * 0 / non-finite prices mean "not set" and render as a dash.
 */
export function fmtPrice(price: number | null | undefined, digits?: number | null): string {
  if (!finite(price) || price === 0) return DASH;
  if (typeof digits === 'number' && Number.isInteger(digits) && digits >= 0 && digits <= 8) {
    return price.toFixed(digits);
  }
  const abs = Math.abs(price);
  if (abs >= 1000) return price.toFixed(2);
  if (abs >= 10) return price.toFixed(3);
  return price.toFixed(5);
}

/** Lots without trailing float noise: 0.30000000000000004 -> "0.3", 1 -> "1". */
export function fmtLots(lots: number | null | undefined): string {
  if (!finite(lots)) return DASH;
  return String(Number(lots.toFixed(4)));
}

/** Price distance expressed in points (1 point = one tick). */
export function fmtPoints(points: number | null | undefined): string {
  if (!finite(points)) return DASH;
  return `${points.toFixed(points >= 100 || Number.isInteger(points) ? 0 : 1)} 点`;
}

export function fmtUtcTimestamp(unixSeconds: number): string {
  if (!finite(unixSeconds) || unixSeconds <= 0) return DASH;
  const d = new Date(unixSeconds * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

export function fmtHoldDuration(minutes: number): string {
  if (!finite(minutes) || minutes < 0) return DASH;
  if (minutes < 60) return `${Math.round(minutes)}m`;
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  if (h < 24) return `${h}h ${m}m`;
  const d = Math.floor(h / 24);
  return `${d}d ${h % 24}h`;
}

/** "3 秒前" style age of a unix timestamp (seconds). */
export function fmtAgo(unixSeconds: number, nowMs: number = Date.now()): string {
  if (!finite(unixSeconds) || unixSeconds <= 0) return DASH;
  const sec = Math.max(0, Math.floor(nowMs / 1000 - unixSeconds));
  if (sec < 60) return `${sec} 秒前`;
  if (sec < 3600) return `${Math.floor(sec / 60)} 分钟前`;
  if (sec < 86_400) return `${Math.floor(sec / 3600)} 小时前`;
  return `${Math.floor(sec / 86_400)} 天前`;
}

/** Quote age: "0.4 秒" / "12 秒" / "3 分钟". */
export function fmtAgeMs(ms: number | null | undefined): string {
  if (!finite(ms) || ms < 0) return DASH;
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)} 秒`;
  if (ms < 60_000) return `${Math.round(ms / 1000)} 秒`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)} 分钟`;
  return `${Math.round(ms / 3_600_000)} 小时`;
}

export const COLOR_UP = '#86D99F';
export const COLOR_DOWN = '#F26682';
export const COLOR_NEUTRAL = '#C4CCCC';

/**
 * Text colour class of a signed value: gain green, loss red, zero / unknown neutral.
 * Use it for every PnL, return and change figure so that a negative value is never rendered green.
 */
export function pnlClass(value: number | null | undefined): string {
  if (!finite(value) || value === 0) return 'text-[#C4CCCC]';
  return value > 0 ? 'text-[#86D99F]' : 'text-[#F26682]';
}

export function pnlColor(value: number | null | undefined): string {
  if (!finite(value) || value === 0) return COLOR_NEUTRAL;
  return value > 0 ? COLOR_UP : COLOR_DOWN;
}

/** Escapes text for HTML contexts (ECharts HTML tooltips, anything assembled as markup). */
export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
