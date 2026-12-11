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
      .sort((a, b) => (sortDesc ? b[sortKey] - a[sortKey] : a[sortKey] - b[sortKey]));
  }, [strategies, search, symbolFilter, tagFilter, onlySwapAlerts, sortKey, sortDesc]);

  const handleSort = (key: SortKey) => {
    if (sortKey === key) setSortDesc((prev) => !prev);
    else {
      setSortKey(key);
      setSortDesc(true);
    }
  };

  const renderSortIcon = (key: SortKey) => {
    if (sortKey !== key) return <ArrowUpDown className="ml-1 inline h-3 w-3 opacity-35" />;
    return sortDesc ? (
      <ArrowDown className="ml-1 inline h-3 w-3 text-[#86D99F]" />
    ) : (
      <ArrowUp className="ml-1 inline h-3 w-3 text-[#86D99F]" />
    );
  };

  return (
    <div className="gm-panel overflow-hidden rounded-xl">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-[#22242A] px-3.5 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[#757E80]" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索 EA / 品种 / Login / Magic..."
              className="w-60 rounded-lg border border-[#262932] bg-[#0C0C0F] py-1.5 pr-3 pl-8 text-xs text-[#F0F5F5] placeholder-[#5D6466] focus:border-[#86D99F] focus:outline-none"
            />
          </div>

          <select
            value={symbolFilter}
            onChange={(e) => setSymbolFilter(e.target.value)}
            className="rounded-lg border border-[#262932] bg-[#0C0C0F] px-2.5 py-1.5 text-xs text-[#F0F5F5] focus:border-[#86D99F] focus:outline-none"
          >
            {symbols.map((sym) => (
              <option key={sym} value={sym}>
                {sym === 'ALL' ? '全部 CFD 品种' : sym}
              </option>
            ))}
          </select>

          <select
            value={tagFilter}
            onChange={(e) => setTagFilter(e.target.value)}
            className="rounded-lg border border-[#262932] bg-[#0C0C0F] px-2.5 py-1.5 text-xs text-[#F0F5F5] focus:border-[#86D99F] focus:outline-none"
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
            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition ${
              onlySwapAlerts
                ? 'border-[#F2C366]/60 bg-[#F2C366]/15 text-[#F2C366]'
                : 'border-[#262932] bg-[#0C0C0F] text-[#C4CCCC] hover:border-[#3A3E4A]'
            }`}
          >
            <AlertTriangle className="h-3.5 w-3.5" />
            仅看含仓息
          </button>
        </div>

        <div className="flex items-center gap-3">
          <span className="text-xs text-[#757E80]">
            显示 <span className="font-mono-num font-bold text-[#F0F5F5]">{filtered.length}</span> /{' '}
            {strategies.length} 个策略
          </span>
          <button
            type="button"
            onClick={onJumpToCompare}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#86D99F]/15 px-3 py-1.5 text-xs font-bold text-[#86D99F] ring-1 ring-[#86D99F]/40 transition hover:bg-[#86D99F] hover:text-[#0C0C0F]"
          >
            <GitCompare className="h-3.5 w-3.5" />
            对比已选曲线 ({selectedForCompare.length})
          </button>
        </div>
      </div>

      {/* Pure Obsidian Strategy Matrix */}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[1120px] border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-[#22242A] bg-[#111214] text-[10.5px] font-semibold uppercase tracking-wider text-[#757E80]">
              <th className="w-10 px-3 py-2.5 text-center">对比</th>
              <th className="px-3 py-2.5">策略名称 / MT5 账号 &amp; Magic</th>
              <th className="px-2.5 py-2.5">品种 / 周期</th>
              <th className="px-2.5 py-2.5 text-right">净值曲线</th>
              <th onClick={() => handleSort('todayPnl')} className="cursor-pointer px-2.5 py-2.5 text-right hover:text-white">
                今日盈亏{renderSortIcon('todayPnl')}
              </th>
              <th onClick={() => handleSort('returnPct')} className="cursor-pointer px-2.5 py-2.5 text-right hover:text-white">
                累计收益率{renderSortIcon('returnPct')}
              </th>
              <th onClick={() => handleSort('netProfit')} className="cursor-pointer px-2.5 py-2.5 text-right hover:text-white">
                累计净利{renderSortIcon('netProfit')}
              </th>
              <th onClick={() => handleSort('maxDrawdownPct')} className="cursor-pointer px-2.5 py-2.5 text-right hover:text-white">
                最大回撤{renderSortIcon('maxDrawdownPct')}
              </th>
              <th onClick={() => handleSort('winRatePct')} className="cursor-pointer px-2.5 py-2.5 text-right hover:text-white">
                胜率{renderSortIcon('winRatePct')}
              </th>
              <th onClick={() => handleSort('profitFactor')} className="cursor-pointer px-2.5 py-2.5 text-right hover:text-white">
                PF{renderSortIcon('profitFactor')}
              </th>
              <th onClick={() => handleSort('sharpeRatio')} className="cursor-pointer px-2.5 py-2.5 text-right hover:text-white">
                Sharpe{renderSortIcon('sharpeRatio')}
              </th>
              <th onClick={() => handleSort('totalTrades')} className="cursor-pointer px-2.5 py-2.5 text-right hover:text-white">
                成交/持仓{renderSortIcon('totalTrades')}
              </th>
              <th className="px-2.5 py-2.5 text-center">过夜审计</th>
              <th className="px-3 py-2.5 text-right">MQ 复盘</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#1E2027]">
            {filtered.map((s) => {
              const isSelected = selectedForCompare.includes(s.strategyId);
              const retPos = s.returnPct >= 0;
              const todayPos = s.todayPnl >= 0;
              return (
                <tr
                  key={s.strategyId}
                  onClick={() => onOpenStrategy(s.strategyId)}
                  className="group cursor-pointer transition hover:bg-[#1C1E23]"
                >
                  <td
                    className="px-3 py-2.5 text-center"
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleCompare(s.strategyId);
                    }}
                  >
                    <button type="button" className="text-[#757E80] transition hover:text-[#86D99F]">
                      {isSelected ? (
                        <CheckSquare className="h-4 w-4 text-[#86D99F]" />
                      ) : (
                        <Square className="h-4 w-4" />
                      )}
                    </button>
                  </td>

                  <td className="px-3 py-2.5">
                    <div className="flex items-center gap-2">
                      <span
                        className={`h-2 w-2 shrink-0 rounded-full ${
                          s.status === 'ONLINE'
                            ? 'bg-[#86D99F] shadow-[0_0_6px_#86D99F]'
                            : 'bg-[#F2C366]'
                        }`}
                      />
                      <div>
                        <div className="font-bold text-[#F0F5F5] group-hover:text-[#86D99F]">
                          {s.name}
                        </div>
                        <div className="font-mono-num mt-0.5 flex items-center gap-2 text-[10.5px] text-[#757E80]">
                          <span>Login {s.accountLogin}</span>
                          <span>·</span>
                          <span>{s.accountGroup}</span>
                          {s.magicNumber > 0 && (
                            <>
                              <span>·</span>
                              <span>Magic {s.magicNumber}</span>
                            </>
                          )}
                          <span className="rounded bg-[#23252C] px-1.5 py-0.2 text-[9.5px] text-[#C4CCCC]">
                            净值 {fmtUsd(s.equity)}
                          </span>
                        </div>
                      </div>
                    </div>
                  </td>

                  <td className="px-2.5 py-2.5">
                    <div className="font-mono-num font-bold text-[#F0F5F5]">{s.primarySymbol}</div>
                    <div className="font-mono-num text-[10.5px] text-[#757E80]">{s.timeframe}</div>
                  </td>

                  <td className="px-2.5 py-2.5">
                    <div className="flex justify-end">
                      <SparklineSvg data={s.sparkline} positive={retPos} />
                    </div>
                  </td>

                  <td className="font-mono-num px-2.5 py-2.5 text-right">
                    <div className={`font-bold ${todayPos ? 'text-[#86D99F]' : 'text-[#F26682]'}`}>
                      {fmtUsd(s.todayPnl, true)}
                    </div>
                    <div className="text-[10.5px] text-[#757E80]">{fmtPct(s.todayReturnPct)}</div>
                  </td>

                  <td className="font-mono-num px-2.5 py-2.5 text-right">
                    <span className={`inline-block rounded px-2 py-0.5 font-bold ${retPos ? 'gm-pill-green' : 'gm-pill-red'}`}>
                      {fmtPct(s.returnPct)}
                    </span>
                  </td>

                  <td className={`font-mono-num px-2.5 py-2.5 text-right font-bold ${s.netProfit >= 0 ? 'text-[#86D99F]' : 'text-[#F26682]'}`}>
                    {fmtUsd(s.netProfit, true)}
                  </td>

                  <td className="font-mono-num px-2.5 py-2.5 text-right">
                    <div className="text-[#F26682]">-{s.maxDrawdownPct.toFixed(2)}%</div>
                    <div className="text-[10px] text-[#757E80]">-{fmtUsd(s.maxDrawdownUsd)}</div>
                  </td>

                  <td className="font-mono-num px-2.5 py-2.5 text-right text-[#F0F5F5]">
                    {s.winRatePct.toFixed(1)}%
                  </td>

                  <td className="font-mono-num px-2.5 py-2.5 text-right">
                    <span className={s.profitFactor >= 1.3 ? 'font-bold text-[#86D99F]' : s.profitFactor >= 1.0 ? 'text-[#F0F5F5]' : 'text-[#F26682]'}>
                      {s.profitFactor.toFixed(2)}
                    </span>
                  </td>

                  <td className="font-mono-num px-2.5 py-2.5 text-right text-[#C4CCCC]">
                    {s.sharpeRatio.toFixed(2)}
                  </td>

                  <td className="font-mono-num px-2.5 py-2.5 text-right">
                    <div className="text-[#F0F5F5]">{s.totalTrades} 笔</div>
                    {s.openPositionsCount > 0 ? (
                      <div className="text-[10px] text-[#86D99F]">{s.openPositionsCount} 持仓中</div>
                    ) : s.totalTrades === 0 ? (
                      <div className="text-[10px] text-[#757E80]">等待实盘下单</div>
                    ) : (
                      <div className="text-[10px] text-[#5D6466]">空仓</div>
                    )}
                  </td>

                  <td className="px-2.5 py-2.5 text-center whitespace-nowrap">
                    {s.zeroOvernightCompliant ? (
                      <span className="gm-pill-green inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-bold">
                        <ShieldCheck className="h-3 w-3" /> 零仓息
                      </span>
                    ) : (
                      <span className="gm-pill-yellow inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-bold">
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
                      className="inline-flex items-center gap-1 rounded-md border border-[#2C303A] bg-[#1C1E23] px-2.5 py-1 text-[11px] font-bold text-[#86D99F] transition hover:border-[#86D99F] hover:bg-[#86D99F] hover:text-[#0C0C0F]"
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
