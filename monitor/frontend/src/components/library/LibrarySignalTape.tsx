import React from 'react';
import { Radio } from 'lucide-react';
import { useSymbolDigits } from '../../hooks/useArenaData';
import { useLibrarySignals } from '../../hooks/useLibraryData';
import { fmtPrice } from '../../lib/format';
import { fmtIsoAgo, fmtIsoLocal, signalActionMeta } from '../../lib/libraryMeta';
import { strategyDisplayName } from '../../lib/strategyCatalog';
import { accountKindMeta } from '../../lib/marketMeta';
import { ErrorNotice, LoadingBlock } from '../ui/QueryState';

const TAPE_LIMIT = 30;

interface LibrarySignalTapeProps {
  nowMs: number;
  onOpen: (magic: number) => void;
}

/** Newest fills across the whole library (polled every ~5 s). */
export const LibrarySignalTape: React.FC<LibrarySignalTapeProps> = ({ nowMs, onOpen }) => {
  const query = useLibrarySignals(TAPE_LIMIT);
  const digitsOf = useSymbolDigits();
  const signals = query.data ?? [];

  return (
    <section className="tx-panel flex min-h-0 flex-col rounded-xl" aria-label="策略库最新成交">
      <header className="flex items-center justify-between gap-2 border-b border-[#22242A] px-3 py-2">
        <h3 className="flex items-center gap-1.5 text-xs font-extrabold text-[#F0F5F5]">
          <Radio className="h-3.5 w-3.5 text-[#86D99F]" aria-hidden />
          最新成交
        </h3>
      </header>

      {query.isPending ? (
        <LoadingBlock className="py-6" />
      ) : query.isError && signals.length === 0 ? (
        <ErrorNotice error={query.error} onRetry={() => void query.refetch()} compact className="m-2" />
      ) : signals.length === 0 ? (
        <p className="px-3 py-6 text-center text-[11px] text-[#757E80]">暂无成交记录。</p>
      ) : (
        <ol className="max-h-[560px] min-h-0 overflow-y-auto">
          {signals.map((sig) => {
            const action = signalActionMeta(sig.action);
            return (
              <li key={`${sig.magic}-${sig.seq}`} className="border-b border-[#1C1E23] last:border-0">
                <button
                  type="button"
                  onClick={() => onOpen(sig.magic)}
                  className="flex w-full flex-col gap-0.5 px-3 py-1.5 text-left transition hover:bg-[#1A1C21]"
                  title={sig.reason || undefined}
                >
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="min-w-0 truncate font-bold text-[#E4E8EB]">
                      {strategyDisplayName(sig.strategyId, sig.name)}
                    </span>
                    <span className="font-mono-num shrink-0 text-[10px] text-[#757E80]" title={fmtIsoLocal(sig.utc, true)}>
                      {fmtIsoAgo(sig.utc, nowMs)}
                    </span>
                  </div>
                  <div className="font-mono-num flex items-center gap-2 text-[10.5px]">
                    <span className={`font-sans font-extrabold ${action.text}`}>{action.label}</span>
                    <span className="font-bold text-[#C4CCCC]">{sig.symbol}</span>
                    <span className="text-[#C4CCCC]">{fmtPrice(sig.price, digitsOf(sig.symbol))}</span>
                    <span className="text-[#757E80]">{sig.lots.toFixed(2)} 手</span>
                    <span className="font-sans text-[#A3ABAD]">{accountKindMeta(sig.accountKind).label}</span>
                  </div>
                  {sig.reason && (
                    <div className="truncate text-[9.5px] text-[#5D6466]" lang="en">
                      {sig.reason}
                    </div>
                  )}
                </button>
              </li>
            );
          })}
        </ol>
      )}
      {query.isError && signals.length > 0 && (
        <p className="border-t border-[#22242A] px-3 py-1 text-[10px] text-[#F2C366]">刷新失败，显示的是上一次的数据。</p>
      )}
    </section>
  );
};
