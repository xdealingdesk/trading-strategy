import { useFeedHealth } from '../lib/feedStore';
import { tradeBlockReason } from '../lib/marketMeta';
import type { CfdMarketTickerDto } from '../types/arena';

/**
 * Whether an order for `market` may be sent right now.
 * `blocked` is null when trading is possible, otherwise the reason to show next to the disabled button
 * (feed down, market closed, quote stale, symbol not tradable, market not loaded).
 */
export function useTradeGate(
  market: Pick<CfdMarketTickerDto, 'tradable' | 'marketStatus'> | null | undefined,
): { blocked: string | null } {
  const { feedDown } = useFeedHealth();
  return { blocked: tradeBlockReason(market, feedDown) };
}
