import React, { useMemo, useState } from 'react';
import { Radar, Search } from 'lucide-react';
import { useMarkets, useTrenches } from '../../hooks/useArenaData';
import type { CfdMarketTickerDto, TrenchCardDto } from '../../types/arena';
import { useWorkspace } from '../../workspace/WorkspaceContext';
import { EmptyState, ErrorNotice, LoadingBlock } from '../ui/QueryState';
import { MarketCategoryTabs } from './MarketCategoryTabs';
import { QuickOrderSettingsBar } from './QuickOrderControls';
import { TrenchCard, type TrenchCardVariant } from './TrenchCard';
import { useQuickOrderSettings } from './useQuickOrderSettings';

type ColumnKey = 'setup' | 'breakout' | 'live';

interface ColumnSpec {
  key: ColumnKey;
  /** 'signal' = pre-trade strategy signal; 'position' = published strategies already holding the symbol. */
  variant: TrenchCardVariant;
  title: string;
  hint: string;
  accent: string;
  emptyTitle: string;
  emptyDescription: string;
}

const COLUMNS: readonly ColumnSpec[] = [
  {
    key: 'setup',
    variant: 'signal',
    title: '酝酿中',
    hint: '策略的入场形态正在形成',
    accent: '#54ADFF',
    emptyTitle: '暂无酝酿中的信号',
    emptyDescription: '策略库中的策略出现新的入场形态时，会显示在这里。',
  },
  {
    key: 'breakout',
    variant: 'signal',
    title: '临近触发',
    hint: '接近入场条件的策略信号',
    accent: '#F2C366',
    emptyTitle: '暂无临近触发的信号',
    emptyDescription: '接近入场条件的策略信号会显示在这里。',
  },
  {
    key: 'live',
    variant: 'position',
    title: '策略持仓中',
    hint: '已发布策略当前持有仓位的品种',
    accent: '#86D99F',
    emptyTitle: '暂无策略持仓',
    emptyDescription: '已发布的策略在某个品种上持有仓位时，会显示在这里。',
  },
];

const EMPTY_FILTERS: Record<ColumnKey, string> = { setup: '', breakout: '', live: '' };

function matchesFilter(card: TrenchCardDto, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [card.symbol, card.displayName, card.setupTitle, card.catalystTag, card.primaryEaName].some((v) =>
    (v ?? '').toLowerCase().includes(q),
  );
}

function fmtClock(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? new Date(t).toLocaleTimeString('zh-CN', { hour12: false }) : null;
}

/** Signal radar: strategy signals (setup / breakout) and strategy positions (live). Every column may be empty. */
export const TrenchesView: React.FC = () => {
  const { category } = useWorkspace();
  const board = useTrenches(category);
  const marketsQuery = useMarkets(category);
  const settings = useQuickOrderSettings(marketsQuery.markets);
  const [filters, setFilters] = useState<Record<ColumnKey, string>>(EMPTY_FILTERS);

  const marketBySymbol = useMemo(
    () => new Map<string, CfdMarketTickerDto>((marketsQuery.data ?? []).map((m) => [m.symbol, m])),
    [marketsQuery.data],
  );

  const updatedAt = fmtClock(board.data?.updatedAtUtc);

  const renderColumn = (col: ColumnSpec) => {
    const all = board.data?.[col.key] ?? [];
    const filter = filters[col.key];
    const items = all.filter((c) => matchesFilter(c, filter));
    const inputId = `trench-filter-${col.key}`;

    return (
      <section key={col.key} aria-label={col.title} className="tx-panel flex flex-col overflow-hidden rounded-xl">
        <div className="flex items-center justify-between gap-2 border-b border-[#23252C] bg-[#131418] px-3 py-2">
          <div className="flex min-w-0 items-center gap-2" title={col.hint}>
            <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: col.accent }} aria-hidden="true" />
            <h3 className="text-xs font-extrabold text-[#F0F5F5]">{col.title}</h3>
            <span className="font-mono-num rounded bg-[#1F2126] px-1.5 py-0.5 text-[10px] font-bold text-[#C4CCCC]">
              {all.length}
            </span>
            <span className="hidden truncate text-[10px] text-[#757E80] 2xl:inline">{col.hint}</span>
          </div>
          <div className="relative w-32 shrink-0">
            <label htmlFor={inputId} className="sr-only">
              筛选{col.title}信号
            </label>
            <Search className="pointer-events-none absolute top-1/2 left-2 h-3 w-3 -translate-y-1/2 text-[#757E80]" />
            <input
              id={inputId}
              type="text"
              value={filter}
              onChange={(e) => setFilters((prev) => ({ ...prev, [col.key]: e.target.value }))}
              placeholder="品种 / 策略"
              autoComplete="off"
              className="w-full rounded border border-[#252830] bg-[#0C0C0F] py-0.5 pr-2 pl-6 text-[10.5px] text-[#F0F5F5] placeholder-[#5D6466] focus:border-[#86D99F] focus:outline-none"
            />
          </div>
        </div>

        <div className="flex-1 space-y-2 p-2.5">
          {items.length === 0 ? (
            all.length === 0 ? (
              <EmptyState title={col.emptyTitle} description={col.emptyDescription} />
            ) : (
              <EmptyState title="没有匹配的信号" description={`「${filter.trim()}」没有匹配本列的信号。`} />
            )
          ) : (
            items.map((card) => (
              <TrenchCard
                key={card.cardId}
                card={card}
                variant={col.variant}
                market={marketBySymbol.get(card.symbol)}
                settings={settings}
                accent={col.accent}
              />
            ))
          )}
        </div>
      </section>
    );
  };

  return (
    <div className="flex flex-col gap-3">
      <header className="tx-panel rounded-xl px-3.5 py-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Radar className="h-4 w-4 text-[#86D99F]" aria-hidden="true" />
            <h2 className="text-sm font-extrabold text-[#F0F5F5]">异动雷达</h2>
            <span className="text-[11px] text-[#757E80]">策略的入场信号与已发布策略的持仓，点击卡片进入交易终端</span>
            {updatedAt && <span className="font-mono-num text-[10.5px] text-[#5D6466]">更新于 {updatedAt}</span>}
          </div>
          <MarketCategoryTabs />
        </div>
        <QuickOrderSettingsBar settings={settings} className="mt-2.5 border-t border-[#22242A] pt-2.5" />
      </header>

      {board.isError && board.data && (
        <ErrorNotice
          compact
          error={board.error}
          onRetry={() => void board.refetch()}
          title="雷达刷新失败，当前显示的是上次成功加载的数据"
        />
      )}

      {!board.data ? (
        board.isError ? (
          <ErrorNotice error={board.error} onRetry={() => void board.refetch()} title="异动雷达加载失败" />
        ) : (
          <LoadingBlock label="正在加载异动雷达…" />
        )
      ) : (
        <div className="grid grid-cols-1 items-start gap-3 lg:grid-cols-3">{COLUMNS.map(renderColumn)}</div>
      )}
    </div>
  );
};
