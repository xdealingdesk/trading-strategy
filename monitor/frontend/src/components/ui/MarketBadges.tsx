import React from 'react';
import { fmtAgeMs } from '../../lib/format';
import { marketStatusMeta, quoteSourceMeta, TONE_PILL } from '../../lib/marketMeta';
import type { CfdMarketTickerDto } from '../../types/arena';

const PILL = 'inline-flex shrink-0 items-center rounded px-1.5 py-0.5 text-[10px] font-bold whitespace-nowrap';

/** Where the quote comes from (CfdMarketTickerDto.quoteSource). Bound to the server field, never hard-coded. */
export const QuoteSourceBadge: React.FC<{ source: string | null | undefined; className?: string }> = ({
  source,
  className = '',
}) => {
  const meta = quoteSourceMeta(source);
  return (
    <span title={meta.description} className={`${PILL} ${TONE_PILL[meta.tone]} ${className}`}>
      {meta.label}
    </span>
  );
};

/** OPEN / CLOSED / STALE (CfdMarketTickerDto.marketStatus). */
export const MarketStatusBadge: React.FC<{ status: string | null | undefined; className?: string }> = ({
  status,
  className = '',
}) => {
  const meta = marketStatusMeta(status);
  return (
    <span title={meta.description} className={`${PILL} ${TONE_PILL[meta.tone]} ${className}`}>
      {meta.label}
    </span>
  );
};

/** Source + status + quote age of one ticker, for headers and table rows. */
export const MarketQuoteBadges: React.FC<{
  market: Pick<CfdMarketTickerDto, 'quoteSource' | 'marketStatus' | 'quoteAgeMs'>;
  showAge?: boolean;
  className?: string;
}> = ({ market, showAge = true, className = '' }) => (
  <span className={`inline-flex flex-wrap items-center gap-1 ${className}`}>
    <QuoteSourceBadge source={market.quoteSource} />
    <MarketStatusBadge status={market.marketStatus} />
    {showAge && typeof market.quoteAgeMs === 'number' && Number.isFinite(market.quoteAgeMs) && (
      <span
        title="服务端生成这条行情时，该报价已经存在的时间"
        className="font-mono-num text-[10px] whitespace-nowrap text-[#757E80]"
      >
        报价龄 {fmtAgeMs(market.quoteAgeMs)}
      </span>
    )}
  </span>
);
