import React from 'react';
import { commissionUsd, estimateMarginUsd, priceMoveToUsd, spreadCostUsd, usdPerPoint } from '../../../lib/contract';
import { fmtUsd, pnlClass } from '../../../lib/format';
import type { OrderSide } from '../../../lib/orderRules';
import type { CfdMarketTickerDto, PaperAccountDto } from '../../../types/arena';

/** A stop level as typed: a valid price, null = not set, 'invalid' = the field shows an error. */
export type LevelInput = number | null | 'invalid';

interface OrderEstimateProps {
  market: CfdMarketTickerDto | undefined;
  side: OrderSide;
  /** null while the lot input is invalid. */
  lots: number | null;
  stopLoss: LevelInput;
  takeProfit: LevelInput;
  zeroOvernight: boolean;
  /** The signed-in user's paper account (leverage, free margin); undefined when signed out / loading. */
  account: PaperAccountDto | undefined;
  /** /api/arena/config commissionPerLotPerSideUsd; undefined while the configuration is unknown. */
  commissionPerLotPerSideUsd: number | undefined;
}

const Row: React.FC<{ label: string; title?: string; children: React.ReactNode }> = ({ label, title, children }) => (
  <div className="flex items-baseline justify-between gap-2" title={title}>
    <span className="font-sans text-[#757E80]">{label}</span>
    <span className="text-right">{children}</span>
  </div>
);

/**
 * Pre-trade estimate built only on lib/contract.ts (the server's live per-lot USD fields) and the server
 * configuration. Every value that cannot be computed is a dash; nothing is guessed.
 */
export const OrderEstimate: React.FC<OrderEstimateProps> = ({
  market,
  side,
  lots,
  stopLoss,
  takeProfit,
  zeroOvernight,
  account,
  commissionPerLotPerSideUsd,
}) => {
  const isLong = side === 'LONG';
  const margin = account && lots !== null ? estimateMarginUsd(market, lots, account.leverage) : null;
  const freeMargin = account && Number.isFinite(account.freeMargin) ? account.freeMargin : null;
  const marginShort = margin !== null && freeMargin !== null && margin > freeMargin;
  const spread = lots !== null ? spreadCostUsd(market, lots) : null;
  const commission = lots !== null ? commissionUsd(commissionPerLotPerSideUsd, lots) : null;
  const perPoint = usdPerPoint(market);
  const pointValue = perPoint !== null && lots !== null ? perPoint * lots : null;

  // A long opens at the ask and is closed at the bid (and vice versa), so the spread is already included.
  const entry = market ? (isLong ? market.ask : market.bid) : null;
  const resultAt = (level: LevelInput): number | null =>
    typeof level !== 'number' || entry === null || lots === null
      ? null
      : priceMoveToUsd(market, isLong ? level - entry : entry - level, lots);
  const atStop = resultAt(stopLoss);
  const atTarget = resultAt(takeProfit);

  const swapPerLot = market?.audit ? (isLong ? market.audit.overnightSwapLong : market.audit.overnightSwapShort) : null;
  const swap = swapPerLot !== null && Number.isFinite(swapPerLot) && lots !== null ? swapPerLot * lots : null;

  return (
    <div className="font-mono-num space-y-1 rounded-lg border border-[#22242A] bg-[#111214] p-2.5 text-[10.5px]">
      <div className="mb-1 flex items-center justify-between">
        <span className="font-sans text-[11px] font-bold text-[#C4CCCC]">下单估算</span>
        <span className="tx-pill-yellow rounded px-1.5 py-0.5 font-sans text-[9.5px] font-bold">估算</span>
      </div>

      <Row
        label={account ? `保证金（${account.leverage}x）` : '保证金'}
        title={account ? '按账户杠杆与实时合约参数估算' : '登录后按模拟账户的杠杆估算'}
      >
        <span className={marginShort ? 'font-bold text-[#F26682]' : 'font-bold text-[#F0F5F5]'}>{fmtUsd(margin)}</span>
        <span className="text-[#757E80]"> / 可用 {fmtUsd(freeMargin)}</span>
      </Row>
      {marginShort && (
        <p role="alert" className="text-right font-sans text-[10px] font-semibold text-[#F26682]">
          预计可用保证金不足，订单可能被拒绝
        </p>
      )}
      <Row label="点差成本" title="按当前买卖价差计算，开仓时即体现在浮动盈亏中">
        <span className="text-[#C4CCCC]">{fmtUsd(spread)}</span>
      </Row>
      <Row
        label="手续费（开仓 + 平仓）"
        title={commission ? `每边 ${fmtUsd(commission.perSide)}，开仓与平仓各收一次` : '平台配置未加载'}
      >
        <span className="text-[#C4CCCC]">{fmtUsd(commission?.roundTrip)}</span>
      </Row>
      <Row label="每点价值" title="该手数下价格每变动 1 点的美元盈亏">
        <span className="text-[#C4CCCC]">{pointValue === null ? '—' : `${fmtUsd(pointValue)}/点`}</span>
      </Row>
      <Row label="触发止损时" title="按止损价平仓时的盈亏（已含点差），不含手续费与隔夜利息">
        <span className={`font-bold ${pnlClass(atStop)}`}>{stopLoss === null ? '未设置' : fmtUsd(atStop, true)}</span>
      </Row>
      <Row label="触发止盈时" title="按止盈价平仓时的盈亏（已含点差），不含手续费与隔夜利息">
        <span className={`font-bold ${pnlClass(atTarget)}`}>{takeProfit === null ? '未设置' : fmtUsd(atTarget, true)}</span>
      </Row>
      <Row label="隔夜利息（每晚）" title="未开启零过夜时，每晚按每手隔夜利息计收；正数为收入，负数为支出">
        {zeroOvernight ? (
          <span className="font-sans text-[#757E80]">零过夜：不计</span>
        ) : (
          <span className={pnlClass(swap)}>{fmtUsd(swap, true)}</span>
        )}
      </Row>

      <p className="pt-1 font-sans text-[10px] leading-relaxed text-[#5D6466]">
        估算基于当前报价与服务端合约参数，止损 / 止盈结果不含手续费与隔夜利息；实际以服务端成交与结算为准。
      </p>
    </div>
  );
};
