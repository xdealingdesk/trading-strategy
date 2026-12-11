/**
 * USD estimates for an instrument, built ONLY on the server's live per-lot USD fields.
 *
 * Never multiply a price difference by contractSize and call the result USD: that is the amount in the
 * instrument's QUOTE currency (JPY for USDJPY, so the figure would be off by the USDJPY rate, ~150x).
 *
 * Conversion used here:
 *   marginPerLot100xUsd = USD notional of one lot / 100
 *   => USD value of a 1.00 price move for one lot = marginPerLot100xUsd * 100 / mid
 * This holds for every quote currency and does not depend on what the server calls a "pip".
 * Fallback when the margin field is unusable: pipValuePerLotUsd / pipSize, but ONLY when the server says what a
 * pip is (pipSize). A pip is not a tick (EURUSD: pip 0.0001, tick 0.00001), so dividing by tickSize would be
 * off by 10x; without pipSize there is no estimate.
 *
 * Every function returns null when the server fields do not allow an estimate. Callers must then show a
 * dash, never a guessed number. All results are estimates; the server's fill and settlement are authoritative.
 */

export interface ContractQuote {
  mid: number;
  bid?: number;
  ask?: number;
  tickSize: number;
  pipValuePerLotUsd: number;
  /** Price move that pipValuePerLotUsd refers to; optional. */
  pipSize?: number;
  marginPerLot100xUsd: number;
}

function positive(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0;
}

/** USD value of a 1.00 move in price for one lot, or null. */
export function usdPerPriceUnit(q: ContractQuote | null | undefined): number | null {
  if (!q) return null;
  if (positive(q.marginPerLot100xUsd) && positive(q.mid)) {
    return (q.marginPerLot100xUsd * 100) / q.mid;
  }
  if (positive(q.pipValuePerLotUsd) && positive(q.pipSize)) {
    return q.pipValuePerLotUsd / q.pipSize;
  }
  return null;
}

/** USD value of one point (one tick) for one lot, or null. */
export function usdPerPoint(q: ContractQuote | null | undefined): number | null {
  const perUnit = usdPerPriceUnit(q);
  if (perUnit === null || !q || !positive(q.tickSize)) return null;
  return perUnit * q.tickSize;
}

/** Estimated USD margin for `lots` at the account leverage, or null. */
export function estimateMarginUsd(
  q: Pick<ContractQuote, 'marginPerLot100xUsd'> | null | undefined,
  lots: number,
  leverage: number,
): number | null {
  if (!q || !positive(q.marginPerLot100xUsd) || !positive(lots) || !positive(leverage)) return null;
  return (q.marginPerLot100xUsd * 100 * lots) / leverage;
}

/** USD result of a signed price move (exit - entry for a long, entry - exit for a short), or null. */
export function priceMoveToUsd(q: ContractQuote | null | undefined, priceDelta: number, lots: number): number | null {
  const perUnit = usdPerPriceUnit(q);
  if (perUnit === null || !Number.isFinite(priceDelta) || !positive(lots)) return null;
  return priceDelta * perUnit * lots;
}

/** USD cost of crossing the current spread once (paid when the position is opened and closed), or null. */
export function spreadCostUsd(q: ContractQuote | null | undefined, lots: number): number | null {
  if (!q || !positive(lots)) return null;
  const perUnit = usdPerPriceUnit(q);
  if (perUnit === null) return null;
  const { bid, ask } = q;
  if (!positive(bid) || !positive(ask) || ask < bid) return null;
  return (ask - bid) * perUnit * lots;
}

/** Commission of one order side and of the full round trip (open + close), from /api/arena/config. */
export function commissionUsd(perLotPerSideUsd: number | null | undefined, lots: number): { perSide: number; roundTrip: number } | null {
  if (typeof perLotPerSideUsd !== 'number' || !Number.isFinite(perLotPerSideUsd) || perLotPerSideUsd < 0) return null;
  if (!positive(lots)) return null;
  const perSide = perLotPerSideUsd * lots;
  return { perSide, roundTrip: perSide * 2 };
}

/** Distance between two prices in points (ticks). */
export function priceDistancePoints(q: Pick<ContractQuote, 'tickSize'> | null | undefined, a: number, b: number): number | null {
  if (!q || !positive(q.tickSize) || !Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.abs(a - b) / q.tickSize;
}
