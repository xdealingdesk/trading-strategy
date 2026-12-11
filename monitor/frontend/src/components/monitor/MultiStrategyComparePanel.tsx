import React, { useMemo, useState } from 'react';
import { useStrategyComparison } from '../../hooks/useMonitorData';
import { fmtNum, fmtPct, pnlClass, pnlColor } from '../../lib/format';
import type { StrategyComparisonResponseDto, StrategySummaryDto } from '../../types/quant';
import { EmptyState, ErrorNotice, LoadingBlock } from '../ui/QueryState';
import { CorrelationHeatmap, type CorrelationEntry } from './CorrelationHeatmap';
import {
  AXIS_LABEL,
  AXIS_LINE,
  SPLIT_LINE,
  TOOLTIP_STYLE,
  timeAxisHeader,
  tooltipItems,
  tooltipRow,
  useEChart,
  type MonitorChartOption,
} from './echartsSetup';
import { fmtRatio, MAX_COMPARE, seriesColor, topByReturn, uniqueLabels } from './monitorFormat';

interface MultiStrategyComparePanelProps {
  strategies: StrategySummaryDto[];
  selectedIds: string[];
  onToggle: (id: string) => void;
  onSetSelection: (ids: string[]) => void;
}

function sortedTooltip(raw: unknown, format: (v: number) => string, colorOf: (v: number) => string): string {
  const items = tooltipItems(raw)
    .map((item) => ({ ...item, v: Number(item.value) }))
    .filter((item) => Number.isFinite(item.v))
    .sort((a, b) => b.v - a.v);
  if (items.length === 0) return '';
  return timeAxisHeader(items) + items.map((i) => tooltipRow(i.color, i.seriesName, format(i.v), colorOf(i.v))).join('');
}

const LEGEND = {
  type: 'scroll' as const,
  top: 0,
  left: 0,
  right: 0,
  textStyle: { color: '#C4CCCC', fontSize: 11 },
  pageIconColor: '#86D99F',
  pageIconInactiveColor: '#3A3E4A',
  pageTextStyle: { color: '#757E80' },
};

const EQUITY_BASE: MonitorChartOption = {
  backgroundColor: 'transparent',
  animation: false,
  useUTC: true,
  tooltip: {
    ...TOOLTIP_STYLE,
    trigger: 'axis',
    formatter: (raw: unknown) => sortedTooltip(raw, (v) => v.toFixed(2), (v) => pnlColor(v - 100)),
  },
  legend: LEGEND,
  grid: { left: 50, right: 18, top: 36, bottom: 56 },
  xAxis: { type: 'time', axisLine: AXIS_LINE, axisLabel: AXIS_LABEL, splitLine: { show: false } },
  yAxis: {
    type: 'value',
    scale: true,
    name: '净值（初始资金 = 100）',
    nameTextStyle: AXIS_LABEL,
    splitLine: SPLIT_LINE,
    axisLabel: AXIS_LABEL,
  },
  // Only in the base option: later merges do not touch dataZoom, so the user's zoom window survives refreshes.
  dataZoom: [
    { type: 'inside', filterMode: 'none' },
    {
      type: 'slider',
      filterMode: 'none',
      height: 16,
      bottom: 8,
      borderColor: '#262932',
      fillerColor: 'rgba(134, 217, 159, 0.16)',
      textStyle: { color: '#757E80', fontSize: 10 },
    },
  ],
  series: [],
};

const DRAWDOWN_BASE: MonitorChartOption = {
  backgroundColor: 'transparent',
  animation: false,
  useUTC: true,
  tooltip: {
    ...TOOLTIP_STYLE,
    trigger: 'axis',
    formatter: (raw: unknown) => sortedTooltip(raw, (v) => `${v.toFixed(2)}%`, (v) => pnlColor(v)),
  },
  legend: LEGEND,
  grid: { left: 50, right: 18, top: 36, bottom: 26 },
  xAxis: { type: 'time', axisLine: AXIS_LINE, axisLabel: AXIS_LABEL, splitLine: { show: false } },
  yAxis: {
    type: 'value',
    max: 0,
    name: '回撤 (%)',
    nameTextStyle: AXIS_LABEL,
    splitLine: SPLIT_LINE,
    axisLabel: { ...AXIS_LABEL, formatter: '{value}%' },
  },
  dataZoom: [{ type: 'inside', filterMode: 'none' }],
  series: [],
};

const ChartOverlay: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="absolute inset-0 flex items-center justify-center bg-[#15161A]/90 p-3">{children}</div>
);

/**
 * Normalised equity, drawdown and daily-return correlation of up to 12 strategies. Chart instances are
 * created once; refreshes (every 30 s) and selection changes replace the series in place.
 */
export const MultiStrategyComparePanel: React.FC<MultiStrategyComparePanelProps> = ({
  strategies,
  selectedIds,
  onToggle,
  onSetSelection,
}) => {
  // Sorted ids give one cache entry per set of strategies, whatever the order they were picked in.
  const queryIds = useMemo(() => [...selectedIds].sort(), [selectedIds]);
  const query = useStrategyComparison(queryIds);

  // Keep showing the previous result while a new selection loads (the hook has no placeholder data).
  const [lastData, setLastData] = useState<StrategyComparisonResponseDto | undefined>(query.data);
  if (query.data && query.data !== lastData) setLastData(query.data);
  const data = selectedIds.length > 0 ? (query.data ?? lastData) : undefined;

  const view = useMemo(() => {
    const byId = new Map((data?.series ?? []).map((s) => [s.strategyId, s]));
    const series = selectedIds.flatMap((id, index) => {
      const s = byId.get(id);
      return s ? [{ ...s, color: seriesColor(index) }] : [];
    });
    const labels = uniqueLabels(series.map((s) => s.name));
    return series.map((s, i) => ({ ...s, label: labels[i] }));
  }, [data, selectedIds]);

  const equityUpdate = useMemo<MonitorChartOption>(
    () => ({
      series: view.map((s, i) => ({
        id: s.strategyId,
        name: s.label,
        type: 'line',
        showSymbol: false,
        lineStyle: { width: i < 2 ? 2.2 : 1.5, color: s.color },
        itemStyle: { color: s.color },
        data: s.points.map((p) => [p.timeUnix * 1000, p.normalizedEquity]),
      })),
    }),
    [view],
  );
  const drawdownUpdate = useMemo<MonitorChartOption>(
    () => ({
      series: view.map((s) => ({
        id: s.strategyId,
        name: s.label,
        type: 'line',
        showSymbol: false,
        lineStyle: { width: 1.4, color: s.color },
        itemStyle: { color: s.color },
        areaStyle: { color: s.color, opacity: 0.06 },
        data: s.points.map((p) => [p.timeUnix * 1000, p.drawdownPct]),
      })),
    }),
    [view],
  );
  const correlationEntries = useMemo<CorrelationEntry[]>(
    () => view.map((s) => ({ strategyId: s.strategyId, label: s.label })),
    [view],
  );
  const equityRef = useEChart(EQUITY_BASE, equityUpdate, ['series']);
  const drawdownRef = useEChart(DRAWDOWN_BASE, drawdownUpdate, ['series']);

  const tradesById = useMemo(() => new Map(strategies.map((s) => [s.strategyId, s.totalTrades])), [strategies]);
  const full = selectedIds.length >= MAX_COMPARE;

  let overlay: React.ReactNode = null;
  if (selectedIds.length === 0) {
    overlay = <EmptyState title="未选择策略" description={`在上方点选要对比的策略（最多 ${MAX_COMPARE} 个）。`} />;
  } else if (!data) {
    overlay = query.isError ? (
      <ErrorNotice title="对比数据加载失败" error={query.error} onRetry={() => void query.refetch()} />
    ) : (
      <LoadingBlock label="正在加载对比数据…" />
    );
  } else if (view.length === 0) {
    // Previous result shown while the new selection loads: it may not contain the new strategies yet.
    overlay =
      !query.data && !query.isError ? (
        <LoadingBlock label="正在加载对比数据…" />
      ) : (
        <EmptyState title="所选策略暂无净值数据" description="这些策略账户还没有可对比的净值记录。" />
      );
  }

  const presetClass =
    'rounded-lg border border-[#2A2D36] bg-[#0C0C0F] px-2.5 py-1 text-xs font-bold text-[#C4CCCC] transition hover:border-[#86D99F] hover:text-[#86D99F] disabled:opacity-40';

  return (
    <div className="space-y-3">
      <section className="tx-panel rounded-xl p-3.5" aria-labelledby="tx-compare-title">
        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 id="tx-compare-title" className="text-sm font-extrabold text-[#F0F5F5]">
              选择对比策略
            </h2>
            <p className="text-[11px] text-[#757E80]">
              已选 {selectedIds.length} / {MAX_COMPARE} · 对比净值曲线、回撤与日收益相关性
              {query.isFetching && selectedIds.length > 0 ? ' · 正在刷新…' : ''}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button type="button" className={presetClass} onClick={() => onSetSelection(topByReturn(strategies, 4))}>
              收益率前 4
            </button>
            <button type="button" className={presetClass} onClick={() => onSetSelection(topByReturn(strategies, 8))}>
              收益率前 8
            </button>
            <button
              type="button"
              className={presetClass}
              disabled={selectedIds.length === 0}
              onClick={() => onSetSelection([])}
            >
              清空
            </button>
          </div>
        </div>

        <div className="flex max-h-32 flex-wrap gap-1.5 overflow-y-auto" role="group" aria-label="对比策略">
          {strategies.map((s) => {
            const index = selectedIds.indexOf(s.strategyId);
            const active = index >= 0;
            return (
              <button
                key={s.strategyId}
                type="button"
                aria-pressed={active}
                disabled={!active && full}
                title={!active && full ? `最多同时对比 ${MAX_COMPARE} 个策略` : undefined}
                onClick={() => onToggle(s.strategyId)}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-40 ${
                  active
                    ? 'border-[#86D99F]/60 bg-[#86D99F]/10 text-[#F0F5F5]'
                    : 'border-[#23252C] bg-[#0C0C0F] text-[#757E80] hover:border-[#3A3E4A] hover:text-[#F0F5F5]'
                }`}
              >
                {active && (
                  <span className="h-2 w-2 rounded-full" style={{ backgroundColor: seriesColor(index) }} aria-hidden="true" />
                )}
                {s.name}
                <span className={`font-mono-num ${pnlClass(s.returnPct)}`}>{fmtPct(s.returnPct)}</span>
              </button>
            );
          })}
        </div>
      </section>

      {data && query.isError && (
        <ErrorNotice
          compact
          title="对比数据自动刷新失败，当前显示的是上次成功加载的数据"
          error={query.error}
          onRetry={() => void query.refetch()}
        />
      )}

      <section className="tx-panel rounded-xl p-3.5" aria-labelledby="tx-compare-equity-title">
        <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
          <h3 id="tx-compare-equity-title" className="text-sm font-extrabold text-[#F0F5F5]">
            净值曲线对比（初始资金 = 100）
          </h3>
          <span className="text-[10.5px] text-[#757E80]">时间为 UTC · 滚轮缩放，底部拖动 · 点击图例隐藏曲线</span>
        </div>
        <div className="relative">
          <div ref={equityRef} className="h-[340px] w-full" role="img" aria-label="多策略归一化净值曲线" />
          {overlay && <ChartOverlay>{overlay}</ChartOverlay>}
        </div>
      </section>

      <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
        <section className="tx-panel rounded-xl p-3.5" aria-labelledby="tx-compare-dd-title">
          <h3 id="tx-compare-dd-title" className="mb-2 text-sm font-extrabold text-[#F0F5F5]">
            回撤对比 (%)
          </h3>
          <div className="relative">
            <div ref={drawdownRef} className="h-[320px] w-full" role="img" aria-label="多策略回撤曲线" />
            {overlay && <ChartOverlay>{overlay}</ChartOverlay>}
          </div>
        </section>
        <CorrelationHeatmap correlation={data?.correlation} entries={correlationEntries} overlay={overlay} />
      </div>

      {view.length > 0 && (
        <section className="tx-panel overflow-x-auto rounded-xl" aria-label="对比策略指标">
          <table className="w-full min-w-[640px] border-collapse text-left text-xs">
            <thead className="bg-[#111214] text-[10.5px] text-[#757E80]">
              <tr className="border-b border-[#22242A]">
                <th scope="col" className="px-3 py-2 font-semibold">策略</th>
                <th scope="col" className="px-3 py-2 font-semibold">品种 / 标签</th>
                <th scope="col" className="px-3 py-2 text-right font-semibold">累计收益</th>
                <th scope="col" className="px-3 py-2 text-right font-semibold">最大回撤</th>
                <th scope="col" className="px-3 py-2 text-right font-semibold">夏普</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1E2027]">
              {view.map((s) => {
                const trades = tradesById.get(s.strategyId) ?? 0;
                const dd = Math.abs(s.maxDrawdownPct);
                return (
                  <tr key={s.strategyId} className="hover:bg-[#1C1E23]">
                    <td className="px-3 py-1.5">
                      <span className="inline-flex items-center gap-2 font-bold text-[#F0F5F5]">
                        <span className="h-2 w-2 rounded-full" style={{ backgroundColor: s.color }} aria-hidden="true" />
                        {s.label}
                      </span>
                    </td>
                    <td className="px-3 py-1.5 text-[#C4CCCC]">
                      {s.symbol || '—'}
                      {s.tag ? <span className="text-[#757E80]"> · {s.tag}</span> : null}
                    </td>
                    <td className={`font-mono-num px-3 py-1.5 text-right font-bold ${pnlClass(s.returnPct)}`}>
                      {fmtPct(s.returnPct)}
                    </td>
                    <td className={`font-mono-num px-3 py-1.5 text-right ${dd > 0 ? 'text-[#F26682]' : 'text-[#C4CCCC]'}`}>
                      {dd > 0 ? `-${fmtNum(dd, 2)}%` : '0.00%'}
                    </td>
                    <td className="font-mono-num px-3 py-1.5 text-right text-[#C4CCCC]">{fmtRatio(s.sharpeRatio, trades)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
};
