import React, { useMemo } from 'react';
import { Activity, AlertTriangle, BarChart3, DollarSign, ShieldCheck, TrendingDown, TrendingUp } from 'lucide-react';
import { usePortfolioOverview } from '../../hooks/useMonitorData';
import { fmtCompactUsd, fmtNum, fmtPct, fmtUsd, pnlClass } from '../../lib/format';
import type { StrategySummaryDto } from '../../types/quant';
import { ErrorNotice } from '../ui/QueryState';
import { shortLabel } from './monitorFormat';

interface PortfolioKpiBarProps {
  /** Strategy list of the workspace (for figures the overview does not provide reliably). */
  strategies: StrategySummaryDto[];
}

const Card: React.FC<{
  label: string;
  icon: React.ReactNode;
  value: React.ReactNode;
  valueClass?: string;
  sub: React.ReactNode;
  title?: string;
}> = ({ label, icon, value, valueClass = 'text-[#F0F5F5]', sub, title }) => (
  <div className="tx-panel min-w-0 rounded-xl p-3" title={title}>
    <div className="flex items-center justify-between gap-2 text-[10.5px] font-semibold tracking-wider text-[#757E80]">
      <span className="truncate">{label}</span>
      {icon}
    </div>
    <div className={`font-mono-num mt-1.5 truncate text-lg font-extrabold ${valueClass}`}>{value}</div>
    <div className="font-mono-num mt-1 truncate text-[10.5px] text-[#757E80]">{sub}</div>
  </div>
);

/**
 * Aggregate figures of all strategy accounts visible to the user. The server's portfolio drawdown is an
 * estimate (worst strategy x 0.65), so the worst single-strategy drawdown is shown instead; average win
 * rate / profit factor only count strategies that have closed trades.
 */
export const PortfolioKpiBar: React.FC<PortfolioKpiBarProps> = ({ strategies }) => {
  const query = usePortfolioOverview();
  const overview = query.data;

  const derived = useMemo(() => {
    const worst = strategies.reduce<StrategySummaryDto | null>(
      (acc, s) => (acc === null || s.maxDrawdownPct > acc.maxDrawdownPct ? s : acc),
      null,
    );
    const traded = strategies.filter((s) => s.totalTrades > 0);
    const finitePf = traded.filter((s) => Number.isFinite(s.profitFactor) && s.profitFactor < 99);
    const mean = (values: number[]) => (values.length > 0 ? values.reduce((a, b) => a + b, 0) / values.length : null);
    return {
      worst,
      tradedCount: traded.length,
      avgWinRate: mean(traded.map((s) => s.winRatePct)),
      avgPf: mean(finitePf.map((s) => s.profitFactor)),
    };
  }, [strategies]);

  if (!overview) {
    if (query.isError) {
      return <ErrorNotice title="组合汇总加载失败" error={query.error} onRetry={() => void query.refetch()} />;
    }
    return (
      <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4 xl:grid-cols-7" aria-busy="true" aria-label="正在加载组合汇总">
        {Array.from({ length: 7 }, (_, i) => (
          <div key={i} className="h-[84px] animate-pulse rounded-xl border border-[#22242A] bg-[#15161A]" />
        ))}
      </div>
    );
  }
  if (overview.totalStrategies === 0 && strategies.length === 0) return null;

  const swapClean = overview.zeroSwapViolations === 0;
  const worst = derived.worst;
  const todayMissing = overview.todayPnlUnavailableCount ?? 0;

  return (
    <div className="space-y-2">
      {query.isError && (
        <ErrorNotice
          compact
          title="组合汇总自动刷新失败，当前显示的是上次成功加载的数据"
          error={query.error}
          onRetry={() => void query.refetch()}
        />
      )}
      <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4 xl:grid-cols-7">
        <Card
          label="总净值"
          icon={<DollarSign className="h-3.5 w-3.5 text-[#86D99F]" aria-hidden="true" />}
          value={fmtCompactUsd(overview.totalEquity)}
          sub={
            <>
              初始 {fmtCompactUsd(overview.totalInitialCapital)} · 浮动{' '}
              <span className={pnlClass(overview.totalFloatingPnl)}>{fmtUsd(overview.totalFloatingPnl, true)}</span>
            </>
          }
        />
        <Card
          label="今日盈亏 (UTC)"
          title={
            '各策略今日盈亏之和（与策略列表同一口径：UTC 当日净值变化，扣除当日出入金；已平仓 = 当日平仓的交易）。' +
            (todayMissing > 0
              ? `另有 ${todayMissing} 个策略今日数据暂不可用（缺少当日起始净值或本轮数据不完整），未计入。`
              : '')
          }
          icon={
            overview.todayTotalPnl < 0 ? (
              <TrendingDown className={`h-3.5 w-3.5 ${pnlClass(overview.todayTotalPnl)}`} aria-hidden="true" />
            ) : (
              <TrendingUp className={`h-3.5 w-3.5 ${pnlClass(overview.todayTotalPnl)}`} aria-hidden="true" />
            )
          }
          value={fmtUsd(overview.todayTotalPnl, true)}
          valueClass={pnlClass(overview.todayTotalPnl)}
          sub={
            <>
              <span className={pnlClass(overview.todayReturnPct)}>{fmtPct(overview.todayReturnPct)}</span> · 已平仓{' '}
              <span className={pnlClass(overview.todayRealizedPnl)}>{fmtUsd(overview.todayRealizedPnl, true)}</span>
              {todayMissing > 0 && <span className="font-sans text-[#F2C366]"> · {todayMissing} 个未计入</span>}
            </>
          }
        />
        <Card
          label="累计收益（含浮动）"
          icon={<BarChart3 className="h-3.5 w-3.5 text-[#F2C366]" aria-hidden="true" />}
          value={fmtPct(overview.cumulativeReturnPct)}
          valueClass={pnlClass(overview.cumulativeReturnPct)}
          sub={<span className={pnlClass(overview.cumulativeNetProfit)}>{fmtUsd(overview.cumulativeNetProfit, true)}</span>}
        />
        <Card
          label="最大单策略回撤"
          title="各策略历史最大回撤中的最大值（不是组合回撤）"
          icon={<TrendingDown className="h-3.5 w-3.5 text-[#F26682]" aria-hidden="true" />}
          value={worst && worst.maxDrawdownPct > 0 ? `-${fmtNum(worst.maxDrawdownPct, 2)}%` : worst ? '0.00%' : '—'}
          valueClass={worst && worst.maxDrawdownPct > 0 ? 'text-[#F26682]' : 'text-[#C4CCCC]'}
          sub={worst && worst.maxDrawdownPct > 0 ? <span className="font-sans">{shortLabel(worst.name, 22)}</span> : '—'}
        />
        <Card
          label="在线策略"
          icon={<Activity className="h-3.5 w-3.5 text-[#86D99F]" aria-hidden="true" />}
          value={
            <>
              {overview.onlineStrategies}
              <span className="text-xs font-normal text-[#757E80]"> / {overview.totalStrategies}</span>
            </>
          }
          sub={`持仓 ${overview.openPositionsCount} 笔 · 已平仓 ${overview.totalClosedTrades.toLocaleString('zh-CN')} 笔`}
        />
        <Card
          label="平均胜率 / 盈亏比"
          title="有已平仓成交的策略的简单平均；没有亏损单的策略不计入平均盈亏比"
          icon={<TrendingUp className="h-3.5 w-3.5 text-[#C4CCCC]" aria-hidden="true" />}
          value={
            <>
              {derived.avgWinRate === null ? '—' : `${fmtNum(derived.avgWinRate, 1)}%`}
              <span className={`ml-2 text-xs font-bold ${derived.avgPf === null ? 'text-[#C4CCCC]' : pnlClass(derived.avgPf - 1)}`}>
                {derived.avgPf === null ? '—' : fmtNum(derived.avgPf, 2)}
              </span>
            </>
          }
          sub={derived.tradedCount > 0 ? `按 ${derived.tradedCount} 个有成交的策略平均` : '暂无已平仓成交'}
        />
        <Card
          label="隔夜利息合计"
          icon={
            swapClean ? (
              <ShieldCheck className="h-3.5 w-3.5 text-[#86D99F]" aria-hidden="true" />
            ) : (
              <AlertTriangle className="h-3.5 w-3.5 text-[#F2C366]" aria-hidden="true" />
            )
          }
          value={fmtUsd(overview.totalSwapPaid, true)}
          valueClass={pnlClass(overview.totalSwapPaid)}
          sub={
            <span className={`font-sans ${swapClean ? '' : 'text-[#F2C366]'}`}>
              {swapClean ? '所有策略均未产生隔夜利息' : `${overview.zeroSwapViolations} 个策略产生了隔夜利息`}
            </span>
          }
        />
      </div>
    </div>
  );
};
