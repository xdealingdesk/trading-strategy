import React, { useId, useState } from 'react';
import { TrendingDown, TrendingUp } from 'lucide-react';
import { useAuth } from '../../../auth/AuthContext';
import { useTradeActions } from '../../../hooks/useTradeActions';
import { fmtNum } from '../../../lib/format';
import type { FlashArenaStateDto } from '../../../types/arena';
import { lockedMultiplierPreview, winPayout, type FlashDirection } from './flashOdds';
import type { FlashPhase } from './FlashRoundPanel';

interface FlashBetTicketProps {
  state: FlashArenaStateDto;
  phase: FlashPhase;
  /** Feed down / market closed / quote stale: betting paused. */
  blockedReason: string | null;
  roundMinutes: number | null;
}

/** Quick stake picks; only those within the available points are offered. */
const QUICK_STAKES = [10, 50, 100, 500];

type StakeParse = { ok: true; stake: number } | { ok: false; error: string };

/** Whole points, > 0, not above the available points. Invalid input is reported, never rewritten. */
function parseStake(input: string, available: number | null): StakeParse {
  const text = input.trim();
  if (!text) return { ok: false, error: '请输入投入积分' };
  if (!/^\d+$/.test(text)) return { ok: false, error: '积分必须是正整数' };
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value <= 0) return { ok: false, error: '积分必须大于 0' };
  if (available !== null && value > available) return { ok: false, error: `超过可用积分（${fmtNum(available)}）` };
  return { ok: true, stake: value };
}

const DIRECTIONS: { dir: FlashDirection; title: string; rule: string; className: string }[] = [
  { dir: 'UP', title: '看涨 ↑', rule: '结算价高于基准价即命中', className: 'bg-[#86D99F] hover:bg-[#9ee5b4]' },
  { dir: 'DOWN', title: '看跌 ↓', rule: '结算价低于基准价即命中', className: 'bg-[#F26682] hover:bg-[#f68097]' },
];

export const FlashBetTicket: React.FC<FlashBetTicketProps> = ({ state, phase, blockedReason, roundMinutes }) => {
  const inputId = useId();
  const errorId = useId();
  const { isAuthenticated, requireAuth, openAuth } = useAuth();
  const { placeFlashBet } = useTradeActions();
  const available =
    isAuthenticated && Number.isFinite(state.arenaPoints) ? Math.max(0, Math.floor(state.arenaPoints)) : null;
  const [stakeText, setStakeText] = useState(() =>
    available === null ? '100' : available > 0 ? String(Math.min(100, available)) : '',
  );
  const [submitting, setSubmitting] = useState(false);

  const parsed = parseStake(stakeText, available);
  const stake = parsed.ok ? parsed.stake : null;
  const noPoints = available === 0;
  const stakeError = !isAuthenticated || noPoints || parsed.ok ? null : parsed.error;
  const closedReason =
    phase === 'settling' ? '本轮已结束，正在结算，请等待下一轮' : phase === 'locked' ? '本轮已封盘，请等待下一轮开盘' : null;
  const pausedReason = blockedReason ?? closedReason;
  // Signed-out visitors may press the buttons: that opens the sign-in dialog.
  const canPress = !submitting && !pausedReason && (!isAuthenticated || (parsed.ok && !noPoints));
  const quick = QUICK_STAKES.filter((q) => available === null || q <= available);

  const submit = async (direction: FlashDirection) => {
    if (!requireAuth()) return;
    if (!canPress || !parsed.ok) return;
    setSubmitting(true);
    try {
      await placeFlashBet(state.symbol, direction, parsed.stake);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="tx-panel h-fit space-y-3.5 rounded-xl p-4">
      <div className="border-b border-[#22242A] pb-2.5">
        <h3 className="text-sm font-extrabold text-[#F0F5F5]">参与本轮预测（{state.symbol}）</h3>
        <p className="mt-0.5 text-[10.5px] leading-relaxed text-[#757E80]">使用平台虚拟积分参与，不涉及任何真实资金。</p>
      </div>

      <div>
        <div className="mb-1 flex items-center justify-between text-[11px]">
          <label htmlFor={inputId} className="font-semibold text-[#757E80]">
            投入积分
          </label>
          {available !== null && (
            <span className="font-mono-num text-[#F2C366]">
              <span className="font-sans">可用</span> {fmtNum(available)}
            </span>
          )}
        </div>
        <input
          id={inputId}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          spellCheck={false}
          value={stakeText}
          onChange={(e) => setStakeText(e.target.value)}
          disabled={noPoints}
          aria-invalid={stakeError ? true : undefined}
          aria-describedby={stakeError ? errorId : undefined}
          className={`font-mono-num w-full rounded-lg border bg-[#0C0C0F] px-2.5 py-1.5 text-sm font-bold text-[#F0F5F5] outline-none disabled:opacity-50 ${
            stakeError ? 'border-[#F26682]/70' : 'border-[#252830] focus:border-[#F2C366]'
          }`}
        />
        {stakeError && (
          <p id={errorId} role="alert" className="mt-1 text-[10.5px] font-semibold text-[#F26682]">
            {stakeError}
          </p>
        )}
        {noPoints && (
          <p className="mt-1 text-[10.5px] leading-relaxed text-[#F2C366]">
            积分余额为 0，暂时无法参与。积分可通过模拟盘盈利平仓等方式获得，以服务端规则为准。
          </p>
        )}
        {quick.length > 0 && !noPoints && (
          <div className="mt-1.5 flex flex-wrap gap-1">
            {quick.map((q) => (
              <button
                key={q}
                type="button"
                onClick={() => setStakeText(String(q))}
                className={`font-mono-num rounded px-2 py-0.5 text-[10.5px] font-bold transition ${
                  stake === q ? 'bg-[#F2C366] text-[#0C0C0F]' : 'bg-[#1A1B1F] text-[#C4CCCC] hover:bg-[#232529]'
                }`}
              >
                {q}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 gap-2">
        {DIRECTIONS.map(({ dir, title, rule, className }) => {
          const current = dir === 'UP' ? state.upMultiplier : state.downMultiplier;
          const preview = stake !== null ? lockedMultiplierPreview(state, dir, stake) : null;
          return (
            <button
              key={dir}
              type="button"
              disabled={!canPress}
              onClick={() => void submit(dir)}
              className={`flex items-center justify-between gap-3 rounded-xl px-3.5 py-3 text-left text-[#0C0C0F] transition disabled:cursor-not-allowed disabled:opacity-45 ${className}`}
            >
              <span className="flex items-center gap-2">
                {dir === 'UP' ? <TrendingUp className="h-5 w-5 shrink-0" /> : <TrendingDown className="h-5 w-5 shrink-0" />}
                <span>
                  <span className="block text-sm font-black">{title}</span>
                  <span className="block text-[10px] font-semibold opacity-80">{rule}</span>
                </span>
              </span>
              <span className="text-right">
                {preview !== null && stake !== null ? (
                  <>
                    <span className="font-mono-num block text-sm font-black">{preview.toFixed(2)}x</span>
                    <span className="block text-[9.5px] font-semibold opacity-80">预计锁定赔率（已计入本注，以成交时锁定为准）</span>
                    <span className="font-mono-num block text-[10px] font-bold opacity-90">
                      命中返还 {fmtNum(winPayout(stake, preview))} 积分（含本金）
                    </span>
                  </>
                ) : (
                  <>
                    <span className="font-mono-num block text-sm font-black">
                      {Number.isFinite(current) && current > 0 ? `${current.toFixed(2)}x` : '—'}
                    </span>
                    <span className="block text-[9.5px] font-semibold opacity-80">当前赔率（下注后会变化，以成交时锁定为准）</span>
                  </>
                )}
              </span>
            </button>
          );
        })}
      </div>

      {pausedReason && (
        <p role="status" className="rounded-lg bg-[#211C12] px-3 py-2 text-[11px] font-semibold text-[#F2C366]">
          {pausedReason}
        </p>
      )}
      {!isAuthenticated && (
        <p className="text-[10.5px] leading-relaxed text-[#757E80]">
          未登录也可以观看本轮行情和赔率；参与预测需要
          <button type="button" onClick={() => openAuth('signin')} className="mx-0.5 font-bold text-[#86D99F] hover:underline">
            登录
          </button>
          。
        </p>
      )}

      <div className="rounded-lg border border-[#22242A] bg-[#0C0C0F] p-3 text-[10.5px] leading-relaxed text-[#757E80]">
        <b className="text-[#C4CCCC]">规则：</b>
        {roundMinutes ? `每轮 ${roundMinutes} 分钟，` : ''}
        开盘时由服务端锁定基准价。结算价高于基准价判「涨」，低于判「跌」，相等判「持平」并退还投入的积分。命中按成交时锁定的赔率返还积分（含本金），未命中不返还。临近结算时停止接受预测。
        <br />
        积分为平台内的虚拟积分，不涉及任何真实资金；本功能不构成投资建议。
      </div>
    </div>
  );
};
