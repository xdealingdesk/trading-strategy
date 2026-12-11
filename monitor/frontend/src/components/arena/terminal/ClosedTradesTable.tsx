import React from 'react';
import { Crosshair, Share2 } from 'lucide-react';
import { fmtHoldDuration, fmtLots, fmtPct, fmtPrice, fmtUsd, fmtUtcTimestamp, pnlClass } from '../../../lib/format';
import { exitReasonLabel, sideLabel } from '../../../lib/orderRules';
import type { PaperClosedTradeDto } from '../../../types/arena';
import { EmptyState } from '../../ui/QueryState';

interface ClosedTradesTableProps {
  trades: PaperClosedTradeDto[];
  digits: number | undefined;
  /** Scrolls the chart to the trade. */
  onFocus: (trade: PaperClosedTradeDto) => void;
  /** Opens the paper-trading result card. */
  onShare: (trade: PaperClosedTradeDto) => void;
}

const TH = 'px-2 py-2 font-semibold';
const ICON_BTN = 'rounded p-1 text-[#757E80] transition hover:bg-[#23252B] hover:text-[#F0F5F5]';

/** The viewer's closed paper trades on this symbol (newest first, as sent by the server). */
export const ClosedTradesTable: React.FC<ClosedTradesTableProps> = ({ trades, digits, onFocus, onShare }) => {
  if (trades.length === 0) {
    return <EmptyState title="暂无该品种的历史成交" description="平仓后的交易（含止损、止盈与零过夜自动平仓）会显示在这里。" />;
  }

  return (
    <table className="w-full min-w-[860px] border-collapse text-left text-[11px]">
      <thead className="sticky top-0 bg-[#111214] text-[10px] text-[#757E80]">
        <tr className="border-b border-[#22242A]">
          <th className="px-3 py-2 font-semibold">平仓时间（UTC）</th>
          <th className={TH}>方向 / 手数</th>
          <th className={`${TH} text-right`}>开仓 → 平仓</th>
          <th className={`${TH} text-right`}>持仓时长</th>
          <th className={`${TH} text-right`} title="开仓与平仓手续费合计 / 隔夜利息（正数为收入）">
            手续费 / 隔夜利息
          </th>
          <th className={`${TH} text-right`}>净盈亏</th>
          <th className={TH}>平仓原因</th>
          <th className="px-3 py-2 text-right font-semibold">操作</th>
        </tr>
      </thead>
      <tbody className="font-mono-num divide-y divide-[#1C1E24]">
        {trades.map((t) => (
          <tr key={t.tradeId} className="hover:bg-[#1B1D22]">
            <td className="px-3 py-2 text-[#C4CCCC]">{fmtUtcTimestamp(t.exitTimeUnix)}</td>
            <td className="px-2 py-2">
              <span className={`font-sans font-bold ${t.side === 'SHORT' ? 'text-[#F26682]' : 'text-[#86D99F]'}`}>
                {sideLabel(t.side)}
              </span>
              <span className="ml-1 text-[#C4CCCC]">{fmtLots(t.lots)} 手</span>
            </td>
            <td className="px-2 py-2 text-right text-[#F0F5F5]">
              {fmtPrice(t.entryPrice, digits)} → {fmtPrice(t.exitPrice, digits)}
            </td>
            <td className="px-2 py-2 text-right text-[#757E80]">{fmtHoldDuration(t.holdMinutes)}</td>
            <td className="px-2 py-2 text-right text-[#C4CCCC]">
              {fmtUsd(-Math.abs(t.commission))} / <span className={pnlClass(t.swap)}>{fmtUsd(t.swap, true)}</span>
            </td>
            <td className="px-2 py-2 text-right">
              <div className={`font-bold ${pnlClass(t.netPnl)}`}>{fmtUsd(t.netPnl, true)}</div>
              <div className={`text-[10px] ${pnlClass(t.returnPct)}`}>{fmtPct(t.returnPct)}</div>
            </td>
            <td className="px-2 py-2 font-sans text-[#C4CCCC]">{exitReasonLabel(t.exitReason)}</td>
            <td className="px-3 py-2 text-right">
              <div className="inline-flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => onFocus(t)}
                  title="在 K 线上定位这笔交易"
                  aria-label={`在 K 线上定位 ${t.symbol} 交易`}
                  className={ICON_BTN}
                >
                  <Crosshair className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => onShare(t)}
                  title="生成模拟盘成绩卡"
                  aria-label={`生成 ${t.symbol} 交易成绩卡`}
                  className={ICON_BTN}
                >
                  <Share2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
};
