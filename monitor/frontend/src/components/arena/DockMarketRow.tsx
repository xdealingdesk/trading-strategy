import React from 'react';
import { fmtPct, fmtPrice, pnlClass } from '../../lib/format';
import { categoryLabel } from '../../lib/marketMeta';
import type { CfdMarketTickerDto } from '../../types/arena';
import { useWorkspace } from '../../workspace/WorkspaceContext';
import { MarketQuoteBadges } from '../ui/MarketBadges';
import { spreadText, spreadTitle } from './auditText';
import { QuickOrderButtons } from './QuickOrderControls';
import type { QuickOrderSettings } from './useQuickOrderSettings';

interface DockMarketRowProps {
  market: CfdMarketTickerDto;
  /** The symbol currently shown in the terminal. */
  selected: boolean;
  settings: QuickOrderSettings;
}

/** Compact watchlist entry of the left dock. Clicking it opens the symbol in the trading terminal. */
export const DockMarketRow: React.FC<DockMarketRowProps> = ({ market: m, selected, settings }) => {
  const { openSymbol } = useWorkspace();

  return (
    <div
      onClick={() => openSymbol(m.symbol)}
      className={`group cursor-pointer rounded-lg border p-2 transition ${
        selected
          ? 'border-[#86D99F]/60 bg-[#1B1F24]'
          : 'border-[#23252C] bg-[#17181B] hover:border-[#323642] hover:bg-[#1C1E23]'
      }`}
    >
      <div className="flex items-start justify-between gap-1.5">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                openSymbol(m.symbol);
              }}
              aria-current={selected ? 'true' : undefined}
              title="在交易终端中打开"
              className="font-mono-num text-xs font-bold text-[#F0F5F5] group-hover:text-[#86D99F]"
            >
              {m.symbol}
            </button>
            <span className="rounded bg-[#23252C] px-1 py-0.5 text-[9px] text-[#C4CCCC]">{categoryLabel(m.category)}</span>
          </div>
          <div className="truncate text-[10px] text-[#757E80]">{m.displayName}</div>
        </div>
        <div className="font-mono-num shrink-0 text-right">
          <div className="text-xs font-bold text-[#F0F5F5]">{fmtPrice(m.mid, m.digits)}</div>
          <div title="24 小时涨跌幅" className={`text-[10px] font-semibold ${pnlClass(m.change24hPct)}`}>
            {fmtPct(m.change24hPct)}
          </div>
        </div>
      </div>

      <MarketQuoteBadges market={m} className="mt-1" />

      <div className="mt-1.5 flex items-start justify-between gap-1 border-t border-[#22242B] pt-1.5">
        <span
          title={spreadTitle(m.audit?.spreadHealthy)}
          className={`font-mono-num pt-0.5 text-[9.5px] whitespace-nowrap ${
            m.audit?.spreadHealthy ? 'text-[#86D99F]' : 'text-[#F2C366]'
          }`}
        >
          点差 {spreadText(m.spreadPts)}
        </span>
        <QuickOrderButtons
          symbol={m.symbol}
          market={m}
          settings={settings}
          size="xs"
          className="flex min-w-0 flex-col items-end text-right"
        />
      </div>
    </div>
  );
};
