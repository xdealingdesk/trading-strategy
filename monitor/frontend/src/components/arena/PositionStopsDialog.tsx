import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { useMarket } from '../../hooks/useArenaData';
import { useTradeActions } from '../../hooks/useTradeActions';
import { useTradeGate } from '../../hooks/useTradeGate';
import { useZeroOvernight } from '../../hooks/useZeroOvernight';
import { priceDistancePoints, priceMoveToUsd } from '../../lib/contract';
import { fmtLots, fmtPoints, fmtPrice, fmtUsd, pnlClass } from '../../lib/format';
import { parsePriceInput, sideLabel, validateStops, type OrderSide } from '../../lib/orderRules';
import type { PaperPositionDto } from '../../types/arena';

interface PositionStopsDialogProps {
  /** The position to edit; null = dialog closed. */
  position: PaperPositionDto | null;
  onClose: () => void;
}

function levelText(level: number, digits: number | undefined): string {
  if (!Number.isFinite(level) || level <= 0) return '';
  return typeof digits === 'number' && digits >= 0 && digits <= 8 ? level.toFixed(digits) : String(level);
}

/**
 * Edits stop loss, take profit and the zero-overnight flag of an open paper position
 * (POST /api/paper/positions/{id}/modify). Only the fields that changed are sent; an emptied SL / TP field
 * removes the level (sent as 0). Levels are side-checked against the live quote before sending; the server
 * validates again and its rejection text is shown.
 */
export const PositionStopsDialog: React.FC<PositionStopsDialogProps> = ({ position, onClose }) => {
  if (!position) return null;
  // Keyed so that the form state is re-initialised for every position that is opened.
  return <PositionStopsForm key={position.positionId} position={position} onClose={onClose} />;
};

const PositionStopsForm: React.FC<{ position: PaperPositionDto; onClose: () => void }> = ({ position, onClose }) => {
  const market = useMarket(position.symbol);
  const digits = market?.digits;
  const { modifyPosition } = useTradeActions();
  const { blocked } = useTradeGate(market);
  const zeroOvernightInfo = useZeroOvernight();
  const titleId = useId();
  const slId = useId();
  const tpId = useId();
  const firstFieldRef = useRef<HTMLInputElement | null>(null);

  const initialSl = levelText(position.stopLoss, digits);
  const initialTp = levelText(position.takeProfit, digits);
  const [slText, setSlText] = useState(initialSl);
  const [tpText, setTpText] = useState(initialTp);
  const [zeroOvernight, setZeroOvernight] = useState(position.zeroOvernight);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    firstFieldRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const side: OrderSide = position.side === 'SHORT' ? 'SHORT' : 'LONG';
  const isLong = side === 'LONG';

  const sl = parsePriceInput(slText);
  const tp = parsePriceInput(tpText);
  const slValue = sl.ok ? sl.value : null;
  const tpValue = tp.ok ? tp.value : null;
  const sideCheck = validateStops(side, market, slValue, tpValue);

  const slChanged = slText.trim() !== initialSl;
  const tpChanged = tpText.trim() !== initialTp;
  const zeroChanged = zeroOvernight !== position.zeroOvernight;
  const stopsChanged = slChanged || tpChanged;

  const slError = !sl.ok ? sl.error : slChanged ? sideCheck.stopLossError : null;
  const tpError = !tp.ok ? tp.error : tpChanged ? sideCheck.takeProfitError : null;

  /** Estimated result if the level is hit, from the server's per-lot USD fields. Excludes commission and swap. */
  const outcomeAt = useMemo(
    () => (level: number | null): number | null => {
      if (level === null || !market) return null;
      const delta = isLong ? level - position.entryPrice : position.entryPrice - level;
      return priceMoveToUsd(market, delta, position.lots);
    },
    [isLong, market, position.entryPrice, position.lots],
  );

  const reference = isLong ? market?.bid : market?.ask;
  const distance = (level: number | null) =>
    level !== null && reference ? priceDistancePoints(market, level, reference) : null;

  const blockedForStops = stopsChanged ? blocked : null;
  const canSubmit = !submitting && (stopsChanged || zeroChanged) && !slError && !tpError && !blockedForStops;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setSubmitting(true);
    const ok = await modifyPosition(position, {
      // 0 removes a level; absent fields stay unchanged on the server.
      ...(slChanged ? { stopLoss: slValue ?? 0 } : {}),
      ...(tpChanged ? { takeProfit: tpValue ?? 0 } : {}),
      ...(zeroChanged ? { zeroOvernight } : {}),
    });
    setSubmitting(false);
    if (ok) onClose();
  };

  const renderLevel = (
    id: string,
    label: string,
    text: string,
    setText: (v: string) => void,
    error: string | null,
    value: number | null,
    hint: string,
    inputRef?: React.Ref<HTMLInputElement>,
  ) => {
    const outcome = outcomeAt(value);
    const points = distance(value);
    return (
      <div>
        <div className="mb-1 flex items-center justify-between">
          <label htmlFor={id} className="text-[11px] font-semibold text-[#757E80]">
            {label}
          </label>
          <span className="text-[10px] text-[#5D6466]">{hint}</span>
        </div>
        <div className="flex gap-1.5">
          <input
            id={id}
            ref={inputRef}
            type="text"
            inputMode="decimal"
            autoComplete="off"
            spellCheck={false}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="未设置"
            aria-invalid={error ? true : undefined}
            className={`font-mono-num min-w-0 flex-1 rounded-lg border bg-[#0C0C0F] px-2.5 py-1.5 text-sm font-bold text-[#F0F5F5] outline-none placeholder:font-sans placeholder:font-normal placeholder:text-[#5D6466] ${
              error ? 'border-[#F26682]/70' : 'border-[#252830] focus:border-[#86D99F]'
            }`}
          />
          {text.trim() !== '' && (
            <button
              type="button"
              onClick={() => setText('')}
              className="rounded-lg border border-[#252830] px-2 text-[10.5px] font-bold text-[#757E80] transition hover:text-[#F0F5F5]"
            >
              移除
            </button>
          )}
        </div>
        {error ? (
          <p role="alert" className="mt-1 text-[10.5px] font-semibold text-[#F26682]">
            {error}
          </p>
        ) : value !== null ? (
          <p className="font-mono-num mt-1 text-[10.5px] text-[#757E80]">
            距现价 {fmtPoints(points)} · 触发时预计{' '}
            <span className={pnlClass(outcome)}>{outcome === null ? '—' : fmtUsd(outcome, true)}</span>
            <span className="font-sans">（不含手续费与隔夜利息）</span>
          </p>
        ) : null}
      </div>
    );
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onSubmit={(e) => void submit(e)}
        className="w-full max-w-sm rounded-2xl border border-[#2B2D36] bg-[#15161A] p-5 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 id={titleId} className="text-sm font-extrabold text-[#F0F5F5]">
              修改止损 / 止盈
            </h2>
            <p className="font-mono-num mt-0.5 text-[11px] text-[#757E80]">
              {position.symbol} · <span className="font-sans">{sideLabel(position.side)}</span> {fmtLots(position.lots)} 手 · 开仓{' '}
              {fmtPrice(position.entryPrice, digits)}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="rounded-full p-1 text-[#757E80] transition hover:bg-[#1F2024] hover:text-[#F0F5F5]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="font-mono-num mt-3 grid grid-cols-2 gap-2 rounded-lg bg-[#0C0C0F] px-3 py-2 text-[11px]">
          <div>
            <span className="font-sans text-[#757E80]">买价 Bid </span>
            <span className="font-bold text-[#F0F5F5]">{fmtPrice(market?.bid, digits)}</span>
          </div>
          <div>
            <span className="font-sans text-[#757E80]">卖价 Ask </span>
            <span className="font-bold text-[#F0F5F5]">{fmtPrice(market?.ask, digits)}</span>
          </div>
        </div>

        <div className="mt-3 space-y-3">
          {renderLevel(
            slId,
            '止损价',
            slText,
            setSlText,
            slError,
            slValue,
            isLong ? '须低于买价' : '须高于卖价',
            firstFieldRef,
          )}
          {renderLevel(tpId, '止盈价', tpText, setTpText, tpError, tpValue, isLong ? '须高于卖价' : '须低于买价')}

          <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-[#252830] bg-[#0C0C0F] px-3 py-2">
            <input
              type="checkbox"
              checked={zeroOvernight}
              onChange={(e) => setZeroOvernight(e.target.checked)}
              className="mt-0.5 h-3.5 w-3.5 accent-[#86D99F]"
            />
            <span>
              <span className="text-[11.5px] font-bold text-[#F0F5F5]">零过夜</span>
              <span className="mt-0.5 block text-[10.5px] leading-relaxed text-[#757E80]">{zeroOvernightInfo.explain}</span>
            </span>
          </label>
        </div>

        {blockedForStops && (
          <p role="alert" className="mt-3 rounded-lg bg-[#231418] px-3 py-2 text-[11px] font-semibold text-[#F26682]">
            {blockedForStops}：止损 / 止盈只能在有效报价下修改。
          </p>
        )}

        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-[#2B2D36] bg-[#18191E] px-3.5 py-1.5 text-xs font-bold text-[#C4CCCC] transition hover:text-white"
          >
            取消
          </button>
          <button
            type="submit"
            disabled={!canSubmit}
            className="rounded-lg bg-[#86D99F] px-3.5 py-1.5 text-xs font-extrabold text-[#0C0C0F] transition hover:bg-[#9BE3B1] disabled:cursor-not-allowed disabled:opacity-40"
          >
            {submitting ? '提交中…' : '保存修改'}
          </button>
        </div>
      </form>
    </div>
  );
};
