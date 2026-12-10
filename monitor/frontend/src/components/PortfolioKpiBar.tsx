import React from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  DollarSign,
  ShieldCheck,
  TrendingUp,
} from 'lucide-react';
import type { PortfolioOverviewDto } from '../types/quant';
import { fmtCompactUsd, fmtPct, fmtUsd } from '../lib/format';

interface PortfolioKpiBarProps {
  overview: PortfolioOverviewDto | undefined;
}

export const PortfolioKpiBar: React.FC<PortfolioKpiBarProps> = ({ overview }) => {
  if (!overview) {
    return (
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
        {Array.from({ length: 6 }).map((_, idx) => (
          <div
            key={idx}
            className="h-[92px] animate-pulse rounded-xl border border-slate-800/80 bg-[#0f1522]/80"
          />
        ))}
      </div>
    );
  }

  const todayPositive = overview.todayTotalPnl >= 0;
  const cumPositive = overview.cumulativeNetProfit >= 0;
  const swapClean = overview.zeroSwapViolations === 0;

  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
      {/* Total Equity / AUM */}
      <div className="rounded-xl border border-slate-800/90 bg-[#0f1522]/90 p-3.5 shadow-sm">
        <div className="flex items-center justify-between text-[11px] font-medium uppercase tracking-wider text-slate-400">
          <span>组合总净值 AUM</span>
          <DollarSign className="h-3.5 w-3.5 text-cyan-400" />
        </div>
        <div className="font-mono-num mt-1.5 text-xl font-bold text-white">
          {fmtCompactUsd(overview.totalEquity)}
        </div>
        <div className="font-mono-num mt-1 flex items-center justify-between text-[11px] text-slate-400">
          <span>初始 {fmtCompactUsd(overview.totalInitialCapital)}</span>
          <span className={overview.totalFloatingPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
            浮盈 {fmtUsd(overview.totalFloatingPnl, true)}
          </span>
        </div>
      </div>

      {/* Today PnL */}
      <div className="rounded-xl border border-slate-800/90 bg-[#0f1522]/90 p-3.5 shadow-sm">
        <div className="flex items-center justify-between text-[11px] font-medium uppercase tracking-wider text-slate-400">
          <span>今日盈亏 (含浮盈)</span>
          <TrendingUp className={`h-3.5 w-3.5 ${todayPositive ? 'text-emerald-400' : 'text-rose-400'}`} />
        </div>
        <div
          className={`font-mono-num mt-1.5 text-xl font-bold ${
            todayPositive ? 'text-emerald-400' : 'text-rose-400'
          }`}
        >
          {fmtUsd(overview.todayTotalPnl, true)}
        </div>
        <div className="font-mono-num mt-1 flex items-center justify-between text-[11px]">
          <span className={todayPositive ? 'text-emerald-400/90' : 'text-rose-400/90'}>
            日收益 {fmtPct(overview.todayReturnPct)}
          </span>
          <span className="text-slate-400">已结 {fmtUsd(overview.todayRealizedPnl, true)}</span>
        </div>
      </div>

      {/* Cumulative Net Profit */}
      <div className="rounded-xl border border-slate-800/90 bg-[#0f1522]/90 p-3.5 shadow-sm">
        <div className="flex items-center justify-between text-[11px] font-medium uppercase tracking-wider text-slate-400">
          <span>累计净收益</span>
          <BarChart3 className="h-3.5 w-3.5 text-indigo-400" />
        </div>
        <div
          className={`font-mono-num mt-1.5 text-xl font-bold ${
            cumPositive ? 'text-emerald-400' : 'text-rose-400'
          }`}
        >
          {fmtPct(overview.cumulativeReturnPct)}
        </div>
        <div className="font-mono-num mt-1 flex items-center justify-between text-[11px] text-slate-400">
          <span className={cumPositive ? 'text-emerald-300' : 'text-rose-300'}>
            {fmtUsd(overview.cumulativeNetProfit, true)}
          </span>
          <span>估测DD -{overview.portfolioMaxDrawdownPct.toFixed(1)}%</span>
        </div>
      </div>

      {/* Active Strategies */}
      <div className="rounded-xl border border-slate-800/90 bg-[#0f1522]/90 p-3.5 shadow-sm">
        <div className="flex items-center justify-between text-[11px] font-medium uppercase tracking-wider text-slate-400">
          <span>在线策略 / 持仓</span>
          <Activity className="h-3.5 w-3.5 text-cyan-400" />
        </div>
        <div className="font-mono-num mt-1.5 text-xl font-bold text-white">
          {overview.onlineStrategies}
          <span className="text-sm font-normal text-slate-400"> / {overview.totalStrategies}</span>
        </div>
        <div className="font-mono-num mt-1 flex items-center justify-between text-[11px] text-slate-400">
          <span>活跃持仓 {overview.openPositionsCount} 笔</span>
          <span>已平 {overview.totalClosedTrades.toLocaleString()}</span>
        </div>
      </div>

      {/* Average WinRate & PF */}
      <div className="rounded-xl border border-slate-800/90 bg-[#0f1522]/90 p-3.5 shadow-sm">
        <div className="flex items-center justify-between text-[11px] font-medium uppercase tracking-wider text-slate-400">
          <span>均值胜率 / 盈亏比</span>
          <TrendingUp className="h-3.5 w-3.5 text-violet-400" />
        </div>
        <div className="font-mono-num mt-1.5 text-xl font-bold text-white">
          {overview.averageWinRatePct.toFixed(1)}%
          <span className="ml-2 text-sm font-semibold text-cyan-300">
            PF {overview.averageProfitFactor.toFixed(2)}
          </span>
        </div>
        <div className="mt-1 text-[11px] text-slate-400">
          MQ 服务端权威结算口径
        </div>
      </div>

      {/* Zero Overnight Swap Audit */}
      <div
        className={`rounded-xl border p-3.5 shadow-sm ${
          swapClean
            ? 'border-emerald-500/30 bg-emerald-950/20'
            : 'border-amber-500/40 bg-amber-950/25'
        }`}
      >
        <div className="flex items-center justify-between text-[11px] font-medium uppercase tracking-wider text-slate-300">
          <span>零过夜仓息审计</span>
          {swapClean ? (
            <ShieldCheck className="h-4 w-4 text-emerald-400" />
          ) : (
            <AlertTriangle className="h-4 w-4 text-amber-400" />
          )}
        </div>
        <div
          className={`font-mono-num mt-1.5 text-xl font-bold ${
            swapClean ? 'text-emerald-400' : 'text-amber-300'
          }`}
        >
          {fmtUsd(overview.totalSwapPaid)}
        </div>
        <div className="mt-1 text-[11px] text-slate-300">
          {swapClean
            ? '全部策略零过夜合规'
            : `${overview.zeroSwapViolations} 个策略存在过夜仓息`}
        </div>
      </div>
    </div>
  );
};
