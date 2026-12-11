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
      <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-6">
        {Array.from({ length: 6 }).map((_, idx) => (
          <div
            key={idx}
            className="h-[88px] animate-pulse rounded-xl border border-[#22242A] bg-[#15161A]"
          />
        ))}
      </div>
    );
  }

  const todayPositive = overview.todayTotalPnl >= 0;
  const cumPositive = overview.cumulativeNetProfit >= 0;
  const swapClean = overview.zeroSwapViolations === 0;

  return (
    <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-6">
      <div className="gm-panel rounded-xl p-3">
        <div className="flex items-center justify-between text-[10.5px] font-semibold uppercase tracking-wider text-[#757E80]">
          <span>组合总净值 AUM</span>
          <DollarSign className="h-3.5 w-3.5 text-[#86D99F]" />
        </div>
        <div className="font-mono-num mt-1.5 text-lg font-extrabold text-[#F0F5F5]">
          {fmtCompactUsd(overview.totalEquity)}
        </div>
        <div className="font-mono-num mt-1 flex items-center justify-between text-[10.5px] text-[#757E80]">
          <span>初始 {fmtCompactUsd(overview.totalInitialCapital)}</span>
          <span className={overview.totalFloatingPnl >= 0 ? 'text-[#86D99F]' : 'text-[#F26682]'}>
            浮盈 {fmtUsd(overview.totalFloatingPnl, true)}
          </span>
        </div>
      </div>

      <div className="gm-panel rounded-xl p-3">
        <div className="flex items-center justify-between text-[10.5px] font-semibold uppercase tracking-wider text-[#757E80]">
          <span>今日盈亏 (含浮盈)</span>
          <TrendingUp className={`h-3.5 w-3.5 ${todayPositive ? 'text-[#86D99F]' : 'text-[#F26682]'}`} />
        </div>
        <div className={`font-mono-num mt-1.5 text-lg font-extrabold ${todayPositive ? 'text-[#86D99F]' : 'text-[#F26682]'}`}>
          {fmtUsd(overview.todayTotalPnl, true)}
        </div>
        <div className="font-mono-num mt-1 flex items-center justify-between text-[10.5px]">
          <span className={todayPositive ? 'text-[#86D99F]' : 'text-[#F26682]'}>
            日收益 {fmtPct(overview.todayReturnPct)}
          </span>
          <span className="text-[#757E80]">已结 {fmtUsd(overview.todayRealizedPnl, true)}</span>
        </div>
      </div>

      <div className="gm-panel rounded-xl p-3">
        <div className="flex items-center justify-between text-[10.5px] font-semibold uppercase tracking-wider text-[#757E80]">
          <span>累计净收益</span>
          <BarChart3 className="h-3.5 w-3.5 text-[#F2C366]" />
        </div>
        <div className={`font-mono-num mt-1.5 text-lg font-extrabold ${cumPositive ? 'text-[#86D99F]' : 'text-[#F26682]'}`}>
          {fmtPct(overview.cumulativeReturnPct)}
        </div>
        <div className="font-mono-num mt-1 flex items-center justify-between text-[10.5px] text-[#757E80]">
          <span className={cumPositive ? 'text-[#86D99F]' : 'text-[#F26682]'}>
            {fmtUsd(overview.cumulativeNetProfit, true)}
          </span>
          <span>回撤 -{overview.portfolioMaxDrawdownPct.toFixed(1)}%</span>
        </div>
      </div>

      <div className="gm-panel rounded-xl p-3">
        <div className="flex items-center justify-between text-[10.5px] font-semibold uppercase tracking-wider text-[#757E80]">
          <span>在线 EA / 持仓</span>
          <Activity className="h-3.5 w-3.5 text-[#86D99F]" />
        </div>
        <div className="font-mono-num mt-1.5 text-lg font-extrabold text-[#F0F5F5]">
          {overview.onlineStrategies}
          <span className="text-xs font-normal text-[#757E80]"> / {overview.totalStrategies}</span>
        </div>
        <div className="font-mono-num mt-1 flex items-center justify-between text-[10.5px] text-[#757E80]">
          <span>在途持仓 {overview.openPositionsCount} 笔</span>
          <span>已平 {overview.totalClosedTrades.toLocaleString()}</span>
        </div>
      </div>

      <div className="gm-panel rounded-xl p-3">
        <div className="flex items-center justify-between text-[10.5px] font-semibold uppercase tracking-wider text-[#757E80]">
          <span>均值胜率 / PF</span>
          <TrendingUp className="h-3.5 w-3.5 text-[#C4CCCC]" />
        </div>
        <div className="font-mono-num mt-1.5 text-lg font-extrabold text-[#F0F5F5]">
          {overview.averageWinRatePct.toFixed(1)}%
          <span className="ml-2 text-xs font-bold text-[#86D99F]">
            PF {overview.averageProfitFactor.toFixed(2)}
          </span>
        </div>
        <div className="mt-1 text-[10.5px] text-[#757E80]">MQ 服务端权威结算口径</div>
      </div>

      <div
        className={`rounded-xl border p-3 ${
          swapClean
            ? 'border-[#86D99F]/35 bg-[#121D18]'
            : 'border-[#F2C366]/40 bg-[#1F1A12]'
        }`}
      >
        <div className="flex items-center justify-between text-[10.5px] font-semibold uppercase tracking-wider text-[#C4CCCC]">
          <span>零过夜仓息审计</span>
          {swapClean ? (
            <ShieldCheck className="h-4 w-4 text-[#86D99F]" />
          ) : (
            <AlertTriangle className="h-4 w-4 text-[#F2C366]" />
          )}
        </div>
        <div className={`font-mono-num mt-1.5 text-lg font-extrabold ${swapClean ? 'text-[#86D99F]' : 'text-[#F2C366]'}`}>
          {fmtUsd(overview.totalSwapPaid)}
        </div>
        <div className="mt-1 text-[10.5px] text-[#C4CCCC]">
          {swapClean ? '全部策略零过夜合规' : `${overview.zeroSwapViolations} 个策略存在过夜仓息`}
        </div>
      </div>
    </div>
  );
};
