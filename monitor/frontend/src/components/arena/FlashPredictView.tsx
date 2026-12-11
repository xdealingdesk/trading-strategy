import React, { useEffect, useId, useState } from 'react';
import { Zap } from 'lucide-react';
import { useAuth } from '../../auth/AuthContext';
import { useAllMarkets, useFlashState, useMarket, useSymbolDigits } from '../../hooks/useArenaData';
import { useFeedHealth } from '../../lib/feedStore';
import { fmtNum } from '../../lib/format';
import { useWorkspace } from '../../workspace/WorkspaceContext';
import { EmptyState, ErrorNotice, LoadingBlock } from '../ui/QueryState';
import { FlashBetLedger } from './flash/FlashBetLedger';
import { FlashBetTicket } from './flash/FlashBetTicket';
import { FlashRoundPanel, type FlashPhase } from './flash/FlashRoundPanel';

/**
 * Seconds before the round end in which new bets are not offered. Mirrors the server default
 * (Arena:Flash:LockSeconds); the server stays authoritative and rejects late bets with a message.
 */
const LOCK_SECONDS = 10;

/**
 * 5-minute up/down prediction: a points game (no money involved), rendered only when features.flashPredict.
 * Signed-out visitors can watch; betting requires sign-in.
 */
export const FlashPredictView: React.FC = () => {
  const selectId = useId();
  const { activeSymbol } = useWorkspace();
  const { isAuthenticated, openAuth } = useAuth();
  const markets = useAllMarkets();
  const digitsOf = useSymbolDigits();
  const { feedDown } = useFeedHealth();
  const [pickedSymbol, setPickedSymbol] = useState<string | null>(() => activeSymbol);

  const symbol = pickedSymbol ?? activeSymbol;
  const flash = useFlashState(symbol);
  const state = flash.data;
  const mismatch = Boolean(state && symbol && state.symbol.toUpperCase() !== symbol.toUpperCase());
  const market = useMarket(state && !mismatch ? state.symbol : symbol);

  // Local 1 s clock for the countdown; the server's secondsRemaining is re-anchored at every fetch.
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const remaining =
    state && Number.isFinite(state.secondsRemaining)
      ? Math.max(0, Math.floor(state.secondsRemaining) - Math.max(0, Math.floor((nowMs - flash.dataUpdatedAt) / 1000)))
      : null;
  const phase: FlashPhase = remaining === null || remaining <= 0 ? 'settling' : remaining <= LOCK_SECONDS ? 'locked' : 'open';

  const status = (market?.marketStatus ?? '').toUpperCase();
  const blockedReason = feedDown
    ? '行情中断，暂停参与'
    : status === 'CLOSED'
      ? '休市中，暂停参与'
      : status === 'STALE'
        ? '报价已过期，暂停参与'
        : null;

  const span = state ? state.roundEndUnix - state.roundStartUnix : NaN;
  const roundMinutes = Number.isFinite(span) && span > 0 ? Math.round(span / 60) : null;

  const options = markets.data ?? [];
  const listed = symbol !== null && options.some((m) => m.symbol === symbol);

  let body: React.ReactNode;
  if (!symbol) {
    body = markets.isPending ? (
      <div className="tx-panel rounded-xl">
        <LoadingBlock label="正在加载品种列表…" />
      </div>
    ) : markets.isError ? (
      <ErrorNotice error={markets.error} onRetry={() => void markets.refetch()} title="品种列表加载失败" />
    ) : (
      <div className="tx-panel rounded-xl">
        <EmptyState title="暂无可选品种" description="服务端当前没有列出任何品种。" />
      </div>
    );
  } else if (state && mismatch) {
    body = (
      <div className="tx-panel rounded-xl">
        <EmptyState
          title={`${symbol} 暂未开放 5 分钟预测`}
          description={`服务端返回的是 ${state.symbol} 的预测盘口。`}
          action={
            <button
              type="button"
              onClick={() => setPickedSymbol(state.symbol)}
              className="rounded-lg bg-[#F2C366] px-3 py-1.5 text-xs font-extrabold text-[#0C0C0F] transition hover:bg-[#f5d083]"
            >
              切换到 {state.symbol}
            </button>
          }
        />
      </div>
    );
  } else if (state) {
    body = (
      <div className="space-y-3">
        {flash.isError && (
          <ErrorNotice
            compact
            error={flash.error}
            onRetry={() => void flash.refetch()}
            title="盘口刷新失败，下方可能不是最新数据"
          />
        )}
        <div className="grid grid-cols-1 gap-3 xl:grid-cols-[minmax(0,1fr)_360px]">
          <div className="min-w-0 space-y-3">
            <FlashRoundPanel
              state={state}
              digits={digitsOf(state.symbol)}
              remaining={remaining}
              phase={phase}
              market={market}
            />
            {isAuthenticated ? (
              <FlashBetLedger bets={[...state.activeBets, ...state.recentBets]} digitsOf={digitsOf} />
            ) : (
              <div className="tx-panel rounded-xl">
                <EmptyState
                  title="登录后参与预测并查看自己的记录"
                  description="未登录也可以观看本轮行情、积分池和最近的结算结果。"
                  action={
                    <button
                      type="button"
                      onClick={() => openAuth('signin')}
                      className="rounded-lg bg-[#F0F5F5] px-3 py-1.5 text-xs font-extrabold text-[#0C0C0F] transition hover:bg-white"
                    >
                      登录
                    </button>
                  }
                />
              </div>
            )}
          </div>
          <FlashBetTicket state={state} phase={phase} blockedReason={blockedReason} roundMinutes={roundMinutes} />
        </div>
      </div>
    );
  } else if (flash.isPending) {
    body = (
      <div className="tx-panel rounded-xl">
        <LoadingBlock label={`正在加载 ${symbol} 的预测盘口…`} />
      </div>
    );
  } else if (flash.isError) {
    body = <ErrorNotice error={flash.error} onRetry={() => void flash.refetch()} title="预测盘口加载失败" />;
  } else {
    body = (
      <div className="tx-panel rounded-xl">
        <EmptyState title="暂无预测盘口" description="服务端没有返回该品种的预测数据。" />
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="tx-panel flex flex-wrap items-start justify-between gap-3 rounded-xl px-4 py-3">
        <div className="min-w-0 max-w-3xl">
          <div className="flex flex-wrap items-center gap-2">
            <Zap className="h-4 w-4 text-[#F2C366]" />
            <h2 className="text-sm font-extrabold text-[#F0F5F5]">5 分钟涨跌预测</h2>
            <span className="tx-pill-yellow rounded px-1.5 py-0.5 text-[10.5px] font-bold">积分游戏 · 不涉及真实资金</span>
          </div>
          <p className="mt-1 text-[11px] leading-relaxed text-[#757E80]">
            预测本轮结束时的价格相对基准价是涨还是跌，使用平台虚拟积分参与，不涉及任何真实资金；本功能不构成投资建议。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isAuthenticated && state && !mismatch && (
            <span className="tx-pill-yellow font-mono-num rounded-lg px-2.5 py-1 text-[11px] font-extrabold">
              <span className="font-sans">可用积分</span> {fmtNum(state.arenaPoints)}
            </span>
          )}
          <label htmlFor={selectId} className="text-[11px] font-semibold text-[#757E80]">
            品种
          </label>
          <select
            id={selectId}
            value={symbol ?? ''}
            onChange={(e) => setPickedSymbol(e.target.value)}
            disabled={options.length === 0}
            className="font-mono-num rounded-lg border border-[#2A2D36] bg-[#0C0C0F] px-2.5 py-1 text-xs font-bold text-[#F0F5F5] disabled:opacity-50"
          >
            {symbol && !listed && <option value={symbol}>{symbol}</option>}
            {options.map((m) => (
              <option key={m.symbol} value={m.symbol}>
                {m.symbol} · {m.displayName}
              </option>
            ))}
          </select>
        </div>
      </div>

      {body}
    </div>
  );
};
