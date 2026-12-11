import React from 'react';
import { fmtNum, fmtPrice, fmtUtcTimestamp, pnlClass } from '../../../lib/format';
import type { FlashBetDto } from '../../../types/arena';
import { EmptyState } from '../../ui/QueryState';
import { betOutcome, directionLabel } from './flashOdds';

interface FlashBetLedgerProps {
  /** Open bets first, then settled ones, as the server lists them. */
  bets: readonly FlashBetDto[];
  digitsOf: (symbol: string) => number | undefined;
}

function signedPoints(value: number | null): string {
  if (value === null) return '—';
  return `${value > 0 ? '+' : ''}${fmtNum(value)}`;
}

/** The signed-in user's own bets of this symbol, as returned by the server. */
export const FlashBetLedger: React.FC<FlashBetLedgerProps> = ({ bets, digitsOf }) => {
  const open = bets.filter((b) => (b.status ?? '').toUpperCase() === 'OPEN').length;
  return (
    <div className="tx-panel overflow-hidden rounded-xl">
      <div className="border-b border-[#22242A] px-4 py-2.5 text-xs font-extrabold text-[#F0F5F5]">
        我的预测记录
        <span className="ml-2 font-normal text-[#757E80]">
          进行中 {open} · 已结算 {bets.length - open}
        </span>
      </div>
      {bets.length === 0 ? (
        <EmptyState title="暂无预测记录" description="在右侧输入积分并选择看涨或看跌即可参与本轮。" className="py-6" />
      ) : (
        <div className="max-h-[260px] overflow-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead className="sticky top-0 bg-[#111214] text-[10.5px] text-[#757E80]">
              <tr className="border-b border-[#22242A]">
                <th scope="col" className="px-3 py-2 font-semibold">轮次 / 品种</th>
                <th scope="col" className="px-2 py-2 font-semibold">方向</th>
                <th scope="col" className="px-2 py-2 text-right font-semibold">基准价</th>
                <th scope="col" className="px-2 py-2 text-right font-semibold">投入</th>
                <th scope="col" className="px-2 py-2 text-right font-semibold">锁定赔率</th>
                <th scope="col" className="px-2 py-2 text-right font-semibold">结果</th>
                <th scope="col" className="px-2 py-2 text-right font-semibold">积分变动</th>
                <th scope="col" className="px-3 py-2 text-right font-semibold">时间 (UTC)</th>
              </tr>
            </thead>
            <tbody className="font-mono-num divide-y divide-[#1E2027]">
              {bets.map((b) => {
                const outcome = betOutcome(b);
                return (
                  <tr key={b.betId} className="hover:bg-[#1C1E23]">
                    <td className="px-3 py-1.5 text-[#F0F5F5]">
                      #{b.roundNumber} · <b>{b.symbol}</b>
                    </td>
                    <td className="px-2 py-1.5">
                      <span
                        className={`rounded px-1.5 py-0.5 font-sans text-[10px] font-bold ${
                          b.direction === 'UP' ? 'tx-pill-green' : b.direction === 'DOWN' ? 'tx-pill-red' : 'bg-[#23252B] text-[#C4CCCC]'
                        }`}
                      >
                        {directionLabel(b.direction)}
                      </span>
                    </td>
                    <td className="px-2 py-1.5 text-right text-[#C4CCCC]">{fmtPrice(b.strikePrice, digitsOf(b.symbol))}</td>
                    <td className="px-2 py-1.5 text-right text-[#F0F5F5]">{fmtNum(b.stakePts)}</td>
                    <td className="px-2 py-1.5 text-right text-[#F2C366]">
                      {Number.isFinite(b.lockedMultiplier) ? `${b.lockedMultiplier.toFixed(2)}x` : '—'}
                    </td>
                    <td className={`px-2 py-1.5 text-right font-sans font-bold ${outcome.className}`}>{outcome.label}</td>
                    <td className={`px-2 py-1.5 text-right font-bold ${pnlClass(outcome.net)}`}>{signedPoints(outcome.net)}</td>
                    <td className="px-3 py-1.5 text-right text-[#757E80]">{fmtUtcTimestamp(b.placedUnix).slice(5) || '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="border-t border-[#22242A] px-4 py-1.5 text-[10px] text-[#5D6466]">
        投入与积分变动单位均为积分；命中返还的积分已包含本金，「积分变动」为扣除本金后的净变化。
      </p>
    </div>
  );
};
