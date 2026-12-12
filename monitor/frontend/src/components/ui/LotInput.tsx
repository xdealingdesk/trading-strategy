import React, { useId } from 'react';
import { Minus, Plus } from 'lucide-react';
import { floorToLotStep, formatLots, parseLots, quickLotOptions, type LotSpec } from '../../lib/lots';

interface LotInputProps {
  /** Raw text of the field (controlled). The parent validates it with parseLots(value, spec) before submitting. */
  value: string;
  onChange: (text: string) => void;
  /** lotSpecOf(market) */
  spec: LotSpec;
  /** true = default quick picks, or an explicit candidate list. Only sizes valid for the market are shown. */
  quickOptions?: boolean | number[];
  label?: string;
  disabled?: boolean;
  /** Hide the "最小 / 步长 / 最大" hint (tight layouts). Errors are always shown. */
  hideHint?: boolean;
  className?: string;
}

/**
 * The lot-size field used by every order entry point. It never rewrites what the user typed: invalid
 * input stays in the field and the reason is shown underneath. The stepper buttons change the value only
 * when pressed and always land on a size that is valid for the market.
 */
export const LotInput: React.FC<LotInputProps> = ({
  value,
  onChange,
  spec,
  quickOptions = false,
  label = '手数',
  disabled = false,
  hideHint = false,
  className = '',
}) => {
  const inputId = useId();
  const messageId = useId();
  const parsed = parseLots(value, spec);
  const error = parsed.ok ? null : parsed.error;

  const step = (direction: 1 | -1) => {
    let next: number;
    if (parsed.ok) {
      next = parsed.lots + direction * spec.lotStep;
    } else {
      // Invalid text: move to the nearest valid size in the pressed direction.
      const numeric = Number(value.trim());
      const floored = Number.isFinite(numeric) && numeric > 0 ? floorToLotStep(numeric, spec) : null;
      next = floored === null ? spec.minLot : direction > 0 && numeric <= spec.maxLot ? floored + spec.lotStep : floored;
    }
    const bounded = Math.min(spec.maxLot, Math.max(spec.minLot, next));
    onChange(formatLots(floorToLotStep(bounded + 1e-9, spec) ?? spec.minLot, spec));
  };

  const quick =
    quickOptions === false ? [] : quickLotOptions(spec, Array.isArray(quickOptions) ? quickOptions : undefined);

  return (
    <div className={className}>
      <div className="mb-1 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
        <label htmlFor={inputId} className="shrink-0 text-[11px] font-semibold whitespace-nowrap text-[#757E80]">
          {label}
        </label>
        {!hideHint && (
          <span className="font-mono-num text-[10px] whitespace-nowrap text-[#5D6466]">
            最小 {formatLots(spec.minLot, spec)} · 步长 {formatLots(spec.lotStep, spec)} · 最大 {formatLots(spec.maxLot, spec)}
          </span>
        )}
      </div>

      <div
        className={`flex items-stretch overflow-hidden rounded-lg border bg-[#0C0C0F] ${
          error ? 'border-[#F26682]/70' : 'border-[#252830] focus-within:border-[#86D99F]'
        } ${disabled ? 'opacity-60' : ''}`}
      >
        <button
          type="button"
          onClick={() => step(-1)}
          disabled={disabled}
          aria-label="减少手数"
          className="flex w-8 items-center justify-center text-[#757E80] transition hover:bg-[#1A1B1F] hover:text-[#F0F5F5] disabled:cursor-not-allowed"
        >
          <Minus className="h-3.5 w-3.5" />
        </button>
        <input
          id={inputId}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          spellCheck={false}
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? messageId : undefined}
          className="font-mono-num min-w-0 flex-1 bg-transparent px-2 py-1.5 text-center text-sm font-bold text-[#F0F5F5] outline-none disabled:cursor-not-allowed"
        />
        <button
          type="button"
          onClick={() => step(1)}
          disabled={disabled}
          aria-label="增加手数"
          className="flex w-8 items-center justify-center text-[#757E80] transition hover:bg-[#1A1B1F] hover:text-[#F0F5F5] disabled:cursor-not-allowed"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      </div>

      {error && (
        <p id={messageId} role="alert" className="mt-1 text-[10.5px] font-semibold text-[#F26682]">
          {error}
        </p>
      )}

      {quick.length > 0 && (
        <div className="mt-1.5 flex flex-nowrap items-center gap-1 overflow-x-auto">
          {quick.map((q) => {
            const text = formatLots(q, spec);
            const active = parsed.ok && Math.abs(parsed.lots - q) < 1e-9;
            return (
              <button
                key={text}
                type="button"
                disabled={disabled}
                onClick={() => onChange(text)}
                className={`font-mono-num shrink-0 rounded px-2 py-0.5 text-[10.5px] font-bold whitespace-nowrap transition disabled:cursor-not-allowed ${
                  active ? 'bg-[#86D99F] text-[#0C0C0F]' : 'bg-[#1A1B1F] text-[#C4CCCC] hover:bg-[#232529]'
                }`}
              >
                {text}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
