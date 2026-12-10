import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  CandlestickChart,
  CheckSquare,
  GitCompare,
  Search,
  ShieldCheck,
  Square,
} from 'lucide-react';
import type { StrategySummaryDto } from '../types/quant';
import { fmtPct, fmtUsd } from '../lib/format';
import { SparklineSvg } from './SparklineSvg';

type SortKey =
  | 'returnPct'
  | 'todayPnl'
  | 'netProfit'
  | 'maxDrawdownPct'
  | 'winRatePct'
  | 'profitFactor'
  | 'sharpeRatio'
  | 'totalTrades';

interface StrategyLeaderboardProps {
  strategies: StrategySummaryDto[];
  selectedForCompare: string[];
  onToggleCompare: (strategyId: string) => void;
  onOpenStrategy: (strategyId: string) => void;
  onJumpToCompare: () => void;
}

export const StrategyLeaderboard: React.FC<StrategyLeaderboardProps> = ({
  strategies,
  selectedForCompare,
  onToggleCompare,
  onOpenStrategy,
  onJumpToCompare,
}) => {
  const [search, setSearch] = useState('');
  const [symbolFilter, setSymbolFilter] = useState('ALL');
  const [tagFilter, setTagFilter] = useState('ALL');
  const [onlySwapAlerts, setOnlySwapAlerts] = useState(false);
  const [sortKey, setSortKey] = useState<SortKey>('returnPct');
  const [sortDesc, setSortDesc] = useState(true);

  const symbols = useMemo(
    () => ['ALL', ...Array.from(new Set(strategies.map((s) => s.primarySymbol))).sort()],
    [strategies],
  );
  const tags = useMemo(
    () => ['ALL', ...Array.from(new Set(strategies.map((s) => s.tag))).sort()],
    [strategies],
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return strategies
      .filter((s) => {
        if (symbolFilter !== 'ALL' && s.primarySymbol !== symbolFilter) return false;
        if (tagFilter !== 'ALL' && s.tag !== tagFilter) return false;
        if (onlySwapAlerts && s.zeroOvernightCompliant) return false;
        if (!q) return true;
        return (
          s.name.toLowerCase().includes(q) ||
          s.strategyId.toLowerCase().includes(q) ||
          s.primarySymbol.toLowerCase().includes(q) ||
          String(s.accountLogin).includes(q) ||
          String(s.magicNumber).includes(q)
        );
      })
      .sort((a, b) => {
        const av = a[sortKey];
        const bv = b[sortKey];
        return sortDesc ? bv - av : av - bv;
      });
  }, [strategies, search, symbolFilter, tagFilter, onlySwapAlerts, sortKey, sortDesc]);

  const handleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDesc((prev) => !prev);
    } else {
      setSortKey(key);
      setSortDesc(true);
    }
  };

  const renderSortIcon = (key: SortKey) => {
    if (sortKey !== key) return <ArrowUpDown className="ml-1 inline h-3 w-3 opacity-40" />;
    return sortDesc ? (
      <ArrowDown className="ml-1 inline h-3 w-3 text-cyan-400" />
    ) : (
      <ArrowUp className="ml-1 inline h-3 w-3 text-cyan-400" />
    );
  };

  return (
    <div className="rounded-xl border border-slate-800/90 bg-[#0f1522]/90 shadow-lg">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/80 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索策略名 / 品种 / Login / Magic..."
              className="w-64 rounded-lg border border-slate-700/80 bg-[#090d16] py-1.5 pr-3 pl-8 text-xs text-slate-100 placeholder-slate-500 focus:border-cyan-500 focus:outline-none"
            />
          </div>

          <select
            value={symbolFilter}
            onChange={(e) => setSymbolFilter(e.target.value)}
            className="rounded-lg border border-slate-700/80 bg-[#090d16] px-2.5 py-1.5 text-xs text-slate-200 focus:border-cyan-500 focus:outline-none"
          >
            {symbols.map((sym) => (
              <option key={sym} value={sym}>
                {sym === 'ALL' ? '全部品种' : sym}
              </option>
            ))}
          </select>

          <select
            value={tagFilter}
            onChange={(e) => setTagFilter(e.target.value)}
            className="rounded-lg border border-slate-700/80 bg-[#090d16] px-2.5 py-1.5 text-xs text-slate-200 focus:border-cyan-500 focus:outline-none"
          >
            {tags.map((t) => (
              <option key={t} value={t}>
                {t === 'ALL' ? '全部策略类型' : t}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => setOnlySwapAlerts((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
              onlySwapAlerts
                ? 'border-amber-500/70 bg-amber-500/15 text-amber-300'
                : 'border-slate-700/80 bg-[#090d16] text-slate-300 hover:border-slate-600'
            }`}
          >
            <AlertTriangle className="h-3.5 w-3.5" />
            仅看含仓息策略
          </button>
        </div>

        <div className="flex items-center gap-3">
          <span className="text-xs text-slate-400">
            显示 <span className="font-mono-num font-semibold text-slate-200">{filtered.length}</span> /{' '}
            {strategies.length} 个策略
          </span>
          <button
            type="button"
            onClick={onJumpToCompare}
            className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-500/15 px-3 py-1.5 text-xs font-semibold text-cyan-300 ring-1 ring-cyan-500/40 transition hover:bg-cyan-500/25"
          >
            <GitCompare className="h-3.5 w-3.5" />
            对比已选曲线 ({selectedForCompare.length})
          </button>
        </div>
      </div>

      {/* High-density Multi-Strategy Matrix Table (scales smoothly to 100+ strategies) */}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[1160px] border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-slate-800/90 bg-[#0b101b]/90 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              <th className="w-10 px-3 py-2.5 text-center">对比</th>
              <th className="px-3 py-2.5">策略名称 / MT5 账号 &amp; Magic</th>
              <th className="px-2.5 py-2.5">品种 / 周期</th>
              <th className="px-2.5 py-2.5 text-right">净值曲线</th>
              <th
                onClick={() => handleSort('todayPnl')}
                className="cursor-pointer px-2.5 py-2.5 text-right hover:text-white"
              >
                今日盈亏{renderSortIcon('todayPnl')}
              </th>
              <th
                onClick={() => handleSort('returnPct')}
                className="cursor-pointer px-2.5 py-2.5 text-right hover:text-white"
              >
                累计收益率{renderSortIcon('returnPct')}
              </th>
              <th
                onClick={() => handleSort('netProfit')}
                className="cursor-pointer px-2.5 py-2.5 text-right hover:text-white"
              >
                累计净利{renderSortIcon('netProfit')}
              </th>
              <th
                onClick={() => handleSort('maxDrawdownPct')}
                className="cursor-pointer px-2.5 py-2.5 text-right hover:text-white"
              >
                最大回撤{renderSortIcon('maxDrawdownPct')}
              </th>
              <th
                onClick={() => handleSort('winRatePct')}
                className="cursor-pointer px-2.5 py-2.5 text-right hover:text-white"
              >
                胜率{renderSortIcon('winRatePct')}
              </th>
              <th
                onClick={() => handleSort('profitFactor')}
                className="cursor-pointer px-2.5 py-2.5 text-right hover:text-white"
              >
                盈亏比 PF{renderSortIcon('profitFactor')}
              </th>
              <th
                onClick={() => handleSort('sharpeRatio')}
                className="cursor-pointer px-2.5 py-2.5 text-right hover:text-white"
              >
                Sharpe{renderSortIcon('sharpeRatio')}
              </th>
              <th
                onClick={() => handleSort('totalTrades')}
                className="cursor-pointer px-2.5 py-2.5 text-right hover:text-white"
              >
                成交/持仓{renderSortIcon('totalTrades')}
              </th>
              <th className="px-2.5 py-2.5 text-center">过夜审计</th>
              <th className="px-3 py-2.5 text-right">K线复盘</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/60">
            {filtered.map((s) => {
              const isSelected = selectedForCompare.includes(s.strategyId);
              const retPos = s.returnPct >= 0;
              const todayPos = s.todayPnl >= 0;
              return (
                <tr
                  key={s.strategyId}
                  onClick={() => onOpenStrategy(s.strategyId)}
                  className="group cursor-pointer transition hover:bg-slate-800/45"
                >
                  <td
                    className="px-3 py-2.5 text-center"
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleCompare(s.strategyId);
                    }}
                  >
                    <button
                      type="button"
                      className="text-slate-400 transition hover:text-cyan-400"
                      title="加入多策略对比"
                    >
                      {isSelected ? (
                        <CheckSquare className="h-4 w-4 text-cyan-400" />
                      ) : (
                        <Square className="h-4 w-4" />
                      )}
                    </button>
                  </td>

                  <td className="px-3 py-2.5">
                    <div className="flex items-center gap-2">
                      <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(16,185,129,0.8)]" />
                      <div>
                        <div className="font-semibold text-slate-100 group-hover:text-cyan-300">
                          {s.name}
                        </div>
                        <div className="font-mono-num mt-0.5 flex items-center gap-2 text-[11px] text-slate-400">
                          <span>Login {s.accountLogin}</span>
                          <span>•</span>
                          <span>Magic {s.magicNumber}</span>
                          <span className="rounded bg-slate-800 px-1.5 py-0.2 text-[10px] text-slate-300">
                            {s.tag}
                          </span>
                        </div>
                      </div>
                    </div>
                  </td>

                  <td className="px-2.5 py-2.5">
                    <div className="font-mono-num font-semibold text-slate-200">{s.primarySymbol}</div>
                    <div className="font-mono-num text-[11px] text-slate-400">{s.timeframe}</div>
                  </td>

                  <td className="px-2.5 py-2.5">
                    <div className="flex justify-end">
                      <SparklineSvg data={s.sparkline} positive={retPos} />
                    </div>
                  </td>

                  <td className="font-mono-num px-2.5 py-2.5 text-right">
                    <div className={`font-semibold ${todayPos ? 'text-emerald-400' : 'text-rose-400'}`}>
                      {fmtUsd(s.todayPnl, true)}
                    </div>
                    <div className="text-[11px] text-slate-400">{fmtPct(s.todayReturnPct)}</div>
                  </td>

                  <td className="font-mono-num px-2.5 py-2.5 text-right">
                    <span
                      className={`inline-block rounded-md px-2 py-0.5 font-semibold ${
                        retPos
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : 'bg-rose-500/15 text-rose-300'
                      }`}
                    >
                      {fmtPct(s.returnPct)}
                    </span>
                  </td>

                  <td
                    className={`font-mono-num px-2.5 py-2.5 text-right font-semibold ${
                      s.netProfit >= 0 ? 'text-emerald-300' : 'text-rose-300'
                    }`}
                  >
                    {fmtUsd(s.netProfit, true)}
                  </td>

                  <td className="font-mono-num px-2.5 py-2.5 text-right">
                    <div className="text-rose-400">-{s.maxDrawdownPct.toFixed(2)}%</div>
                    <div className="text-[11px] text-slate-500">-{fmtUsd(s.maxDrawdownUsd)}</div>
                  </td>

                  <td className="font-mono-num px-2.5 py-2.5 text-right text-slate-200">
                    {s.winRatePct.toFixed(1)}%
                  </td>

                  <td className="font-mono-num px-2.5 py-2.5 text-right">
                    <span
                      className={
                        s.profitFactor >= 1.3
                          ? 'font-semibold text-emerald-400'
                          : s.profitFactor >= 1.0
                            ? 'text-slate-200'
                            : 'text-rose-400'
                      }
                    >
                      {s.profitFactor.toFixed(2)}
                    </span>
                  </td>

                  <td className="font-mono-num px-2.5 py-2.5 text-right text-slate-200">
                    {s.sharpeRatio.toFixed(2)}
                  </td>

                  <td className="font-mono-num px-2.5 py-2.5 text-right">
                    <div className="text-slate-200">{s.totalTrades}</div>
                    {s.openPositionsCount > 0 ? (
                      <div className="text-[10px] text-cyan-400">{s.openPositionsCount} 持仓中</div>
                    ) : (
                      <div className="text-[10px] text-slate-500">空仓</div>
                    )}
                  </td>

                  <td className="px-2.5 py-2.5 text-center">
                    {s.zeroOvernightCompliant ? (
                      <span
                        title="零过夜仓息 ($0.00)"
                        className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-400"
                      >
                        <ShieldCheck className="h-3 w-3" /> 零仓息
                      </span>
                    ) : (
                      <span
                        title={`存在过夜仓息: ${fmtUsd(s.totalSwap)}`}
                        className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-300"
                      >
                        <AlertTriangle className="h-3 w-3" /> {fmtUsd(s.totalSwap)}
                      </span>
                    )}
                  </td>

                  <td className="px-3 py-2.5 text-right">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenStrategy(s.strategyId);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-700/80 bg-slate-800/70 px-2.5 py-1 text-[11px] font-medium text-cyan-300 transition hover:border-cyan-500/70 hover:bg-cyan-500/15"
                    >
                      <CandlestickChart className="h-3.5 w-3.5" />
                      K线/订单
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};
