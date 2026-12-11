import React, { useEffect, useLayoutEffect, useRef } from 'react';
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
  type MouseEventParams,
  type SeriesMarker,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts';
import type { OhlcBarDto } from '../../../types/quant';
import type { PriceLineSpec } from './chartModel';
import type { ChartFocus } from './terminalUtils';

interface TerminalChartProps {
  /** Identity of the data set (symbol|timeframe). The view is fitted to the data only when it changes. */
  dataKey: string;
  /** Clean bars (chartModel.cleanOhlc). An empty list clears the chart. */
  bars: readonly OhlcBarDto[];
  digits: number | undefined;
  tickSize: number | undefined;
  markers: SeriesMarker<Time>[];
  priceLines: PriceLineSpec[];
  focus: ChartFocus | null;
  /** Bar time (unix seconds) of a click on the chart, or null for a click outside the bars. */
  onBarClick?: (time: number | null) => void;
}

const UP_VOLUME = 'rgba(134, 217, 159, 0.22)';
const DOWN_VOLUME = 'rgba(242, 102, 130, 0.22)';

/**
 * Candlestick + volume chart. The chart is created ONCE per mount; refreshes only push data with setData,
 * so the user's zoom and scroll survive the 4-second polling. fitContent runs only for a new symbol or
 * timeframe (dataKey).
 */
export const TerminalChart: React.FC<TerminalChartProps> = ({
  dataKey,
  bars,
  digits,
  tickSize,
  markers,
  priceLines,
  focus,
  onBarClick,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candlesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const volumeRef = useRef<ISeriesApi<'Histogram'> | null>(null);
  const markersRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const linesRef = useRef<IPriceLine[]>([]);
  const linesKeyRef = useRef('');
  const fittedKeyRef = useRef<string | null>(null);
  const clickRef = useRef(onBarClick);

  useLayoutEffect(() => {
    clickRef.current = onBarClick;
  }, [onBarClick]);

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
        vertLine: { color: '#86D99F', width: 1, style: LineStyle.Dashed, labelBackgroundColor: '#1E2429' },
        horzLine: { color: '#86D99F', width: 1, style: LineStyle.Dashed, labelBackgroundColor: '#1E2429' },
      },
      rightPriceScale: { borderColor: '#22242A' },
      timeScale: { borderColor: '#22242A', timeVisible: true, secondsVisible: false },
    });
    const candles = chart.addSeries(CandlestickSeries, {
      upColor: '#86D99F',
      downColor: '#F26682',
      borderUpColor: '#86D99F',
      borderDownColor: '#F26682',
      wickUpColor: '#86D99F',
      wickDownColor: '#F26682',
    });
    const volume = chart.addSeries(HistogramSeries, {
      priceFormat: { type: 'volume' },
      priceScaleId: '',
      lastValueVisible: false,
      priceLineVisible: false,
    });
    volume.priceScale().applyOptions({ scaleMargins: { top: 0.84, bottom: 0 } });
    const markerApi = createSeriesMarkers(candles, []);

    const handleClick = (param: MouseEventParams<Time>) => {
      clickRef.current?.(typeof param.time === 'number' ? param.time : null);
    };
    chart.subscribeClick(handleClick);

    chartRef.current = chart;
    candlesRef.current = candles;
    volumeRef.current = volume;
    markersRef.current = markerApi;

    return () => {
      chart.unsubscribeClick(handleClick);
      markerApi.detach();
      chart.remove();
      chartRef.current = null;
      candlesRef.current = null;
      volumeRef.current = null;
      markersRef.current = null;
      linesRef.current = [];
      linesKeyRef.current = '';
      fittedKeyRef.current = null;
    };
  }, []);

  useEffect(() => {
    const candles = candlesRef.current;
    if (!candles) return;
    const precision = typeof digits === 'number' && Number.isInteger(digits) && digits >= 0 && digits <= 8 ? digits : 2;
    const minMove = typeof tickSize === 'number' && Number.isFinite(tickSize) && tickSize > 0 ? tickSize : 10 ** -precision;
    candles.applyOptions({ priceFormat: { type: 'price', precision, minMove } });
  }, [digits, tickSize]);

  useEffect(() => {
    const chart = chartRef.current;
    const candles = candlesRef.current;
    const volume = volumeRef.current;
    if (!chart || !candles || !volume) return;
    candles.setData(
      bars.map((b) => ({ time: b.time as UTCTimestamp, open: b.open, high: b.high, low: b.low, close: b.close })),
    );
    volume.setData(
      bars.map((b) => ({
        time: b.time as UTCTimestamp,
        value: Number.isFinite(b.volume) ? b.volume : 0,
        color: b.close >= b.open ? UP_VOLUME : DOWN_VOLUME,
      })),
    );
    // A refresh of the same data set keeps the user's zoom / scroll; only a new symbol or timeframe is fitted.
    if (bars.length > 0 && fittedKeyRef.current !== dataKey) {
      chart.timeScale().fitContent();
      fittedKeyRef.current = dataKey;
    }
  }, [bars, dataKey]);

  useEffect(() => {
    markersRef.current?.setMarkers(markers);
  }, [markers]);

  useEffect(() => {
    const candles = candlesRef.current;
    if (!candles) return;
    // Positions refresh every few seconds; only rebuild the lines when a level really changed.
    const key = JSON.stringify(priceLines);
    if (key === linesKeyRef.current) return;
    linesKeyRef.current = key;
    for (const line of linesRef.current) candles.removePriceLine(line);
    linesRef.current = priceLines.map((spec) =>
      candles.createPriceLine({
        price: spec.price,
        color: spec.color,
        lineWidth: spec.width,
        lineStyle: spec.dotted ? LineStyle.Dotted : LineStyle.Solid,
        axisLabelVisible: true,
        title: spec.title,
      }),
    );
  }, [priceLines]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !focus) return;
    try {
      chart.timeScale().setVisibleRange({ from: focus.from as UTCTimestamp, to: focus.to as UTCTimestamp });
    } catch {
      // The range is not covered by the loaded bars: keep the current view.
    }
  }, [focus]);

  return <div ref={containerRef} className="h-[410px] w-full" />;
};
