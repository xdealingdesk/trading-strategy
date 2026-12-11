import React, { useEffect, useMemo, useRef, useState } from 'react';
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
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts';
import { Crosshair, Eye, EyeOff, Maximize2, X } from 'lucide-react';
import { useStrategyCandles } from '../../hooks/useMonitorData';
import { COLOR_DOWN, COLOR_UP, fmtLots, fmtPrice, fmtUsd, fmtUtcTimestamp, pnlClass } from '../../lib/format';
import { sideLabel } from '../../lib/orderRules';
import type { MqTradeRoundTripDto, OpenPositionDto } from '../../types/quant';
import { EmptyState, ErrorNotice, LoadingBlock } from '../ui/QueryState';
import { buildPriceLevels, buildTradeOverlays, focusWindow, sanitizeBars } from './klineReplayModel';
import { CANDLE_TIMEFRAMES, inferPriceDigits, isLongSide, sameSymbol, timeframeSeconds, tradeKey } from './monitorFormat';
import { TradeSegmentsPrimitive } from './tradeSegmentsPrimitive';

const EMPTY_TRADES: MqTradeRoundTripDto[] = [];
const EMPTY_POSITIONS: OpenPositionDto[] = [];

interface KlineTradeReplayChartProps {
  strategyId: string;
  timeframe: string;
  onTimeframeChange: (tf: string) => void;
  /** Trade to zoom to and highlight (picked in the ledger), or null. */
  focusedTrade: MqTradeRoundTripDto | null;
  onClearFocus: () => void;
}

const ToggleButton: React.FC<{ on: boolean; onClick: () => void; label: string; onClass: string }> = ({
  on,
  onClick,
  label,
  onClass,
}) => (
  <button
    type="button"
    aria-pressed={on}
    onClick={onClick}
    className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[10.5px] font-bold transition ${
      on ? onClass : 'bg-[#0C0C0F] text-[#757E80] hover:text-[#C4CCCC]'
    }`}
  >
    {on ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
    {label}
  </button>
);

/**
 * Candles of the strategy's symbol with its closed trades (entry / exit markers and lines) and open
 * positions. The chart is created once per mount; refreshes (every 15 s) only replace series data, markers
 * and lines, so the user's zoom / scroll position is kept. The view is reset only when the dataset
 * (strategy, symbol, timeframe) or the focused trade changes.
 */
export const KlineTradeReplayChart: React.FC<KlineTradeReplayChartProps> = ({
  strategyId,
  timeframe,
  onTimeframeChange,
  focusedTrade,
  onClearFocus,
}) => {
  const query = useStrategyCandles(strategyId, timeframe);
  const data = query.data;

  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const volumeRef = useRef<ISeriesApi<'Histogram'> | null>(null);
  const markersRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const segmentsRef = useRef<TradeSegmentsPrimitive | null>(null);
  const priceLinesRef = useRef<IPriceLine[]>([]);
  const barTimesRef = useRef<number[]>([]);
  const datasetRef = useRef<string | null>(null);
  const appliedViewRef = useRef<{ dataset: string | null; focus: string | null }>({ dataset: null, focus: null });

  const [showMarkers, setShowMarkers] = useState(true);
  const [showLines, setShowLines] = useState(true);
  const [showLevels, setShowLevels] = useState(true);

  const bars = useMemo(() => sanitizeBars(data?.bars), [data?.bars]);
  const barTimes = useMemo(() => bars.map((b) => b.time), [bars]);
  const trades = data?.tradesInRange ?? EMPTY_TRADES;
  const positions = data?.openPositions ?? EMPTY_POSITIONS;
  const chartSymbol = data?.symbol ?? '';
  const datasetKey = data ? `${data.strategyId}|${data.symbol}|${data.timeframe}` : null;
  const step = timeframeSeconds(data?.timeframe ?? timeframe) ?? (barTimes.length > 1 ? barTimes[1] - barTimes[0] : 60);
  const digits = useMemo(
    () => inferPriceDigits(bars.slice(-120).flatMap((b) => [b.open, b.high, b.low, b.close])),
    [bars],
  );
  const hasBars = bars.length > 0;
  const focusKey = focusedTrade ? tradeKey(focusedTrade) : null;
  const focusedPositionId = focusedTrade?.positionId ?? null;
  const focusOnChart = focusedTrade !== null && sameSymbol(focusedTrade.symbol, chartSymbol);

  // ---- create once per mount -------------------------------------------------------------------------
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return undefined;
    const chart = createChart(container, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: '#0C0C0F' },
        textColor: '#757E80',
        fontFamily: "'JetBrains Mono Variable', 'JetBrains Mono', ui-monospace, monospace",
        fontSize: 11,
      },
      grid: { vertLines: { color: '#16181E' }, horzLines: { color: '#16181E' } },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: COLOR_UP, width: 1, style: LineStyle.Dashed, labelBackgroundColor: '#1E2429' },
        horzLine: { color: COLOR_UP, width: 1, style: LineStyle.Dashed, labelBackgroundColor: '#1E2429' },
      },
      rightPriceScale: { borderColor: '#22242A' },
      timeScale: { borderColor: '#22242A', timeVisible: true, secondsVisible: false },
    });
    const candle = chart.addSeries(CandlestickSeries, {
      upColor: COLOR_UP,
      downColor: COLOR_DOWN,
      borderUpColor: COLOR_UP,
      borderDownColor: COLOR_DOWN,
      wickUpColor: COLOR_UP,
      wickDownColor: COLOR_DOWN,
    });
    const volume = chart.addSeries(HistogramSeries, {
      priceFormat: { type: 'volume' },
      priceScaleId: '',
      lastValueVisible: false,
      priceLineVisible: false,
    });
    volume.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    const segments = new TradeSegmentsPrimitive();
    candle.attachPrimitive(segments);

    chartRef.current = chart;
    candleRef.current = candle;
    volumeRef.current = volume;
    markersRef.current = createSeriesMarkers(candle, []);
    segmentsRef.current = segments;
    return () => {
      chartRef.current = null;
      candleRef.current = null;
      volumeRef.current = null;
      markersRef.current = null;
      segmentsRef.current = null;
      priceLinesRef.current = [];
      barTimesRef.current = [];
      datasetRef.current = null;
      appliedViewRef.current = { dataset: null, focus: null };
      chart.remove();
    };
  }, []);

  // ---- price precision of the symbol ------------------------------------------------------------------
  useEffect(() => {
    if (digits === undefined) return;
    candleRef.current?.applyOptions({
      priceFormat: { type: 'price', precision: digits, minMove: Number((10 ** -digits).toFixed(digits)) },
    });
  }, [digits]);

  // ---- bars ---------------------------------------------------------------------------------------------
  useEffect(() => {
    const chart = chartRef.current;
    const candle = candleRef.current;
    const volume = volumeRef.current;
    if (!chart || !candle || !volume) return;
    const timeScale = chart.timeScale();
    const prevTimes = barTimesRef.current;
    const sameDataset = datasetKey !== null && datasetRef.current === datasetKey && prevTimes.length > 0;
    const prevLogical = sameDataset ? timeScale.getVisibleLogicalRange() : null;

    candle.setData(
      bars.map((b) => ({ time: b.time as UTCTimestamp, open: b.open, high: b.high, low: b.low, close: b.close })),
    );
    volume.setData(
      bars.map((b) => ({
        time: b.time as UTCTimestamp,
        value: Number.isFinite(b.volume) ? b.volume : 0,
        color: b.close >= b.open ? 'rgba(134, 217, 159, 0.22)' : 'rgba(242, 102, 130, 0.22)',
      })),
    );

    // The server sends a rolling window of bars. When it moved by N bars while the user looks at history,
    // shift the logical range back so the same candles stay on screen (at the live edge, follow new bars).
    if (prevLogical && barTimes.length > 0) {
      const dropped = prevTimes.indexOf(barTimes[0]);
      const atLiveEdge = prevLogical.to >= prevTimes.length - 1;
      if (dropped > 0 && !atLiveEdge) {
        timeScale.setVisibleLogicalRange({ from: prevLogical.from - dropped, to: prevLogical.to - dropped });
      }
    }
    // Bars (re)appeared: let the view effect below fit / focus again.
    if (prevTimes.length === 0 && barTimes.length > 0) appliedViewRef.current = { dataset: null, focus: null };
    barTimesRef.current = barTimes;
    datasetRef.current = datasetKey;
  }, [bars, barTimes, datasetKey]);

  // ---- markers, trade lines, price levels -------------------------------------------------------------
  useEffect(() => {
    const candle = candleRef.current;
    const markersApi = markersRef.current;
    const segmentsApi = segmentsRef.current;
    if (!candle || !markersApi || !segmentsApi) return;

    const { markers, segments } = buildTradeOverlays(trades, positions, barTimes, step, focusedPositionId);
    markersApi.setMarkers(showMarkers ? markers : []);
    segmentsApi.setSegments(showLines ? segments : []);

    // Price lines are recreated on every refresh: positions, stops and the focus change over time.
    const levels = showLevels ? buildPriceLevels(positions, focusedTrade && focusOnChart ? focusedTrade : null) : [];
    for (const line of priceLinesRef.current) candle.removePriceLine(line);
    priceLinesRef.current = levels.map((spec) => candle.createPriceLine({ axisLabelVisible: true, ...spec }));
  }, [barTimes, trades, positions, step, focusedTrade, focusedPositionId, focusOnChart, showMarkers, showLines, showLevels]);

  // ---- view: fit on a new dataset, zoom to a newly focused trade, otherwise leave the user's view -------
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !hasBars) return;
    const applied = appliedViewRef.current;
    if (applied.dataset === datasetKey && applied.focus === focusKey) return;
    appliedViewRef.current = { dataset: datasetKey, focus: focusKey };
    const range = focusedTrade && focusOnChart ? focusWindow(focusedTrade, barTimesRef.current, step) : null;
    if (range) chart.timeScale().setVisibleRange(range);
    else chart.timeScale().fitContent();
  }, [datasetKey, focusKey, focusedTrade, focusOnChart, hasBars, step]);

  let focusNotice: string | null = null;
  if (focusedTrade && data && hasBars) {
    if (!focusOnChart) {
      focusNotice = `该笔成交的品种为 ${focusedTrade.symbol}，图表显示的是 ${data.symbol}，无法在此图上定位。`;
    } else if (!focusWindow(focusedTrade, barTimes, step)) {
      focusNotice = `该笔成交不在已加载的 ${data.timeframe} K 线范围内（最近 ${bars.length} 根），可切换到更大的周期查看。`;
    }
  }

  return (
    <div className="tx-panel overflow-hidden rounded-xl">
      <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-[#22242A] bg-[#131418] px-3.5 py-2.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="font-mono-num text-sm font-extrabold text-[#F0F5F5]">{chartSymbol || '—'}</span>
          <span className="text-[11px] font-bold text-[#C4CCCC]">成交复盘</span>
          <span className="text-[11px] text-[#757E80]">
            {trades.length} 笔已平仓 · {positions.length} 笔持仓
          </span>
          <div className="flex items-center rounded-lg border border-[#252830] bg-[#0C0C0F] p-0.5" role="group" aria-label="K 线周期">
            {CANDLE_TIMEFRAMES.map((tf) => (
              <button
                key={tf}
                type="button"
                aria-pressed={timeframe === tf}
                onClick={() => onTimeframeChange(tf)}
                className={`font-mono-num rounded px-2 py-0.5 text-[11px] font-bold transition ${
                  timeframe === tf ? 'bg-[#282A32] text-[#86D99F]' : 'text-[#757E80] hover:text-[#F0F5F5]'
                }`}
              >
                {tf}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <ToggleButton on={showMarkers} onClick={() => setShowMarkers((v) => !v)} label="开平仓标记" onClass="tx-pill-green" />
          <ToggleButton on={showLines} onClick={() => setShowLines((v) => !v)} label="开平仓连线" onClass="tx-pill-blue" />
          <ToggleButton on={showLevels} onClick={() => setShowLevels((v) => !v)} label="价位线" onClass="tx-pill-yellow" />
          <button
            type="button"
            onClick={() => chartRef.current?.timeScale().fitContent()}
            disabled={!hasBars}
            className="inline-flex items-center gap-1 rounded bg-[#1F2126] px-2 py-1 text-[10.5px] font-bold text-[#C4CCCC] transition hover:text-[#F0F5F5] disabled:opacity-40"
          >
            <Maximize2 className="h-3 w-3" /> 显示全部
          </button>
        </div>
      </div>

      {focusedTrade && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#F2C366]/30 bg-[#1F1A12] px-3.5 py-1.5 text-[11px]">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[#F2C366]">
            <Crosshair className="h-3.5 w-3.5" />
            <span className="font-bold">
              #{focusedTrade.positionId} · {sideLabel(isLongSide(focusedTrade.side) ? 'LONG' : 'SHORT')}{' '}
              {fmtLots(focusedTrade.lots)} 手 · {focusedTrade.symbol}
            </span>
            <span className="font-mono-num text-[#F0F5F5]">
              {fmtUtcTimestamp(focusedTrade.entryTimeUnix)} @ {fmtPrice(focusedTrade.entryPrice, focusOnChart ? digits : undefined)} →{' '}
              {fmtUtcTimestamp(focusedTrade.exitTimeUnix)} @ {fmtPrice(focusedTrade.exitPrice, focusOnChart ? digits : undefined)} UTC
            </span>
            <span className={`font-mono-num font-bold ${pnlClass(focusedTrade.netProfit)}`}>
              净盈亏 {fmtUsd(focusedTrade.netProfit, true)}
            </span>
          </div>
          <button
            type="button"
            onClick={onClearFocus}
            className="inline-flex items-center gap-1 rounded px-2 py-0.5 font-bold text-[#F2C366] hover:bg-[#F2C366]/10"
          >
            <X className="h-3 w-3" /> 取消定位
          </button>
        </div>
      )}
      {focusNotice && (
        <div role="status" className="border-b border-[#22242A] bg-[#17181B] px-3.5 py-1.5 text-[11px] text-[#F2C366]">
          {focusNotice}
        </div>
      )}
      {data && query.isError && (
        <ErrorNotice
          compact
          className="m-2"
          title="K 线自动刷新失败，当前显示的是上次成功加载的数据"
          error={query.error}
          onRetry={() => void query.refetch()}
        />
      )}

      <div className="relative bg-[#0C0C0F] p-1">
        <div ref={containerRef} className="h-[420px] w-full" role="img" aria-label={`${chartSymbol || '策略'} K 线与成交标注`} />
        {!data && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-[#0C0C0F]/90 p-4">
            {query.isError ? (
              <ErrorNotice title="K 线加载失败" error={query.error} onRetry={() => void query.refetch()} />
            ) : (
              <LoadingBlock label="正在加载 K 线与成交标注…" />
            )}
          </div>
        )}
        {data && !hasBars && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-[#0C0C0F]/90 p-4">
            <EmptyState title="暂无 K 线数据" description={`服务端没有 ${data.symbol} ${data.timeframe} 周期的 K 线。`} />
          </div>
        )}
      </div>
      <p className="border-t border-[#1C1E23] px-3.5 py-1.5 text-[10.5px] text-[#757E80]">
        时间为 UTC · 箭头 = 开仓，圆点 = 平仓（颜色为该笔净盈亏）· 蓝色 = 当前持仓 · 每 15 秒自动刷新
      </p>
    </div>
  );
};
