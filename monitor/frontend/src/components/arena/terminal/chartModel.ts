/**
 * Data shaping for the terminal chart: bars the chart accepts, fill markers and position price lines.
 */
import type { SeriesMarker, Time, UTCTimestamp } from 'lightweight-charts';
import { COLOR_DOWN, COLOR_UP, fmtLots, pnlColor } from '../../../lib/format';
import { sideLabel } from '../../../lib/orderRules';
import type { PaperPositionDto, SmartMoneyAvatarMarkerDto } from '../../../types/arena';
import type { OhlcBarDto } from '../../../types/quant';
import { fillGroup, shortHandle, snapToBarTime, type FillGroup } from './terminalUtils';

const SELF_COLOR = '#54ADFF';
const CLOSE_COLOR = '#F2C366';

/** Bars the chart can draw: finite values, ascending time, one bar per time (the chart throws otherwise). */
export function cleanOhlc(bars: readonly OhlcBarDto[]): OhlcBarDto[] {
  const valid = bars.filter((b) => [b.time, b.open, b.high, b.low, b.close].every((v) => Number.isFinite(v)));
  valid.sort((a, b) => a.time - b.time);
  const out: OhlcBarDto[] = [];
  for (const bar of valid) {
    if (out.length > 0 && out[out.length - 1].time === bar.time) out[out.length - 1] = bar;
    else out.push(bar);
  }
  return out;
}

/** A trader fill attached to the bar that contains it. */
export interface PlacedFill {
  fill: SmartMoneyAvatarMarkerDto;
  barTime: number;
  group: FillGroup;
}

export function placeFills(fills: readonly SmartMoneyAvatarMarkerDto[], barTimes: readonly number[]): PlacedFill[] {
  const out: PlacedFill[] = [];
  for (const fill of fills) {
    const barTime = snapToBarTime(fill.timeUnix, barTimes);
    if (barTime !== null) out.push({ fill, barTime, group: fillGroup(fill) });
  }
  return out.sort((a, b) => a.fill.timeUnix - b.fill.timeUnix);
}

export function countFills(placed: readonly PlacedFill[]): Record<FillGroup, number> {
  const counts: Record<FillGroup, number> = { self: 0, strategy: 0, others: 0 };
  for (const p of placed) counts[p.group] += 1;
  return counts;
}

/** Chart marker of a fill: arrows for openings, a circle for closes, labelled with the trader's handle. */
export function fillMarker({ fill, barTime, group }: PlacedFill): SeriesMarker<Time> {
  const time = barTime as UTCTimestamp;
  const text = group === 'self' ? '我' : shortHandle(fill.handle);
  const side = (fill.side ?? '').toUpperCase();
  if (side === 'BUY') {
    return { id: fill.markerId, time, position: 'belowBar', shape: 'arrowUp', color: group === 'self' ? SELF_COLOR : COLOR_UP, text };
  }
  if (side === 'SELL') {
    return { id: fill.markerId, time, position: 'aboveBar', shape: 'arrowDown', color: group === 'self' ? SELF_COLOR : COLOR_DOWN, text };
  }
  const color = Number.isFinite(fill.pnlUsd) && fill.pnlUsd !== 0 ? pnlColor(fill.pnlUsd) : CLOSE_COLOR;
  return { id: fill.markerId, time, position: 'aboveBar', shape: 'circle', color, text };
}

export interface PriceLineSpec {
  price: number;
  color: string;
  title: string;
  dotted: boolean;
  width: 1 | 2;
}

/** Entry / stop-loss / take-profit lines of the viewer's open positions (0 = level not set). */
export function positionPriceLines(positions: readonly PaperPositionDto[]): PriceLineSpec[] {
  const lines: PriceLineSpec[] = [];
  for (const p of positions) {
    const isShort = p.side === 'SHORT';
    if (p.entryPrice > 0) {
      lines.push({
        price: p.entryPrice,
        color: isShort ? COLOR_DOWN : COLOR_UP,
        title: `${sideLabel(p.side)} ${fmtLots(p.lots)}手`,
        dotted: false,
        width: 2,
      });
    }
    if (p.stopLoss > 0) lines.push({ price: p.stopLoss, color: COLOR_DOWN, title: '止损', dotted: true, width: 1 });
    if (p.takeProfit > 0) lines.push({ price: p.takeProfit, color: COLOR_UP, title: '止盈', dotted: true, width: 1 });
  }
  return lines;
}
