import React, { useMemo, useState } from 'react';
import { AlertTriangle, ArrowDown, ArrowUp, ArrowUpDown, CandlestickChart, CheckSquare, GitCompare, Search, ShieldCheck, Square } from 'lucide-react';
import { useAuth } from '../../auth/AuthContext';
import { fmtNum, fmtPct, fmtUsd, pnlClass } from '../../lib/format';
import type { StrategySummaryDto } from '../../types/quant';
import { EmptyState } from '../ui/QueryState';
import { SparklineSvg } from '../ui/SparklineSvg';
import { fmtProfitFactor, fmtRatio, fmtWinRate, isBrokerTestGroup, MAX_COMPARE, profitFactorClass, strategyStatusMeta } from './monitorFormat';

type SortKey =
  | 'todayPnl'
  | 'returnPct'
  | 'netProfit'
  | 'maxDrawdownPct'
  | 'winRatePct'
  | 'profitFactor'
  | 'sharpeRatio'
  | 'totalTrades'
  | 'totalSwap';

interface StrategyLeaderboardProps {
  strategies: StrategySummaryDto[];
  compareIds: string[];
  onToggleCompare: (strategyId: string) => void;
  onOpenStrategy: (strategyId: string) => void;
  onJumpToCompare: () => void;
}

const ALL = '__all__';
const DOT_CLASS = { ok: 'bg-[#86D99F]', warn: 'bg-[#F2C366]', danger: 'bg-[#F26682]', neutral: 'bg-[#757E80]' } as const;
const SELECT_CLASS =
  'rounded-lg border border-[#262932] bg-[#0C0C0F] px-2.5 py-1.5 text-xs text-[#F0F5F5] focus:border-[#86D99F] focus:outline-none';

const SortHeader: React.FC<{
  label: string;
  column: SortKey;
  sortKey: SortKey;
  desc: boolean;
  onSort: (key: SortKey) => void;
}> = ({ label, column, sortKey, desc, onSort }) => {
  const active = sortKey === column;
  return (
    <th scope="col" aria-sort={active ? (desc ? 'descending' : 'ascending') : 'none'} className="px-2.5 py-2 text-right">
      <button
        type="button"
        onClick={() => onSort(column)}
        className={`inline-flex items-center gap-0.5 font-semibold whitespace-nowrap transition hover:text-[#F0F5F5] ${active ? 'text-[#F0F5F5]' : ''}`}
      >
        {label}
        {!active ? (
          <ArrowUpDown className="h-3 w-3 opacity-35" aria-hidden="true" />
        ) : desc ? (
          <ArrowDown className="h-3 w-3 text-[#86D99F]" aria-hidden="true" />
        ) : (
          <ArrowUp className="h-3 w-3 text-[#86D99F]" aria-hidden="true" />
        )}
      </button>
    </th>
  );
};

/** Sortable, filterable list of the strategy accounts visible to the user. */
export const StrategyLeaderboard: React.FC<StrategyLeaderboardProps> = ({
  strategies,
  compareIds,
  onToggleCompare,
  onOpenStrategy,
  onJumpToCompare,
}) => {
  const { isAdmin } = useAuth();
  const [search, setSearch] = useState('');
  const [symbolFilter, setSymbolFilter] = useState(ALL);
  const [tagFilter, setTagFilter] = useState(ALL);
  const [onlySwap, setOnlySwap] = useState(false);
  const [sortKey, setSortKey] = useState<SortKey>('returnPct');
  const [sortDesc, setSortDesc] = useState(true);

  const symbols = useMemo(() => Array.from(new Set(strategies.map((s) => s.primarySymbol).filter(Boolean))).sort(), [strategies]);
  const tags = useMemo(() => Array.from(new Set(strategies.map((s) => s.tag).filter(Boolean))).sort(), [strategies]);
  // A filter value that no longer exists (strategy removed) must not hide everything.
  const symbolValue = symbolFilter === ALL || symbols.includes(symbolFilter) ? symbolFilter : ALL;
  const tagValue = tagFilter === ALL || tags.includes(tagFilter) ? tagFilter : ALL;

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const matches = (s: StrategySummaryDto) => {
      if (!q) return true;
      const fields = [s.name, s.primarySymbol, s.tag];
      // Account identifiers are only shown to (and searchable by) administrators.
      if (isAdmin) fields.push(String(s.accountLogin), String(s.magicNumber), s.accountGroup);
      return fields.some((f) => (f ?? '').toLowerCase().includes(q));
    };
    return strategies
      .filter(
        (s) =>
          (symbolValue === ALL || s.primarySymbol === symbolValue) &&
          (tagValue === ALL || s.tag === tagValue) &&
          (!onlySwap || !s.zeroOvernightCompliant) &&
          matches(s),
      )
      .sort((a, b) => {
        const diff = sortDesc ? b[sortKey] - a[sortKey] : a[sortKey] - b[sortKey];
        return diff || a.name.localeCompare(b.name) || a.strategyId.localeCompare(b.strategyId);
      });
  }, [strategies, search, symbolValue, tagValue, onlySwap, sortKey, sortDesc, isAdmin]);

  const onSort = (key: SortKey) => {
    if (key === sortKey) setSortDesc((d) => !d);
    else {
      setSortKey(key);
      setSortDesc(true);
    }
  };
  const clearFilters = () => {
    setSearch('');
    setSymbolFilter(ALL);
    setTagFilter(ALL);
    setOnlySwap(false);
  };
  const full = compareIds.length >= MAX_COMPARE;
  const sortProps = { sortKey, desc: sortDesc, onSort };

  return (
    <div className="tx-panel overflow-hidden rounded-xl">
      <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-[#22242A] px-3.5 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[#757E80]" aria-hidden="true" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="搜索策略"
              placeholder={isAdmin ? '搜索名称 / 品种 / 标签 / 账号 / Magic' : '搜索名称 / 品种 / 标签'}
              className="w-64 rounded-lg border border-[#262932] bg-[#0C0C0F] py-1.5 pr-3 pl-8 text-xs text-[#F0F5F5] placeholder-[#5D6466] focus:border-[#86D99F] focus:outline-none"
            />
          </div>
          <select aria-label="按品种筛选" value={symbolValue} onChange={(e) => setSymbolFilter(e.target.value)} className={SELECT_CLASS}>
            <option value={ALL}>全部品种</option>
            {symbols.map((sym) => (
              <option key={sym} value={sym}>
                {sym}
              </option>
            ))}
          </select>
          <select aria-label="按标签筛选" value={tagValue} onChange={(e) => setTagFilter(e.target.value)} className={SELECT_CLASS}>
            <option value={ALL}>全部标签</option>
            {tags.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
          <button
            type="button"
            aria-pressed={onlySwap}
            onClick={() => setOnlySwap((v) => !v)}
            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition ${
              onlySwap ? 'border-[#F2C366]/60 bg-[#F2C366]/15 text-[#F2C366]' : 'border-[#262932] bg-[#0C0C0F] text-[#C4CCCC] hover:border-[#3A3E4A]'
            }`}
          >
            <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" /> 仅看产生隔夜利息
          </button>
        </div>
        <div className="flex items-center gap-3">
          <span className="text-xs text-[#757E80]">
            显示 <span className="font-mono-num font-bold text-[#F0F5F5]">{rows.length}</span> / {strategies.length} 个策略
          </span>
          <button
            type="button"
            onClick={onJumpToCompare}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#86D99F]/15 px-3 py-1.5 text-xs font-bold text-[#86D99F] ring-1 ring-[#86D99F]/40 transition hover:bg-[#86D99F] hover:text-[#0C0C0F]"
          >
            <GitCompare className="h-3.5 w-3.5" aria-hidden="true" /> 对比已选 ({compareIds.length})
          </button>
        </div>
      </div>

      {rows.length === 0 ? (
        <EmptyState
          title="没有符合条件的策略"
          description="调整搜索词或筛选条件后再试。"
          action={
            <button type="button" onClick={clearFilters} className="rounded-lg border border-[#2A2D36] px-3 py-1.5 text-xs font-bold text-[#C4CCCC] hover:border-[#86D99F] hover:text-[#86D99F]">
              清除筛选
            </button>
          }
        />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1180px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[#22242A] bg-[#111214] text-[10.5px] tracking-wider text-[#757E80]">
                <th scope="col" className="w-10 px-3 py-2 text-center font-semibold">对比</th>
                <th scope="col" className="px-3 py-2 font-semibold">策略{isAdmin ? ' / 账号' : ''}</th>
                <th scope="col" className="px-2.5 py-2 font-semibold">品种 / 周期</th>
                <th scope="col" className="px-2.5 py-2 text-right font-semibold">净值走势</th>
                <SortHeader label="今日盈亏 (UTC)" column="todayPnl" {...sortProps} />
                <SortHeader label="累计收益" column="returnPct" {...sortProps} />
                <SortHeader label="累计净利" column="netProfit" {...sortProps} />
                <SortHeader label="最大回撤" column="maxDrawdownPct" {...sortProps} />
                <SortHeader label="胜率" column="winRatePct" {...sortProps} />
                <SortHeader label="盈亏比" column="profitFactor" {...sortProps} />
                <SortHeader label="夏普" column="sharpeRatio" {...sortProps} />
                <SortHeader label="成交 / 持仓" column="totalTrades" {...sortProps} />
                <SortHeader label="隔夜利息" column="totalSwap" {...sortProps} />
                <th scope="col" className="px-3 py-2 text-right font-semibold">详情</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1E2027]">
              {rows.map((s) => {
                const selected = compareIds.includes(s.strategyId);
                const status = strategyStatusMeta(s.status);
                const trades = s.totalTrades;
                return (
                  <tr key={s.strategyId} onClick={() => onOpenStrategy(s.strategyId)} className="group cursor-pointer transition hover:bg-[#1C1E23]">
                    <td className="px-3 py-2 text-center">
                      <button
                        type="button"
                        aria-pressed={selected}
                        aria-label={selected ? `将 ${s.name} 移出对比` : `将 ${s.name} 加入对比`}
                        title={!selected && full ? `最多同时对比 ${MAX_COMPARE} 个策略` : undefined}
                        disabled={!selected && full}
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleCompare(s.strategyId);
                        }}
                        className="text-[#757E80] transition hover:text-[#86D99F] disabled:cursor-not-allowed disabled:opacity-30"
                      >
                        {selected ? <CheckSquare className="h-4 w-4 text-[#86D99F]" /> : <Square className="h-4 w-4" />}
                      </button>
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex items-center gap-2">
                        <span className={`h-2 w-2 shrink-0 rounded-full ${DOT_CLASS[status.tone]}`} title={status.label} aria-hidden="true" />
                        <span className="sr-only">{status.label}</span>
                        <div className="min-w-0">
                          <div className="max-w-[260px] truncate font-bold text-[#F0F5F5] group-hover:text-[#86D99F]">{s.name}</div>
                          <div className="font-mono-num mt-0.5 flex flex-wrap items-center gap-x-2 text-[10.5px] text-[#757E80]">
                            {isAdmin && (
                              <>
                                <span>账号 {s.accountLogin}</span>
                                {s.accountGroup && <span>{s.accountGroup}</span>}
                                {s.magicNumber > 0 && <span>Magic {s.magicNumber}</span>}
                              </>
                            )}
                            {s.tag && <span className="font-sans">{s.tag}</span>}
                            {isBrokerTestGroup(s.accountGroup) && <span className="font-sans text-[#F2C366]">券商测试组</span>}
                            <span className="rounded bg-[#23252C] px-1.5 text-[9.5px] text-[#C4CCCC]">净值 {fmtUsd(s.equity)}</span>
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="px-2.5 py-2">
                      <div className="font-mono-num font-bold text-[#F0F5F5]">{s.primarySymbol || '—'}</div>
                      <div className="font-mono-num text-[10.5px] text-[#757E80]">{s.timeframe || '—'}</div>
                    </td>
                    <td className="px-2.5 py-2">
                      <div className="flex justify-end">
                        <SparklineSvg data={s.sparkline} positive={s.returnPct >= 0} />
                      </div>
                    </td>
                    <td
                      className="font-mono-num px-2.5 py-2 text-right"
                      title={s.todayPnlAvailable === false ? '存在隔夜持仓且缺少今日日初净值基准，暂不计算今日盈亏' : undefined}
                    >
                      {s.todayPnlAvailable === false ? (
                        <>
                          <div className="font-bold text-[#757E80]">—</div>
                          <div className="font-sans text-[10px] text-[#5D6466]">缺日初基准</div>
                        </>
                      ) : (
                        <>
                          <div className={`font-bold ${pnlClass(s.todayPnl)}`}>{fmtUsd(s.todayPnl, true)}</div>
                          <div className={`text-[10.5px] ${pnlClass(s.todayReturnPct)}`}>{fmtPct(s.todayReturnPct)}</div>
                        </>
                      )}
                    </td>
                    <td className="font-mono-num px-2.5 py-2 text-right">
                      <span
                        className={`inline-block rounded px-2 py-0.5 font-bold ${
                          s.returnPct > 0 ? 'tx-pill-green' : s.returnPct < 0 ? 'tx-pill-red' : 'bg-[#23252C] text-[#C4CCCC]'
                        }`}
                      >
                        {fmtPct(s.returnPct)}
                      </span>
                    </td>
                    <td className={`font-mono-num px-2.5 py-2 text-right font-bold ${pnlClass(s.netProfit)}`}>{fmtUsd(s.netProfit, true)}</td>
                    <td className="font-mono-num px-2.5 py-2 text-right">
                      {s.maxDrawdownPct > 0 ? (
                        <>
                          <div className="text-[#F26682]">-{fmtNum(s.maxDrawdownPct, 2)}%</div>
                          <div className="text-[10px] text-[#757E80]">-{fmtUsd(s.maxDrawdownUsd)}</div>
                        </>
                      ) : (
                        <div className="text-[#C4CCCC]">0.00%</div>
                      )}
                    </td>
                    <td className="font-mono-num px-2.5 py-2 text-right text-[#F0F5F5]">{fmtWinRate(s.winRatePct, trades)}</td>
                    <td className={`font-mono-num px-2.5 py-2 text-right ${profitFactorClass(s.profitFactor, trades)}`}>
                      {fmtProfitFactor(s.profitFactor, trades)}
                    </td>
                    <td className="font-mono-num px-2.5 py-2 text-right text-[#C4CCCC]">{fmtRatio(s.sharpeRatio, trades)}</td>
                    <td className="font-mono-num px-2.5 py-2 text-right">
                      <div className="text-[#F0F5F5]">{trades} 笔</div>
                      <div className={`text-[10px] ${s.openPositionsCount > 0 ? 'text-[#54ADFF]' : 'text-[#5D6466]'}`}>
                        {s.openPositionsCount > 0 ? `${s.openPositionsCount} 笔持仓` : trades === 0 ? '暂无成交' : '空仓'}
                      </div>
                    </td>
                    <td className="px-2.5 py-2 text-right whitespace-nowrap">
                      {s.zeroOvernightCompliant ? (
                        <span className="tx-pill-green inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-bold" title="未产生隔夜利息">
                          <ShieldCheck className="h-3 w-3" aria-hidden="true" /> 无
                        </span>
                      ) : (
                        <span className="tx-pill-yellow font-mono-num inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-bold">
                          <AlertTriangle className="h-3 w-3" aria-hidden="true" /> {fmtUsd(s.totalSwap, true)}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenStrategy(s.strategyId);
                        }}
                        className="inline-flex items-center gap-1 rounded-md border border-[#2C303A] bg-[#1C1E23] px-2.5 py-1 text-[11px] font-bold text-[#86D99F] transition hover:border-[#86D99F] hover:bg-[#86D99F] hover:text-[#0C0C0F]"
                      >
                        <CandlestickChart className="h-3.5 w-3.5" aria-hidden="true" /> 复盘
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
