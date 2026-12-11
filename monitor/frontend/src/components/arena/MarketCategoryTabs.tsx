import React, { useMemo } from 'react';
import { useAllMarkets } from '../../hooks/useArenaData';
import { categoryLabel, MARKET_CATEGORIES } from '../../lib/marketMeta';
import { useWorkspace } from '../../workspace/WorkspaceContext';

/** Category filter shared by the radar and the market list (WorkspaceContext.category). */
export const MarketCategoryTabs: React.FC<{ className?: string }> = ({ className = '' }) => {
  const { category, setCategory } = useWorkspace();
  const { data: markets } = useAllMarkets();

  const counts = useMemo(() => {
    const map = new Map<string, number>();
    for (const m of markets ?? []) map.set(m.category, (map.get(m.category) ?? 0) + 1);
    return map;
  }, [markets]);

  return (
    <div role="group" aria-label="品种类别" className={`flex flex-wrap items-center gap-1 ${className}`}>
      {MARKET_CATEGORIES.map((c) => {
        const active = category === c;
        const count = markets ? (c === 'ALL' ? markets.length : (counts.get(c) ?? 0)) : null;
        return (
          <button
            key={c}
            type="button"
            aria-pressed={active}
            onClick={() => setCategory(c)}
            className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold transition ${
              active
                ? 'bg-[#282A32] text-[#F0F5F5] ring-1 ring-[#86D99F]/40'
                : 'bg-[#111214] text-[#757E80] hover:text-[#C4CCCC]'
            }`}
          >
            {categoryLabel(c)}
            {count !== null && <span className="font-mono-num ml-1 text-[10px] text-[#757E80]">{count}</span>}
          </button>
        );
      })}
    </div>
  );
};
