import React from 'react';
import { Clock } from 'lucide-react';
import { fmtNum, fmtPrice, fmtUtcTimestamp, pnlClass } from '../../../lib/format';
import type { CfdMarketTickerDto, FlashArenaStateDto } from '../../../types/arena';
import { MarketQuoteBadges } from '../../ui/MarketBadges';
import { roundOutcomeMeta } from './flashOdds';

export type FlashPhase = 'open' | 'locked' | 'settling';

interface FlashRoundPanelProps {
  state: FlashArenaStateDto;
  /** Price digits of the symbol (undefined = derived from the price). */
  digits: number | undefined;
  /** Seconds until the round ends, counted down locally from the server's value. */
  remaining: number | null;
  phase: FlashPhase;
  market: CfdMarketTickerDto | undefined;
}

const PHASE_META: Record<FlashPhase, { label: string; className: string }> = {
  open: { label: '距本轮结算', className: 'border-[#86D99F]/40 bg-[#121D18] text-[#86D99F]' },
  locked: { label: '已封盘，等待结算', className: 'border-[#F2C366]/50 bg-[#211C12] text-[#F2C366]' },
  settling: { label: '结算中，等待下一轮', className: 'border-[#3A3E4A] bg-[#1A1B1F] text-[#C4CCCC]' },
};

function signedPrice(value: number, digits: number | undefined): string {
  return `${value > 0 ? '+' : ''}${fmtPrice(value, digits)}`;
}

function poolPts(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/** Current round: price against the strike, countdown, both pools and the most recent settled rounds. */
export const FlashRoundPanel: React.FC<FlashRoundPanelProps> = ({ state, digits, remaining, phase, market }) => {
  const delta = Number.isFinite(state.priceDelta) ? state.priceDelta : 0;
  const pct = Number.isFinite(state.priceDeltaPct) ? state.priceDeltaPct : 0;
  // Relative to the strike right now; FLAT (equal) refunds the bets, it is never shown as "down".
  const live = roundOutcomeMeta(delta > 0 ? 'UP' : delta < 0 ? 'DOWN' : 'FLAT');
  const phaseMeta = PHASE_META[phase];
  const mm = remaining === null ? '--' : String(Math.floor(remaining / 60)).padStart(2, '0');
  const ss = remaining === null ? '--' : String(remaining % 60).padStart(2, '0');

  const up = poolPts(state.upPoolPts);
  const down = poolPts(state.downPoolPts);
  const total = up + down;
  const upPct = total > 0 ? Math.round((up / total) * 100) : 50;
  const multiplier = (m: number) => (Number.isFinite(m) && m > 0 ? `${m.toFixed(2)}x` : '—');

  return (
    <div className="tx-panel rounded-xl p-4">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#22242A] pb-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-[11px] text-[#757E80]">
            <span className="font-mono-num">
              第 {state.currentRoundNumber} 轮 · {state.symbol}
            </span>
            {market && <MarketQuoteBadges market={market} />}
          </div>
          <div className="mt-1 flex flex-wrap items-baseline gap-2.5">
            <span className="font-mono-num text-2xl font-black text-[#F0F5F5]">{fmtPrice(state.currentPrice, digits)}</span>
            <span className={`font-mono-num text-sm font-extrabold ${pnlClass(delta)}`}>
              {delta === 0 ? '0' : signedPrice(delta, digits)} ({pct > 0 ? '+' : ''}
              {pct.toFixed(3)}%)
            </span>
            <span className={`rounded border px-1.5 py-0.5 text-[10.5px] font-bold ${live.className}`}>
              较基准价：{live.label}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <div className="text-right">
            <div className="text-[10.5px] text-[#757E80]">本轮基准价</div>
            <div className="font-mono-num text-base font-extrabold text-[#F2C366]">{fmtPrice(state.strikePrice, digits)}</div>
          </div>
          <div
            className={`flex min-w-[108px] flex-col items-center rounded-xl border px-3 py-1.5 ${phaseMeta.className}`}
            role="timer"
            aria-live="off"
          >
            <span className="flex items-center gap-1 text-[10px] font-bold">
              <Clock className="h-3 w-3" /> {phaseMeta.label}
            </span>
            <span className="font-mono-num text-xl font-black">
              {mm}:{ss}
            </span>
          </div>
        </div>
      </div>

      <div className="mt-3">
        <div className="font-mono-num mb-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] font-bold">
          <span className="text-[#86D99F]">
            <span className="font-sans">看涨池</span> {fmtNum(up)} <span className="font-sans">积分 · 当前赔率</span>{' '}
            {multiplier(state.upMultiplier)}
          </span>
          <span className="text-[#F26682]">
            <span className="font-sans">看跌池</span> {fmtNum(down)} <span className="font-sans">积分 · 当前赔率</span>{' '}
            {multiplier(state.downMultiplier)}
          </span>
        </div>
        <div className="flex h-2.5 overflow-hidden rounded-full bg-[#0C0C0F]" aria-hidden="true">
          {total > 0 ? (
            <>
              <div className="bg-[#86D99F] transition-all duration-500" style={{ width: `${upPct}%` }} />
              <div className="bg-[#F26682] transition-all duration-500" style={{ width: `${100 - upPct}%` }} />
            </>
          ) : (
            <div className="w-full bg-[#23252B]" />
          )}
        </div>
        <p className="mt-1.5 text-[10.5px] text-[#757E80]">
          {total > 0 ? `看涨 ${upPct}% · 看跌 ${100 - upPct}%。` : '本轮暂无预测。'}
          当前赔率由服务端给出；每注以成交时锁定的赔率结算。
        </p>
      </div>

      <div className="mt-4 border-t border-[#22242A] pt-3">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-1 text-[11px]">
          <span className="font-bold text-[#C4CCCC]">最近结算（左侧为最新）</span>
          <span className="text-[10.5px] text-[#757E80]">结算价高于基准价 = 涨 · 低于 = 跌 · 相等 = 持平（退还积分）</span>
        </div>
        {state.recentRounds.length === 0 ? (
          <p className="py-2 text-[11px] text-[#757E80]">暂无已结算的轮次。</p>
        ) : (
          <ol className="flex flex-wrap gap-1.5">
            {state.recentRounds.map((r) => {
              const meta = roundOutcomeMeta(r.outcome);
              return (
                <li
                  key={`${r.symbol}-${r.roundNumber}`}
                  title={`第 ${r.roundNumber} 轮：${fmtPrice(r.openPrice, digits)} → ${fmtPrice(r.closePrice, digits)} · ${fmtUtcTimestamp(r.settledUnix)} UTC`}
                  className={`font-mono-num flex h-9 w-12 flex-col items-center justify-center rounded-lg border text-[10.5px] font-extrabold ${meta.className}`}
                >
                  <span className="font-sans">{meta.label}</span>
                  <span className="text-[8.5px] opacity-75">#{String(r.roundNumber).slice(-3)}</span>
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </div>
  );
};
