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

  const barTimes = useMemo(() => (candlesData?.bars ?? []).map((b) => b.time), [candlesData?.bars]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || !candlesData || candlesData.bars.length === 0) return;

    const chart = createChart(container, {
      layout: {
        background: { type: ColorType.Solid, color: '#0C0C0F' },
        textColor: '#757E80',
        fontFamily: "'JetBrains Mono', monospace",
        fontSize: 11,
      },
      grid: {
        vertLines: { color: '#16181E' },
        horzLines: { color: '#16181E' },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: '#86D99F', width: 1, style: LineStyle.Dashed, labelBackgroundColor: '#1E2429' },
        horzLine: { color: '#86D99F', width: 1, style: LineStyle.Dashed, labelBackgroundColor: '#1E2429' },
      },
      rightPriceScale: { borderColor: '#22242A' },
      timeScale: { borderColor: '#22242A', timeVisible: true, secondsVisible: false },
      width: container.clientWidth,
      height: 440,
    });
    chartRef.current = chart;

    const symbol = candlesData.symbol;
    const isFx = /^(EUR|GBP|AUD|NZD|USD(CHF|CAD))/i.test(symbol);
    const isJpy = /JPY|XAG/i.test(symbol);
    const precision = isFx ? 5 : isJpy ? 3 : 2;
    const minMove = isFx ? 0.00001 : isJpy ? 0.001 : 0.01;

    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: '#86D99F',
      downColor: '#F26682',
      borderUpColor: '#86D99F',
      borderDownColor: '#F26682',
      wickUpColor: '#86D99F',
      wickDownColor: '#F26682',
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

    const volumeSeries = chart.addSeries(HistogramSeries, {
      priceFormat: { type: 'volume' },
      priceScaleId: '',
    });
    volumeSeries.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    volumeSeries.setData(
      candlesData.bars.map((b) => ({
        time: b.time as UTCTimestamp,
        value: b.volume,
        color: b.close >= b.open ? 'rgba(134, 217, 159, 0.22)' : 'rgba(242, 102, 130, 0.22)',
      })),
    );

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
          color: isFocused ? '#F2C366' : isLong ? '#86D99F' : '#F26682',
          shape: isLong ? 'arrowUp' : 'arrowDown',
          size: isFocused ? 2 : 1,
          text: `${isLong ? 'B' : 'S'} ${t.lots}`,
        });

        const win = t.netProfit >= 0;
        markers.push({
          time: exitT,
          position: isLong ? 'aboveBar' : 'belowBar',
          color: isFocused ? '#F2C366' : win ? '#86D99F' : '#F26682',
          shape: 'circle',
          size: isFocused ? 2 : 1,
          text: `${win ? '+$' : '-$'}${Math.abs(Math.round(t.netProfit))} (${t.exitReason})`,
        });
      }

      for (const pos of candlesData.openPositions) {
        const isLong = pos.side === 'LONG';
        const openT = snapToBarTime(pos.openTimeUnix, barTimes) as UTCTimestamp;
        markers.push({
          time: openT,
          position: isLong ? 'belowBar' : 'aboveBar',
          color: '#54ADFF',
          shape: isLong ? 'arrowUp' : 'arrowDown',
          size: 2,
          text: `LIVE ${isLong ? 'LONG' : 'SHORT'} ${pos.lots}`,
        });
      }

      markers.sort((a, b) => Number(a.time) - Number(b.time));
      createSeriesMarkers(candleSeries, markers);
    }

    if (showTradeLines) {
      for (const t of candlesData.tradesInRange.slice(-40)) {
        const entryT = snapToBarTime(t.entryTimeUnix, barTimes);
        const exitT = snapToBarTime(t.exitTimeUnix, barTimes);
        if (exitT <= entryT) continue;
        const isFocused = focusedTrade?.positionId === t.positionId;
        const isWin = t.netProfit >= 0;
        const line = chart.addSeries(LineSeries, {
          color: isFocused ? '#F2C366' : isWin ? 'rgba(134, 217, 159, 0.72)' : 'rgba(242, 102, 130, 0.72)',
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

    if (showSlTp) {
      if (focusedTrade) {
        candleSeries.createPriceLine({
          price: focusedTrade.entryPrice,
          color: '#54ADFF',
          lineWidth: 2,
          lineStyle: LineStyle.Solid,
          axisLabelVisible: true,
          title: `ENTRY #${focusedTrade.positionId}`,
        });
        candleSeries.createPriceLine({
          price: focusedTrade.exitPrice,
          color: focusedTrade.netProfit >= 0 ? '#86D99F' : '#F26682',
          lineWidth: 2,
          lineStyle: LineStyle.Solid,
          axisLabelVisible: true,
          title: `EXIT ${fmtUsd(focusedTrade.netProfit, true)}`,
        });
      } else {
        for (const pos of candlesData.openPositions) {
          candleSeries.createPriceLine({
            price: pos.priceOpen,
            color: '#54ADFF',
            lineWidth: 2,
            lineStyle: LineStyle.Dashed,
            axisLabelVisible: true,
            title: `${pos.side} ${pos.lots} (${fmtUsd(pos.floatingProfit, true)})`,
          });
          if (pos.stopLoss > 0) {
            candleSeries.createPriceLine({
              price: pos.stopLoss,
              color: '#F26682',
              lineWidth: 1,
              lineStyle: LineStyle.Dotted,
              axisLabelVisible: true,
              title: 'SL',
            });
          }
          if (pos.takeProfit > 0) {
            candleSeries.createPriceLine({
              price: pos.takeProfit,
              color: '#86D99F',
              lineWidth: 1,
              lineStyle: LineStyle.Dotted,
              axisLabelVisible: true,
              title: 'TP',
            });
          }
        }
      }
    }

    if (focusedTrade && barTimes.length > 10) {
      const entryT = snapToBarTime(focusedTrade.entryTimeUnix, barTimes);
      const exitT = snapToBarTime(focusedTrade.exitTimeUnix, barTimes);
      const step = barTimes.length > 1 ? Math.max(300, barTimes[1] - barTimes[0]) : 1800;
      const pad = Math.max(step * 18, Math.round((exitT - entryT) * 0.9));
      const from = Math.max(barTimes[0], entryT - pad) as UTCTimestamp;
      const to = Math.min(barTimes[barTimes.length - 1], exitT + pad) as UTCTimestamp;
      if (to > from) chart.timeScale().setVisibleRange({ from, to });
      else chart.timeScale().fitContent();
    } else {
      chart.timeScale().fitContent();
    }

    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) chart.applyOptions({ width: entry.contentRect.width });
    });
    ro.observe(container);

    return () => {
      ro.disconnect();
      chart.remove();
      chartRef.current = null;
    };
  }, [candlesData, barTimes, showMarkers, showTradeLines, showSlTp, focusedTrade]);

  return (
    <div className="gm-panel overflow-hidden rounded-xl">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#22242A] bg-[#131418] px-3.5 py-2.5">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <span className="font-mono-num text-sm font-extrabold text-[#F0F5F5]">
              {candlesData?.symbol ?? '—'}
            </span>
            <span className="gm-pill-green rounded px-1.5 py-0.5 text-[10px] font-bold">
              MQ 实盘订单复盘
            </span>
            <span className="text-xs text-[#757E80]">
              {candlesData?.tradesInRange.length ?? 0} 笔标注
            </span>
          </div>

          <div className="flex items-center rounded-lg border border-[#252830] bg-[#0C0C0F] p-0.5">
            {TIMEFRAMES.map((tf) => (
              <button
                key={tf}
                type="button"
                onClick={() => onTimeframeChange(tf)}
                className={`font-mono-num rounded px-2.5 py-0.5 text-[11px] font-bold transition ${
                  timeframe === tf ? 'bg-[#282A32] text-[#86D99F]' : 'text-[#757E80] hover:text-[#F0F5F5]'
                }`}
              >
                {tf}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setShowMarkers((v) => !v)}
            className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[10.5px] font-bold transition ${
              showMarkers ? 'gm-pill-green' : 'bg-[#0C0C0F] text-[#757E80]'
            }`}
          >
            {showMarkers ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
            开/平仓箭标
          </button>
          <button
            type="button"
            onClick={() => setShowTradeLines((v) => !v)}
            className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[10.5px] font-bold transition ${
              showTradeLines ? 'gm-pill-blue' : 'bg-[#0C0C0F] text-[#757E80]'
            }`}
          >
            {showTradeLines ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
            盈亏连线
          </button>
          <button
            type="button"
            onClick={() => setShowSlTp((v) => !v)}
            className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[10.5px] font-bold transition ${
              showSlTp ? 'gm-pill-yellow' : 'bg-[#0C0C0F] text-[#757E80]'
            }`}
          >
            {showSlTp ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
            SL / TP 线
          </button>
          {focusedTrade && (
            <button
              type="button"
              onClick={onClearFocus}
              className="gm-pill-yellow inline-flex items-center gap-1 rounded px-2 py-1 text-[10.5px] font-bold"
            >
              <RotateCcw className="h-3 w-3" />
              重置视图 (#{focusedTrade.positionId})
            </button>
          )}
        </div>
      </div>

      {focusedTrade && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#F2C366]/30 bg-[#1F1A12] px-4 py-2 text-xs">
          <div className="flex flex-wrap items-center gap-3 text-[#F2C366]">
            <Crosshair className="h-3.5 w-3.5" />
            <span className="font-bold">
              MQ 订单 #{focusedTrade.positionId} ({focusedTrade.side} {focusedTrade.lots} 手)
            </span>
            <span className="font-mono-num text-[#F0F5F5]">
              {fmtUtcTimestamp(focusedTrade.entryTimeUnix)} @ {fmtPrice(focusedTrade.entryPrice, focusedTrade.symbol)} →{' '}
              {fmtPrice(focusedTrade.exitPrice, focusedTrade.symbol)}
            </span>
          </div>
          <span className={`font-mono-num font-bold ${focusedTrade.netProfit >= 0 ? 'text-[#86D99F]' : 'text-[#F26682]'}`}>
            净盈亏 {fmtUsd(focusedTrade.netProfit, true)}
          </span>
        </div>
      )}

      <div className="relative bg-[#0C0C0F] p-1">
        {loading && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-[#0C0C0F]/75 text-xs text-[#86D99F]">
            加载 MT5 K线与 MQ 订单标注...
          </div>
        )}
        <div ref={containerRef} className="h-[440px] w-full" />
      </div>
    </div>
  );
};
