import React, { useMemo } from 'react';
import { COLOR_DOWN, COLOR_UP, fmtCompactUsd, fmtPct, fmtUsd, pnlClass } from '../../lib/format';
import type { EquityPointDto, MonthlyReturnCellDto } from '../../types/quant';
import { EmptyState } from '../ui/QueryState';
import {
  AXIS_LABEL,
  AXIS_LINE,
  SPLIT_LINE,
  TOOLTIP_STYLE,
  echarts,
  timeAxisHeader,
  tooltipItems,
  tooltipRow,
  useEChart,
  type MonitorChartOption,
} from './echartsSetup';

function equityTooltip(raw: unknown): string {
  const items = tooltipItems(raw);
  if (items.length === 0) return '';
  const rows = items.map((item) => {
    const v = Number(item.value);
    if (item.seriesId === 'drawdown') {
      return tooltipRow(COLOR_DOWN, '回撤', Number.isFinite(v) ? `${v.toFixed(2)}%` : '—', v < 0 ? COLOR_DOWN : '#C4CCCC');
    }
    return tooltipRow(COLOR_UP, '净值', fmtUsd(v));
  });
  return timeAxisHeader(items) + rows.join('');
}

const EQUITY_BASE: MonitorChartOption = {
  backgroundColor: 'transparent',
  animation: false,
  useUTC: true,
  tooltip: { ...TOOLTIP_STYLE, trigger: 'axis', formatter: equityTooltip },
  legend: { top: 0, right: 8, textStyle: { color: '#C4CCCC', fontSize: 11 }, itemWidth: 14, itemHeight: 8 },
  grid: { left: 62, right: 52, top: 30, bottom: 26 },
  xAxis: { type: 'time', axisLine: AXIS_LINE, axisLabel: AXIS_LABEL, splitLine: { show: false } },
  yAxis: [
    {
      type: 'value',
      scale: true,
      name: '净值 ($)',
      nameTextStyle: AXIS_LABEL,
      splitLine: SPLIT_LINE,
      axisLabel: { ...AXIS_LABEL, formatter: (v: number) => fmtCompactUsd(v) },
    },
    {
      type: 'value',
      max: 0,
      name: '回撤 (%)',
      nameTextStyle: AXIS_LABEL,
      splitLine: { show: false },
      axisLabel: { ...AXIS_LABEL, color: COLOR_DOWN, formatter: '{value}%' },
    },
  ],
  dataZoom: [{ type: 'inside', filterMode: 'none' }],
  series: [
    {
      id: 'equity',
      name: '净值',
      type: 'line',
      yAxisIndex: 0,
      showSymbol: false,
      lineStyle: { width: 2, color: COLOR_UP },
      itemStyle: { color: COLOR_UP },
      areaStyle: {
        color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
          { offset: 0, color: 'rgba(134, 217, 159, 0.22)' },
          { offset: 1, color: 'rgba(134, 217, 159, 0.01)' },
        ]),
      },
      data: [],
    },
    {
      id: 'drawdown',
      name: '回撤',
      type: 'line',
      yAxisIndex: 1,
      showSymbol: false,
      lineStyle: { width: 1.2, color: COLOR_DOWN },
      itemStyle: { color: COLOR_DOWN },
      areaStyle: { color: 'rgba(242, 102, 130, 0.14)' },
      data: [],
    },
  ],
};

const MonthlyReturnsGrid: React.FC<{ months: MonthlyReturnCellDto[] }> = ({ months }) => {
  const sorted = useMemo(
    () => [...months].sort((a, b) => a.year - b.year || a.month - b.month),
    [months],
  );
  if (sorted.length === 0) {
    return <EmptyState title="暂无月度收益" description="该策略账户还没有已平仓成交，无法按月汇总。" />;
  }
  return (
    <div className="grid max-h-[250px] grid-cols-2 gap-2 overflow-y-auto pr-1 sm:grid-cols-3">
      {sorted.map((m) => {
        const tone =
          m.returnPct > 0
            ? 'border-[#86D99F]/30 bg-[#121D18]'
            : m.returnPct < 0
              ? 'border-[#F26682]/30 bg-[#1F1216]'
              : 'border-[#262932] bg-[#17181B]';
        return (
          <div key={`${m.year}-${m.month}`} className={`rounded-lg border p-2 ${tone}`}>
            <div className="font-mono-num text-[10.5px] text-[#C4CCCC]">
              {m.year}-{String(m.month).padStart(2, '0')}
            </div>
            <div className={`font-mono-num mt-0.5 text-sm font-extrabold ${pnlClass(m.returnPct)}`}>{fmtPct(m.returnPct)}</div>
            <div className="font-mono-num mt-0.5 text-[10px] text-[#757E80]">
              <span className={pnlClass(m.netProfitUsd)}>{fmtUsd(m.netProfitUsd, true)}</span> · {m.tradeCount} 笔
            </div>
          </div>
        );
      })}
    </div>
  );
};

interface StrategyEquityPanelProps {
  equityCurve: EquityPointDto[];
  monthlyReturns: MonthlyReturnCellDto[];
}

/**
 * Equity and drawdown curve plus monthly returns. The chart instance lives as long as the panel; the 10 s
 * refresh of the strategy detail only merges new series data, so the zoom window is kept.
 */
export const StrategyEquityPanel: React.FC<StrategyEquityPanelProps> = ({ equityCurve, monthlyReturns }) => {
  const update = useMemo<MonitorChartOption>(
    () => ({
      series: [
        { id: 'equity', type: 'line', data: equityCurve.map((p) => [p.timeUnix * 1000, p.equity]) },
        { id: 'drawdown', type: 'line', data: equityCurve.map((p) => [p.timeUnix * 1000, p.drawdownPct]) },
      ],
    }),
    [equityCurve],
  );
  const chartRef = useEChart(EQUITY_BASE, update);

  return (
    <div className="grid grid-cols-1 gap-3 xl:grid-cols-3">
      <section className="tx-panel rounded-xl p-3.5 xl:col-span-2" aria-labelledby="tx-equity-title">
        <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
          <h3 id="tx-equity-title" className="text-sm font-extrabold text-[#F0F5F5]">
            净值与回撤
          </h3>
          <span className="text-[10.5px] text-[#757E80]">按已平仓成交逐笔累计，最后一点为当前净值 · 滚轮缩放</span>
        </div>
        <div className="relative">
          <div ref={chartRef} className="h-[250px] w-full" role="img" aria-label="策略净值与回撤曲线" />
          {equityCurve.length < 2 && (
            <div className="absolute inset-0 flex items-center justify-center bg-[#15161A]/90">
              <EmptyState title="暂无净值曲线" description="该策略账户还没有已平仓成交。" />
            </div>
          )}
        </div>
      </section>

      <section className="tx-panel rounded-xl p-3.5" aria-labelledby="tx-monthly-title">
        <h3 id="tx-monthly-title" className="mb-2.5 text-sm font-extrabold text-[#F0F5F5]">
          月度收益
        </h3>
        <MonthlyReturnsGrid months={monthlyReturns} />
      </section>
    </div>
  );
};
