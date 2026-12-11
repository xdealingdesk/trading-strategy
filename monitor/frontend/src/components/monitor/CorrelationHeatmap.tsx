import React, { useMemo } from 'react';
import type { CorrelationMatrixDto } from '../../types/quant';
import { EmptyState } from '../ui/QueryState';
import {
  AXIS_LABEL,
  TOOLTIP_STYLE,
  tooltipHeader,
  tooltipRow,
  useEChart,
  type MonitorChartOption,
} from './echartsSetup';
import { shortLabel } from './monitorFormat';

// Neutral diverging scale: correlation is not profit or loss, so the P&L green / red are not used.
const NEGATIVE = '#54ADFF';
const POSITIVE = '#F2C366';

const HEATMAP_BASE: MonitorChartOption = {
  backgroundColor: 'transparent',
  animation: false,
  tooltip: { ...TOOLTIP_STYLE, trigger: 'item' },
  grid: { left: 8, right: 16, top: 10, bottom: 40, containLabel: true },
  xAxis: { type: 'category', data: [], axisLabel: { ...AXIS_LABEL, rotate: 30, interval: 0 }, splitArea: { show: false } },
  yAxis: { type: 'category', data: [], inverse: true, axisLabel: { ...AXIS_LABEL, interval: 0 }, splitArea: { show: false } },
  visualMap: {
    type: 'continuous',
    min: -1,
    max: 1,
    calculable: false,
    orient: 'horizontal',
    left: 'center',
    bottom: 4,
    itemHeight: 140,
    itemWidth: 10,
    text: ['+1', '-1'],
    textStyle: { color: '#757E80', fontSize: 10 },
    inRange: { color: [NEGATIVE, '#1A1B1F', POSITIVE] },
  },
  series: [{ id: 'corr', name: '相关系数', type: 'heatmap', data: [] }],
};

export interface CorrelationEntry {
  strategyId: string;
  label: string;
}

interface CorrelationHeatmapProps {
  correlation: CorrelationMatrixDto | undefined;
  /** Strategies to show, in display order (a subset of correlation.strategyIds). */
  entries: CorrelationEntry[];
  /** Covers the chart while there is nothing to draw (loading / error / no selection). */
  overlay: React.ReactNode;
}

/** Pearson correlation of daily returns on common dates, as computed by the server. */
export const CorrelationHeatmap: React.FC<CorrelationHeatmapProps> = ({ correlation, entries, overlay }) => {
  const { update, size } = useMemo(() => {
    const index = new Map<string, number>();
    correlation?.strategyIds.forEach((id, i) => index.set(id, i));
    const shown = entries.filter((e) => index.has(e.strategyId));
    const labels = shown.map((e) => e.label);
    const cells: [number, number, number][] = [];
    shown.forEach((row, y) => {
      shown.forEach((col, x) => {
        const v = correlation?.matrix[index.get(row.strategyId) ?? -1]?.[index.get(col.strategyId) ?? -1];
        if (typeof v === 'number' && Number.isFinite(v)) cells.push([x, y, Math.round(v * 100) / 100]);
      });
    });
    const formatter = (raw: unknown): string => {
      const value = (raw as { value?: unknown } | null)?.value;
      if (!Array.isArray(value)) return '';
      const [x, y, v] = value as [number, number, number];
      const from = labels[y] ?? '';
      const to = labels[x] ?? '';
      return tooltipHeader(`${from} ↔ ${to}`) + tooltipRow(v < 0 ? NEGATIVE : POSITIVE, '日收益相关系数', v.toFixed(2));
    };
    const option: MonitorChartOption = {
      tooltip: { formatter },
      xAxis: { data: labels.map((l) => shortLabel(l, 12)) },
      yAxis: { data: labels.map((l) => shortLabel(l, 16)) },
      series: [
        {
          id: 'corr',
          type: 'heatmap',
          data: cells,
          label: { show: shown.length <= 10, color: '#F0F5F5', fontSize: 10 },
          emphasis: { itemStyle: { borderColor: '#F0F5F5', borderWidth: 1 } },
        },
      ],
    };
    return { update: option, size: shown.length };
  }, [correlation, entries]);

  const chartRef = useEChart(HEATMAP_BASE, update);

  return (
    <section className="tx-panel rounded-xl p-3.5" aria-labelledby="tx-corr-title">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h3 id="tx-corr-title" className="text-sm font-extrabold text-[#F0F5F5]">
          日收益相关性
        </h3>
        <span className="text-[10.5px] text-[#757E80]">按共同交易日的日收益计算皮尔逊系数 · 蓝 = 负相关，黄 = 正相关</span>
      </div>
      <div className="relative">
        <div ref={chartRef} className="h-[320px] w-full" role="img" aria-label="策略日收益相关性矩阵" />
        {overlay ? (
          <div className="absolute inset-0 flex items-center justify-center bg-[#15161A]/90 p-3">{overlay}</div>
        ) : (
          size < 2 && (
            <div className="absolute inset-0 flex items-center justify-center bg-[#15161A]/90 p-3">
              <EmptyState title="至少需要 2 个策略" description="选择 2 个或更多有净值数据的策略后显示相关性矩阵。" />
            </div>
          )
        )}
      </div>
    </section>
  );
};
