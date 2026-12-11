import React from 'react';
import { usdPerPoint } from '../../../lib/contract';
import { fmtPct, fmtPoints, fmtPrice, fmtUsd } from '../../../lib/format';
import { categoryLabel } from '../../../lib/marketMeta';
import type { CfdMarketTickerDto } from '../../../types/arena';
import { MarketQuoteBadges } from '../../ui/MarketBadges';

function changePill(value: number): string {
  if (!Number.isFinite(value) || value === 0) return 'bg-[#23252B] text-[#C4CCCC]';
  return value > 0 ? 'tx-pill-green' : 'tx-pill-red';
}

/** Symbol strip: identity, quote source / status, live bid / ask, spread, 24h change and contract basics. */
export const TerminalHeader: React.FC<{ market: CfdMarketTickerDto }> = ({ market: m }) => {
  const perPoint = usdPerPoint(m);
  const spreadHealthy = m.audit?.spreadHealthy !== false;
  return (
    <header className="tx-panel flex flex-wrap items-center justify-between gap-3 rounded-xl px-3.5 py-2.5">
      <div className="flex min-w-0 items-center gap-3">
        <div
          aria-hidden="true"
          className="font-mono-num flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-[#86D99F]/40 bg-[#86D99F]/12 text-xs font-extrabold text-[#86D99F]"
        >
          {m.symbol.slice(0, 3)}
        </div>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-mono-num text-base font-extrabold text-[#F0F5F5]">{m.symbol}</h2>
            <span className="text-xs text-[#757E80]">{m.displayName}</span>
            <span className="rounded bg-[#23252B] px-1.5 py-0.5 text-[10px] font-semibold text-[#C4CCCC]">
              {categoryLabel(m.category ?? '')}
            </span>
            <MarketQuoteBadges market={m} />
          </div>
          <div className="font-mono-num mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-[#757E80]">
            <span>
              <span className="font-sans">合约</span> <b className="text-[#F0F5F5]">{m.contractUnitLabel || '—'}</b>
            </span>
            <span title="当前点差，1 点 = 最小价格变动">
              <span className="font-sans">点差</span>{' '}
              <b className={spreadHealthy ? 'text-[#F0F5F5]' : 'text-[#F26682]'}>{fmtPoints(m.spreadPts)}</b>
            </span>
            <span title="每手每变动 1 点的美元价值，按服务端实时合约参数估算">
              <span className="font-sans">每点</span>{' '}
              <b className="text-[#F0F5F5]">{perPoint === null ? '—' : `${fmtUsd(perPoint)}/手`}</b>
            </span>
            <span>
              <span className="font-sans">日内高 / 低</span>{' '}
              <b className="text-[#C4CCCC]">
                {fmtPrice(m.dayHigh, m.digits)} / {fmtPrice(m.dayLow, m.digits)}
              </b>
            </span>
          </div>
        </div>
      </div>

      <div className="font-mono-num flex items-center gap-4">
        <div className="text-right">
          <div className="font-sans text-[10px] text-[#757E80]">买价 Bid / 卖价 Ask</div>
          <div className="text-lg font-extrabold text-[#F0F5F5]">
            {fmtPrice(m.bid, m.digits)} <span className="text-xs font-normal text-[#757E80]">/</span>{' '}
            {fmtPrice(m.ask, m.digits)}
          </div>
        </div>
        <div className={`rounded-lg px-2.5 py-1.5 text-right ${changePill(m.change24hPct)}`}>
          <div className="font-sans text-[9.5px] opacity-80">24 小时</div>
          <div className="text-sm font-extrabold">{fmtPct(m.change24hPct)}</div>
        </div>
      </div>
    </header>
  );
};
