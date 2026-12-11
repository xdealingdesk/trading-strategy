import React, { useId, useMemo, useState } from 'react';
import { History } from 'lucide-react';
import { useAllMarkets, useBarReplay } from '../../hooks/useArenaData';
import { useWorkspace } from '../../workspace/WorkspaceContext';
import { EmptyState, ErrorNotice, LoadingBlock } from '../ui/QueryState';
import { cleanBars, MIN_REPLAY_BARS } from './replay/replayEngine';
import { ReplaySession } from './replay/ReplaySession';

const TIMEFRAMES = ['M5', 'M15', 'M30', 'H1'] as const;
type ReplayTimeframe = (typeof TIMEFRAMES)[number];

/**
 * Bar replay: a client-side practice simulation on historical bars. It never places orders and never touches
 * the paper account. The dataset query is static (no background refetch), so the session survives token
 * refreshes and market polling.
 */
export const BarReplayView: React.FC = () => {
  const selectId = useId();
  const { activeSymbol } = useWorkspace();
  const markets = useAllMarkets();
  // Default taken once at mount; afterwards only the user's pick changes the dataset (and restarts the session).
  const [pickedSymbol, setPickedSymbol] = useState<string | null>(() => activeSymbol);
  const [timeframe, setTimeframe] = useState<ReplayTimeframe>('M15');

  const symbol = pickedSymbol ?? activeSymbol;
  const replay = useBarReplay(symbol, timeframe);
  const loaded = replay.data;
  const dataset = useMemo(() => (loaded ? { ...loaded, bars: cleanBars(loaded.bars) } : undefined), [loaded]);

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
        <EmptyState title="暂无可回放的品种" description="服务端当前没有列出任何品种。" />
      </div>
    );
  } else if (dataset && dataset.bars.length >= MIN_REPLAY_BARS) {
    // Keyed per dataset: a new symbol / timeframe starts a fresh session (and a fresh chart).
    body = <ReplaySession key={`${dataset.symbol}|${dataset.timeframe}`} dataset={dataset} />;
  } else if (replay.isPending) {
    body = (
      <div className="tx-panel rounded-xl">
        <LoadingBlock label={`正在加载 ${symbol} ${timeframe} 历史 K 线…`} />
      </div>
    );
  } else if (replay.isError) {
    body = <ErrorNotice error={replay.error} onRetry={() => void replay.refetch()} title="历史 K 线加载失败" />;
  } else {
    body = (
      <div className="tx-panel rounded-xl">
        <EmptyState
          title="历史 K 线不足，暂时无法回放"
          description={`服务端返回了 ${dataset?.bars.length ?? 0} 根 ${timeframe} K 线，至少需要 ${MIN_REPLAY_BARS} 根。可以换一个周期或品种再试。`}
        />
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="tx-panel flex flex-wrap items-start justify-between gap-3 rounded-xl px-4 py-3">
        <div className="min-w-0 max-w-3xl">
          <div className="flex flex-wrap items-center gap-2">
            <History className="h-4 w-4 text-[#86D99F]" />
            <h2 className="text-sm font-extrabold text-[#F0F5F5]">K 线回放练习</h2>
            <span className="tx-pill-yellow rounded px-1.5 py-0.5 text-[10.5px] font-bold">
              历史 K 线回放练习 · 模拟 · 不计入模拟账户
            </span>
          </div>
          <p className="mt-1 text-[11px] leading-relaxed text-[#757E80]">
            在历史行情上逐根揭示 K 线、隐藏之后的走势，练习开平仓判断。所有成交只在本页面内按下方的成交模型模拟，不会提交订单，也不影响你的模拟盘账户和排行榜；切换品种、周期或离开本页后，本次练习记录不会保留。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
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

          <div role="group" aria-label="K 线周期" className="flex items-center rounded-lg border border-[#252830] bg-[#0C0C0F] p-0.5">
            {TIMEFRAMES.map((tf) => (
              <button
                key={tf}
                type="button"
                aria-pressed={timeframe === tf}
                onClick={() => setTimeframe(tf)}
                className={`font-mono-num rounded px-2 py-0.5 text-[11px] font-bold ${
                  timeframe === tf ? 'bg-[#282A32] text-[#86D99F]' : 'text-[#757E80] hover:text-[#F0F5F5]'
                }`}
              >
                {tf}
              </button>
            ))}
          </div>
        </div>
      </div>

      {body}
    </div>
  );
};
