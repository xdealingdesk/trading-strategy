import type { OhlcBarDto } from '../../../types/quant';

/**
 * State machine of the bar-replay practice session. Pure: no React, no USD maths (see replayStats.ts).
 *
 * Fill model (shown to the user in one line): the bars are treated as MID prices.
 *   buy  (open long / close short) fills at mid + spread / 2
 *   sell (open short / close long) fills at mid - spread / 2
 * so a round trip crosses the spread twice (half on entry, half on exit). Commission is charged per side
 * by the caller. Nothing here touches the paper account.
 */

export type ReplaySide = 'LONG' | 'SHORT';
export type ReplayExitReason = 'SL' | 'TP' | 'MANUAL';

export interface FillModel {
  /** Half of the spread in price units (0 when the spread is unknown). */
  halfSpread: number;
}

export interface ReplayPosition {
  side: ReplaySide;
  lots: number;
  /** Fill price, half spread included. */
  entryPrice: number;
  /** Time (unix seconds) of the bar whose close opened the position. */
  entryTime: number;
  /** null = not set. */
  stopLoss: number | null;
  takeProfit: number | null;
}

export interface ReplayTrade {
  id: number;
  side: ReplaySide;
  lots: number;
  entryPrice: number;
  exitPrice: number;
  entryTime: number;
  exitTime: number;
  reason: ReplayExitReason;
  /** The bar opened beyond the level, so the exit filled at the bar's opening price instead of the level. */
  gap: boolean;
}

export interface ReplayState {
  /** Number of revealed bars; the current bar is bars[cursor - 1]. */
  cursor: number;
  position: ReplayPosition | null;
  /** Newest first. */
  trades: ReplayTrade[];
  nextTradeId: number;
  /** Incremented on every restart so the chart reloads its data instead of appending one bar. */
  epoch: number;
}

export type ReplayAction =
  | { type: 'restart'; cursor: number }
  | { type: 'step'; bars: readonly OhlcBarDto[]; model: FillModel }
  | {
      type: 'open';
      side: ReplaySide;
      lots: number;
      /** Distances in price units from the entry fill; null = no level. */
      stopDistance: number | null;
      takeDistance: number | null;
      bars: readonly OhlcBarDto[];
      model: FillModel;
    }
  | { type: 'close'; bars: readonly OhlcBarDto[]; model: FillModel };

/** History shown before the first step, and the least number of bars left to replay. */
export const MIN_VISIBLE_BARS = 20;
/** Smaller datasets are not offered for replay. */
export const MIN_REPLAY_BARS = MIN_VISIBLE_BARS * 2;
const MAX_INITIAL_VISIBLE = 120;

/**
 * Bars the session can use: finite OHLC, ascending, one bar per time. The chart library rejects unordered or
 * duplicate times (and `update()` throws on an older time), so bad server data must not reach it.
 */
export function cleanBars(bars: readonly OhlcBarDto[]): OhlcBarDto[] {
  const sorted = bars
    .filter((b) => [b.time, b.open, b.high, b.low, b.close].every(Number.isFinite))
    .sort((a, b) => a.time - b.time);
  return sorted.filter((b, i) => i === 0 || b.time > sorted[i - 1].time);
}

export function initialCursor(barCount: number): number {
  return Math.min(barCount, MAX_INITIAL_VISIBLE, Math.max(MIN_VISIBLE_BARS, Math.floor(barCount * 0.35)));
}

/** Random start that keeps MIN_VISIBLE_BARS of history and at least as many bars to replay. */
export function randomCursor(barCount: number, random: () => number = Math.random): number {
  const lo = Math.min(MIN_VISIBLE_BARS, barCount);
  const hi = Math.max(lo, barCount - MIN_VISIBLE_BARS);
  return lo + Math.floor(random() * (hi - lo + 1));
}

export function createReplayState(barCount: number): ReplayState {
  return { cursor: initialCursor(barCount), position: null, trades: [], nextTradeId: 1, epoch: 0 };
}

/** Price a new position of `side` gets at bar price `price`. */
export function entryPriceAt(side: ReplaySide, price: number, model: FillModel): number {
  return side === 'LONG' ? price + model.halfSpread : price - model.halfSpread;
}

/** Price a position of `side` is closed at, at bar price `price` (longs sell, shorts buy). */
export function exitPriceAt(side: ReplaySide, price: number, model: FillModel): number {
  return side === 'LONG' ? price - model.halfSpread : price + model.halfSpread;
}

interface StopHit {
  price: number;
  reason: 'SL' | 'TP';
  gap: boolean;
}

/**
 * SL / TP check of one newly revealed bar, on the exit side of the position.
 * A level the bar OPENED beyond fills at the opening price (gap, first in time). Otherwise, when both levels
 * lie inside the bar's range, the bar does not tell which came first: the stop is assumed (conservative).
 */
export function checkStops(position: ReplayPosition, bar: OhlcBarDto, model: FillModel): StopHit | null {
  const isLong = position.side === 'LONG';
  const { stopLoss, takeProfit } = position;
  const open = exitPriceAt(position.side, bar.open, model);
  const adverse = exitPriceAt(position.side, isLong ? bar.low : bar.high, model);
  const favourable = exitPriceAt(position.side, isLong ? bar.high : bar.low, model);
  const stopHitAt = (p: number) => stopLoss !== null && (isLong ? p <= stopLoss : p >= stopLoss);
  const targetHitAt = (p: number) => takeProfit !== null && (isLong ? p >= takeProfit : p <= takeProfit);

  if (stopHitAt(open)) return { price: open, reason: 'SL', gap: true };
  if (targetHitAt(open)) return { price: open, reason: 'TP', gap: true };
  if (stopLoss !== null && stopHitAt(adverse)) return { price: stopLoss, reason: 'SL', gap: false };
  if (takeProfit !== null && targetHitAt(favourable)) return { price: takeProfit, reason: 'TP', gap: false };
  return null;
}

function closeAt(state: ReplayState, price: number, time: number, reason: ReplayExitReason, gap: boolean): ReplayState {
  const p = state.position;
  if (!p) return state;
  const trade: ReplayTrade = {
    id: state.nextTradeId,
    side: p.side,
    lots: p.lots,
    entryPrice: p.entryPrice,
    exitPrice: price,
    entryTime: p.entryTime,
    exitTime: time,
    reason,
    gap,
  };
  return { ...state, position: null, trades: [trade, ...state.trades], nextTradeId: state.nextTradeId + 1 };
}

export function replayReducer(state: ReplayState, action: ReplayAction): ReplayState {
  switch (action.type) {
    case 'restart':
      return { cursor: action.cursor, position: null, trades: [], nextTradeId: 1, epoch: state.epoch + 1 };

    case 'step': {
      const bar = action.bars[state.cursor];
      if (!bar) return state;
      const next: ReplayState = { ...state, cursor: state.cursor + 1 };
      if (!state.position) return next;
      const hit = checkStops(state.position, bar, action.model);
      return hit ? closeAt(next, hit.price, bar.time, hit.reason, hit.gap) : next;
    }

    case 'open': {
      const bar = action.bars[state.cursor - 1];
      if (state.position || !bar || !(action.lots > 0)) return state;
      const entry = entryPriceAt(action.side, bar.close, action.model);
      const dir = action.side === 'LONG' ? 1 : -1;
      const stopLoss = action.stopDistance === null ? null : entry - dir * action.stopDistance;
      const takeProfit = action.takeDistance === null ? null : entry + dir * action.takeDistance;
      // The ticket validates distances; a non-positive level is refused here as a last guard, never dropped.
      if ((stopLoss !== null && !(stopLoss > 0)) || (takeProfit !== null && !(takeProfit > 0))) return state;
      return {
        ...state,
        position: { side: action.side, lots: action.lots, entryPrice: entry, entryTime: bar.time, stopLoss, takeProfit },
      };
    }

    case 'close': {
      const bar = action.bars[state.cursor - 1];
      if (!state.position || !bar) return state;
      return closeAt(state, exitPriceAt(state.position.side, bar.close, action.model), bar.time, 'MANUAL', false);
    }

    default:
      return state;
  }
}
