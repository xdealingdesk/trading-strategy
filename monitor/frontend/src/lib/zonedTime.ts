/**
 * Wall-clock maths in an IANA time zone (DST aware) for the zero-overnight cutoff and the swap rollover.
 * The cutoff comes from /api/arena/config (zeroOvernightCutoff: { timeZone, localTime }).
 */

/** Swap rollover in the cutoff's time zone (New York 17:00). Positions not flagged zero-overnight pay swap then. */
export const ROLLOVER_LOCAL_TIME = '17:00';

interface WallClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat | null {
  const cached = formatters.get(timeZone);
  if (cached) return cached;
  try {
    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(timeZone, fmt);
    return fmt;
  } catch {
    return null; // unknown time zone id
  }
}

function wallClockAt(utcMs: number, timeZone: string): WallClock | null {
  const fmt = formatterFor(timeZone);
  if (!fmt) return null;
  const out: Record<string, number> = {};
  for (const part of fmt.formatToParts(new Date(utcMs))) {
    if (part.type !== 'literal') out[part.type] = Number(part.value);
  }
  const { year, month, day, hour, minute, second } = out;
  if ([year, month, day, hour, minute, second].some((n) => !Number.isFinite(n))) return null;
  return { year, month, day, hour: hour % 24, minute, second };
}

/** UTC instant of a wall-clock time in `timeZone`. */
function zonedToUtcMs(wc: WallClock, timeZone: string): number | null {
  const asUtc = Date.UTC(wc.year, wc.month - 1, wc.day, wc.hour, wc.minute, wc.second);
  let guess = asUtc;
  // Two passes settle the offset across a DST boundary.
  for (let i = 0; i < 2; i += 1) {
    const seen = wallClockAt(guess, timeZone);
    if (!seen) return null;
    const seenAsUtc = Date.UTC(seen.year, seen.month - 1, seen.day, seen.hour, seen.minute, seen.second);
    guess -= seenAsUtc - asUtc;
  }
  return guess;
}

export function parseLocalTime(localTime: string): { hour: number; minute: number } | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(localTime.trim());
  if (!m) return null;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  if (hour > 23 || minute > 59) return null;
  return { hour, minute };
}

/** UTC ms of the next occurrence of `localTime` (HH:mm) in `timeZone` strictly after `nowMs`, or null.
 * When `skipWeekends` is true (LIVE market calendar), skips Saturday and Sunday trading closures. */
export function nextOccurrenceUtcMs(
  timeZone: string,
  localTime: string,
  nowMs: number = Date.now(),
  skipWeekends = false,
): number | null {
  const target = parseLocalTime(localTime);
  const now = wallClockAt(nowMs, timeZone);
  if (!target || !now) return null;
  for (let addDays = 0; addDays <= 5; addDays += 1) {
    // Date.UTC normalises day overflow (e.g. the 32nd), which gives the right calendar date.
    const date = new Date(Date.UTC(now.year, now.month - 1, now.day + addDays));
    if (skipWeekends) {
      const dow = date.getUTCDay(); // 0 = Sun, 6 = Sat
      if (dow === 0 || dow === 6) continue;
    }
    const candidate = zonedToUtcMs(
      {
        year: date.getUTCFullYear(),
        month: date.getUTCMonth() + 1,
        day: date.getUTCDate(),
        hour: target.hour,
        minute: target.minute,
        second: 0,
      },
      timeZone,
    );
    if (candidate !== null && candidate > nowMs) return candidate;
  }
  return null;
}

export function timeZoneLabel(timeZone: string): string {
  if (timeZone === 'America/New_York') return '纽约时间';
  if (timeZone === 'Europe/London') return '伦敦时间';
  if (timeZone === 'UTC' || timeZone === 'Etc/UTC') return 'UTC';
  return timeZone;
}

/** "HH:MM:SS" countdown. */
export function fmtCountdown(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}

/** The same instant in the viewer's own time zone, "MM-DD HH:mm". */
export function fmtLocalInstant(utcMs: number): string {
  const d = new Date(utcMs);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
