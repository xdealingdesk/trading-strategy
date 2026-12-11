import React, { useMemo, useState } from 'react';
import { ChevronLeft } from 'lucide-react';
import { useAllMarkets, useFeatures } from '../../hooks/useArenaData';
import type { CfdMarketTickerDto } from '../../types/arena';
import { useWorkspace } from '../../workspace/WorkspaceContext';
import { EmptyState, ErrorNotice, LoadingBlock } from '../ui/QueryState';
import { DockCallouts } from './DockCallouts';
import { DockMarketRow } from './DockMarketRow';
import { QuickOrderSettingsBar } from './QuickOrderControls';
import { useQuickOrderSettings } from './useQuickOrderSettings';

interface ArenaLeftDockProps {
  collapsed: boolean;
  onToggleCollapse: () => void;
}

type DockSort = 'default' | 'movers' | 'volume' | 'strategies';

const SORTS: readonly { id: DockSort; label: string; title: string }[] = [
  { id: 'default', label: '默认', title: '按服务端给出的顺序' },
  { id: 'movers', label: '涨跌幅', title: '按 24 小时涨跌幅（绝对值）排序' },
  { id: 'volume', label: '成交额', title: '按过去 24 小时本平台成交额（模拟盘与已发布策略）排序' },
  { id: 'strategies', label: '策略', title: '按已发布策略的净头寸（绝对值）排序' },
];

/** Fewer quick picks than the main views: the dock is narrow. */
const DOCK_LOT_CANDIDATES: readonly number[] = [0.01, 0.1, 0.5, 1];

const NO_MARKETS: CfdMarketTickerDto[] = [];

function abs(v: number | null | undefined): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.abs(v) : -1;
}

/** Left dock: market watchlist with one-click orders, and the latest callouts. */
export const ArenaLeftDock: React.FC<ArenaLeftDockProps> = ({ collapsed, onToggleCollapse }) => {
  const { activeSymbol } = useWorkspace();
  const features = useFeatures();
  const marketsQuery = useAllMarkets();
  const markets = marketsQuery.data ?? NO_MARKETS;
  const settings = useQuickOrderSettings(markets, DOCK_LOT_CANDIDATES);
  const [sortKey, setSortKey] = useState<DockSort>('default');

  const sorted = useMemo(() => {
    if (sortKey === 'default') return markets;
    const key = (m: CfdMarketTickerDto): number =>
      sortKey === 'movers'
        ? abs(m.change24hPct)
        : sortKey === 'volume'
          ? abs(m.vol24hUsd)
          : abs(m.audit?.smartMoneyNetLots);
    return [...markets].sort((a, b) => key(b) - key(a));
  }, [markets, sortKey]);

  if (collapsed) return null;

  let list: React.ReactNode;
  if (!marketsQuery.data) {
    list = marketsQuery.isError ? (
      <ErrorNotice compact error={marketsQuery.error} onRetry={() => void marketsQuery.refetch()} title="行情加载失败" />
    ) : (
      <LoadingBlock label="行情加载中…" className="py-6" />
    );
  } else if (sorted.length === 0) {
    list = <EmptyState title="暂无可交易品种" className="py-6" />;
  } else {
    list = sorted.map((m) => (
      <DockMarketRow key={m.symbol} market={m} selected={m.symbol === activeSymbol} settings={settings} />
    ));
  }

  return (
    <aside
      aria-label="自选行情与观点"
      className="hidden h-[calc(100vh-82px)] w-[258px] shrink-0 flex-col self-start border-r border-[#22242A] bg-[#15161A] xl:flex"
    >
      <section aria-label="行情" className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="flex items-center justify-between border-b border-[#22242A] px-2.5 py-2">
          <div className="flex items-center gap-1 text-[11px] font-medium" role="group" aria-label="行情排序">
            {SORTS.map((s) => (
              <button
                key={s.id}
                type="button"
                title={s.title}
                aria-pressed={sortKey === s.id}
                onClick={() => setSortKey(s.id)}
                className={`rounded px-1.5 py-0.5 transition ${
                  sortKey === s.id ? 'bg-[#23252C] font-semibold text-[#F0F5F5]' : 'text-[#757E80] hover:text-[#C4CCCC]'
                }`}
              >
                {s.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={onToggleCollapse}
            title="收起左侧栏"
            aria-label="收起左侧栏"
            className="rounded p-0.5 text-[#757E80] hover:bg-[#23252C] hover:text-[#F0F5F5]"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </button>
        </div>

        <QuickOrderSettingsBar
          settings={settings}
          compact
          className="border-b border-[#1E2026] bg-[#111214] px-2.5 py-2"
        />

        <div className="flex-1 space-y-1.5 overflow-y-auto p-2">{list}</div>
      </section>

      {features.callouts && <DockCallouts />}
    </aside>
  );
};
