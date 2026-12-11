import { LineStyle, type CreatePriceLineOptions, type SeriesMarker, type Time, type UTCTimestamp } from 'lightweight-charts';
import { COLOR_DOWN, COLOR_UP, fmtLots, fmtUsd, pnlColor } from '../../lib/format';
import { sideLabel } from '../../lib/orderRules';
import type { MqTradeRoundTripDto, OhlcBarDto, OpenPositionDto } from '../../types/quant';
import { dealReasonLabel, isLongSide } from './monitorFormat';
import type { TradeSegment } from './tradeSegmentsPrimitive';

// Pure helpers of KlineTradeReplayChart: bar hygiene, time snapping and the overlay specs.

export const FOCUS_COLOR = '#F2C366';
export const POSITION_COLOR = '#54ADFF';

/** Valid, ascending, de-duplicated bars: lightweight-charts throws on unsorted or duplicate times. */
export function sanitizeBars(raw: OhlcBarDto[] | undefined): OhlcBarDto[] {
  if (!raw || raw.length === 0) return [];
  const valid = raw
    .filter((b) => b.time > 0 && [b.time, b.open, b.high, b.low, b.close].every(Number.isFinite))
    .sort((a, b) => a.time - b.time);
  const out: OhlcBarDto[] = [];
  for (const b of valid) {
    if (out.length > 0 && out[out.length - 1].time === b.time) out[out.length - 1] = b;
    else out.push(b);
  }
  return out;
}

/** Time of the loaded bar that contains `t` (unix seconds), or null when `t` lies outside the loaded bars. */
export function barTimeOf(t: number, times: readonly number[], step: number): UTCTimestamp | null {
  const n = times.length;
  if (n === 0 || !Number.isFinite(t) || t < times[0] || t >= times[n - 1] + step) return null;
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (times[mid] <= t) lo = mid;
    else hi = mid - 1;
  }
  return times[lo] as UTCTimestamp;
}

/** Visible window around a trade, or null when the trade is not inside the loaded bars. */
export function focusWindow(trade: MqTradeRoundTripDto, times: readonly number[], step: number) {
  const n = times.length;
  if (n < 2) return null;
  const first = times[0];
  const last = times[n - 1];
  if (trade.exitTimeUnix < first || trade.entryTimeUnix >= last + step) return null;
  const entry = barTimeOf(Math.max(trade.entryTimeUnix, first), times, step) ?? first;
  const exit = barTimeOf(Math.min(trade.exitTimeUnix, last), times, step) ?? last;
  const pad = Math.max(step * 20, Math.round((exit - entry) * 0.6));
  const from = Math.max(first, entry - pad);
  const to = Math.min(last, exit + pad);
  return to > from ? { from: from as UTCTimestamp, to: to as UTCTimestamp } : null;
}

/** Entry / exit markers and entry -> exit lines of closed trades, plus markers of open positions. */
export function buildTradeOverlays(
  trades: readonly MqTradeRoundTripDto[],
  positions: readonly OpenPositionDto[],
  barTimes: readonly number[],
  step: number,
  focusedPositionId: number | null,
): { markers: SeriesMarker<Time>[]; segments: TradeSegment[] } {
  const markers: SeriesMarker<Time>[] = [];
  const segments: TradeSegment[] = [];
  for (const t of trades) {
    const long = isLongSide(t.side);
    const focused = t.positionId === focusedPositionId;
    const entryT = barTimeOf(t.entryTimeUnix, barTimes, step);
    const exitT = barTimeOf(t.exitTimeUnix, barTimes, step);
    if (entryT !== null) {
      markers.push({
        time: entryT,
        position: long ? 'belowBar' : 'aboveBar',
        color: focused ? FOCUS_COLOR : long ? COLOR_UP : COLOR_DOWN,
        shape: long ? 'arrowUp' : 'arrowDown',
        size: focused ? 2 : 1,
        text: `${long ? '多' : '空'} ${fmtLots(t.lots)}`,
      });
    }
    if (exitT !== null) {
      markers.push({
        time: exitT,
        position: long ? 'aboveBar' : 'belowBar',
        color: focused ? FOCUS_COLOR : pnlColor(t.netProfit),
        shape: 'circle',
        size: focused ? 2 : 1,
        text: `${fmtUsd(t.netProfit, true)} ${dealReasonLabel(t.exitReason)}`,
      });
    }
    if (entryT !== null && exitT !== null && exitT > entryT) {
      segments.push({
        fromTime: entryT,
        fromPrice: t.entryPrice,
        toTime: exitT,
        toPrice: t.exitPrice,
        color: focused
          ? FOCUS_COLOR
          : t.netProfit > 0
            ? 'rgba(134, 217, 159, 0.75)'
            : t.netProfit < 0
              ? 'rgba(242, 102, 130, 0.75)'
              : 'rgba(196, 204, 204, 0.6)',
        width: focused ? 2.5 : 1.2,
        dashed: !focused,
      });
    }
  }
  for (const p of positions) {
    const openT = barTimeOf(p.openTimeUnix, barTimes, step);
    if (openT === null) continue;
    const long = isLongSide(p.side);
    markers.push({
      time: openT,
      position: long ? 'belowBar' : 'aboveBar',
      color: POSITION_COLOR,
      shape: long ? 'arrowUp' : 'arrowDown',
      size: 2,
      text: `持仓 ${long ? '多' : '空'} ${fmtLots(p.lots)}`,
    });
  }
  // The markers plugin expects ascending times.
  markers.sort((a, b) => Number(a.time) - Number(b.time));
  return { markers, segments };
}

/** Horizontal price lines: the focused trade's entry / exit, otherwise entry / SL / TP of open positions. */
export function buildPriceLevels(
  positions: readonly OpenPositionDto[],
  focusedTrade: MqTradeRoundTripDto | null,
): CreatePriceLineOptions[] {
  if (focusedTrade) {
    return [
      {
        price: focusedTrade.entryPrice,
        color: POSITION_COLOR,
        lineWidth: 2,
        lineStyle: LineStyle.Solid,
        title: `开仓 #${focusedTrade.positionId}`,
      },
      {
        price: focusedTrade.exitPrice,
        color: pnlColor(focusedTrade.netProfit),
        lineWidth: 2,
        lineStyle: LineStyle.Solid,
        title: `平仓 ${fmtUsd(focusedTrade.netProfit, true)}`,
      },
    ];
  }
  const levels: CreatePriceLineOptions[] = [];
  for (const p of positions) {
    levels.push({
      price: p.priceOpen,
      color: POSITION_COLOR,
      lineWidth: 2,
      lineStyle: LineStyle.Dashed,
      title: `${sideLabel(isLongSide(p.side) ? 'LONG' : 'SHORT')} ${fmtLots(p.lots)} (${fmtUsd(p.floatingProfit, true)})`,
    });
    if (p.stopLoss > 0) levels.push({ price: p.stopLoss, color: COLOR_DOWN, lineWidth: 1, lineStyle: LineStyle.Dotted, title: '止损' });
    if (p.takeProfit > 0) levels.push({ price: p.takeProfit, color: COLOR_UP, lineWidth: 1, lineStyle: LineStyle.Dotted, title: '止盈' });
  }
  return levels;
}
