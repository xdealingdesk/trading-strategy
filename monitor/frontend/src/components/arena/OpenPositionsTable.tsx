import React, { useMemo, useState } from 'react';
import { Pencil, Share2 } from 'lucide-react';
import { useAllMarkets } from '../../hooks/useArenaData';
import { useTradeActions } from '../../hooks/useTradeActions';
import { useZeroOvernight } from '../../hooks/useZeroOvernight';
import { useFeedHealth } from '../../lib/feedStore';
import { fmtLots, fmtPct, fmtPrice, fmtUsd, pnlClass } from '../../lib/format';
import { tradeBlockReason } from '../../lib/marketMeta';
import { sideLabel, sourceTagLabel } from '../../lib/orderRules';
import type { CfdMarketTickerDto, PaperPositionDto } from '../../types/arena';
import { useWorkspace } from '../../workspace/WorkspaceContext';
import { EmptyState } from '../ui/QueryState';
import { PositionStopsDialog } from './PositionStopsDialog';

interface OpenPositionsTableProps {
  positions: PaperPositionDto[];
  /** Narrow layout for side panels (terminal): fewer columns. */
  compact?: boolean;
  /** Shows the "全部平仓" button (asks for confirmation). */
  showCloseAll?: boolean;
  emptyTitle?: string;
  emptyDescription?: string;
}

const BTN =
  'rounded px-1.5 py-0.5 text-[10.5px] font-bold whitespace-nowrap transition disabled:cursor-not-allowed disabled:opacity-40';

/**
 * Open paper positions with the actions of the position life cycle: edit SL / TP / zero-overnight,
 * close 50 %, close all of it, share as a result card. Closing always asks for confirmation (useTradeActions)
 * and is disabled while the market cannot be traded (feed down, market closed, stale quote).
 * The caller renders loading / error; this component renders the empty state.
 */
export const OpenPositionsTable: React.FC<OpenPositionsTableProps> = ({
  positions,
  compact = false,
  showCloseAll = false,
  emptyTitle = '暂无持仓',
  emptyDescription,
}) => {
  const { data: markets } = useAllMarkets();
  const { feedDown } = useFeedHealth();
  const { closePosition, closeAllPositions } = useTradeActions();
  const { openSymbol, openShareCard } = useWorkspace();
  const zeroOvernight = useZeroOvernight();
  const [editing, setEditing] = useState<PaperPositionDto | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [closingAll, setClosingAll] = useState(false);

  const marketBySymbol = useMemo(
    () => new Map<string, CfdMarketTickerDto>((markets ?? []).map((m) => [m.symbol, m])),
    [markets],
  );

  // Follow the live list: a position closed by the server (SL / TP, stop-out, cutoff) closes its dialog.
  const editingLive = editing ? (positions.find((p) => p.positionId === editing.positionId) ?? null) : null;

  if (positions.length === 0) {
    return <EmptyState title={emptyTitle} description={emptyDescription} />;
  }

  const totalFloating = positions.reduce((sum, p) => sum + (Number.isFinite(p.floatingPnl) ? p.floatingPnl : 0), 0);

  const close = async (p: PaperPositionDto, percent: number) => {
    setBusyId(p.positionId);
    await closePosition(p, percent);
    setBusyId(null);
  };

  const closeAll = async () => {
    setClosingAll(true);
    await closeAllPositions(positions);
    setClosingAll(false);
  };

  const share = (p: PaperPositionDto) =>
    openShareCard({
      kind: 'OPEN_POSITION',
      title: p.symbol,
      side: p.side,
      lots: p.lots,
      entryPrice: p.entryPrice,
      exitPrice: p.currentPrice,
      digits: marketBySymbol.get(p.symbol)?.digits,
      pnlUsd: p.floatingPnl,
      returnPct: p.returnOnMarginPct,
      zeroOvernight: p.zeroOvernight,
    });

  return (
    <div>
      {showCloseAll && (
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <span className="text-[#757E80]">
            {positions.length} 笔持仓 · 合计浮动盈亏{' '}
            <span className={`font-mono-num font-bold ${pnlClass(totalFloating)}`}>{fmtUsd(totalFloating, true)}</span>
          </span>
          {positions.length > 1 && (
            <button
              type="button"
              onClick={() => void closeAll()}
              disabled={closingAll || feedDown}
              title={feedDown ? '行情中断，已暂停平仓' : undefined}
              className={`${BTN} border border-[#F26682]/50 px-2.5 py-1 text-[#F26682] hover:bg-[#F26682]/10`}
            >
              {closingAll ? '平仓中…' : '全部平仓'}
            </button>
          )}
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="w-full min-w-max text-left text-[11px]">
          <thead>
            <tr className="border-b border-[#22242A] text-[10.5px] font-semibold text-[#757E80]">
              <th className="py-1.5 pr-2 font-semibold">品种</th>
              <th className="py-1.5 pr-2 font-semibold">方向 / 手数</th>
              <th className="py-1.5 pr-2 text-right font-semibold">开仓价</th>
              <th className="py-1.5 pr-2 text-right font-semibold">现价</th>
              <th className="py-1.5 pr-2 text-right font-semibold">止损 / 止盈</th>
              {!compact && <th className="py-1.5 pr-2 text-right font-semibold">保证金</th>}
              {!compact && (
                <th className="py-1.5 pr-2 text-right font-semibold" title="开仓手续费（平仓时再收一次）与累计隔夜利息">
                  手续费 / 隔夜利息
                </th>
              )}
              <th className="py-1.5 pr-2 text-right font-semibold">浮动盈亏</th>
              {!compact && <th className="py-1.5 pr-2 font-semibold">零过夜</th>}
              <th className="py-1.5 text-right font-semibold">操作</th>
            </tr>
          </thead>
          <tbody>
            {positions.map((p) => {
              const market = marketBySymbol.get(p.symbol);
              const digits = market?.digits;
              const blocked = tradeBlockReason(market, feedDown);
              const busy = busyId === p.positionId;
              return (
                <tr key={p.positionId} className="border-b border-[#1C1E23] hover:bg-[#18191D]">
                  <td className="py-1.5 pr-2">
                    <button
                      type="button"
                      onClick={() => openSymbol(p.symbol)}
                      className="font-bold text-[#F0F5F5] hover:text-[#86D99F]"
                      title="在交易终端中打开"
                    >
                      {p.symbol}
                    </button>
                    {sourceTagLabel(p.sourceTag) && (
                      <span className="ml-1 rounded bg-[#23252B] px-1 text-[9.5px] font-semibold text-[#C4CCCC]">
                        {sourceTagLabel(p.sourceTag)}
                      </span>
                    )}
                  </td>
                  <td className="py-1.5 pr-2">
                    <span className={`font-bold ${p.side === 'SHORT' ? 'text-[#F26682]' : 'text-[#86D99F]'}`}>
                      {sideLabel(p.side)}
                    </span>
                    <span className="font-mono-num ml-1 text-[#C4CCCC]">{fmtLots(p.lots)} 手</span>
                  </td>
                  <td className="font-mono-num py-1.5 pr-2 text-right text-[#C4CCCC]">{fmtPrice(p.entryPrice, digits)}</td>
                  <td className="font-mono-num py-1.5 pr-2 text-right text-[#F0F5F5]">{fmtPrice(p.currentPrice, digits)}</td>
                  <td className="font-mono-num py-1.5 pr-2 text-right">
                    <span className="text-[#F26682]/90">{fmtPrice(p.stopLoss, digits)}</span>
                    <span className="text-[#5D6466]"> / </span>
                    <span className="text-[#86D99F]/90">{fmtPrice(p.takeProfit, digits)}</span>
                  </td>
                  {!compact && (
                    <td className="font-mono-num py-1.5 pr-2 text-right text-[#C4CCCC]">{fmtUsd(p.usedMargin)}</td>
                  )}
                  {!compact && (
                    <td className="font-mono-num py-1.5 pr-2 text-right text-[#C4CCCC]">
                      {fmtUsd(-Math.abs(p.commission))} / <span className={pnlClass(p.swap)}>{fmtUsd(p.swap, true)}</span>
                    </td>
                  )}
                  <td className="font-mono-num py-1.5 pr-2 text-right">
                    <div className={`font-bold ${pnlClass(p.floatingPnl)}`}>{fmtUsd(p.floatingPnl, true)}</div>
                    <div className={`text-[10px] ${pnlClass(p.returnOnMarginPct)}`} title="浮动盈亏 / 占用保证金">
                      {fmtPct(p.returnOnMarginPct)}
                    </div>
                  </td>
                  {!compact && (
                    <td className="py-1.5 pr-2">
                      {p.zeroOvernight ? (
                        <span
                          title={zeroOvernight.explain}
                          className="rounded bg-[#86D99F]/12 px-1.5 py-0.5 text-[10px] font-bold text-[#86D99F]"
                        >
                          {zeroOvernight.known ? `${zeroOvernight.cutoffLabel} 平仓` : '已开启'}
                        </span>
                      ) : (
                        <span title={zeroOvernight.explain} className="text-[10px] text-[#757E80]">
                          {zeroOvernight.known ? `${zeroOvernight.rolloverLabel} 计息` : '未开启'}
                        </span>
                      )}
                    </td>
                  )}
                  <td className="py-1.5 text-right">
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setEditing(p)}
                        title="修改止损 / 止盈 / 零过夜"
                        aria-label={`修改 ${p.symbol} 止损止盈`}
                        className={`${BTN} bg-[#1F2126] text-[#C4CCCC] hover:text-[#F0F5F5]`}
                      >
                        <Pencil className="inline h-3 w-3" />
                        {!compact && <span className="ml-0.5">止损止盈</span>}
                      </button>
                      <button
                        type="button"
                        onClick={() => void close(p, 50)}
                        disabled={busy || Boolean(blocked)}
                        title={blocked ?? '按市价平掉一半仓位'}
                        className={`${BTN} bg-[#1F2126] text-[#C4CCCC] hover:text-[#F0F5F5]`}
                      >
                        平半
                      </button>
                      <button
                        type="button"
                        onClick={() => void close(p, 100)}
                        disabled={busy || Boolean(blocked)}
                        title={blocked ?? '按市价全部平仓'}
                        className={`${BTN} bg-[#F26682]/15 text-[#F26682] hover:bg-[#F26682]/25`}
                      >
                        {busy ? '…' : '平仓'}
                      </button>
                      <button
                        type="button"
                        onClick={() => share(p)}
                        title="生成模拟盘成绩卡"
                        aria-label={`生成 ${p.symbol} 成绩卡`}
                        className={`${BTN} text-[#757E80] hover:text-[#F0F5F5]`}
                      >
                        <Share2 className="h-3 w-3" />
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <PositionStopsDialog position={editingLive} onClose={() => setEditing(null)} />
    </div>
  );
};
