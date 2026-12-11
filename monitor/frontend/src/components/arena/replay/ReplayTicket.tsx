import React, { useId, useState } from 'react';
import { TrendingDown, TrendingUp } from 'lucide-react';
import { priceMoveToUsd, type ContractQuote } from '../../../lib/contract';
import { fmtLots, fmtPoints, fmtPrice, fmtUsd, pnlClass } from '../../../lib/format';
import { defaultLotsText, parseLots, type LotSpec } from '../../../lib/lots';
import { sideLabel } from '../../../lib/orderRules';
import { LotInput } from '../../ui/LotInput';
import { entryPriceAt, type FillModel, type ReplayPosition, type ReplaySide } from './replayEngine';
import { parseDistancePoints, type TradeResult } from './replayStats';

interface ReplayTicketProps {
  digits: number;
  tickSize: number;
  /** Spread of the fill model in points; null = unknown (modelled as 0). */
  spreadPts: number | null;
  /** Close of the current bar; null before the first bar. */
  currentClose: number | null;
  model: FillModel;
  /** lotSpecOf(live market): fallback spec while the market is not loaded. */
  spec: LotSpec;
  quote: ContractQuote | null;
  atrPoints: number | null;
  position: ReplayPosition | null;
  /** Exit-side price of the open position at the current close. */
  markPrice: number | null;
  /** Result if the open position were closed at the current close. */
  positionResult: TradeResult | null;
  commissionKnown: boolean;
  ended: boolean;
  onOpen: (side: ReplaySide, lots: number, stopDistance: number | null, takeDistance: number | null) => void;
  onClose: () => void;
}

/** Practice order entry of the replay. Opens and closes positions of the local simulation only. */
export const ReplayTicket: React.FC<ReplayTicketProps> = ({
  digits,
  tickSize,
  spreadPts,
  currentClose,
  model,
  spec,
  quote,
  atrPoints,
  position,
  markPrice,
  positionResult,
  commissionKnown,
  ended,
  onOpen,
  onClose,
}) => {
  const slId = useId();
  const tpId = useId();
  const [lotsText, setLotsText] = useState(() => defaultLotsText(spec));
  const [slText, setSlText] = useState('');
  const [tpText, setTpText] = useState('');

  const lots = parseLots(lotsText, spec);
  const sl = parseDistancePoints(slText);
  const tp = parseDistancePoints(tpText);
  // A level must stay above 0 for both sides: the distance must be below the lower fill price.
  const maxDistance = currentClose !== null ? currentClose - model.halfSpread : null;
  const tooFar = (points: number | null) =>
    points !== null && maxDistance !== null && points * tickSize >= maxDistance;

  const tickUnknown = !(tickSize > 0);
  let slError: string | null = sl.ok ? null : sl.error;
  if (!slError && sl.ok && sl.points !== null) {
    // Same rule as live orders: a long's stop must be below the bid, a short's above the ask.
    if (tickUnknown) slError = '最小报价单位未知，暂不能按点数设置';
    else if (spreadPts !== null && sl.points <= spreadPts) slError = `止损距离须大于点差（${fmtPoints(spreadPts)}）`;
    else if (tooFar(sl.points)) slError = '止损距离超过当前价格';
  }
  let tpError: string | null = tp.ok ? null : tp.error;
  if (!tpError && tp.ok && tp.points !== null) {
    if (tickUnknown) tpError = '最小报价单位未知，暂不能按点数设置';
    else if (tooFar(tp.points)) tpError = '止盈距离超过当前价格';
  }

  const slPoints = sl.ok ? sl.points : null;
  const tpPoints = tp.ok ? tp.points : null;
  const canOpen = !position && !ended && currentClose !== null && lots.ok && !slError && !tpError;
  const openPoints = positionResult?.points ?? null;

  const open = (side: ReplaySide) => {
    if (!canOpen || !lots.ok) return;
    onOpen(side, lots.lots, slPoints === null ? null : slPoints * tickSize, tpPoints === null ? null : tpPoints * tickSize);
  };

  const fillAtr = () => {
    if (atrPoints === null) return;
    const minStop = spreadPts !== null ? Math.floor(spreadPts) + 1 : 1;
    setSlText(String(Math.max(minStop, Math.round(atrPoints * 1.5))));
    setTpText(String(Math.max(1, Math.round(atrPoints * 3))));
  };

  const usdForPoints = (points: number | null, sign: 1 | -1) =>
    points === null || !lots.ok ? null : priceMoveToUsd(quote, sign * points * tickSize, lots.lots);

  const distanceField = (
    id: string,
    label: string,
    text: string,
    setText: (v: string) => void,
    error: string | null,
    points: number | null,
    sign: 1 | -1,
  ) => {
    const usd = usdForPoints(points, sign);
    return (
      <div>
        <label htmlFor={id} className="mb-1 block text-[11px] font-semibold text-[#757E80]">
          {label}
        </label>
        <input
          id={id}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          spellCheck={false}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="不设置"
          aria-invalid={error ? true : undefined}
          className={`font-mono-num w-full rounded-lg border bg-[#0C0C0F] px-2.5 py-1.5 text-xs font-bold text-[#F0F5F5] outline-none placeholder:font-sans placeholder:font-normal placeholder:text-[#5D6466] ${
            error ? 'border-[#F26682]/70' : 'border-[#252830] focus:border-[#86D99F]'
          }`}
        />
        {error ? (
          <p role="alert" className="mt-1 text-[10.5px] font-semibold text-[#F26682]">
            {error}
          </p>
        ) : points !== null ? (
          <p className="font-mono-num mt-1 text-[10px] leading-snug text-[#757E80]">
            价格距离 {fmtPrice(points * tickSize, digits)} · 约 <span className={pnlClass(usd)}>{fmtUsd(usd, true)}</span>
          </p>
        ) : null}
      </div>
    );
  };

  return (
    <div className="tx-panel h-fit space-y-3 rounded-xl p-4">
      <div className="border-b border-[#22242A] pb-2.5">
        <h3 className="text-sm font-extrabold text-[#F0F5F5]">练习下单</h3>
        <p className="mt-0.5 text-[10.5px] leading-relaxed text-[#757E80]">
          按当前 K 线收盘价模拟成交，仅在本页面内计算，不会提交到模拟盘账户。
        </p>
      </div>

      {position ? (
        <div className="space-y-2.5 rounded-xl border border-[#2A2D36] bg-[#0C0C0F] p-3 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span
              className={`rounded px-1.5 py-0.5 text-[10.5px] font-bold ${position.side === 'LONG' ? 'tx-pill-green' : 'tx-pill-red'}`}
            >
              练习持仓 · {sideLabel(position.side)} {fmtLots(position.lots)} 手
            </span>
            <span className={`font-mono-num text-sm font-extrabold ${pnlClass(openPoints)}`}>
              {openPoints !== null && openPoints > 0 ? '+' : ''}
              {fmtPoints(openPoints)}
            </span>
          </div>
          <dl className="font-mono-num grid grid-cols-2 gap-x-3 gap-y-1 text-[10.5px]">
            <dt className="font-sans text-[#757E80]">开仓价</dt>
            <dd className="text-right text-[#F0F5F5]">{fmtPrice(position.entryPrice, digits)}</dd>
            <dt className="font-sans text-[#757E80]">{position.side === 'LONG' ? '现价（卖出价）' : '现价（买入价）'}</dt>
            <dd className="text-right text-[#F0F5F5]">{fmtPrice(markPrice, digits)}</dd>
            <dt className="font-sans text-[#757E80]">止损 / 止盈</dt>
            <dd className="text-right text-[#C4CCCC]">
              {position.stopLoss === null ? '未设置' : fmtPrice(position.stopLoss, digits)} /{' '}
              {position.takeProfit === null ? '未设置' : fmtPrice(position.takeProfit, digits)}
            </dd>
            <dt className="font-sans text-[#757E80]">现在平仓预计净额</dt>
            <dd className={`text-right font-extrabold ${pnlClass(positionResult?.netUsd)}`}>
              {fmtUsd(positionResult?.netUsd, true)}
            </dd>
          </dl>
          <p className="text-[10px] leading-relaxed text-[#757E80]">
            {commissionKnown ? '已计入点差和开平仓手续费。' : '已计入点差；手续费设置未加载，未计入手续费。'}
          </p>
          <button
            type="button"
            onClick={onClose}
            className="w-full rounded-lg bg-[#F2C366] py-1.5 text-xs font-extrabold text-[#0C0C0F] transition hover:bg-[#f5d083]"
          >
            按当前 K 线收盘平仓
          </button>
        </div>
      ) : (
        <>
          <LotInput value={lotsText} onChange={setLotsText} spec={spec} quickOptions label="练习手数" />

          <div className="grid grid-cols-2 gap-2">
            {distanceField(slId, '止损距离（点）', slText, setSlText, slError, slPoints, -1)}
            {distanceField(tpId, '止盈距离（点）', tpText, setTpText, tpError, tpPoints, 1)}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-1 text-[10.5px] text-[#757E80]">
            <span className="font-mono-num">
              <span className="font-sans">参考 ATR(14)</span> {atrPoints === null ? '—' : `≈ ${fmtPoints(Math.round(atrPoints))}`}
            </span>
            <button
              type="button"
              onClick={fillAtr}
              disabled={atrPoints === null}
              className="font-bold text-[#86D99F] transition hover:underline disabled:cursor-not-allowed disabled:text-[#4B5157] disabled:no-underline"
            >
              按 ATR 填入（止损 1.5×，止盈 3×）
            </button>
          </div>
          <p className="text-[10px] leading-relaxed text-[#5D6466]">
            距离从开仓成交价算起；金额为触发时的价格变动估算，未含点差与手续费。
          </p>

          <div className="grid grid-cols-2 gap-2 pt-1">
            {(['LONG', 'SHORT'] as const).map((side) => {
              const long = side === 'LONG';
              const fill = currentClose !== null ? entryPriceAt(side, currentClose, model) : null;
              return (
                <button
                  key={side}
                  type="button"
                  disabled={!canOpen}
                  onClick={() => open(side)}
                  className={`flex flex-col items-center justify-center rounded-lg py-2 text-[#0C0C0F] transition disabled:cursor-not-allowed disabled:opacity-40 ${
                    long ? 'bg-[#86D99F] hover:bg-[#9ee5b4]' : 'bg-[#F26682] hover:bg-[#f68097]'
                  }`}
                >
                  <span className="inline-flex items-center gap-1 text-xs font-extrabold">
                    {long ? <TrendingUp className="h-4 w-4" /> : <TrendingDown className="h-4 w-4" />}
                    练习{sideLabel(side)}
                  </span>
                  <span className="font-mono-num text-[10px] font-bold opacity-80">
                    {long ? '买入' : '卖出'} {fmtPrice(fill, digits)}
                  </span>
                </button>
              );
            })}
          </div>
          {ended && <p className="text-[10.5px] font-semibold text-[#F2C366]">已到最后一根 K 线，请重新开始或随机换一个起点。</p>}
        </>
      )}
    </div>
  );
};
