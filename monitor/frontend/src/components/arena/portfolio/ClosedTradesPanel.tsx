import React, { useMemo } from 'react';
import { Download, History, Share2 } from 'lucide-react';
import { useAuth } from '../../../auth/AuthContext';
import { useClosedTrades, usePaperAccount, useSymbolDigits } from '../../../hooks/useArenaData';
import { downloadCsv, toCsv, type CsvCell } from '../../../lib/csv';
import { fmtHoldDuration, fmtLots, fmtPct, fmtPrice, fmtUsd, pnlClass } from '../../../lib/format';
import { exitReasonLabel, sideLabel, sourceTagLabel } from '../../../lib/orderRules';
import type { PaperClosedTradeDto } from '../../../types/arena';
import { useWorkspace } from '../../../workspace/WorkspaceContext';
import { EmptyState, ErrorNotice, LoadingBlock } from '../../ui/QueryState';
import { dateFromUnix, fileStamp, fmtLocalDateTime, fmtLocalShort, fmtUtcDateTime, safeFileStem } from './timeFormat';

/** useClosedTrades() asks the server for at most this many trades. */
const SERVER_LIMIT = 200;

const reasonText = exitReasonLabel;
const sourceText = sourceTagLabel;

const isoOf = (unix: number) => dateFromUnix(unix)?.toISOString() ?? '';

function exportTrades(trades: PaperClosedTradeDto[], accountMode: string | undefined) {
  const header = [
    'TradeId',
    'PositionId',
    'Symbol',
    'Side',
    'Lots',
    'EntryTimeUTC',
    'ExitTimeUTC',
    'EntryPrice',
    'ExitPrice',
    'StopLoss',
    'TakeProfit',
    'GrossPnlUsd',
    'CommissionUsd',
    'SwapUsd',
    'NetPnlUsd',
    'ReturnOnMarginPct',
    'HoldMinutes',
    'ExitReason',
    'Source',
  ];
  const rows: CsvCell[][] = trades.map((t) => [
    t.tradeId,
    t.positionId,
    t.symbol,
    t.side,
    t.lots,
    isoOf(t.entryTimeUnix),
    isoOf(t.exitTimeUnix),
    t.entryPrice,
    t.exitPrice,
    t.stopLoss,
    t.takeProfit,
    t.grossPnl,
    -Math.abs(t.commission),
    t.swap,
    t.netPnl,
    t.returnPct,
    t.holdMinutes,
    t.exitReason,
    t.sourceTag,
  ]);
  // toCsv neutralises cells that a spreadsheet would run as formulas (user handles, server text).
  const stem = safeFileStem(accountMode ?? '', 'account');
  downloadCsv(`tradingx_paper_trades_${stem}_${fileStamp(new Date())}.csv`, toCsv(header, rows));
}

const TH = 'px-2 py-2 font-semibold whitespace-nowrap';

/** Closed paper trades of the active account with fees, swap, net result, CSV export and the result card. */
export const ClosedTradesPanel: React.FC = () => {
  const { openAuth } = useAuth();
  const tradesQuery = useClosedTrades();
  const accountMode = usePaperAccount().data?.accountMode;
  const digitsOf = useSymbolDigits();
  const { openShareCard, openSymbol } = useWorkspace();

  const trades = useMemo(
    () => [...(tradesQuery.data ?? [])].sort((a, b) => b.exitTimeUnix - a.exitTimeUnix),
    [tradesQuery.data],
  );

  const share = (t: PaperClosedTradeDto) =>
    openShareCard({
      kind: 'CLOSED_TRADE',
      title: t.symbol,
      side: t.side,
      lots: t.lots,
      entryPrice: t.entryPrice,
      exitPrice: t.exitPrice,
      digits: digitsOf(t.symbol),
      pnlUsd: t.netPnl,
      returnPct: t.returnPct,
      accountMode,
    });

  return (
    <section className="tx-panel overflow-hidden rounded-xl" aria-labelledby="closed-trades-title">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#22242A] px-4 py-2.5">
        <div className="flex items-center gap-2">
          <History className="h-4 w-4 text-[#C4CCCC]" />
          <h3 id="closed-trades-title" className="text-xs font-extrabold text-[#F0F5F5]">
            已平仓记录{tradesQuery.data ? ` (${trades.length})` : ''}
          </h3>
        </div>
        <button
          type="button"
          onClick={() => exportTrades(trades, accountMode)}
          disabled={trades.length === 0}
          className="inline-flex items-center gap-1 rounded-lg border border-[#2B2D36] bg-[#18191E] px-2.5 py-1 text-[11px] font-bold text-[#C4CCCC] transition hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Download className="h-3 w-3" /> 导出 CSV
        </button>
      </div>

      {tradesQuery.isError && (
        <ErrorNotice
          compact={Boolean(tradesQuery.data)}
          error={tradesQuery.error}
          title="已平仓记录加载失败"
          onRetry={() => void tradesQuery.refetch()}
          onSignIn={() => openAuth('signin')}
          className="m-3"
        />
      )}

      {!tradesQuery.data ? (
        tradesQuery.isError ? null : <LoadingBlock label="正在加载已平仓记录…" />
      ) : trades.length === 0 ? (
        <EmptyState title="暂无已平仓记录" description="平仓（手动、止损止盈、零过夜或强制平仓）后会显示在这里。" />
      ) : (
        <>
          <div className="max-h-[440px] overflow-auto">
            <table className="w-full min-w-[980px] text-left text-[11px]">
              <thead className="sticky top-0 z-10 bg-[#111214]">
                <tr className="border-b border-[#22242A] text-[10.5px] text-[#757E80]">
                  <th className={`${TH} pl-4`}>平仓时间</th>
                  <th className={TH}>品种</th>
                  <th className={TH}>方向 / 手数</th>
                  <th className={`${TH} text-right`}>开仓 → 平仓</th>
                  <th className={`${TH} text-right`}>持仓时长</th>
                  <th className={TH}>平仓原因</th>
                  <th className={`${TH} text-right`}>毛盈亏</th>
                  <th className={`${TH} text-right`}>手续费</th>
                  <th className={`${TH} text-right`}>隔夜利息</th>
                  <th className={`${TH} text-right`}>净盈亏</th>
                  <th className={`${TH} pr-4 text-right`}>成绩卡</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1C1E23]">
                {trades.map((t) => {
                  const exitAt = dateFromUnix(t.exitTimeUnix);
                  const digits = digitsOf(t.symbol);
                  const source = sourceText(t.sourceTag);
                  const commission = -Math.abs(t.commission);
                  return (
                    <tr key={t.tradeId} className="hover:bg-[#18191D]">
                      <td
                        className="font-mono-num py-1.5 pr-2 pl-4 whitespace-nowrap text-[#C4CCCC]"
                        title={`${fmtLocalDateTime(exitAt)}（本地）· ${fmtUtcDateTime(exitAt)} UTC`}
                      >
                        {fmtLocalShort(exitAt)}
                      </td>
                      <td className="px-2 py-1.5 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => openSymbol(t.symbol)}
                          title="在交易终端中打开"
                          className="font-bold text-[#F0F5F5] hover:text-[#86D99F]"
                        >
                          {t.symbol}
                        </button>
                        {source && (
                          <span className="ml-1 rounded bg-[#23252B] px-1 text-[9.5px] font-semibold text-[#C4CCCC]">
                            {source}
                          </span>
                        )}
                      </td>
                      <td className="px-2 py-1.5 whitespace-nowrap">
                        <span className={`font-bold ${t.side === 'SHORT' ? 'text-[#F26682]' : 'text-[#86D99F]'}`}>
                          {sideLabel(t.side)}
                        </span>
                        <span className="font-mono-num ml-1 text-[#C4CCCC]">{fmtLots(t.lots)} 手</span>
                      </td>
                      <td className="font-mono-num px-2 py-1.5 text-right whitespace-nowrap text-[#C4CCCC]">
                        {fmtPrice(t.entryPrice, digits)} → {fmtPrice(t.exitPrice, digits)}
                      </td>
                      <td className="font-mono-num px-2 py-1.5 text-right text-[#757E80]">
                        {fmtHoldDuration(t.holdMinutes)}
                      </td>
                      <td className="px-2 py-1.5 whitespace-nowrap text-[#C4CCCC]">{reasonText(t.exitReason)}</td>
                      <td className={`font-mono-num px-2 py-1.5 text-right ${pnlClass(t.grossPnl)}`}>
                        {fmtUsd(t.grossPnl, true)}
                      </td>
                      <td className={`font-mono-num px-2 py-1.5 text-right ${pnlClass(commission)}`}>
                        {fmtUsd(commission)}
                      </td>
                      <td className={`font-mono-num px-2 py-1.5 text-right ${pnlClass(t.swap)}`}>{fmtUsd(t.swap, true)}</td>
                      <td className="font-mono-num px-2 py-1.5 text-right">
                        <div className={`font-bold ${pnlClass(t.netPnl)}`}>{fmtUsd(t.netPnl, true)}</div>
                        <div className={`text-[10px] ${pnlClass(t.returnPct)}`} title="净盈亏 ÷ 占用保证金">
                          {fmtPct(t.returnPct)}
                        </div>
                      </td>
                      <td className="py-1.5 pr-4 pl-2 text-right">
                        <button
                          type="button"
                          onClick={() => share(t)}
                          title="生成模拟盘成绩卡"
                          aria-label={`生成 ${t.symbol} 成绩卡`}
                          className="rounded p-1 text-[#757E80] transition hover:bg-[#1F2126] hover:text-[#F0F5F5]"
                        >
                          <Share2 className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="border-t border-[#22242A] px-4 py-2 text-[10.5px] text-[#757E80]">
            时间为本地时间（悬停查看 UTC）；导出的 CSV 使用 UTC。
            {trades.length >= SERVER_LIMIT ? ` 列表与导出最多包含最近 ${SERVER_LIMIT} 笔。` : ''}
          </p>
        </>
      )}
    </section>
  );
};
