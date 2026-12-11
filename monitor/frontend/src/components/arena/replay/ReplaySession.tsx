import React, { useEffect, useMemo, useReducer, useState } from 'react';
import { Pause, Play, RotateCcw, Shuffle, SkipForward } from 'lucide-react';
import { useArenaConfig, useMarket } from '../../../hooks/useArenaData';
import { usdPerPoint, type ContractQuote } from '../../../lib/contract';
import { fmtPoints, fmtPrice, fmtUsd, fmtUtcTimestamp } from '../../../lib/format';
import { lotSpecOf } from '../../../lib/lots';
import type { BarReplayDatasetDto } from '../../../types/arena';
import { ReplayChart } from './ReplayChart';
import { ReplayTicket } from './ReplayTicket';
import { ReplayTradeLog } from './ReplayTradeLog';
import {
  createReplayState,
  exitPriceAt,
  initialCursor,
  randomCursor,
  replayReducer,
  type FillModel,
  type ReplaySide,
} from './replayEngine';
import { atrPoints, summarizeTrades, tradeResult, type TradeRow } from './replayStats';

const SPEEDS = [
  { label: '1x', ms: 1000 },
  { label: '2x', ms: 500 },
  { label: '5x', ms: 200 },
  { label: '10x', ms: 100 },
] as const;

const TOOL_BUTTON =
  'inline-flex items-center gap-1 rounded-lg border border-[#2A2D36] bg-[#1C1E23] px-2.5 py-1 text-[11px] font-bold text-[#F0F5F5] transition hover:border-[#86D99F] disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:border-[#2A2D36]';

function validCommission(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

interface ReplaySessionProps {
  dataset: BarReplayDatasetDto;
}

/**
 * One practice session on one dataset (mounted with key = symbol|timeframe). Everything lives in this
 * component's memory: nothing is sent to the server and nothing touches the paper account.
 */
export const ReplaySession: React.FC<ReplaySessionProps> = ({ dataset: loadedDataset }) => {
  // Snapshot on purpose: a later refetch of the same query must never alter or restart a running session.
  const [dataset] = useState(loadedDataset);
  const { bars, tickSize, digits } = dataset;
  const market = useMarket(dataset.symbol);
  const commissionPerSide = validCommission(useArenaConfig().data?.commissionPerLotPerSideUsd);

  const [state, dispatch] = useReducer(replayReducer, bars.length, createReplayState);
  const [playing, setPlaying] = useState(false);
  const [speedIdx, setSpeedIdx] = useState(0);

  const spreadPts = Number.isFinite(dataset.spreadPts) && dataset.spreadPts >= 0 ? dataset.spreadPts : null;
  const model = useMemo<FillModel>(
    () => ({ halfSpread: spreadPts !== null && tickSize > 0 ? (spreadPts * tickSize) / 2 : 0 }),
    [spreadPts, tickSize],
  );

  // USD needs the live market's margin and mid (= the current conversion rate). The dataset's
  // pipValuePerLotUsd is deliberately not passed: it refers to the server's pip size, which the dataset does
  // not carry, and contract.ts would read it per tick (10x off for FX pairs). No live market = no USD ("—").
  const liveMid = market?.mid;
  const liveMargin = market?.marginPerLot100xUsd;
  const quote = useMemo<ContractQuote | null>(
    () =>
      liveMid !== undefined && liveMargin !== undefined
        ? { mid: liveMid, tickSize, pipValuePerLotUsd: 0, marginPerLot100xUsd: liveMargin }
        : null,
    [liveMid, liveMargin, tickSize],
  );

  const ended = state.cursor >= bars.length;
  const isPlaying = playing && !ended;

  useEffect(() => {
    if (!isPlaying) return undefined;
    const id = window.setInterval(() => dispatch({ type: 'step', bars, model }), SPEEDS[speedIdx].ms);
    return () => window.clearInterval(id);
  }, [isPlaying, speedIdx, bars, model]);

  const currentBar = state.cursor > 0 ? bars[state.cursor - 1] : undefined;
  const currentClose = currentBar ? currentBar.close : null;

  const rows = useMemo<TradeRow[]>(
    () =>
      state.trades.map((trade) => ({
        trade,
        result: tradeResult(trade.side, trade.lots, trade.entryPrice, trade.exitPrice, tickSize, quote, commissionPerSide),
      })),
    [state.trades, tickSize, quote, commissionPerSide],
  );
  const summary = useMemo(() => summarizeTrades(rows), [rows]);

  const position = state.position;
  const markPrice = position && currentClose !== null ? exitPriceAt(position.side, currentClose, model) : null;
  const positionResult =
    position && markPrice !== null
      ? tradeResult(position.side, position.lots, position.entryPrice, markPrice, tickSize, quote, commissionPerSide)
      : null;

  const atr = useMemo(() => atrPoints(bars, state.cursor, tickSize), [bars, state.cursor, tickSize]);
  const perPointUsd = usdPerPoint(quote);

  const restart = (cursor: number) => {
    setPlaying(false);
    dispatch({ type: 'restart', cursor });
  };
  const openPosition = (side: ReplaySide, lots: number, stopDistance: number | null, takeDistance: number | null) =>
    dispatch({ type: 'open', side, lots, stopDistance, takeDistance, bars, model });

  return (
    <div className="grid grid-cols-1 gap-3 xl:grid-cols-[minmax(0,1fr)_330px]">
      <div className="min-w-0 space-y-3">
        <div className="tx-panel overflow-hidden rounded-xl">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#22242A] bg-[#131418] px-3 py-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setPlaying(!isPlaying)}
                disabled={ended}
                className={`inline-flex items-center gap-1 rounded-lg px-3 py-1 text-[11px] font-extrabold text-[#0C0C0F] transition disabled:cursor-not-allowed disabled:opacity-40 ${
                  isPlaying ? 'bg-[#F2C366]' : 'bg-[#86D99F] hover:bg-[#9ee5b4]'
                }`}
              >
                {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                {isPlaying ? '暂停' : '自动播放'}
              </button>
              <button
                type="button"
                onClick={() => dispatch({ type: 'step', bars, model })}
                disabled={ended || isPlaying}
                className={TOOL_BUTTON}
              >
                <SkipForward className="h-3.5 w-3.5 text-[#86D99F]" /> 下一根
              </button>
              <div role="group" aria-label="播放速度" className="flex items-center rounded-lg border border-[#252830] bg-[#0C0C0F] p-0.5">
                {SPEEDS.map((s, i) => (
                  <button
                    key={s.label}
                    type="button"
                    aria-pressed={speedIdx === i}
                    onClick={() => setSpeedIdx(i)}
                    className={`font-mono-num rounded px-2 py-0.5 text-[10.5px] font-bold ${
                      speedIdx === i ? 'bg-[#282A32] text-[#F2C366]' : 'text-[#757E80] hover:text-[#F0F5F5]'
                    }`}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => restart(initialCursor(bars.length))}
                title="清空本次练习记录，从默认位置重新开始"
                className={TOOL_BUTTON}
              >
                <RotateCcw className="h-3.5 w-3.5" /> 从头开始
              </button>
              <button
                type="button"
                onClick={() => restart(randomCursor(bars.length))}
                title="清空本次练习记录，从随机位置开始，之后的走势仍然隐藏"
                className={TOOL_BUTTON}
              >
                <Shuffle className="h-3.5 w-3.5 text-[#F2C366]" /> 随机起点
              </button>
            </div>
            <div className="font-mono-num text-[11px] text-[#757E80]">
              <span className="font-sans">第</span> <b className="text-[#86D99F]">{state.cursor}</b> / {bars.length}{' '}
              <span className="font-sans">根</span> · {currentBar ? `${fmtUtcTimestamp(currentBar.time)} UTC` : '—'} ·{' '}
              <span className="font-sans">收盘</span> <b className="text-[#F0F5F5]">{fmtPrice(currentClose, digits)}</b>
            </div>
          </div>

          <div className="font-mono-num flex flex-wrap items-center gap-x-3 gap-y-0.5 border-b border-[#22242A] px-3 py-1.5 text-[10.5px] text-[#757E80]">
            <span className="font-sans font-bold text-[#C4CCCC]">
              {dataset.symbol} · {dataset.displayName} · {dataset.timeframe}
            </span>
            <span>
              <span className="font-sans">合约</span> {dataset.contractUnitLabel || '—'}
            </span>
            <span>
              <span className="font-sans">1 点 =</span> {fmtPrice(tickSize, digits)}
            </span>
            <span>
              <span className="font-sans">1 点 ≈</span> {fmtUsd(perPointUsd)}
              <span className="font-sans"> / 手</span>
            </span>
            <span>
              <span className="font-sans">点差</span> {spreadPts === null ? '—' : fmtPoints(spreadPts)}
            </span>
          </div>

          <div className="bg-[#0C0C0F] p-1">
            <ReplayChart
              bars={bars}
              cursor={state.cursor}
              epoch={state.epoch}
              digits={digits}
              tickSize={tickSize}
              position={position}
              trades={state.trades}
            />
          </div>

          <div className="space-y-0.5 border-t border-[#22242A] px-3 py-2 text-[10.5px] leading-relaxed text-[#757E80]">
            <p>
              <b className="text-[#C4CCCC]">成交模型：</b>K 线视为中间价，开仓、平仓各按 ½ 点差成交
              {spreadPts === null ? '（点差数据缺失，按 0 计算）' : `（点差 ${fmtPoints(spreadPts)}，取自载入时的行情，全程固定）`}；
              {commissionPerSide === null
                ? '手续费设置未加载，暂未计入；'
                : `手续费每手每边 ${fmtUsd(commissionPerSide)}，开仓、平仓各收一次；`}
              止损 / 止盈按 K 线最高、最低价触发，跳空按开盘价成交，同一根 K 线同时触及两者时按先止损处理。
            </p>
            <p>
              USD 金额按该品种当前的实时汇率估算（来自实时行情），与历史 K 线当时的汇率可能不同
              {quote ? '。' : '；实时行情未加载，USD 金额暂显示 —。'}
            </p>
          </div>
        </div>

        <ReplayTradeLog rows={rows} summary={summary} digits={digits} commissionKnown={commissionPerSide !== null} />
      </div>

      <ReplayTicket
        digits={digits}
        tickSize={tickSize}
        spreadPts={spreadPts}
        currentClose={currentClose}
        model={model}
        spec={lotSpecOf(market)}
        quote={quote}
        atrPoints={atr}
        position={position}
        markPrice={markPrice}
        positionResult={positionResult}
        commissionKnown={commissionPerSide !== null}
        ended={ended}
        onOpen={openPosition}
        onClose={() => dispatch({ type: 'close', bars, model })}
      />
    </div>
  );
};
