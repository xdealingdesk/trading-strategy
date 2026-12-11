/** Date-time text for the paper-account tables, exports and the result card. */

const DASH = '—';
const pad = (n: number): string => String(n).padStart(2, '0');

function valid(date: Date | null | undefined): date is Date {
  return date instanceof Date && Number.isFinite(date.getTime());
}

/** Date of a unix timestamp in seconds; null for unset (0) or invalid values. */
export function dateFromUnix(unixSeconds: number | null | undefined): Date | null {
  if (typeof unixSeconds !== 'number' || !Number.isFinite(unixSeconds) || unixSeconds <= 0) return null;
  return new Date(unixSeconds * 1000);
}

/** "2026-12-12 14:03:05" in the browser's time zone. */
export function fmtLocalDateTime(date: Date | null | undefined, withSeconds = true): string {
  if (!valid(date)) return DASH;
  const base = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(
    date.getMinutes(),
  )}`;
  return withSeconds ? `${base}:${pad(date.getSeconds())}` : base;
}

/** "2026-12-12 06:03:05" in UTC. */
export function fmtUtcDateTime(date: Date | null | undefined, withSeconds = true): string {
  if (!valid(date)) return DASH;
  const base = `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(
    date.getUTCHours(),
  )}:${pad(date.getUTCMinutes())}`;
  return withSeconds ? `${base}:${pad(date.getUTCSeconds())}` : base;
}

/** Compact local "12-12 14:03" for dense table cells. */
export function fmtLocalShort(date: Date | null | undefined): string {
  if (!valid(date)) return DASH;
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Offset of the browser's time zone at `date`: "UTC+8", "UTC-4", "UTC+5:30". */
export function utcOffsetLabel(date: Date): string {
  if (!valid(date)) return 'UTC';
  const east = -date.getTimezoneOffset();
  const abs = Math.abs(east);
  const minutes = abs % 60;
  return `UTC${east >= 0 ? '+' : '-'}${Math.floor(abs / 60)}${minutes ? `:${pad(minutes)}` : ''}`;
}

/** "20261212-140305" (local time) for file names. */
export function fileStamp(date: Date): string {
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(
    date.getMinutes(),
  )}${pad(date.getSeconds())}`;
}

/** File-name safe stem: letters of any script, digits, "_" and "-". */
export function safeFileStem(text: string, fallback: string): string {
  const stem = text.replace(/[^\p{L}\p{N}_-]+/gu, '_').replace(/^_+|_+$/g, '');
  return stem.slice(0, 60) || fallback;
}
