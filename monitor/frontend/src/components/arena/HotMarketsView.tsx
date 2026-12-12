import React, { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, ChartLine } from 'lucide-react';
import { useMarkets, usePaperAccount } from '../../hooks/useArenaData';
import { categoryLabel } from '../../lib/marketMeta';
import type { CfdMarketTickerDto } from '../../types/arena';
import { useWorkspace } from '../../workspace/WorkspaceContext';
import { EmptyState, ErrorNotice, LoadingBlock } from '../ui/QueryState';
import { PLATFORM_FLOW_TITLE } from './auditText';
import { MarketCategoryTabs } from './MarketCategoryTabs';
import { MarketTableRow } from './MarketTableRow';
import { QuickOrderSettingsBar } from './QuickOrderControls';
import { useQuickOrderSettings } from './useQuickOrderSettings';

type SortField = 'spreadPts' | 'change5mPct' | 'change1hPct' | 'change24hPct' | 'vol24hUsd' | 'onlineViewers';

interface SortState {
  field: SortField;
  desc: boolean;
}

function sortValue(m: CfdMarketTickerDto, field: SortField): number {
  const v = m[field];
  return typeof v === 'number' && Number.isFinite(v) ? v : Number.NEGATIVE_INFINITY;
}

const TH = 'px-2 py-2.5 font-semibold';

const SortHeader: React.FC<{
  field: SortField;
  label: string;
  sort: SortState;
  onSort: (field: SortField) => void;
  title?: string;
  className?: string;
}> = ({ field, label, sort, onSort, title, className }) => {
  const active = sort.field === field;
  return (
    <th
      className={`${TH} text-right${className ? ` ${className}` : ''}`}
      aria-sort={active ? (sort.desc ? 'descending' : 'ascending') : 'none'}
      title={title}
    >
      <button
        type="button"
        onClick={() => onSort(field)}
        className={`inline-flex items-center gap-0.5 whitespace-nowrap transition hover:text-white ${active ? 'text-[#F0F5F5]' : ''}`}
      >
        {label}
        {!active ? (
          <ArrowUpDown className="h-3 w-3 opacity-35" aria-hidden="true" />
        ) : sort.desc ? (
          <ArrowDown className="h-3 w-3 text-[#86D99F]" aria-hidden="true" />
        ) : (
          <ArrowUp className="h-3 w-3 text-[#86D99F]" aria-hidden="true" />
        )}
      </button>
    </th>
  );
};

/** CFD market list of the selected category with live quotes, quote state and one-click orders. */
export const HotMarketsView: React.FC = () => {
  const { category } = useWorkspace();
  const marketsQuery = useMarkets(category);
  const { data: account } = usePaperAccount();
  const settings = useQuickOrderSettings(marketsQuery.markets);
  const [sort, setSort] = useState<SortState>({ field: 'vol24hUsd', desc: true });

  const sorted = useMemo(() => {
    const dir = sort.desc ? -1 : 1;
    // Array.prototype.sort is stable: equal values keep the server's order.
    return [...marketsQuery.markets].sort((a, b) => {
      const va = sortValue(a, sort.field);
      const vb = sortValue(b, sort.field);
      return va === vb ? 0 : va < vb ? -dir : dir;
    });
  }, [marketsQuery.markets, sort]);

  const toggleSort = (field: SortField) =>
    setSort((prev) => (prev.field === field ? { field, desc: !prev.desc } : { field, desc: true }));

  const leverage = account && Number.isFinite(account.leverage) && account.leverage > 0 ? account.leverage : null;

  let body: React.ReactNode;
  if (!marketsQuery.data) {
    body = marketsQuery.isError ? (
      <ErrorNotice error={marketsQuery.error} onRetry={() => void marketsQuery.refetch()} title="行情加载失败" className="m-3" />
    ) : (
      <LoadingBlock label="正在加载行情…" />
    );
  } else if (sorted.length === 0) {
    body = (
      <EmptyState
        title={category === 'ALL' ? '暂无可交易品种' : `「${categoryLabel(category)}」暂无可交易品种`}
        description="服务端当前没有列出该类别的品种。"
      />
    );
  } else {
    body = (
      <div className="overflow-x-auto">
        <table className="w-full min-w-[860px] border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-[#23252C] bg-[#111214] text-[10.5px] text-[#757E80]">
              <th className="px-2.5 py-2.5 font-semibold whitespace-nowrap">品种 / 报价状态</th>
              <SortHeader field="spreadPts" label="买价 / 卖价 · 点差" sort={sort} onSort={toggleSort} />
              <th className={`${TH} text-right whitespace-nowrap`}>点值 / 保证金</th>
              <SortHeader field="change5mPct" label="5 分钟" sort={sort} onSort={toggleSort} className="hidden 2xl:table-cell" />
              <SortHeader field="change1hPct" label="1 小时" sort={sort} onSort={toggleSort} />
              <SortHeader field="change24hPct" label="24 小时" sort={sort} onSort={toggleSort} />
              <th className={`${TH} hidden text-right whitespace-nowrap xl:table-cell`}>走势</th>
              <SortHeader
                field="vol24hUsd"
                label="24h 成交"
                sort={sort}
                onSort={toggleSort}
                title={PLATFORM_FLOW_TITLE}
              />
              <SortHeader field="onlineViewers" label="多空 / 在线" sort={sort} onSort={toggleSort} title="按在看人数排序" />
              <th className={`${TH} hidden whitespace-nowrap 2xl:table-cell`}>交易环境</th>
              <th className="sticky right-0 z-10 border-l border-[#23252C] bg-[#111214] px-2.5 py-2.5 text-right font-semibold whitespace-nowrap">快捷下单</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#1E2027]">
            {sorted.map((m, idx) => (
              <MarketTableRow key={m.symbol} market={m} rank={idx + 1} settings={settings} leverage={leverage} />
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="tx-panel rounded-xl px-4 py-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ChartLine className="h-4 w-4 text-[#F2C366]" aria-hidden="true" />
            <h2 className="text-sm font-extrabold text-[#F0F5F5]">CFD 行情</h2>
            <span className="text-[11px] text-[#757E80]">点击品种进入交易终端</span>
          </div>
          <MarketCategoryTabs />
        </div>
        <QuickOrderSettingsBar settings={settings} className="mt-2.5 border-t border-[#22242A] pt-2.5" />
      </div>

      {marketsQuery.isError && marketsQuery.data && (
        <ErrorNotice
          compact
          error={marketsQuery.error}
          onRetry={() => void marketsQuery.refetch()}
          title="行情刷新失败，当前显示的是上次成功加载的数据"
        />
      )}

      <div className="tx-panel overflow-hidden rounded-xl">{body}</div>
    </div>
  );
};
