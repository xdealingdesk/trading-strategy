import { commissionUsd, priceMoveToUsd, type ContractQuote } from '../../../lib/contract';
import type { OhlcBarDto } from '../../../types/quant';
import type { ReplaySide, ReplayTrade } from './replayEngine';

/**
 * Results of replay trades. USD figures go through lib/contract.ts only and use the CURRENT conversion rate of
 * the live market (the rate at the time of the historical bars is not known). null = cannot be estimated.
 */

export interface TradeResult {
  /** Signed price move in points (ticks), spread included, commission excluded. */
  points: number | null;
  /** Signed price move in USD at the current conversion rate. */
  grossUsd: number | null;
  /** Commission of the round trip (open + close); null = commission setting unknown. */
  commissionUsd: number | null;
  /** grossUsd - commission; when the commission is unknown this equals grossUsd (shown as "commission not included"). */
  netUsd: number | null;
}

export function signedMove(side: ReplaySide, entryPrice: number, exitPrice: number): number {
  return (exitPrice - entryPrice) * (side === 'LONG' ? 1 : -1);
}

export function tradeResult(
  side: ReplaySide,
  lots: number,
  entryPrice: number,
  exitPrice: number,
  tickSize: number,
  quote: ContractQuote | null,
  commissionPerSide: number | null,
): TradeResult {
  const move = signedMove(side, entryPrice, exitPrice);
  // Rounded to 1e-6 to drop float noise (0.1 + 0.2 style) before the points are formatted.
  const points = tickSize > 0 && Number.isFinite(move) ? Math.round((move / tickSize) * 1e6) / 1e6 : null;
  const grossUsd = priceMoveToUsd(quote, move, lots);
  const commission = commissionUsd(commissionPerSide, lots)?.roundTrip ?? null;
  const netUsd = grossUsd === null ? null : grossUsd - (commission ?? 0);
  return { points, grossUsd, commissionUsd: commission, netUsd };
}

export interface TradeRow {
  trade: ReplayTrade;
  result: TradeResult;
}

export interface SessionSummary {
  count: number;
  wins: number;
  winRatePct: number | null;
  /** Sum of points of all trades (spread included, commission excluded). */
  points: number | null;
  /** Sum of net USD; null when any trade cannot be converted. */
  netUsd: number | null;
  /** Wins are counted on net USD when every trade converts, otherwise on points. */
  winsByUsd: boolean;
}

export function summarizeTrades(rows: readonly TradeRow[]): SessionSummary {
  const count = rows.length;
  const winsByUsd = count > 0 && rows.every((r) => r.result.netUsd !== null);
  let points: number | null = 0;
  let netUsd = 0;
  let wins = 0;
  for (const { result } of rows) {
    points = points === null || result.points === null ? null : points + result.points;
    netUsd += result.netUsd ?? 0;
    const value = winsByUsd ? result.netUsd : result.points;
    if (value !== null && value > 0) wins += 1;
  }
  return {
    count,
    wins,
    winRatePct: count > 0 ? (wins * 100) / count : null,
    points: count > 0 ? points : null,
    netUsd: winsByUsd ? netUsd : null,
    winsByUsd,
  };
}

/** Average true range of the last `period` revealed bars, in points; null when there is not enough history. */
export function atrPoints(bars: readonly OhlcBarDto[], cursor: number, tickSize: number, period = 14): number | null {
  if (!(tickSize > 0) || cursor < period + 1 || cursor > bars.length) return null;
  let sum = 0;
  for (let i = cursor - period; i < cursor; i += 1) {
    const bar = bars[i];
    const prevClose = bars[i - 1].close;
    sum += Math.max(bar.high - bar.low, Math.abs(bar.high - prevClose), Math.abs(bar.low - prevClose));
  }
  const atr = sum / period / tickSize;
  return Number.isFinite(atr) && atr > 0 ? atr : null;
}

export type DistanceParse = { ok: true; points: number | null } | { ok: false; error: string };

/** Optional SL / TP distance in points: empty = not set; otherwise a positive whole number. Never defaulted. */
export function parseDistancePoints(input: string): DistanceParse {
  const text = input.trim();
  if (!text) return { ok: true, points: null };
  if (!/^\d+$/.test(text)) return { ok: false, error: '请输入正整数点数（留空 = 不设置）' };
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value <= 0) return { ok: false, error: '点数必须大于 0' };
  return { ok: true, points: value };
}
