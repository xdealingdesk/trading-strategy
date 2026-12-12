import React, { useId, useState } from 'react';
import { Zap } from 'lucide-react';
import { useAuth } from '../../auth/AuthContext';
import { useTradeActions } from '../../hooks/useTradeActions';
import { useTradeGate } from '../../hooks/useTradeGate';
import { useZeroOvernight } from '../../hooks/useZeroOvernight';
import { formatLots, lotSpecOf, parseLots } from '../../lib/lots';
import { sideLabel, type OrderSide } from '../../lib/orderRules';
import type { CfdMarketTickerDto } from '../../types/arena';
import { LotInput } from '../ui/LotInput';
import { QUICK_ORDER_PRESET, type QuickOrderSettings } from './useQuickOrderSettings';

interface QuickOrderSettingsBarProps {
  settings: QuickOrderSettings;
  /** Narrow layout (side dock): no spec hint, the zero-overnight explanation moves into a tooltip. */
  compact?: boolean;
  lotsLabel?: string;
  className?: string;
}

/** Lot size + zero-overnight choice used by every one-click order button of a list. */
export const QuickOrderSettingsBar: React.FC<QuickOrderSettingsBarProps> = ({
  settings,
  compact = false,
  lotsLabel = '快捷下单手数',
  className = '',
}) => {
  const zero = useZeroOvernight();
  const explainId = useId();

  return (
    <div className={`flex ${compact ? 'flex-col gap-1.5' : 'flex-wrap items-start gap-x-5 gap-y-2'} ${className}`}>
      <LotInput
        value={settings.lotsText}
        onChange={settings.setLotsText}
        spec={settings.spec}
        quickOptions={settings.quickOptions}
        label={lotsLabel}
        hideHint={compact}
        className={compact ? '' : 'w-72'}
      />

      <div className={compact ? '' : 'max-w-[260px] pt-0.5'}>
        <label
          title={compact ? zero.explain : undefined}
          className="flex cursor-pointer items-center gap-1.5 text-[11px] font-semibold text-[#F0F5F5]"
        >
          <input
            type="checkbox"
            checked={settings.zeroOvernight}
            onChange={(e) => settings.setZeroOvernight(e.target.checked)}
            aria-describedby={explainId}
            className="h-3.5 w-3.5 accent-[#86D99F]"
          />
          零过夜
          {settings.zeroOvernightFromAccount && (
            <span className="text-[10px] font-normal text-[#757E80]">（账户默认）</span>
          )}
        </label>
        <p id={explainId} className={compact ? 'sr-only' : 'mt-1 text-[10px] leading-relaxed text-[#757E80]'}>
          {zero.explain}
        </p>
      </div>

      {!compact && (
        <p className="max-w-[230px] pt-0.5 text-[10px] leading-relaxed text-[#757E80]">
          快捷单为模拟盘市价单，不附带止损 / 止盈（成交后可在持仓中设置）。下单前会弹出确认，可选择本次会话内不再提示。
        </p>
      )}
    </div>
  );
};

const BOTH_SIDES: readonly OrderSide[] = ['LONG', 'SHORT'];

interface QuickOrderButtonsProps {
  symbol: string;
  /** Live ticker of the symbol (undefined while loading / not listed: the buttons stay disabled). */
  market: CfdMarketTickerDto | undefined;
  settings: QuickOrderSettings;
  /** Both sides by default; a callout follow-order offers only the callout's side. */
  sides?: readonly OrderSide[];
  size?: 'xs' | 'sm';
  className?: string;
}

/**
 * One-click market order buttons for one symbol. Every order asks for confirmation, is validated against the
 * symbol's own lot spec and is disabled with the reason (printed under the buttons) while it cannot be sent.
 */
export const QuickOrderButtons: React.FC<QuickOrderButtonsProps> = ({
  symbol,
  market,
  settings,
  sides = BOTH_SIDES,
  size = 'sm',
  className = '',
}) => {
  const { isAuthenticated, requireAuth } = useAuth();
  const { placeOrder } = useTradeActions();
  const { blocked } = useTradeGate(market);
  const [busy, setBusy] = useState(false);

  const spec = lotSpecOf(market);
  const parsed = parseLots(settings.lotsText, spec);
  // The shared lot field prints its own error; a size that only this market rejects is explained here.
  const lotsReason = parsed.ok ? null : settings.lotsValid ? `该品种${parsed.error}` : '手数无效，请先修正手数';
  const reason = blocked ?? lotsReason;

  const submit = async (side: OrderSide) => {
    if (!isAuthenticated) {
      requireAuth();
      return;
    }
    if (!parsed.ok || blocked || busy) return;
    setBusy(true);
    try {
      await placeOrder(
        { symbol, side, lots: parsed.lots, zeroOvernight: settings.zeroOvernight, preset: QUICK_ORDER_PRESET },
        { confirm: true },
      );
    } finally {
      setBusy(false);
    }
  };

  const titleFor = (side: OrderSide): string => {
    if (reason) return reason;
    if (!isAuthenticated) return '登录后可在模拟盘下单';
    const lots = parsed.ok ? formatLots(parsed.lots, spec) : '—';
    return `模拟盘市价${sideLabel(side)} ${symbol} ${lots} 手${settings.zeroOvernight ? '（零过夜）' : ''}`;
  };

  const pad = size === 'xs' ? 'px-1.5 py-0.5 text-[10px]' : 'px-2.5 py-1 text-[11px]';

  return (
    // Cards and rows open the terminal on click: the order buttons must not trigger that.
    <div className={className} onClick={(e) => e.stopPropagation()}>
      <div className="inline-flex items-center gap-1">
        {sides.map((side) => {
          const long = side === 'LONG';
          return (
            <button
              key={side}
              type="button"
              onClick={() => void submit(side)}
              disabled={busy || Boolean(reason)}
              title={titleFor(side)}
              aria-label={`${sideLabel(side)} ${symbol}`}
              className={`inline-flex items-center gap-0.5 rounded-md font-extrabold whitespace-nowrap transition disabled:cursor-not-allowed disabled:opacity-40 ${pad} ${
                long
                  ? 'bg-[#86D99F]/15 text-[#86D99F] enabled:hover:bg-[#86D99F] enabled:hover:text-[#0C0C0F]'
                  : 'bg-[#F26682]/15 text-[#F26682] enabled:hover:bg-[#F26682] enabled:hover:text-[#0C0C0F]'
              }`}
            >
              <Zap className={size === 'xs' ? 'h-2.5 w-2.5' : 'h-3 w-3'} aria-hidden="true" />
              {size === 'xs' ? (long ? '多' : '空') : sideLabel(side)}
            </button>
          );
        })}
      </div>
      {reason && (
        <p className={`mt-1 text-[10px] font-semibold ${blocked ? 'text-[#F2C366]' : 'text-[#F26682]'}`}>{reason}</p>
      )}
    </div>
  );
};
