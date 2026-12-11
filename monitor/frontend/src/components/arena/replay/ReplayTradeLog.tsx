import React from 'react';
import { fmtLots, fmtPoints, fmtPrice, fmtUsd, fmtUtcTimestamp, pnlClass } from '../../../lib/format';
import { exitReasonLabel, sideLabel } from '../../../lib/orderRules';
import { EmptyState } from '../../ui/QueryState';
import type { SessionSummary, TradeRow } from './replayStats';

interface ReplayTradeLogProps {
  rows: readonly TradeRow[];
  summary: SessionSummary;
  digits: number;
  commissionKnown: boolean;
}

const signedPoints = (points: number | null) => `${points !== null && points > 0 ? '+' : ''}${fmtPoints(points)}`;

/** Closed practice trades of this session (newest first) with the session totals. */
export const ReplayTradeLog: React.FC<ReplayTradeLogProps> = ({ rows, summary, digits, commissionKnown }) => (
  <div className="tx-panel overflow-hidden rounded-xl">
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#22242A] px-4 py-2">
      <span className="text-xs font-extrabold text-[#F0F5F5]">本次练习记录</span>
      <span className="font-mono-num flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-[#757E80]">
        <span>
          <span className="font-sans">已平仓</span> <b className="text-[#F0F5F5]">{summary.count}</b> <span className="font-sans">笔</span>
        </span>
        <span>
          <span className="font-sans">胜率{summary.winsByUsd ? '' : '（按点数）'}</span>{' '}
          <b className="text-[#F0F5F5]">{summary.winRatePct === null ? '—' : `${summary.winRatePct.toFixed(1)}%`}</b>
        </span>
        <span>
          <span className="font-sans">累计</span> <b className={pnlClass(summary.points)}>{signedPoints(summary.points)}</b>
        </span>
        <span>
          <span className="font-sans">累计净盈亏</span>{' '}
          <b className={pnlClass(summary.netUsd)}>{fmtUsd(summary.netUsd, true)}</b>
        </span>
      </span>
    </div>

    {rows.length === 0 ? (
      <EmptyState
        title="还没有练习成交"
        description="在右侧选择手数和方向开仓，然后逐根推进或自动播放 K 线，观察止损、止盈是否触发。"
        className="py-6"
      />
    ) : (
      <div className="max-h-[230px] overflow-auto">
        <table className="w-full border-collapse text-left text-xs">
          <thead className="sticky top-0 bg-[#111214] text-[10.5px] text-[#757E80]">
            <tr className="border-b border-[#22242A]">
              <th scope="col" className="px-3 py-2 font-semibold">#</th>
              <th scope="col" className="px-2 py-2 font-semibold">方向 / 手数</th>
              <th scope="col" className="px-2 py-2 text-right font-semibold">开仓 → 平仓</th>
              <th scope="col" className="px-2 py-2 font-semibold">平仓原因</th>
              <th scope="col" className="px-2 py-2 text-right font-semibold">点数</th>
              <th scope="col" className="px-3 py-2 text-right font-semibold">净盈亏</th>
            </tr>
          </thead>
          <tbody className="font-mono-num divide-y divide-[#1E2027]">
            {rows.map(({ trade: t, result }) => (
              <tr key={t.id} className="hover:bg-[#1C1E23]">
                <td className="px-3 py-1.5 text-[#757E80]">#{t.id}</td>
                <td className="px-2 py-1.5">
                  <span
                    className={`rounded px-1.5 py-0.5 font-sans text-[10px] font-bold ${t.side === 'LONG' ? 'tx-pill-green' : 'tx-pill-red'}`}
                  >
                    {sideLabel(t.side)} {fmtLots(t.lots)} 手
                  </span>
                </td>
                <td className="px-2 py-1.5 text-right text-[#F0F5F5]" title={`${fmtUtcTimestamp(t.entryTime)} → ${fmtUtcTimestamp(t.exitTime)} UTC`}>
                  {fmtPrice(t.entryPrice, digits)} → {fmtPrice(t.exitPrice, digits)}
                </td>
                <td className="px-2 py-1.5 font-sans text-[11px] text-[#C4CCCC]">
                  {exitReasonLabel(t.reason)}
                  {t.gap && <span className="text-[#F2C366]">（跳空，按开盘价成交）</span>}
                </td>
                <td className={`px-2 py-1.5 text-right ${pnlClass(result.points)}`}>{signedPoints(result.points)}</td>
                <td className={`px-3 py-1.5 text-right font-extrabold ${pnlClass(result.netUsd)}`}>
                  {fmtUsd(result.netUsd, true)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )}

    <p className="border-t border-[#22242A] px-4 py-1.5 text-[10px] leading-relaxed text-[#5D6466]">
      点数 = 价格变动（已含点差）；净盈亏 = 价格变动折合 USD
      {commissionKnown ? ' − 开仓和平仓手续费' : '（手续费设置未加载，未扣手续费）'}。
    </p>
  </div>
);
