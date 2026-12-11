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
  '#86D99F',
  '#F2C366',
  '#54ADFF',
  '#F26682',
  '#A78BFA',
  '#2DD4BF',
  '#FB923C',
  '#E879F9',
  '#94A3B8',
  '#4ADE80',
  '#FACC15',
  '#FB7185',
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
        backgroundColor: '#1A1B1F',
        borderColor: '#2E323C',
        textStyle: { color: '#F0F5F5', fontSize: 12 },
      },
      legend: {
        type: 'scroll',
        top: 0,
        textStyle: { color: '#C4CCCC', fontSize: 11 },
        pageIconColor: '#86D99F',
        pageTextStyle: { color: '#757E80' },
      },
      grid: { left: 54, right: 20, top: 40, bottom: 52 },
      xAxis: {
        type: 'time',
        axisLine: { lineStyle: { color: '#262932' } },
        axisLabel: { color: '#757E80', fontSize: 11 },
      },
      yAxis: {
        type: 'value',
        scale: true,
        name: '归一化净值 (Base=100)',
        nameTextStyle: { color: '#757E80', fontSize: 11 },
        splitLine: { lineStyle: { color: '#1E2027' } },
        axisLabel: { color: '#757E80', fontSize: 11 },
      },
      dataZoom: [
        { type: 'inside', start: 0, end: 100 },
        {
          type: 'slider',
          height: 18,
          bottom: 8,
          borderColor: '#262932',
          fillerColor: 'rgba(134, 217, 159, 0.16)',
          textStyle: { color: '#757E80' },
        },
      ],
      series: data.series.map((s, i) => ({
        name: `${s.name} (${fmtPct(s.returnPct)})`,
        type: 'line',
        showSymbol: false,
        smooth: 0.15,
        lineStyle: { width: i < 2 ? 2.4 : 1.6, color: SERIES_COLORS[i % SERIES_COLORS.length] },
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
        backgroundColor: '#1A1B1F',
        borderColor: '#2E323C',
        textStyle: { color: '#F0F5F5', fontSize: 12 },
      },
      legend: { type: 'scroll', top: 0, textStyle: { color: '#C4CCCC', fontSize: 11 } },
      grid: { left: 54, right: 20, top: 38, bottom: 28 },
      xAxis: {
        type: 'time',
        axisLine: { lineStyle: { color: '#262932' } },
        axisLabel: { color: '#757E80', fontSize: 11 },
      },
      yAxis: {
        type: 'value',
        max: 0,
        name: '水下回撤 (%)',
        nameTextStyle: { color: '#757E80', fontSize: 11 },
        splitLine: { lineStyle: { color: '#1E2027' } },
        axisLabel: { color: '#F26682', fontSize: 11, formatter: '{value}%' },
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
        backgroundColor: '#1A1B1F',
        borderColor: '#2E323C',
        textStyle: { color: '#F0F5F5', fontSize: 12 },
        formatter: (params: { data: [number, number, number] }) => {
          const [x, y, val] = params.data;
          return `${strategyNames[y]}<br/>vs ${strategyNames[x]}<br/>日收益相关性: <b>${val.toFixed(2)}</b>`;
        },
      },
      grid: { left: 145, right: 32, top: 20, bottom: 72 },
      xAxis: {
        type: 'category',
        data: shortLabels,
        axisLabel: { color: '#757E80', fontSize: 10, rotate: 28 },
      },
      yAxis: {
        type: 'category',
        data: shortLabels,
        axisLabel: { color: '#757E80', fontSize: 10 },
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
        textStyle: { color: '#757E80', fontSize: 10 },
        inRange: { color: ['#2E7D5A', '#1A1B1F', '#E14D6A'] },
      },
      series: [
        {
          name: 'Correlation',
          type: 'heatmap',
          data: cells,
          label: { show: matrix.length <= 10, color: '#F0F5F5', fontSize: 10 },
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
    <div className="space-y-3">
      <div className="gm-panel rounded-xl p-3.5">
        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-extrabold text-[#F0F5F5]">多策略组合对比选择器</h2>
            <p className="text-[11px] text-[#757E80]">
              勾选最多 12 个 EA 策略进行归一化净值曲线、水下回撤与日收益相关性矩阵诊断
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onSelectTopN(4)}
              className="rounded-lg border border-[#2A2D36] bg-[#0C0C0F] px-2.5 py-1 text-xs font-bold text-[#C4CCCC] hover:border-[#86D99F] hover:text-[#86D99F]"
            >
              收益率 Top 4
            </button>
            <button
              type="button"
              onClick={() => onSelectTopN(8)}
              className="rounded-lg border border-[#2A2D36] bg-[#0C0C0F] px-2.5 py-1 text-xs font-bold text-[#C4CCCC] hover:border-[#86D99F] hover:text-[#86D99F]"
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
                className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                  active
                    ? 'border-[#86D99F]/70 bg-[#86D99F]/15 text-[#86D99F]'
                    : 'border-[#23252C] bg-[#0C0C0F] text-[#757E80] hover:border-[#3A3E4A] hover:text-[#F0F5F5]'
                }`}
              >
                {s.name}{' '}
                <span className={`font-mono-num ml-1 ${s.returnPct >= 0 ? 'text-[#86D99F]' : 'text-[#F26682]'}`}>
                  {fmtPct(s.returnPct)}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="gm-panel rounded-xl p-3.5">
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-sm font-extrabold text-[#F0F5F5]">多策略归一化成长曲线对比 (Base = 100)</h3>
          <span className="text-[11px] text-[#757E80]">支持滚轮缩放 / 底部时间轴拖拽</span>
        </div>
        <div ref={equityRef} className="h-[340px] w-full" />
      </div>

      <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
        <div className="gm-panel rounded-xl p-3.5">
          <h3 className="mb-2 text-sm font-extrabold text-[#F0F5F5]">水下回撤对比曲线 (%)</h3>
          <div ref={ddRef} className="h-[300px] w-full" />
        </div>
        <div className="gm-panel rounded-xl p-3.5">
          <div className="mb-2 flex items-center justify-between">
            <h3 className="text-sm font-extrabold text-[#F0F5F5]">策略日收益相关性矩阵</h3>
            <span className="text-[11px] text-[#757E80]">绿 = 负相关对冲 / 红 = 同向共振</span>
          </div>
          <div ref={corrRef} className="h-[300px] w-full" />
        </div>
      </div>
    </div>
  );
};
