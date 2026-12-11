import React, { useEffect, useMemo, useRef } from 'react';
import {
  AreaSeries,
  ColorType,
  createChart,
  CrosshairMode,
  LineStyle,
  TickMarkType,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts';
import { isoToMs } from '../../lib/libraryMeta';
import type { LibraryEquityPointDto } from '../../types/library';

const pad = (n: number) => String(n).padStart(2, '0');

/** Chart times are UTC seconds; labels are shown in the viewer's local time like the tables. */
function localDate(time: Time): Date | null {
  return typeof time === 'number' ? new Date(time * 1000) : null;
}

function crosshairLabel(time: Time): string {
  const d = localDate(time);
  if (!d) return '';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function tickLabel(time: Time, type: TickMarkType): string | null {
  const d = localDate(time);
  if (!d) return null;
  switch (type) {
    case TickMarkType.Year:
      return String(d.getFullYear());
    case TickMarkType.Month:
      return `${d.getMonth() + 1}月`;
    case TickMarkType.DayOfMonth:
      return `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    default:
      return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
}

/** Ascending, one point per second (the last value wins), invalid points dropped. */
function toSeriesData(points: readonly LibraryEquityPointDto[]): { time: UTCTimestamp; value: number }[] {
  const bySecond = new Map<number, number>();
  for (const p of points) {
    const ms = isoToMs(p.t);
    if (ms === null || typeof p.equity !== 'number' || !Number.isFinite(p.equity)) continue;
    bySecond.set(Math.floor(ms / 1000), p.equity);
  }
  return Array.from(bySecond.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([time, value]) => ({ time: time as UTCTimestamp, value }));
}

interface LibraryEquityChartProps {
  /** Identity of the instance: the view is fitted once per magic, polling keeps the user's zoom. */
  dataKey: string;
  points: readonly LibraryEquityPointDto[];
  allocatedCapital: number;
}

/**
 * Equity curve of closed trades (allocatedCapital + cumulative net). Created ONCE per mount; refreshes only
 * call setData. A dashed line marks the allocated capital.
 */
export const LibraryEquityChart: React.FC<LibraryEquityChartProps> = ({ dataKey, points, allocatedCapital }) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<'Area'> | null>(null);
  const baseLineRef = useRef<IPriceLine | null>(null);
  const fittedKeyRef = useRef<string | null>(null);
  const data = useMemo(() => toSeriesData(points), [points]);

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
      localization: { timeFormatter: crosshairLabel },
      grid: { vertLines: { color: '#16181E' }, horzLines: { color: '#16181E' } },
      crosshair: {
        mode: CrosshairMode.Magnet,
        vertLine: { color: '#5D6466', width: 1, style: LineStyle.Dashed, labelBackgroundColor: '#1E2429' },
        horzLine: { color: '#5D6466', width: 1, style: LineStyle.Dashed, labelBackgroundColor: '#1E2429' },
      },
      rightPriceScale: { borderColor: '#22242A' },
      timeScale: { borderColor: '#22242A', timeVisible: true, secondsVisible: false, tickMarkFormatter: tickLabel },
      handleScroll: true,
      handleScale: true,
    });
    const series = chart.addSeries(AreaSeries, {
      lineColor: '#54ADFF',
      topColor: 'rgba(84, 173, 255, 0.28)',
      bottomColor: 'rgba(84, 173, 255, 0.02)',
      lineWidth: 2,
      priceFormat: { type: 'price', precision: 2, minMove: 0.01 },
      priceLineVisible: false,
    });
    chartRef.current = chart;
    seriesRef.current = series;
    return () => {
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
      baseLineRef.current = null;
      fittedKeyRef.current = null;
    };
  }, []);

  useEffect(() => {
    const series = seriesRef.current;
    if (!series) return;
    series.setData(data);
    if (data.length > 0 && fittedKeyRef.current !== dataKey) {
      chartRef.current?.timeScale().fitContent();
      fittedKeyRef.current = dataKey;
    }
  }, [data, dataKey]);

  useEffect(() => {
    const series = seriesRef.current;
    if (!series) return;
    if (baseLineRef.current) {
      series.removePriceLine(baseLineRef.current);
      baseLineRef.current = null;
    }
    if (Number.isFinite(allocatedCapital) && allocatedCapital > 0) {
      baseLineRef.current = series.createPriceLine({
        price: allocatedCapital,
        color: '#757E80',
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: '分配资金',
      });
    }
  }, [allocatedCapital]);

  return (
    <div className="relative h-[260px] w-full overflow-hidden rounded-lg border border-[#1C1E23]">
      <div ref={containerRef} className="absolute inset-0" />
      {data.length === 0 && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center text-[11px] text-[#757E80]">
          暂无已平仓交易，净值曲线将在第一笔平仓后出现。
        </div>
      )}
    </div>
  );
};
