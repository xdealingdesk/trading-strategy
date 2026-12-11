import React, { useId, useState } from 'react';
import { useAuth } from '../../../auth/AuthContext';
import { useArenaConfig, usePaperAccount } from '../../../hooks/useArenaData';
import { useTradeActions } from '../../../hooks/useTradeActions';
import { useTradeGate } from '../../../hooks/useTradeGate';
import { useCutoffCountdown, useZeroOvernight } from '../../../hooks/useZeroOvernight';
import { priceDistancePoints } from '../../../lib/contract';
import { fmtLots, fmtPoints, fmtPrice, fmtUsd } from '../../../lib/format';
import { defaultLotsText, lotSpecOf, parseLots } from '../../../lib/lots';
import {
  ORDER_PRESETS,
  PRESET_KEYS,
  parsePriceInput,
  presetStops,
  sideLabel,
  validateStops,
  type OrderSide,
  type PresetKey,
} from '../../../lib/orderRules';
import { fmtCountdown } from '../../../lib/zonedTime';
import type { CfdMarketTickerDto } from '../../../types/arena';
import { LotInput } from '../../ui/LotInput';
import { OrderEstimate, type LevelInput } from './OrderEstimate';
import { priceInputText } from './terminalUtils';

interface OrderTicketProps {
  symbol: string;
  /** Live quote (useMarket, falling back to the terminal payload); undefined while not loaded. */
  market: CfdMarketTickerDto | undefined;
  /** Reason shown instead of the generic gate text when the symbol has no market data at all. */
  unavailableReason?: string | null;
}

interface StopTexts {
  sl: string;
  tp: string;
}

function toStopTexts(stops: { stopLoss: number; takeProfit: number } | null, digits: number | undefined): StopTexts | null {
  return stops ? { sl: priceInputText(stops.stopLoss, digits), tp: priceInputText(stops.takeProfit, digits) } : null;
}

/**
 * Order ticket of the terminal. The ticket is explicit (side, lots, levels are visible), so the order is sent
 * without an extra confirmation. Mount it with key={symbol}: every symbol starts from a fresh ticket.
 */
export const OrderTicket: React.FC<OrderTicketProps> = ({ symbol, market, unavailableReason }) => {
  const { ready, isAuthenticated, requireAuth } = useAuth();
  const { placeOrder } = useTradeActions();
  const gate = useTradeGate(market);
  const blocked = !market && unavailableReason ? unavailableReason : gate.blocked;
  const accountQuery = usePaperAccount();
  const account = isAuthenticated ? accountQuery.data : undefined;
  const commissionPerLot = useArenaConfig().data?.commissionPerLotPerSideUsd;
  const zero = useZeroOvernight();
  const zeroId = useId();

  const [side, setSide] = useState<OrderSide>('LONG');
  const [preset, setPreset] = useState<PresetKey>('P2');
  /** null = the preset's preferred size, validated for this market. */
  const [lotsText, setLotsText] = useState<string | null>(null);
  /** null = not filled yet: filled from the preset once a usable quote exists. */
  const [stops, setStops] = useState<StopTexts | null>(null);
  /** null = the account's zero-overnight default (true while unknown). */
  const [zeroChoice, setZeroChoice] = useState<boolean | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const digits = market?.digits;
  const spec = lotSpecOf(market);
  const lotsValue = lotsText ?? defaultLotsText(spec, ORDER_PRESETS[preset].preferredLots);
  const lots = parseLots(lotsValue, spec);

  // First usable quote (or the reset after a fill): fill SL / TP from the preset. Adjusting state while
  // rendering needs no effect and never shows a frame with stale levels.
  if (stops === null) {
    const seeded = toStopTexts(presetStops(preset, side, market), digits);
    if (seeded) setStops(seeded);
  }

  const isLong = side === 'LONG';
  const sl = parsePriceInput(stops?.sl ?? '');
  const tp = parsePriceInput(stops?.tp ?? '');
  const slValue = sl.ok ? sl.value : null;
  const tpValue = tp.ok ? tp.value : null;
  const sideCheck = validateStops(side, market, slValue, tpValue);
  const slError = sl.ok ? sideCheck.stopLossError : sl.error;
  const tpError = tp.ok ? sideCheck.takeProfitError : tp.error;
  const zeroOvernight = zeroChoice ?? account?.zeroOvernightDefault ?? true;

  // Levels trigger on the closing side of the quote: bid for a long, ask for a short.
  const closeRef = market ? (isLong ? market.bid : market.ask) : undefined;
  const distance = (level: number | null) =>
    level !== null && closeRef ? priceDistancePoints(market, level, closeRef) : null;

  const formValid = lots.ok && !slError && !tpError;
  const canSubmit = isAuthenticated && Boolean(market) && !blocked && formValid && !submitting;

  const chooseSide = (next: OrderSide) => {
    if (next === side) return;
    setSide(next);
    // Levels computed for one side are on the wrong side of the market for the other: always recompute.
    setStops(toStopTexts(presetStops(preset, next, market), digits));
  };

  const choosePreset = (next: PresetKey) => {
    setPreset(next);
    setLotsText(null);
    setStops(toStopTexts(presetStops(next, side, market), digits));
  };

  const editStop = (field: keyof StopTexts, text: string) =>
    setStops((prev) => ({ sl: prev?.sl ?? '', tp: prev?.tp ?? '', [field]: text }));

  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!requireAuth() || !canSubmit || !lots.ok) return;
    setSubmitting(true);
    const ok = await placeOrder({
      symbol,
      side,
      lots: lots.lots,
      stopLoss: slValue,
      takeProfit: tpValue,
      zeroOvernight,
      preset,
    });
    setSubmitting(false);
    // The market moved with the fill: the next order starts from fresh preset levels.
    if (ok) setStops(null);
  };

  const buttonLabel = !ready
    ? '正在确认登录状态…'
    : !isAuthenticated
      ? '登录后下单'
      : submitting
        ? '提交中…'
        : `模拟${sideLabel(side)} ${symbol}${lots.ok ? ` ${fmtLots(lots.lots)} 手` : ''}`;
  const stopLevel = (parsedOk: boolean, error: string | null, value: number | null): LevelInput =>
    !parsedOk || error ? 'invalid' : value;

  return (
    <section className="tx-panel rounded-xl p-3" aria-label={`${symbol} 模拟下单`}>
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-xs font-bold text-[#F0F5F5]">
          模拟下单
          <span className="tx-pill-yellow rounded px-1.5 py-0.5 text-[9.5px] font-bold">模拟盘</span>
        </h3>
        {isAuthenticated ? (
          account ? (
            <span className="font-mono-num text-[10.5px] text-[#757E80]" title="可用保证金 · 账户杠杆">
              可用 {fmtUsd(account.freeMargin)} · {account.leverage}x
            </span>
          ) : accountQuery.isError ? (
            <button
              type="button"
              onClick={() => void accountQuery.refetch()}
              className="text-[10.5px] font-semibold text-[#F26682] hover:underline"
            >
              账户加载失败，重试
            </button>
          ) : (
            <span className="text-[10.5px] text-[#757E80]">账户加载中…</span>
          )
        ) : (
          <span className="text-[10.5px] text-[#757E80]">未登录</span>
        )}
      </div>

      <form onSubmit={(e) => void submit(e)} noValidate className="space-y-2.5">
        <div role="group" aria-label="交易方向" className="grid grid-cols-2 gap-1 rounded-lg bg-[#0C0C0F] p-1 text-xs font-bold">
          <button
            type="button"
            aria-pressed={isLong}
            onClick={() => chooseSide('LONG')}
            className={`rounded-md py-1.5 transition ${isLong ? 'bg-[#86D99F] text-[#0C0C0F]' : 'text-[#757E80] hover:text-[#F0F5F5]'}`}
          >
            做多
          </button>
          <button
            type="button"
            aria-pressed={!isLong}
            onClick={() => chooseSide('SHORT')}
            className={`rounded-md py-1.5 transition ${!isLong ? 'bg-[#F26682] text-[#0C0C0F]' : 'text-[#757E80] hover:text-[#F0F5F5]'}`}
          >
            做空
          </button>
        </div>

        <div className="font-mono-num flex items-center justify-between text-[10.5px] text-[#757E80]">
          <span className="font-sans">{isLong ? '做多按卖价 Ask 成交' : '做空按买价 Bid 成交'}</span>
          <span className="font-bold text-[#F0F5F5]">{fmtPrice(isLong ? market?.ask : market?.bid, digits)}</span>
        </div>

        <div role="group" aria-label="下单预设" className="grid grid-cols-3 gap-1 rounded-lg bg-[#0C0C0F] p-0.5">
          {PRESET_KEYS.map((key) => {
            const cfg = ORDER_PRESETS[key];
            return (
              <button
                key={key}
                type="button"
                aria-pressed={preset === key}
                onClick={() => choosePreset(key)}
                title={`止损 ${cfg.slAtr}×ATR · 止盈 ${cfg.tpAtr}×ATR · 默认 ${cfg.preferredLots} 手（按品种手数规则调整）`}
                className={`rounded-md px-1 py-1 text-[11px] font-bold transition ${
                  preset === key ? 'bg-[#282A32] text-[#86D99F]' : 'text-[#757E80] hover:text-[#F0F5F5]'
                }`}
              >
                {cfg.label}
              </button>
            );
          })}
        </div>

        <LotInput value={lotsValue} onChange={setLotsText} spec={spec} quickOptions disabled={!market} />

        <div className="grid grid-cols-2 gap-2">
          <StopField
            label="止损价"
            hint={isLong ? '须低于买价' : '须高于卖价'}
            tone="sl"
            value={stops?.sl ?? ''}
            onChange={(t) => editStop('sl', t)}
            error={slError}
            distance={slError ? null : distance(slValue)}
            disabled={!market}
          />
          <StopField
            label="止盈价"
            hint={isLong ? '须高于卖价' : '须低于买价'}
            tone="tp"
            value={stops?.tp ?? ''}
            onChange={(t) => editStop('tp', t)}
            error={tpError}
            distance={tpError ? null : distance(tpValue)}
            disabled={!market}
          />
        </div>
        {stops === null && market && (
          <p className="text-[10px] text-[#757E80]">
            {market.bid > 0 && market.ask > 0
              ? '暂无 ATR 数据，预设无法自动填入止损 / 止盈，可手动填写。'
              : '暂无有效报价，报价到达后将按预设自动填入止损 / 止盈。'}
          </p>
        )}

        <div className="rounded-lg border border-[#252830] bg-[#0C0C0F] px-2.5 py-2">
          <label htmlFor={zeroId} className="flex cursor-pointer items-start gap-2">
            <input
              id={zeroId}
              type="checkbox"
              checked={zeroOvernight}
              onChange={(e) => setZeroChoice(e.target.checked)}
              className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[#86D99F]"
            />
            <span className="min-w-0">
              <span className="text-[11.5px] font-bold text-[#F0F5F5]">零过夜</span>
              {zeroChoice === null && account && <span className="ml-1 text-[10px] text-[#5D6466]">（账户默认）</span>}
              <span className="mt-0.5 block text-[10.5px] leading-relaxed text-[#757E80]">{zero.explain}</span>
            </span>
          </label>
          {zeroOvernight && <CutoffCountdown />}
        </div>

        <OrderEstimate
          market={market}
          side={side}
          lots={lots.ok ? lots.lots : null}
          stopLoss={stopLevel(sl.ok, slError, slValue)}
          takeProfit={stopLevel(tp.ok, tpError, tpValue)}
          zeroOvernight={zeroOvernight}
          account={account}
          commissionPerLotPerSideUsd={commissionPerLot}
        />

        <button
          type="submit"
          disabled={!ready || (isAuthenticated && !canSubmit)}
          className={`w-full rounded-lg py-2.5 text-xs font-extrabold text-[#0C0C0F] transition disabled:cursor-not-allowed disabled:opacity-45 ${
            isLong ? 'bg-[#86D99F] hover:bg-[#9DE5B3]' : 'bg-[#F26682] hover:bg-[#F68097]'
          }`}
        >
          {buttonLabel}
        </button>
        {blocked ? (
          <p role="status" className="text-center text-[10.5px] font-semibold text-[#F26682]">
            {blocked}
          </p>
        ) : isAuthenticated && !formValid ? (
          <p className="text-center text-[10.5px] text-[#F2C366]">请先修正标红的输入</p>
        ) : null}
        <p className="text-[10px] leading-relaxed text-[#5D6466]">
          模拟盘使用虚拟资金，按服务端报价成交；手数、止损止盈与保证金由服务端再次校验。
        </p>
      </form>
    </section>
  );
};

interface StopFieldProps {
  label: string;
  hint: string;
  tone: 'sl' | 'tp';
  value: string;
  onChange: (text: string) => void;
  error: string | null;
  /** Distance to the trigger side of the quote, in points. */
  distance: number | null;
  disabled: boolean;
}

const StopField: React.FC<StopFieldProps> = ({ label, hint, tone, value, onChange, error, distance, disabled }) => {
  const inputId = useId();
  const messageId = useId();
  return (
    <div className="min-w-0">
      <div className="mb-1 flex items-baseline justify-between gap-1">
        <label htmlFor={inputId} className="text-[11px] font-semibold text-[#757E80]">
          {label}
        </label>
        <span className="truncate text-[9.5px] text-[#5D6466]">{hint}</span>
      </div>
      <input
        id={inputId}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        spellCheck={false}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        placeholder="不设置"
        aria-invalid={error ? true : undefined}
        aria-describedby={messageId}
        className={`font-mono-num w-full rounded-lg border bg-[#0C0C0F] px-2.5 py-1.5 text-xs font-bold outline-none placeholder:font-sans placeholder:font-normal placeholder:text-[#5D6466] disabled:opacity-60 ${
          tone === 'sl' ? 'text-[#F26682]' : 'text-[#86D99F]'
        } ${error ? 'border-[#F26682]/70' : 'border-[#252830] focus:border-[#86D99F]'}`}
      />
      <p
        id={messageId}
        role={error ? 'alert' : undefined}
        className={`mt-1 min-h-[14px] text-[10px] ${error ? 'font-semibold text-[#F26682]' : 'font-mono-num text-[#757E80]'}`}
      >
        {error ?? (distance === null ? '' : `距现价 ${fmtPoints(distance)}`)}
      </p>
    </div>
  );
};

/** Separate component: the countdown ticks every second and must not re-render the whole ticket. */
const CutoffCountdown: React.FC = () => {
  const { secondsLeft } = useCutoffCountdown();
  if (secondsLeft === null) return null;
  return (
    <p className="font-mono-num mt-1 pl-5 text-[10.5px] text-[#F2C366]">
      <span className="font-sans">距下次零过夜截止</span> {fmtCountdown(secondsLeft)}
    </p>
  );
};
