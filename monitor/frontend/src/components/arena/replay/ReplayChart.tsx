import React, { useEffect, useRef } from 'react';
import {
  CandlestickSeries,
  ColorType,
  createChart,
  createSeriesMarkers,
  CrosshairMode,
  HistogramSeries,
  LineStyle,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type SeriesMarker,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts';
import { COLOR_DOWN, COLOR_UP, fmtLots, fmtPoints, pnlColor } from '../../../lib/format';
import { exitReasonLabel, sideLabel } from '../../../lib/orderRules';
import type { OhlcBarDto } from '../../../types/quant';
import { signedMove } from './replayStats';
import type { ReplayPosition, ReplayTrade } from './replayEngine';

interface ReplayChartProps {
  /** The whole (static) dataset; only the first `cursor` bars are shown. */
  bars: readonly OhlcBarDto[];
  cursor: number;
  /** Changes on every restart: the series are reloaded instead of extended by one bar. */
  epoch: number;
  digits: number;
  tickSize: number;
  position: ReplayPosition | null;
  trades: readonly ReplayTrade[];
}

const POSITION_COLOR = '#54ADFF';
const VISIBLE_AFTER_RELOAD = 120;

const toCandle = (b: OhlcBarDto) => ({
  time: b.time as UTCTimestamp,
  open: b.open,
  high: b.high,
  low: b.low,
  close: b.close,
});

const toVolume = (b: OhlcBarDto) => ({
  time: b.time as UTCTimestamp,
  value: Number.isFinite(b.volume) ? b.volume : 0,
  color: b.close >= b.open ? 'rgba(134, 217, 159, 0.22)' : 'rgba(242, 102, 130, 0.22)',
});

/**
 * Candles of the replay. The chart is created once per mount; a step appends one bar with `update()`, a restart
 * reloads with `setData()`. Markers and price lines are updated in place.
 */
export const ReplayChart: React.FC<ReplayChartProps> = ({ bars, cursor, epoch, digits, tickSize, position, trades }) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candlesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const volumeRef = useRef<ISeriesApi<'Histogram'> | null>(null);
  const markersRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const priceLinesRef = useRef<IPriceLine[]>([]);
  /** What the series hold right now, so that one step appends one bar instead of reloading everything. */
  const loadedRef = useRef<{ epoch: number; count: number } | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return undefined;
    const chart = createChart(container, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: '#0C0C0F' },
        textColor: '#757E80',
        fontFamily: "'JetBrains Mono Variable', 'JetBrains Mono', monospace",
        fontSize: 11,
      },
      grid: { vertLines: { color: '#16181E' }, horzLines: { color: '#16181E' } },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: '#86D99F', width: 1, style: LineStyle.Dashed },
        horzLine: { color: '#86D99F', width: 1, style: LineStyle.Dashed },
      },
      rightPriceScale: { borderColor: '#22242A' },
      timeScale: { borderColor: '#22242A', timeVisible: true, secondsVisible: false },
    });
    const candles = chart.addSeries(CandlestickSeries, {
      upColor: COLOR_UP,
      downColor: COLOR_DOWN,
      borderUpColor: COLOR_UP,
      borderDownColor: COLOR_DOWN,
      wickUpColor: COLOR_UP,
      wickDownColor: COLOR_DOWN,
    });
    const volume = chart.addSeries(HistogramSeries, { priceFormat: { type: 'volume' }, priceScaleId: '' });
    volume.priceScale().applyOptions({ scaleMargins: { top: 0.85, bottom: 0 } });

    chartRef.current = chart;
    candlesRef.current = candles;
    volumeRef.current = volume;
    markersRef.current = createSeriesMarkers(candles, []);
    return () => {
      chart.remove();
      chartRef.current = null;
      candlesRef.current = null;
      volumeRef.current = null;
      markersRef.current = null;
      priceLinesRef.current = [];
      loadedRef.current = null;
    };
  }, []);

  useEffect(() => {
    const precision = Number.isInteger(digits) && digits >= 0 && digits <= 8 ? digits : 2;
    const minMove = tickSize > 0 ? tickSize : 10 ** -precision;
    candlesRef.current?.applyOptions({ priceFormat: { type: 'price', precision, minMove } });
  }, [digits, tickSize]);

  useEffect(() => {
    const chart = chartRef.current;
    const candles = candlesRef.current;
    const volume = volumeRef.current;
    if (!chart || !candles || !volume) return;
    const count = Math.max(0, Math.min(cursor, bars.length));
    const loaded = loadedRef.current;
    if (loaded && loaded.epoch === epoch && loaded.count === count) return;

    if (loaded && loaded.epoch === epoch && count === loaded.count + 1) {
      const bar = bars[count - 1];
      candles.update(toCandle(bar));
      volume.update(toVolume(bar));
    } else {
      const visible = bars.slice(0, count);
      candles.setData(visible.map(toCandle));
      volume.setData(visible.map(toVolume));
      chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, count - VISIBLE_AFTER_RELOAD), to: count + 3 });
    }
    loadedRef.current = { epoch, count };
  }, [bars, cursor, epoch]);

  useEffect(() => {
    const markers = markersRef.current;
    if (!markers) return;
    const list: SeriesMarker<Time>[] = [];
    for (const t of trades) {
      const long = t.side === 'LONG';
      list.push({
        time: t.entryTime as UTCTimestamp,
        position: long ? 'belowBar' : 'aboveBar',
        color: long ? COLOR_UP : COLOR_DOWN,
        shape: long ? 'arrowUp' : 'arrowDown',
        text: `#${t.id} ${sideLabel(t.side)}`,
      });
      // Points of the price move (spread included); the trade log shows the net USD result.
      const points = tickSize > 0 ? signedMove(t.side, t.entryPrice, t.exitPrice) / tickSize : null;
      list.push({
        time: t.exitTime as UTCTimestamp,
        position: long ? 'aboveBar' : 'belowBar',
        color: pnlColor(points),
        shape: 'circle',
        text: `#${t.id} ${exitReasonLabel(t.reason)} ${points !== null && points > 0 ? '+' : ''}${fmtPoints(points)}`,
      });
    }
    if (position) {
      list.push({
        time: position.entryTime as UTCTimestamp,
        position: position.side === 'LONG' ? 'belowBar' : 'aboveBar',
        color: POSITION_COLOR,
        shape: position.side === 'LONG' ? 'arrowUp' : 'arrowDown',
        text: `持仓 ${sideLabel(position.side)}`,
      });
    }
    list.sort((a, b) => Number(a.time) - Number(b.time));
    markers.setMarkers(list);
  }, [trades, position, tickSize]);

  useEffect(() => {
    const candles = candlesRef.current;
    if (!candles) return;
    for (const line of priceLinesRef.current) candles.removePriceLine(line);
    priceLinesRef.current = [];
    if (!position) return;
    const lines = [
      candles.createPriceLine({
        price: position.entryPrice,
        color: POSITION_COLOR,
        lineWidth: 1,
        lineStyle: LineStyle.Solid,
        axisLabelVisible: true,
        title: `${sideLabel(position.side)} ${fmtLots(position.lots)} 手`,
      }),
    ];
    if (position.stopLoss !== null) {
      lines.push(
        candles.createPriceLine({
          price: position.stopLoss,
          color: COLOR_DOWN,
          lineWidth: 1,
          lineStyle: LineStyle.Dotted,
          axisLabelVisible: true,
          title: '止损',
        }),
      );
    }
    if (position.takeProfit !== null) {
      lines.push(
        candles.createPriceLine({
          price: position.takeProfit,
          color: COLOR_UP,
          lineWidth: 1,
          lineStyle: LineStyle.Dotted,
          axisLabelVisible: true,
          title: '止盈',
        }),
      );
    }
    priceLinesRef.current = lines;
  }, [position]);

  return <div ref={containerRef} className="h-[420px] w-full" aria-label="历史 K 线回放图表" role="img" />;
};
