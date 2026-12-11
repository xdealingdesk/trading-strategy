/**
 * Pure helpers of the trading terminal (no React). Kept separate so the view files stay small and the
 * rules (snapping, labels, focus ranges) are written once.
 */
import type { SmartMoneyAvatarMarkerDto } from '../../../types/arena';

/** Timeframes offered by the terminal; the server normalises them. */
export const TIMEFRAMES = ['M1', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1'] as const;
export const DEFAULT_TIMEFRAME = 'M15';

export function sameSymbol(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  return a.toUpperCase() === b.toUpperCase();
}

/**
 * Time of the bar that contains `unix` (largest bar time <= unix). Fills after the last bar belong to the
 * forming bar; fills before the first loaded bar are outside the chart (null).
 * `barTimes` must be ascending.
 */
export function snapToBarTime(unix: number, barTimes: readonly number[]): number | null {
  const n = barTimes.length;
  if (n === 0 || !Number.isFinite(unix) || unix < barTimes[0]) return null;
  if (unix >= barTimes[n - 1]) return barTimes[n - 1];
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (barTimes[mid] <= unix) lo = mid;
    else hi = mid - 1;
  }
  return barTimes[lo];
}

export interface ChartFocus {
  from: number;
  to: number;
  /** Changes on every request so that focusing the same trade twice still moves the chart. */
  seq: number;
}

/** Visible range around a closed trade, or null when the trade lies outside the loaded bars. */
export function tradeFocusRange(
  trade: { entryTimeUnix: number; exitTimeUnix: number },
  barTimes: readonly number[],
): { from: number; to: number } | null {
  const n = barTimes.length;
  if (n < 2) return null;
  const exit = snapToBarTime(trade.exitTimeUnix, barTimes);
  if (exit === null) return null;
  const entry = snapToBarTime(trade.entryTimeUnix, barTimes) ?? barTimes[0];
  const step = Math.max(1, barTimes[1] - barTimes[0]);
  const pad = Math.max(step * 15, (exit - entry) * 0.8);
  const from = Math.max(barTimes[0], entry - pad);
  const to = Math.min(barTimes[n - 1], exit + pad);
  return to > from ? { from, to } : null;
}

/** Who made a fill: the viewer, a published strategy account, or another (public) user. */
export type FillGroup = 'self' | 'strategy' | 'others';

export function fillGroup(fill: Pick<SmartMoneyAvatarMarkerDto, 'badge'>): FillGroup {
  const badge = (fill.badge ?? '').toUpperCase();
  if (badge === 'SELF') return 'self';
  if (badge === 'EA') return 'strategy';
  return 'others';
}

export const FILL_GROUP_LABELS: Record<FillGroup, string> = {
  self: '我的成交',
  strategy: '策略成交',
  others: '用户成交',
};

const BADGE_LABELS: Record<string, string> = {
  EA: '策略',
  TOP1: '排行第一',
  PAPER: '模拟盘',
  SELF: '我',
};

/** Trader badge of markers / activity / callouts; unknown server values are shown verbatim. */
export function traderBadgeLabel(badge: string | null | undefined): string {
  const raw = (badge ?? '').trim();
  return BADGE_LABELS[raw.toUpperCase()] ?? raw;
}

/** SmartMoneyAvatarMarkerDto.side: BUY = opened long, SELL = opened short, CLOSE = closed a position. */
export function fillSideMeta(side: string | null | undefined): { label: string; className: string } {
  switch ((side ?? '').toUpperCase()) {
    case 'BUY':
      return { label: '开多', className: 'text-[#86D99F]' };
    case 'SELL':
      return { label: '开空', className: 'text-[#F26682]' };
    case 'CLOSE':
      return { label: '平仓', className: 'text-[#F2C366]' };
    default:
      return { label: side || '—', className: 'text-[#C4CCCC]' };
  }
}

const ACTIVITY_ACTIONS: Record<string, { label: string; className: string }> = {
  LONG: { label: '开多', className: 'text-[#86D99F]' },
  SHORT: { label: '开空', className: 'text-[#F26682]' },
  CLOSE_LONG: { label: '平多', className: 'text-[#F2C366]' },
  CLOSE_SHORT: { label: '平空', className: 'text-[#F2C366]' },
  TP: { label: '止盈平仓', className: 'text-[#F2C366]' },
  SL: { label: '止损平仓', className: 'text-[#F2C366]' },
};

/** ArenaActivityItemDto.action; unknown server values are shown verbatim. */
export function activityActionMeta(action: string | null | undefined): { label: string; className: string } {
  const key = (action ?? '').toUpperCase();
  return ACTIVITY_ACTIONS[key] ?? { label: action || '—', className: 'text-[#C4CCCC]' };
}

/** Handle shortened for chart labels. */
export function shortHandle(handle: string | null | undefined, max = 14): string {
  const text = (handle ?? '').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Text of a price input with the instrument's digits. */
export function priceInputText(value: number, digits: number | null | undefined): string {
  if (!Number.isFinite(value)) return '';
  return typeof digits === 'number' && Number.isInteger(digits) && digits >= 0 && digits <= 8
    ? value.toFixed(digits)
    : String(value);
}

/** "+1.2 手" / "-0.5 手" / "0 手" for net lot figures. */
export function fmtSignedLots(lots: number | null | undefined): string {
  if (typeof lots !== 'number' || !Number.isFinite(lots)) return '—';
  const text = String(Number(lots.toFixed(2)));
  return `${lots > 0 ? '+' : ''}${text} 手`;
}
