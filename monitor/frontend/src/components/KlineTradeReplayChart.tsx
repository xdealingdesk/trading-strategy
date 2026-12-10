import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CandlestickSeries,
  ColorType,
  createChart,
  createSeriesMarkers,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  type IChartApi,
  type SeriesMarker,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts';
import { Crosshair, Eye, EyeOff, RotateCcw } from 'lucide-react';
import type { MqTradeRoundTripDto, StrategyCandlesResponseDto } from '../types/quant';
import { fmtPrice, fmtUsd, fmtUtcTimestamp } from '../lib/format';

interface KlineTradeReplayChartProps {
  candlesData: StrategyCandlesResponseDto | undefined;
  loading: boolean;
  timeframe: string;
  onTimeframeChange: (tf: string) => void;
  focusedTrade: MqTradeRoundTripDto | null;
  onClearFocus: () => void;
}

const TIMEFRAMES = ['M5', 'M15', 'M30', 'H1', 'H4', 'D1'];

/** Snap any deal timestamp (Unix seconds) to the nearest candle time in the chart. */
function snapToBarTime(targetUnix: number, barTimes: number[]): number {
  if (barTimes.length === 0) return targetUnix;
  if (targetUnix <= barTimes[0]) return barTimes[0];
  if (targetUnix >= barTimes[barTimes.length - 1]) return barTimes[barTimes.length - 1];

  let lo = 0;
  let hi = barTimes.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (barTimes[mid] === targetUnix) return barTimes[mid];
    if (barTimes[mid] < targetUnix) lo = mid + 1;
    else hi = mid - 1;
  }
  // Pick the bar covering targetUnix (hi)
  return barTimes[Math.max(0, hi)];
}

export const KlineTradeReplayChart: React.FC<KlineTradeReplayChartProps> = ({
  candlesData,
  loading,
  timeframe,
  onTimeframeChange,
  focusedTrade,
  onClearFocus,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);

  const [showMarkers, setShowMarkers] = useState(true);
  const [showTradeLines, setShowTradeLines] = useState(true);
  const [showSlTp, setShowSlTp] = useState(true);

  const barTimes = useMemo(
    () => (candlesData?.bars ?? []).map((b) => b.time),
    [candlesData?.bars],
  );

  useEffect(() => {
    const container = containerRef.current;
    if (!container || !candlesData || candlesData.bars.length === 0) return;

    const chart = createChart(container, {
      layout: {
        background: { type: ColorType.Solid, color: '#0a0f1a' },
        textColor: '#94a3b8',
        fontFamily: "'JetBrains Mono', monospace",
        fontSize: 11,
      },
      grid: {
        vertLines: { color: '#141d2e' },
        horzLines: { color: '#141d2e' },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: '#38bdf8', width: 1, style: LineStyle.Dashed, labelBackgroundColor: '#0284c7' },
        horzLine: { color: '#38bdf8', width: 1, style: LineStyle.Dashed, labelBackgroundColor: '#0284c7' },
      },
      rightPriceScale: {
        borderColor: '#1e293b',
      },
      timeScale: {
        borderColor: '#1e293b',
        timeVisible: true,
        secondsVisible: false,
      },
      width: container.clientWidth,
      height: 460,
    });
    chartRef.current = chart;

    const symbol = candlesData.symbol;
    const isFx = /^(EUR|GBP|AUD|NZD|USD(CHF|CAD))/i.test(symbol);
    const isJpy = /JPY/i.test(symbol);
    const precision = isFx ? 5 : isJpy ? 3 : 2;
    const minMove = isFx ? 0.00001 : isJpy ? 0.001 : 0.01;

    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: '#10b981',
      downColor: '#f43f5e',
      borderUpColor: '#10b981',
      borderDownColor: '#f43f5e',
      wickUpColor: '#34d399',
      wickDownColor: '#fb7185',
      priceFormat: { type: 'price', precision, minMove },
    });

    candleSeries.setData(
      candlesData.bars.map((b) => ({
        time: b.time as UTCTimestamp,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
      })),
    );

    // Volume histogram at bottom 18% of canvas
    const volumeSeries = chart.addSeries(HistogramSeries, {
      priceFormat: { type: 'volume' },
      priceScaleId: '',
    });
    volumeSeries.priceScale().applyOptions({
      scaleMargins: { top: 0.82, bottom: 0 },
    });
    volumeSeries.setData(
      candlesData.bars.map((b) => ({
        time: b.time as UTCTimestamp,
        value: b.volume,
        color: b.close >= b.open ? 'rgba(16, 185, 129, 0.22)' : 'rgba(244, 63, 94, 0.22)',
      })),
    );

    // Build MQ Entry & Exit markers snapped to real candle timestamps
    if (showMarkers) {
      const markers: SeriesMarker<Time>[] = [];

      for (const t of candlesData.tradesInRange) {
        const isLong = t.side === 'LONG';
        const isFocused = focusedTrade?.positionId === t.positionId;
        const entryT = snapToBarTime(t.entryTimeUnix, barTimes) as UTCTimestamp;
        const exitT = snapToBarTime(t.exitTimeUnix, barTimes) as UTCTimestamp;

        markers.push({
          time: entryT,
          position: isLong ? 'belowBar' : 'aboveBar',
          color: isFocused ? '#38bdf8' : isLong ? '#10b981' : '#f43f5e',
          shape: isLong ? 'arrowUp' : 'arrowDown',
          size: isFocused ? 2 : 1,
          text: `${isLong ? 'B' : 'S'} ${t.lots}`,
        });

        const win = t.netProfit >= 0;
        markers.push({
          time: exitT,
          position: isLong ? 'aboveBar' : 'belowBar',
          color: isFocused ? '#facc15' : win ? '#34d399' : '#fb7185',
          shape: 'circle',
          size: isFocused ? 2 : 1,
          text: `${win ? '+' : ''}${Math.round(t.netProfit)}$ (${t.exitReason})`,
        });
      }

      for (const pos of candlesData.openPositions) {
        const isLong = pos.side === 'LONG';
        const openT = snapToBarTime(pos.openTimeUnix, barTimes) as UTCTimestamp;
        markers.push({
          time: openT,
          position: isLong ? 'belowBar' : 'aboveBar',
          color: '#06b6d4',
          shape: isLong ? 'arrowUp' : 'arrowDown',
          size: 2,
          text: `LIVE ${isLong ? 'LONG' : 'SHORT'} ${pos.lots}`,
        });
      }

      // Lightweight Charts v5 requires markers sorted strictly ascending by time
      markers.sort((a, b) => Number(a.time) - Number(b.time));
      createSeriesMarkers(candleSeries, markers);
    }

    // Draw Entry -> Exit P&L connecting lines (last 40 trades in view + focused trade)
    if (showTradeLines) {
      const tradesToDraw = candlesData.tradesInRange.slice(-40);
      for (const t of tradesToDraw) {
        const entryT = snapToBarTime(t.entryTimeUnix, barTimes);
        const exitT = snapToBarTime(t.exitTimeUnix, barTimes);
        if (exitT <= entryT) continue;

        const isFocused = focusedTrade?.positionId === t.positionId;
        const isWin = t.netProfit >= 0;
        const line = chart.addSeries(LineSeries, {
          color: isFocused
            ? '#facc15'
            : isWin
              ? 'rgba(16, 185, 129, 0.72)'
              : 'rgba(244, 63, 94, 0.72)',
          lineWidth: isFocused ? 3 : 1,
          lineStyle: isFocused ? LineStyle.Solid : LineStyle.Dashed,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
        });
        line.setData([
          { time: entryT as UTCTimestamp, value: t.entryPrice },
          { time: exitT as UTCTimestamp, value: t.exitPrice },
        ]);
      }
    }

    // Draw Horizontal Price Lines for Active Open Positions (Entry / SL / TP) OR Focused Trade SL/TP
    if (showSlTp) {
      if (focusedTrade) {
        candleSeries.createPriceLine({
          price: focusedTrade.entryPrice,
          color: '#38bdf8',
          lineWidth: 2,
          lineStyle: LineStyle.Solid,
          axisLabelVisible: true,
          title: `ENTRY #${focusedTrade.positionId}`,
        });
        candleSeries.createPriceLine({
          price: focusedTrade.exitPrice,
          color: focusedTrade.netProfit >= 0 ? '#10b981' : '#f43f5e',
          lineWidth: 2,
          lineStyle: LineStyle.Solid,
          axisLabelVisible: true,
          title: `EXIT ${fmtUsd(focusedTrade.netProfit, true)}`,
        });
        if (focusedTrade.stopLoss > 0) {
          candleSeries.createPriceLine({
            price: focusedTrade.stopLoss,
            color: '#f43f5e',
            lineWidth: 1,
            lineStyle: LineStyle.Dotted,
            axisLabelVisible: true,
            title: 'SL',
          });
        }
        if (focusedTrade.takeProfit > 0) {
          candleSeries.createPriceLine({
            price: focusedTrade.takeProfit,
            color: '#10b981',
            lineWidth: 1,
            lineStyle: LineStyle.Dotted,
            axisLabelVisible: true,
            title: 'TP',
          });
        }
      } else {
        for (const pos of candlesData.openPositions) {
          candleSeries.createPriceLine({
            price: pos.priceOpen,
            color: '#06b6d4',
            lineWidth: 2,
            lineStyle: LineStyle.Dashed,
            axisLabelVisible: true,
            title: `${pos.side} ${pos.lots} (${fmtUsd(pos.floatingProfit, true)})`,
          });
          if (pos.stopLoss > 0) {
            candleSeries.createPriceLine({
              price: pos.stopLoss,
              color: '#f43f5e',
              lineWidth: 1,
              lineStyle: LineStyle.Dotted,
              axisLabelVisible: true,
              title: 'LIVE SL',
            });
          }
          if (pos.takeProfit > 0) {
            candleSeries.createPriceLine({
              price: pos.takeProfit,
              color: '#10b981',
              lineWidth: 1,
              lineStyle: LineStyle.Dotted,
              axisLabelVisible: true,
              title: 'LIVE TP',
            });
          }
        }
      }
    }

    // Zoom to focused trade window OR fit recent bars cleanly
    if (focusedTrade && barTimes.length > 10) {
      const entryT = snapToBarTime(focusedTrade.entryTimeUnix, barTimes);
      const exitT = snapToBarTime(focusedTrade.exitTimeUnix, barTimes);
      const step = barTimes.length > 1 ? Math.max(300, barTimes[1] - barTimes[0]) : 1800;
      const pad = Math.max(step * 18, Math.round((exitT - entryT) * 0.9));
      const from = Math.max(barTimes[0], entryT - pad) as UTCTimestamp;
      const to = Math.min(barTimes[barTimes.length - 1], exitT + pad) as UTCTimestamp;
      if (to > from) {
        chart.timeScale().setVisibleRange({ from, to });
      } else {
        chart.timeScale().fitContent();
      }
    } else {
      chart.timeScale().fitContent();
    }

    const resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        chart.applyOptions({ width: entry.contentRect.width });
      }
    });
    resizeObserver.observe(container);

    return () => {
      resizeObserver.disconnect();
      chart.remove();
      chartRef.current = null;
    };
  }, [candlesData, barTimes, showMarkers, showTradeLines, showSlTp, focusedTrade]);

  return (
    <div className="rounded-xl border border-slate-800/90 bg-[#0f1522]/90 shadow-lg">
      {/* Chart Header & Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/80 px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <div>
            <div className="flex items-center gap-2">
              <span className="font-mono-num text-sm font-bold text-white">
                {candlesData?.symbol ?? '—'}
              </span>
              <span className="rounded bg-cyan-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-cyan-300">
                TradingView Lightweight Charts v5
              </span>
              <span className="text-xs text-slate-400">
                含 {candlesData?.tradesInRange.length ?? 0} 笔 MQ 实盘订单标注
              </span>
            </div>
          </div>

          <div className="flex items-center rounded-lg border border-slate-800 bg-[#090d16] p-0.5">
            {TIMEFRAMES.map((tf) => (
              <button
                key={tf}
                type="button"
                onClick={() => onTimeframeChange(tf)}
                className={`font-mono-num rounded-md px-2.5 py-1 text-[11px] font-semibold transition ${
                  timeframe === tf
                    ? 'bg-cyan-500/20 text-cyan-300'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {tf}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowMarkers((v) => !v)}
            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
              showMarkers
                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                : 'border-slate-700 bg-[#090d16] text-slate-400'
            }`}
          >
            {showMarkers ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
            开/平仓箭标
          </button>

          <button
            type="button"
            onClick={() => setShowTradeLines((v) => !v)}
            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
              showTradeLines
                ? 'border-indigo-500/40 bg-indigo-500/10 text-indigo-300'
                : 'border-slate-700 bg-[#090d16] text-slate-400'
            }`}
          >
            {showTradeLines ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
            盈亏连线
          </button>

          <button
            type="button"
            onClick={() => setShowSlTp((v) => !v)}
            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
              showSlTp
                ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                : 'border-slate-700 bg-[#090d16] text-slate-400'
            }`}
          >
            {showSlTp ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
            SL / TP 线
          </button>

          {focusedTrade && (
            <button
              type="button"
              onClick={onClearFocus}
              className="inline-flex items-center gap-1 rounded-lg border border-amber-400/60 bg-amber-400/15 px-2.5 py-1 text-[11px] font-semibold text-amber-200 hover:bg-amber-400/25"
            >
              <RotateCcw className="h-3 w-3" />
              重置视图 (聚焦 #{focusedTrade.positionId})
            </button>
          )}
        </div>
      </div>

      {/* Focused Trade Inspection Banner */}
      {focusedTrade && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-500/10 px-4 py-2 text-xs">
          <div className="flex flex-wrap items-center gap-3 text-amber-100">
            <Crosshair className="h-3.5 w-3.5 text-amber-300" />
            <span className="font-semibold">
              已定位 MQ 订单 #{focusedTrade.positionId} ({focusedTrade.side} {focusedTrade.lots} 手)
            </span>
            <span className="font-mono-num text-slate-200">
              入场 {fmtUtcTimestamp(focusedTrade.entryTimeUnix)} @ {fmtPrice(focusedTrade.entryPrice, focusedTrade.symbol)}
            </span>
            <span className="font-mono-num text-slate-200">
              → 出场 {fmtUtcTimestamp(focusedTrade.exitTimeUnix)} @ {fmtPrice(focusedTrade.exitPrice, focusedTrade.symbol)}
            </span>
          </div>
          <span
            className={`font-mono-num font-bold ${
              focusedTrade.netProfit >= 0 ? 'text-emerald-300' : 'text-rose-300'
            }`}
          >
            净盈亏 {fmtUsd(focusedTrade.netProfit, true)} (佣金 {fmtUsd(focusedTrade.commission)} / 仓息 {fmtUsd(focusedTrade.swap)})
          </span>
        </div>
      )}

      {/* Chart Canvas */}
      <div className="relative p-2">
        {loading && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-[#0a0f1a]/70 text-xs text-cyan-300">
            正在加载 MT5 K线与 MQ 订单标注...
          </div>
        )}
        <div ref={containerRef} className="h-[460px] w-full" />
      </div>
    </div>
  );
};
