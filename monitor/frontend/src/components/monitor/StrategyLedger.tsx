import React, { useMemo, useState } from 'react';
import { Crosshair, Download } from 'lucide-react';
import { useAuth } from '../../auth/AuthContext';
import { useStrategyDeals } from '../../hooks/useMonitorData';
import { exportTradesCsv } from '../../lib/csv';
import { fmtHoldDuration, fmtLots, fmtPrice, fmtUsd, fmtUtcTimestamp, pnlClass } from '../../lib/format';
import { sideLabel } from '../../lib/orderRules';
import type { MqDealDto, MqTradeRoundTripDto, OpenPositionDto } from '../../types/quant';
import { EmptyState, ErrorNotice, LoadingBlock } from '../ui/QueryState';
import { dealEntryLabel, dealReasonLabel, dealSideLabel, inferPriceDigits, isLongSide, tradeKey } from './monitorFormat';

type LedgerTab = 'trades' | 'deals' | 'positions';

interface StrategyLedgerProps {
  strategyId: string;
  strategyName: string;
  /** StrategyDetailDto.recentTrades: the most recent closed round trips (newest first). */
  trades: MqTradeRoundTripDto[];
  positions: OpenPositionDto[];
  focusedKey: string | null;
  onFocusTrade: (trade: MqTradeRoundTripDto) => void;
}

const TH = 'px-2.5 py-2 font-semibold whitespace-nowrap';
const TD = 'px-2.5 py-1.5 whitespace-nowrap';

function SideCell({ side, lots }: { side: string; lots: number }) {
  const long = isLongSide(side);
  return (
    <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${long ? 'tx-pill-green' : 'tx-pill-red'}`}>
      {sideLabel(long ? 'LONG' : 'SHORT')} {fmtLots(lots)}
    </span>
  );
}

/** Price digits per symbol, inferred from the broker prices of this ledger (see inferPriceDigits). */
function useDigitsBySymbol(trades: MqTradeRoundTripDto[], positions: OpenPositionDto[], deals: MqDealDto[] | undefined) {
  return useMemo(() => {
    const prices = new Map<string, number[]>();
    const add = (symbol: string, ...values: number[]) => {
      if (!symbol) return;
      const list = prices.get(symbol) ?? [];
      list.push(...values);
      prices.set(symbol, list);
    };
    for (const t of trades) add(t.symbol, t.entryPrice, t.exitPrice);
    for (const p of positions) add(p.symbol, p.priceOpen, p.priceCurrent);
    for (const d of deals ?? []) add(d.symbol, d.price);
    const digits = new Map<string, number | undefined>();
    prices.forEach((values, symbol) => digits.set(symbol, inferPriceDigits(values)));
    return (symbol: string) => digits.get(symbol);
  }, [trades, positions, deals]);
}

/** Closed trades, raw deals and open positions of one strategy account. */
export const StrategyLedger: React.FC<StrategyLedgerProps> = ({
  strategyId,
  strategyName,
  trades,
  positions,
  focusedKey,
  onFocusTrade,
}) => {
  const { isAdmin } = useAuth();
  const [tab, setTab] = useState<LedgerTab>('trades');
  // Up to 500 raw deals: only requested while that tab is open.
  const dealsQuery = useStrategyDeals(strategyId, tab === 'deals');
  const deals = dealsQuery.data;
  const digitsOf = useDigitsBySymbol(trades, positions, deals);

  const exportCsv = () => {
    // Account identifiers are for administrators only: csvField writes non-finite numbers as empty cells.
    const rows = isAdmin ? trades : trades.map((t) => ({ ...t, login: Number.NaN, magicNumber: Number.NaN }));
    exportTradesCsv(strategyName, rows);
  };

  const tabs: { id: LedgerTab; label: string }[] = [
    { id: 'trades', label: `平仓记录 (${trades.length})` },
    { id: 'deals', label: deals ? `成交明细 (${deals.length})` : '成交明细' },
    { id: 'positions', label: `当前持仓 (${positions.length})` },
  ];

  return (
    <section className="tx-panel overflow-hidden rounded-xl" aria-label="成交与持仓明细">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#22242A] bg-[#131418] px-3.5 py-2.5">
        <div className="flex items-center gap-1 rounded-lg border border-[#252830] bg-[#0C0C0F] p-0.5 text-xs" role="group" aria-label="明细类型">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              aria-pressed={tab === t.id}
              onClick={() => setTab(t.id)}
              className={`rounded px-2.5 py-1 font-bold transition ${
                tab === t.id ? 'bg-[#252830] text-[#86D99F]' : 'text-[#757E80] hover:text-[#F0F5F5]'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={exportCsv}
          disabled={trades.length === 0}
          title={`导出最近 ${trades.length} 笔平仓记录（UTF-8 CSV，可用 Excel 打开）`}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[#2A2D36] bg-[#1C1E23] px-3 py-1 text-xs font-bold text-[#F0F5F5] transition hover:border-[#86D99F] hover:text-[#86D99F] disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Download className="h-3.5 w-3.5" /> 导出平仓记录 CSV
        </button>
      </div>

      <div className="max-h-[360px] overflow-auto">
        {tab === 'trades' &&
          (trades.length === 0 ? (
            <EmptyState title="暂无平仓记录" description="该策略账户还没有已平仓的成交。" />
          ) : (
            <table className="w-full min-w-[1080px] border-collapse text-left text-xs">
              <thead className="sticky top-0 bg-[#111214] text-[10.5px] text-[#757E80]">
                <tr className="border-b border-[#22242A]">
                  <th scope="col" className={TH}>持仓 ID</th>
                  <th scope="col" className={TH}>方向 / 手数</th>
                  <th scope="col" className={TH}>开仓 (UTC)</th>
                  <th scope="col" className={`${TH} text-right`}>开仓价</th>
                  <th scope="col" className={TH}>平仓 (UTC)</th>
                  <th scope="col" className={`${TH} text-right`}>平仓价</th>
                  <th scope="col" className={`${TH} text-right`}>持仓时长</th>
                  <th scope="col" className={`${TH} text-right`}>毛利</th>
                  <th scope="col" className={`${TH} text-right`}>手续费 / 隔夜利息</th>
                  <th scope="col" className={`${TH} text-right`}>净盈亏</th>
                  <th scope="col" className={TH}>平仓原因</th>
                  <th scope="col" className={`${TH} text-right`}>K 线</th>
                </tr>
              </thead>
              <tbody className="font-mono-num divide-y divide-[#1E2027]">
                {trades.map((t) => {
                  const key = tradeKey(t);
                  const digits = digitsOf(t.symbol);
                  const focused = key === focusedKey;
                  return (
                    <tr
                      key={key}
                      onClick={() => onFocusTrade(t)}
                      className={`cursor-pointer transition ${focused ? 'bg-[#F2C366]/12' : 'hover:bg-[#1C1E23]'}`}
                    >
                      <td className={`${TD} text-[#C4CCCC]`}>#{t.positionId}</td>
                      <td className={TD}>
                        <SideCell side={t.side} lots={t.lots} />
                      </td>
                      <td className={`${TD} text-[#C4CCCC]`}>{fmtUtcTimestamp(t.entryTimeUnix)}</td>
                      <td className={`${TD} text-right text-[#F0F5F5]`}>{fmtPrice(t.entryPrice, digits)}</td>
                      <td className={`${TD} text-[#C4CCCC]`}>{fmtUtcTimestamp(t.exitTimeUnix)}</td>
                      <td className={`${TD} text-right text-[#F0F5F5]`}>{fmtPrice(t.exitPrice, digits)}</td>
                      <td className={`${TD} text-right text-[#757E80]`}>{fmtHoldDuration(t.holdMinutes)}</td>
                      <td className={`${TD} text-right ${pnlClass(t.grossProfit)}`}>{fmtUsd(t.grossProfit, true)}</td>
                      <td className={`${TD} text-right text-[#757E80]`}>
                        {fmtUsd(t.commission)} / <span className={pnlClass(t.swap)}>{fmtUsd(t.swap, true)}</span>
                      </td>
                      <td className={`${TD} text-right font-extrabold ${pnlClass(t.netProfit)}`}>{fmtUsd(t.netProfit, true)}</td>
                      <td className={`${TD} font-sans text-[#C4CCCC]`}>{dealReasonLabel(t.exitReason)}</td>
                      <td className={`${TD} text-right font-sans`}>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onFocusTrade(t);
                          }}
                          aria-label={`在 K 线上定位持仓 ${t.positionId}`}
                          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-bold text-[#86D99F] hover:bg-[#86D99F]/10"
                        >
                          <Crosshair className="h-3 w-3" /> 定位
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ))}

        {tab === 'deals' &&
          (!deals ? (
            dealsQuery.isError ? (
              <ErrorNotice className="m-3" title="成交明细加载失败" error={dealsQuery.error} onRetry={() => void dealsQuery.refetch()} />
            ) : (
              <LoadingBlock label="正在加载成交明细…" />
            )
          ) : deals.length === 0 ? (
            <EmptyState title="暂无成交明细" description="该策略账户还没有任何成交或资金记录。" />
          ) : (
            <>
              {dealsQuery.isError && (
                <ErrorNotice
                  compact
                  className="m-2"
                  title="成交明细自动刷新失败，当前显示的是上次成功加载的数据"
                  error={dealsQuery.error}
                  onRetry={() => void dealsQuery.refetch()}
                />
              )}
              <table className="w-full min-w-[980px] border-collapse text-left text-xs">
                <thead className="sticky top-0 bg-[#111214] text-[10.5px] text-[#757E80]">
                  <tr className="border-b border-[#22242A]">
                    <th scope="col" className={TH}>成交单号</th>
                    <th scope="col" className={TH}>持仓 ID</th>
                    <th scope="col" className={TH}>时间 (UTC)</th>
                    <th scope="col" className={TH}>品种</th>
                    <th scope="col" className={TH}>方向 / 类型</th>
                    <th scope="col" className={`${TH} text-right`}>手数</th>
                    <th scope="col" className={`${TH} text-right`}>成交价</th>
                    <th scope="col" className={`${TH} text-right`}>盈亏</th>
                    <th scope="col" className={`${TH} text-right`}>手续费 / 隔夜利息</th>
                    <th scope="col" className={TH}>来源</th>
                  </tr>
                </thead>
                <tbody className="font-mono-num divide-y divide-[#1E2027]">
                  {deals.map((d) => (
                    <tr key={d.ticket} className="hover:bg-[#1C1E23]">
                      <td className={`${TD} text-[#C4CCCC]`}>#{d.ticket}</td>
                      <td className={`${TD} text-[#757E80]`}>{d.positionId > 0 ? `#${d.positionId}` : '—'}</td>
                      <td className={`${TD} text-[#C4CCCC]`}>{fmtUtcTimestamp(d.timeUnix)}</td>
                      <td className={`${TD} text-[#F0F5F5]`}>{d.symbol || '—'}</td>
                      <td className={`${TD} font-sans text-[#C4CCCC]`}>
                        {dealSideLabel(d.side)} · {dealEntryLabel(d.entryType)}
                      </td>
                      <td className={`${TD} text-right text-[#C4CCCC]`}>{d.lots > 0 ? fmtLots(d.lots) : '—'}</td>
                      <td className={`${TD} text-right text-[#F0F5F5]`}>{fmtPrice(d.price, digitsOf(d.symbol))}</td>
                      <td className={`${TD} text-right font-bold ${pnlClass(d.profit)}`}>{fmtUsd(d.profit, true)}</td>
                      <td className={`${TD} text-right text-[#757E80]`}>
                        {fmtUsd(d.commission)} / <span className={pnlClass(d.swap)}>{fmtUsd(d.swap, true)}</span>
                      </td>
                      <td className={`${TD} font-sans text-[#757E80]`}>{dealReasonLabel(d.reason)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          ))}

        {tab === 'positions' &&
          (positions.length === 0 ? (
            <EmptyState title="当前没有持仓" />
          ) : (
            <table className="w-full min-w-[900px] border-collapse text-left text-xs">
              <thead className="sticky top-0 bg-[#111214] text-[10.5px] text-[#757E80]">
                <tr className="border-b border-[#22242A]">
                  <th scope="col" className={TH}>持仓 ID</th>
                  <th scope="col" className={TH}>品种</th>
                  <th scope="col" className={TH}>方向 / 手数</th>
                  <th scope="col" className={TH}>开仓 (UTC)</th>
                  <th scope="col" className={`${TH} text-right`}>开仓价 → 现价</th>
                  <th scope="col" className={`${TH} text-right`}>止损 / 止盈</th>
                  <th scope="col" className={`${TH} text-right`}>隔夜利息</th>
                  <th scope="col" className={`${TH} text-right`}>浮动盈亏</th>
                </tr>
              </thead>
              <tbody className="font-mono-num divide-y divide-[#1E2027]">
                {positions.map((p) => {
                  const digits = digitsOf(p.symbol);
                  return (
                    <tr key={p.positionId} className="hover:bg-[#1C1E23]">
                      <td className={`${TD} text-[#C4CCCC]`}>#{p.positionId}</td>
                      <td className={`${TD} font-bold text-[#F0F5F5]`}>{p.symbol}</td>
                      <td className={TD}>
                        <SideCell side={p.side} lots={p.lots} />
                      </td>
                      <td className={`${TD} text-[#C4CCCC]`}>{fmtUtcTimestamp(p.openTimeUnix)}</td>
                      <td className={`${TD} text-right text-[#F0F5F5]`}>
                        {fmtPrice(p.priceOpen, digits)} → {fmtPrice(p.priceCurrent, digits)}
                      </td>
                      <td className={`${TD} text-right`}>
                        <span className="text-[#F26682]/90">{fmtPrice(p.stopLoss, digits)}</span>
                        <span className="text-[#5D6466]"> / </span>
                        <span className="text-[#86D99F]/90">{fmtPrice(p.takeProfit, digits)}</span>
                      </td>
                      <td className={`${TD} text-right ${pnlClass(p.swap)}`}>{fmtUsd(p.swap, true)}</td>
                      <td className={`${TD} text-right font-extrabold ${pnlClass(p.floatingProfit)}`}>
                        {fmtUsd(p.floatingProfit, true)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ))}
      </div>
    </section>
  );
};
