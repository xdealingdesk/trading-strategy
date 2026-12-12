import { useState } from 'react';
import goldResearch from '../../data/goldEaResearch.json';
import { useLibraryArchive } from '../../hooks/useLibraryData';
import { ErrorNotice, LoadingBlock } from '../ui/QueryState';
import { BacktestTable } from './LibraryBacktests';
import { filterGoldStudies, GoldEaResearch } from './GoldEaResearch';

export function BacktestArchive({ initialSearch = '' }: { initialSearch?: string }) {
  const query = useLibraryArchive();
  const [search, setSearch] = useState(initialSearch);
  const terms = search.toLowerCase().trim().split(/\s+/);
  const matches = (g: {ea: string; strategyId: string; symbol: string; timeframe: string; magic: number}) => {
    const label = [g.ea, g.strategyId, g.symbol, g.timeframe, g.magic].join(' ').toLowerCase();
    return terms.every((term) => label.includes(term));
  };
  const groups = query.data?.groups.filter(matches) ?? [];
  const gaps = (query.data?.coverageGaps ?? []).filter(matches);
  const studies = filterGoldStudies(goldResearch, terms);
  return (
    <section className="space-y-3">
      <header className="tx-panel flex flex-wrap items-center justify-between gap-3 rounded-xl p-4">
        <div>
          <p className="op-overline">MT5 Strategy Tester</p><h1>回测档案</h1>
          {query.data && <p className="op-desc">常规档案 · {groups.length} 组策略配置 · {groups.reduce((n, g) => n + g.runs.length, 0)} 份报告</p>}
        </div>
        <input aria-label="查找回测报告" placeholder="搜索策略、EA、品种、周期或 Magic" value={search}
          onChange={(e) => setSearch(e.target.value)} type="search"
          className="w-full rounded-lg border border-[#353942] bg-[#15161A] px-3 py-2 text-xs text-[#F0F5F5] sm:w-72" />
      </header>
      <GoldEaResearch data={{ ...goldResearch, studies }} />
      {query.isPending && <LoadingBlock label="正在加载常规回测档案…" />}
      {query.isError && <ErrorNotice title={query.data ? '刷新失败，正在显示上次读取的档案' : '常规回测档案加载失败'}
        error={query.error} onRetry={() => void query.refetch()} compact />}
      {query.data && query.data.rejectedRows > 0 && <p role="status" className="text-xs text-[#F2C366]">有 {query.data.rejectedRows} 条记录未通过来源或数据校验。</p>}
      {studies.length > 0 && (groups.length > 0 || gaps.length > 0) && <h2 className="pt-3">常规回测档案</h2>}
      {gaps.length > 0 && <section className="rounded-xl border border-[#534429] bg-[#211D16] p-3">
        <h3 className="text-sm font-bold text-[#F2C366]">研究数据缺口 · {gaps.length}</h3>
        <ul className="mt-2 space-y-2">
          {gaps.map((g) => <li key={[g.magic, g.strategyId, g.ea, g.symbol, g.timeframe, g.from, g.to].join('|')} className="text-xs text-[#C4CCCC]">
            <div className="font-semibold">{g.ea} · {g.symbol} {g.timeframe} · #{g.magic}</div>
            <div>{g.from} 至 {g.to} · {g.reason}</div>
          </li>)}
        </ul>
      </section>}
      {query.data && !groups.length && !gaps.length && !studies.length && <p className="py-6 text-center text-sm text-[#A3ABAD]">{search ? '没有匹配的研究记录。' : '尚无 MT5 回测报告。'}</p>}
      {groups.map((g) => (
        <details key={[g.magic, g.ea, g.strategyId, g.symbol, g.timeframe].join('|')} className="tx-panel rounded-xl px-3 py-2">
          <summary className="cursor-pointer text-sm font-semibold text-[#DDE3E2]">
            {g.ea || '历史 EA'} · {g.symbol} {g.timeframe}
            {studies.some(s => s.magic === g.magic && s.timeframe === g.timeframe) && <span className="op-badge ml-2">历史归档</span>}
            <span className="ml-2 text-xs text-[#8E98A8]">#{g.magic} · {g.strategyId || '旧档案'} · {g.runs.length} 份</span>
          </summary>
          <div className="mt-2"><BacktestTable backtests={g.runs} /></div>
        </details>
      ))}
    </section>
  );
}
