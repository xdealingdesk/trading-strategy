import React, { useEffect, useRef } from 'react';
import * as echarts from 'echarts';
import type { StrategyComparisonResponseDto, StrategySummaryDto } from '../types/quant';
import { fmtPct } from '../lib/format';

interface MultiStrategyComparePanelProps {
  data: StrategyComparisonResponseDto | undefined;
  allStrategies: StrategySummaryDto[];
  selectedIds: string[];
  onToggleId: (id: string) => void;
  onSelectTopN: (n: number) => void;
}

const SERIES_COLORS = [
  '#06b6d4',
  '#10b981',
  '#a78bfa',
  '#f59e0b',
  '#ec4899',
  '#3b82f6',
  '#14b8a6',
  '#f97316',
  '#84cc16',
  '#e879f9',
  '#38bdf8',
  '#fb7185',
];

export const MultiStrategyComparePanel: React.FC<MultiStrategyComparePanelProps> = ({
  data,
  allStrategies,
  selectedIds,
  onToggleId,
  onSelectTopN,
}) => {
  const equityRef = useRef<HTMLDivElement | null>(null);
  const ddRef = useRef<HTMLDivElement | null>(null);
  const corrRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!equityRef.current || !data || data.series.length === 0) return;
    const chart = echarts.init(equityRef.current);

    chart.setOption({
      backgroundColor: 'transparent',
      tooltip: {
        trigger: 'axis',
        backgroundColor: '#0c1220',
        borderColor: '#24324a',
        textStyle: { color: '#e2e8f0', fontSize: 12 },
      },
      legend: {
        type: 'scroll',
        top: 0,
        textStyle: { color: '#cbd5e1', fontSize: 11 },
        pageIconColor: '#38bdf8',
        pageTextStyle: { color: '#94a3b8' },
      },
      grid: { left: 54, right: 20, top: 40, bottom: 52 },
      xAxis: {
        type: 'time',
        axisLine: { lineStyle: { color: '#24324a' } },
        axisLabel: { color: '#94a3b8', fontSize: 11 },
      },
      yAxis: {
        type: 'value',
        scale: true,
        name: '归一化净值 (Base=100)',
        nameTextStyle: { color: '#64748b', fontSize: 11 },
        splitLine: { lineStyle: { color: '#1a2335' } },
        axisLabel: { color: '#94a3b8', fontSize: 11 },
      },
      dataZoom: [
        { type: 'inside', start: 0, end: 100 },
        {
          type: 'slider',
          height: 18,
          bottom: 8,
          borderColor: '#1e293b',
          fillerColor: 'rgba(6, 182, 212, 0.18)',
          textStyle: { color: '#94a3b8' },
        },
      ],
      series: data.series.map((s, i) => ({
        name: `${s.name} (${fmtPct(s.returnPct)})`,
        type: 'line',
        showSymbol: false,
        smooth: 0.15,
        lineStyle: { width: i < 2 ? 2.4 : 1.7, color: SERIES_COLORS[i % SERIES_COLORS.length] },
        itemStyle: { color: SERIES_COLORS[i % SERIES_COLORS.length] },
        data: s.points.map((p) => [p.timeUnix * 1000, p.normalizedEquity]),
      })),
    });

    const onResize = () => chart.resize();
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      chart.dispose();
    };
  }, [data]);

  useEffect(() => {
    if (!ddRef.current || !data || data.series.length === 0) return;
    const chart = echarts.init(ddRef.current);

    chart.setOption({
      backgroundColor: 'transparent',
      tooltip: {
        trigger: 'axis',
        backgroundColor: '#0c1220',
        borderColor: '#24324a',
        textStyle: { color: '#e2e8f0', fontSize: 12 },
      },
      legend: {
        type: 'scroll',
        top: 0,
        textStyle: { color: '#cbd5e1', fontSize: 11 },
      },
      grid: { left: 54, right: 20, top: 38, bottom: 28 },
      xAxis: {
        type: 'time',
        axisLine: { lineStyle: { color: '#24324a' } },
        axisLabel: { color: '#94a3b8', fontSize: 11 },
      },
      yAxis: {
        type: 'value',
        max: 0,
        name: '水下回撤 (%)',
        nameTextStyle: { color: '#64748b', fontSize: 11 },
        splitLine: { lineStyle: { color: '#1a2335' } },
        axisLabel: { color: '#f43f5e', fontSize: 11, formatter: '{value}%' },
      },
      series: data.series.map((s, i) => ({
        name: s.name,
        type: 'line',
        showSymbol: false,
        areaStyle: { opacity: 0.08, color: SERIES_COLORS[i % SERIES_COLORS.length] },
        lineStyle: { width: 1.5, color: SERIES_COLORS[i % SERIES_COLORS.length] },
        itemStyle: { color: SERIES_COLORS[i % SERIES_COLORS.length] },
        data: s.points.map((p) => [p.timeUnix * 1000, p.drawdownPct]),
      })),
    });

    const onResize = () => chart.resize();
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      chart.dispose();
    };
  }, [data]);

  useEffect(() => {
    if (!corrRef.current || !data || data.correlation.strategyNames.length === 0) return;
    const chart = echarts.init(corrRef.current);
    const { strategyNames, matrix } = data.correlation;
    const shortLabels = strategyNames.map((n) => (n.length > 18 ? `${n.slice(0, 17)}…` : n));

    const cells: [number, number, number][] = [];
    for (let i = 0; i < matrix.length; i++) {
      for (let j = 0; j < matrix[i].length; j++) {
        cells.push([j, i, Number(matrix[i][j].toFixed(2))]);
      }
    }

    chart.setOption({
      backgroundColor: 'transparent',
      tooltip: {
        position: 'top',
        backgroundColor: '#0c1220',
        borderColor: '#24324a',
        textStyle: { color: '#e2e8f0', fontSize: 12 },
        formatter: (params: { data: [number, number, number] }) => {
          const [x, y, val] = params.data;
          return `${strategyNames[y]}<br/>vs ${strategyNames[x]}<br/>日收益相关性: <b>${val.toFixed(2)}</b>`;
        },
      },
      grid: { left: 145, right: 32, top: 20, bottom: 72 },
      xAxis: {
        type: 'category',
        data: shortLabels,
        axisLabel: { color: '#94a3b8', fontSize: 10, rotate: 28 },
        splitArea: { show: false },
      },
      yAxis: {
        type: 'category',
        data: shortLabels,
        axisLabel: { color: '#94a3b8', fontSize: 10 },
      },
      visualMap: {
        min: -1,
        max: 1,
        calculable: false,
        orient: 'horizontal',
        left: 'center',
        bottom: 6,
        itemHeight: 140,
        itemWidth: 10,
        textStyle: { color: '#94a3b8', fontSize: 10 },
        inRange: {
          color: ['#0284c7', '#0f172a', '#e11d48'],
        },
      },
      series: [
        {
          name: 'Correlation',
          type: 'heatmap',
          data: cells,
          label: { show: matrix.length <= 10, color: '#f8fafc', fontSize: 10 },
          emphasis: { itemStyle: { shadowBlur: 10, shadowColor: 'rgba(0,0,0,0.6)' } },
        },
      ],
    });

    const onResize = () => chart.resize();
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      chart.dispose();
    };
  }, [data]);

  return (
    <div className="space-y-4">
      {/* Quick Strategy Selector Pills */}
      <div className="rounded-xl border border-slate-800/90 bg-[#0f1522]/90 p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-white">多策略组合对比选择器</h2>
            <p className="text-xs text-slate-400">
              勾选最多 12 个策略进行归一化净值曲线、水下回撤与日收益相关性矩阵诊断
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onSelectTopN(4)}
              className="rounded-lg border border-slate-700 bg-slate-800/70 px-2.5 py-1 text-xs text-slate-200 hover:border-cyan-500"
            >
              收益率 Top 4
            </button>
            <button
              type="button"
              onClick={() => onSelectTopN(8)}
              className="rounded-lg border border-slate-700 bg-slate-800/70 px-2.5 py-1 text-xs text-slate-200 hover:border-cyan-500"
            >
              收益率 Top 8
            </button>
          </div>
        </div>

        <div className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">
          {allStrategies.map((s) => {
            const active = selectedIds.includes(s.strategyId);
            return (
              <button
                key={s.strategyId}
                type="button"
                onClick={() => onToggleId(s.strategyId)}
                className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                  active
                    ? 'border-cyan-500/70 bg-cyan-500/15 text-cyan-200'
                    : 'border-slate-800 bg-[#0a0f1a] text-slate-400 hover:border-slate-600 hover:text-slate-200'
                }`}
              >
                {s.name}{' '}
                <span className={`font-mono-num ml-1 ${s.returnPct >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                  {fmtPct(s.returnPct)}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Normalized Equity Comparison */}
      <div className="rounded-xl border border-slate-800/90 bg-[#0f1522]/90 p-4">
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-white">多策略归一化成长曲线对比 (Apache ECharts · Base = 100)</h3>
          <span className="text-xs text-slate-400">支持滚轮缩放 / 底部时间轴拖拽</span>
        </div>
        <div ref={equityRef} className="h-[360px] w-full" />
      </div>

      {/* Bottom Row: Underwater Drawdown + Correlation Matrix */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <div className="rounded-xl border border-slate-800/90 bg-[#0f1522]/90 p-4">
          <h3 className="mb-2 text-sm font-semibold text-white">水下回撤对比曲线 (Underwater Drawdown %)</h3>
          <div ref={ddRef} className="h-[310px] w-full" />
        </div>
        <div className="rounded-xl border border-slate-800/90 bg-[#0f1522]/90 p-4">
          <div className="mb-2 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-white">策略日收益相关性矩阵 (防止多策略同向共振爆仓)</h3>
            <span className="text-[11px] text-slate-400">蓝 = 负相关 / 红 = 强正相关</span>
          </div>
          <div ref={corrRef} className="h-[310px] w-full" />
        </div>
      </div>
    </div>
  );
};
