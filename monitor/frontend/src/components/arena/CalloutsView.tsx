import React, { useMemo, useState } from 'react';
import { Megaphone } from 'lucide-react';
import { useAllMarkets, useCallouts } from '../../hooks/useArenaData';
import type { CfdMarketTickerDto } from '../../types/arena';
import { EmptyState, ErrorNotice, LoadingBlock } from '../ui/QueryState';
import { CalloutCard } from './CalloutCard';
import { CalloutComposer } from './CalloutComposer';

/** Callout square: the latest user callouts with real counters, and the composer. */
export const CalloutsView: React.FC = () => {
  const query = useCallouts('ALL');
  const { data: markets } = useAllMarkets();
  const [filter, setFilter] = useState<string>('ALL');

  const marketBySymbol = useMemo(
    () => new Map<string, CfdMarketTickerDto>((markets ?? []).map((m) => [m.symbol, m])),
    [markets],
  );

  // Filter chips only offer symbols that actually appear in the loaded list.
  const symbolCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const c of query.data ?? []) counts.set(c.symbol, (counts.get(c.symbol) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [query.data]);

  const list = query.data ?? [];
  const activeFilter = filter !== 'ALL' && symbolCounts.some(([s]) => s === filter) ? filter : 'ALL';
  const visible = activeFilter === 'ALL' ? list : list.filter((c) => c.symbol === activeFilter);

  let feed: React.ReactNode;
  if (!query.data) {
    feed = query.isError ? (
      <ErrorNotice error={query.error} onRetry={() => void query.refetch()} title="观点加载失败" />
    ) : (
      <LoadingBlock label="观点加载中…" />
    );
  } else if (visible.length === 0) {
    feed = (
      <div className="tx-panel rounded-xl">
        <EmptyState title="还没有观点" description="用户发布的交易观点会按时间显示在这里。登录后可以在右侧发布观点。" />
      </div>
    );
  } else {
    feed = (
      <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
        {visible.map((c) => (
          <CalloutCard key={c.calloutId} callout={c} market={marketBySymbol.get(c.symbol)} />
        ))}
      </div>
    );
  }

  const chip = (id: string, label: string, count: number) => (
    <button
      key={id}
      type="button"
      aria-pressed={activeFilter === id}
      onClick={() => setFilter(id)}
      className={`font-mono-num rounded px-2 py-0.5 text-[10.5px] font-bold transition ${
        activeFilter === id ? 'bg-[#282A32] text-[#86D99F]' : 'bg-[#111214] text-[#757E80] hover:text-[#F0F5F5]'
      }`}
    >
      {label} <span className="font-normal opacity-70">{count}</span>
    </button>
  );

  return (
    <div className="grid grid-cols-1 gap-3 xl:grid-cols-[minmax(0,1fr)_330px]">
      <div className="min-w-0 space-y-3">
        <div className="tx-panel rounded-xl px-4 py-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Megaphone className="h-4 w-4 text-[#F2C366]" aria-hidden="true" />
              <h2 className="text-sm font-extrabold text-[#F0F5F5]">观点广场</h2>
            </div>
            {symbolCounts.length > 0 && (
              <div className="flex flex-wrap gap-1" role="group" aria-label="按品种筛选">
                {chip('ALL', '全部', list.length)}
                {symbolCounts.map(([symbol, count]) => chip(symbol, symbol, count))}
              </div>
            )}
          </div>
          <p className="mt-1.5 text-[10.5px] leading-relaxed text-[#757E80]">
            用户发布的交易观点，按发布时间排列（最近 50 条）。「已绑定模拟持仓」表示发布时绑定了作者本人的一笔未平仓模拟持仓（虚拟资金），
            并非真实资金交易。观点仅代表作者个人看法，不构成投资建议。
          </p>
        </div>

        {query.isError && query.data && (
          <ErrorNotice
            compact
            error={query.error}
            onRetry={() => void query.refetch()}
            title="观点刷新失败，当前显示的是上次成功加载的数据"
          />
        )}

        {feed}
      </div>

      <CalloutComposer />
    </div>
  );
};
