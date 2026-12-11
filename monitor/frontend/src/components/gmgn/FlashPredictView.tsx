import React, { useEffect, useState } from 'react';
import {
  Clock,
  Flame,
  TrendingDown,
  TrendingUp,
  Trophy,
  Zap,
} from 'lucide-react';
import type { FlashArenaStateDto } from '../../types/arena';
import { fmtPrice, fmtUtcTimestamp } from '../../lib/format';

interface FlashPredictViewProps {
  symbol: string;
  onSymbolChange: (sym: string) => void;
  state: FlashArenaStateDto | undefined;
  onPlaceBet: (symbol: string, direction: 'UP' | 'DOWN', stakePts: number) => Promise<void>;
}

const FLASH_SYMBOLS = [
  { id: 'XAUUSD', label: 'XAUUSD 现货黄金' },
  { id: 'NAS100', label: 'NAS100 纳斯达克' },
  { id: 'EURUSD', label: 'EURUSD 欧元/美元' },
  { id: 'WTI', label: 'WTI 美国原油' },
];

const STAKES = [50, 100, 250, 500];

export const FlashPredictView: React.FC<FlashPredictViewProps> = ({
  symbol,
  onSymbolChange,
  state,
  onPlaceBet,
}) => {
  const [stakePts, setStakePts] = useState(100);
  const [submitting, setSubmitting] = useState(false);
  const [localSec, setLocalSec] = useState<number>(state?.secondsRemaining ?? 300);

  useEffect(() => {
    if (state) setLocalSec(state.secondsRemaining);
  }, [state]);

  useEffect(() => {
    const id = window.setInterval(() => setLocalSec((s) => Math.max(0, s - 1)), 1000);
    return () => window.clearInterval(id);
  }, []);

  if (!state) {
    return (
      <div className="gm-panel rounded-xl p-10 text-center text-xs text-[#757E80]">
        正在加载 5m 闪电预测盘口...
      </div>
    );
  }

  const mm = String(Math.floor(localSec / 60)).padStart(2, '0');
  const ss = String(localSec % 60).padStart(2, '0');
  const totalPool = Math.max(1, state.upPoolPts + state.downPoolPts);
  const upPct = Math.round((state.upPoolPts / totalPool) * 100);
  const dnPct = 100 - upPct;
  const isUp = state.priceDelta >= 0;
  const locked = localSec < 10;

  const submit = async (dir: 'UP' | 'DOWN') => {
    if (submitting || locked) return;
    setSubmitting(true);
    try {
      await onPlaceBet(state.symbol, dir, stakePts);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-3">
      {/* Top Bar: Symbol Switcher + Points & Streak */}
      <div className="gm-panel flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <Zap className="h-4 w-4 text-[#F2C366]" />
          <h2 className="text-sm font-extrabold text-[#F0F5F5]">
            Trading X · 5 分钟闪电涨跌竞猜（零风险积分盘）
          </h2>
          <div className="ml-2 flex flex-wrap items-center gap-1">
            {FLASH_SYMBOLS.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => onSymbolChange(s.id)}
                className={`font-mono-num rounded-lg px-2.5 py-1 text-[11px] font-bold transition ${
                  symbol === s.id
                    ? 'bg-[#282A32] text-[#86D99F] ring-1 ring-[#86D99F]/40'
                    : 'bg-[#0C0C0F] text-[#757E80] hover:text-[#F0F5F5]'
                }`}
              >
                {s.label}
              </button>
            ))}
          </div>
        </div>

        <div className="font-mono-num flex items-center gap-3 text-xs">
          <span className="gm-pill-yellow inline-flex items-center gap-1 rounded-lg px-2.5 py-1 font-extrabold">
            <Trophy className="h-3.5 w-3.5" /> {state.arenaPoints.toLocaleString()} PTS
          </span>
          <span className="gm-pill-green inline-flex items-center gap-1 rounded-lg px-2.5 py-1 font-bold">
            <Flame className="h-3.5 w-3.5" /> 连胜 {state.winStreak} · 胜率{' '}
            {state.totalBets > 0 ? ((state.totalWins * 100) / state.totalBets).toFixed(0) : 0}%
          </span>
        </div>
      </div>

      {/* Main Arena Split */}
      <div className="grid grid-cols-1 gap-3 xl:grid-cols-[minmax(0,1fr)_380px]">
        {/* Left: Live 5m Round Cockpit + Bead Road */}
        <div className="min-w-0 space-y-3">
          <div className="gm-panel rounded-xl p-5">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#22242A] pb-4">
              <div>
                <div className="font-mono-num text-[11px] text-[#757E80]">
                  ROUND #{state.currentRoundNumber} · {state.symbol} 5-MINUTE CANDLE
                </div>
                <div className="mt-1 flex items-baseline gap-3">
                  <span className="font-mono-num text-3xl font-black text-[#F0F5F5]">
                    {fmtPrice(state.currentPrice, state.symbol)}
                  </span>
                  <span
                    className={`font-mono-num rounded-md px-2 py-0.5 text-sm font-extrabold ${
                      isUp ? 'gm-pill-green' : 'gm-pill-red'
                    }`}
                  >
                    {isUp ? '+' : ''}
                    {state.priceDelta.toFixed(state.symbol === 'EURUSD' ? 5 : 2)} (
                    {isUp ? '+' : ''}
                    {state.priceDeltaPct.toFixed(3)}%)
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-4">
                <div className="text-right">
                  <div className="text-[10.5px] text-[#757E80]">本轮锁定基准价 (Strike)</div>
                  <div className="font-mono-num text-lg font-extrabold text-[#F2C366]">
                    {fmtPrice(state.strikePrice, state.symbol)}
                  </div>
                </div>
                <div
                  className={`flex flex-col items-center justify-center rounded-xl border px-4 py-2 ${
                    locked
                      ? 'border-[#F26682]/60 bg-[#231418] text-[#F26682]'
                      : 'border-[#86D99F]/40 bg-[#121D18] text-[#86D99F]'
                  }`}
                >
                  <div className="flex items-center gap-1 text-[10px] font-bold">
                    <Clock className="h-3 w-3" /> {locked ? '已封盘结算' : '距本轮结算'}
                  </div>
                  <div className="font-mono-num text-2xl font-black">
                    {mm}:{ss}
                  </div>
                </div>
              </div>
            </div>

            {/* Live Pool Odds Bar */}
            <div className="mt-4">
              <div className="font-mono-num mb-1.5 flex items-center justify-between text-xs font-bold">
                <span className="text-[#86D99F]">
                  看涨池 {state.upPoolPts.toLocaleString()} PTS ({upPct}%) · 赔率 {state.upMultiplier.toFixed(2)}x
                </span>
                <span className="text-[#F26682]">
                  赔率 {state.downMultiplier.toFixed(2)}x · ({dnPct}%) {state.downPoolPts.toLocaleString()} PTS 看跌池
                </span>
              </div>
              <div className="flex h-3 overflow-hidden rounded-full bg-[#0C0C0F]">
                <div className="bg-[#86D99F] transition-all duration-500" style={{ width: `${upPct}%` }} />
                <div className="bg-[#F26682] transition-all duration-500" style={{ width: `${dnPct}%` }} />
              </div>
            </div>

            {/* Bead Road History (Recent 12 Rounds) */}
            <div className="mt-5 border-t border-[#22242A] pt-4">
              <div className="mb-2 flex items-center justify-between text-xs">
                <span className="font-bold text-[#C4CCCC]">最近 5m 结算路单（左新右旧）</span>
                <span className="text-[11px] text-[#757E80]">收高于基准价 = 涨 · 收低于基准价 = 跌</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {state.recentRounds.map((r) => {
                  const up = r.outcome === 'UP';
                  return (
                    <div
                      key={r.roundNumber}
                      title={`#${r.roundNumber}: ${fmtPrice(r.openPrice, r.symbol)} → ${fmtPrice(r.closePrice, r.symbol)}`}
                      className={`font-mono-num flex h-9 w-12 flex-col items-center justify-center rounded-lg border text-[10px] font-extrabold ${
                        up
                          ? 'border-[#86D99F]/40 bg-[#121D18] text-[#86D99F]'
                          : 'border-[#F26682]/40 bg-[#231418] text-[#F26682]'
                      }`}
                    >
                      <span>{up ? '↑ 涨' : '↓ 跌'}</span>
                      <span className="text-[8.5px] opacity-75">#{String(r.roundNumber).slice(-3)}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Active & Settled Bets Ledger */}
          <div className="gm-panel overflow-hidden rounded-xl">
            <div className="border-b border-[#22242A] px-4 py-2.5 text-xs font-extrabold text-[#F0F5F5]">
              我的闪电预测记录（进行中 {state.activeBets.length} · 已结算 {state.recentBets.length}）
            </div>
            <div className="max-h-[260px] overflow-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead className="sticky top-0 bg-[#111214] text-[10.5px] uppercase text-[#757E80]">
                  <tr className="border-b border-[#22242A]">
                    <th className="px-3.5 py-2">轮次 / 品种</th>
                    <th className="px-2.5 py-2">方向</th>
                    <th className="px-2.5 py-2 text-right">基准价</th>
                    <th className="px-2.5 py-2 text-right">投入积分</th>
                    <th className="px-2.5 py-2 text-right">锁定赔率</th>
                    <th className="px-2.5 py-2 text-right">状态 / 派彩</th>
                    <th className="px-3.5 py-2 text-right">时间</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1E2027] font-mono-num">
                  {[...state.activeBets, ...state.recentBets].length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-8 text-center font-sans text-xs text-[#757E80]">
                        暂无预测记录，在右侧选择积分一键押注本轮 5m 涨跌！
                      </td>
                    </tr>
                  ) : (
                    [...state.activeBets, ...state.recentBets].map((b) => (
                      <tr key={b.betId} className="hover:bg-[#1C1E23]">
                        <td className="px-3.5 py-2 text-[#F0F5F5]">
                          #{b.roundNumber} · <b>{b.symbol}</b>
                        </td>
                        <td className="px-2.5 py-2">
                          <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${b.direction === 'UP' ? 'gm-pill-green' : 'gm-pill-red'}`}>
                            {b.direction === 'UP' ? '↑ 看涨' : '↓ 看跌'}
                          </span>
                        </td>
                        <td className="px-2.5 py-2 text-right text-[#C4CCCC]">{fmtPrice(b.strikePrice, b.symbol)}</td>
                        <td className="px-2.5 py-2 text-right text-[#F0F5F5]">{b.stakePts} PTS</td>
                        <td className="px-2.5 py-2 text-right text-[#F2C366]">{b.lockedMultiplier.toFixed(2)}x</td>
                        <td className="px-2.5 py-2 text-right font-bold">
                          {b.status === 'OPEN' ? (
                            <span className="text-[#54ADFF]">待结算</span>
                          ) : b.status === 'WON' ? (
                            <span className="text-[#86D99F]">+{b.payoutPts} PTS</span>
                          ) : b.status === 'PUSH' ? (
                            <span className="text-[#F2C366]">平盘退回</span>
                          ) : (
                            <span className="text-[#F26682]">未命中</span>
                          )}
                        </td>
                        <td className="px-3.5 py-2 text-right text-[#757E80]">
                          {fmtUtcTimestamp(b.placedUnix).slice(11)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* Right: Quick Prediction Execution Box */}
        <div className="gm-panel h-fit rounded-xl p-4">
          <div className="border-b border-[#22242A] pb-3">
            <h3 className="text-sm font-extrabold text-[#F0F5F5]">极速押注本轮 ({state.symbol})</h3>
            <p className="mt-0.5 text-[11px] text-[#757E80]">
              仅消耗赛季模拟积分，5 分钟自动按伦敦报价结算派彩
            </p>
          </div>

          <div className="mt-4 space-y-4">
            <div>
              <div className="mb-1.5 flex justify-between text-xs">
                <span className="text-[#C4CCCC]">投入赛季积分 (PTS)</span>
                <span className="font-mono-num text-[#F2C366]">余额 {state.arenaPoints.toLocaleString()}</span>
              </div>
              <div className="grid grid-cols-4 gap-1.5">
                {STAKES.map((amt) => (
                  <button
                    key={amt}
                    type="button"
                    onClick={() => setStakePts(amt)}
                    className={`font-mono-num rounded-lg border py-2 text-xs font-extrabold transition ${
                      stakePts === amt
                        ? 'border-[#F2C366] bg-[#F2C366]/15 text-[#F2C366]'
                        : 'border-[#252830] bg-[#0C0C0F] text-[#C4CCCC] hover:border-[#3A3E4A]'
                    }`}
                  >
                    {amt}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2.5">
              <button
                type="button"
                disabled={submitting || locked}
                onClick={() => void submit('UP')}
                className="flex items-center justify-between rounded-xl bg-[#86D99F] px-4 py-3.5 text-[#0C0C0F] transition hover:bg-[#9ee5b4] disabled:opacity-45"
              >
                <div className="flex items-center gap-2">
                  <TrendingUp className="h-5 w-5" />
                  <div className="text-left">
                    <div className="text-sm font-black">看涨 CALL ↑</div>
                    <div className="font-mono-num text-[11px] font-bold opacity-80">
                      预计派彩 +{Math.round(stakePts * state.upMultiplier)} PTS
                    </div>
                  </div>
                </div>
                <span className="font-mono-num rounded-lg bg-black/15 px-2.5 py-1 text-sm font-black">
                  {state.upMultiplier.toFixed(2)}x
                </span>
              </button>

              <button
                type="button"
                disabled={submitting || locked}
                onClick={() => void submit('DOWN')}
                className="flex items-center justify-between rounded-xl bg-[#F26682] px-4 py-3.5 text-[#0C0C0F] transition hover:bg-[#f68097] disabled:opacity-45"
              >
                <div className="flex items-center gap-2">
                  <TrendingDown className="h-5 w-5" />
                  <div className="text-left">
                    <div className="text-sm font-black">看跌 PUT ↓</div>
                    <div className="font-mono-num text-[11px] font-bold opacity-80">
                      预计派彩 +{Math.round(stakePts * state.downMultiplier)} PTS
                    </div>
                  </div>
                </div>
                <span className="font-mono-num rounded-lg bg-black/15 px-2.5 py-1 text-sm font-black">
                  {state.downMultiplier.toFixed(2)}x
                </span>
              </button>
            </div>

            <div className="rounded-lg border border-[#22242A] bg-[#0C0C0F] p-3 text-[11px] leading-relaxed text-[#757E80]">
              <b className="text-[#C4CCCC]">规则说明：</b>每 5 分钟自然整数时段自动开盘并锁定基准价，倒计时最后 10 秒封盘。适合盘整期训练盘感与赢取赛季积分。
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
