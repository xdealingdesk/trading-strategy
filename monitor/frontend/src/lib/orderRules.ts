/**
 * Client-side order rules shared by every order entry point (ticket, quick buttons, position editor).
 * They prevent obviously wrong requests and explain why; the server validates again and is the authority.
 */

export type OrderSide = 'LONG' | 'SHORT';
export type PresetKey = 'P1' | 'P2' | 'P3';

export interface PresetSpec {
  label: string;
  /** Stop-loss / take-profit distance as multiples of ATR(14), measured from the entry side of the quote. */
  slAtr: number;
  tpAtr: number;
  preferredLots: number;
}

export const ORDER_PRESETS: Record<PresetKey, PresetSpec> = {
  P1: { label: 'P1 短线', slAtr: 1.2, tpAtr: 1.8, preferredLots: 0.25 },
  P2: { label: 'P2 日内', slAtr: 1.8, tpAtr: 3.0, preferredLots: 0.6 },
  P3: { label: 'P3 波段', slAtr: 2.2, tpAtr: 4.0, preferredLots: 1.5 },
};

export const PRESET_KEYS: PresetKey[] = ['P1', 'P2', 'P3'];

export function sideLabel(side: string): string {
  return side === 'LONG' || side === 'BUY' ? '做多' : side === 'SHORT' || side === 'SELL' ? '做空' : side;
}

interface QuoteForStops {
  bid: number;
  ask: number;
  atr14: number;
  digits: number;
}

function positive(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0;
}

/**
 * SL/TP of a preset FOR THE GIVEN SIDE. Must be recomputed whenever the side changes: levels computed for
 * a long are on the wrong side of the market for a short and would stop the order out immediately.
 * Returns null when the quote or ATR is not usable.
 */
export function presetStops(
  preset: PresetKey,
  side: OrderSide,
  quote: QuoteForStops | null | undefined,
): { stopLoss: number; takeProfit: number } | null {
  if (!quote || !positive(quote.bid) || !positive(quote.ask) || !positive(quote.atr14)) return null;
  const cfg = ORDER_PRESETS[preset];
  const isLong = side === 'LONG';
  const base = isLong ? quote.ask : quote.bid;
  const sl = isLong ? base - quote.atr14 * cfg.slAtr : base + quote.atr14 * cfg.slAtr;
  const tp = isLong ? base + quote.atr14 * cfg.tpAtr : base - quote.atr14 * cfg.tpAtr;
  if (!positive(sl) || !positive(tp)) return null;
  const digits = Number.isInteger(quote.digits) && quote.digits >= 0 ? Math.min(quote.digits, 8) : 5;
  return { stopLoss: Number(sl.toFixed(digits)), takeProfit: Number(tp.toFixed(digits)) };
}

export type PriceParseResult = { ok: true; value: number | null } | { ok: false; error: string };

/** Optional price field: empty = not set (null). Anything else must be a positive number. */
export function parsePriceInput(input: string): PriceParseResult {
  const text = input.trim();
  if (!text) return { ok: true, value: null };
  if (!/^\d+\.?\d*$|^\.\d+$/.test(text)) return { ok: false, error: '价格格式不正确' };
  const value = Number(text);
  if (!positive(value)) return { ok: false, error: '价格必须大于 0' };
  return { ok: true, value };
}

export interface StopsValidation {
  stopLossError: string | null;
  takeProfitError: string | null;
}

/**
 * Side check of SL/TP against the current quote.
 * LONG  (closed at bid): SL below bid, TP above ask.
 * SHORT (closed at ask): SL above ask, TP below bid.
 */
export function validateStops(
  side: OrderSide,
  quote: { bid: number; ask: number } | null | undefined,
  stopLoss: number | null,
  takeProfit: number | null,
): StopsValidation {
  const result: StopsValidation = { stopLossError: null, takeProfitError: null };
  if (!quote || !positive(quote.bid) || !positive(quote.ask)) return result;
  if (side === 'LONG') {
    if (stopLoss !== null && stopLoss >= quote.bid) result.stopLossError = '做多止损必须低于当前买价 (Bid)';
    if (takeProfit !== null && takeProfit <= quote.ask) result.takeProfitError = '做多止盈必须高于当前卖价 (Ask)';
  } else {
    if (stopLoss !== null && stopLoss <= quote.ask) result.stopLossError = '做空止损必须高于当前卖价 (Ask)';
    if (takeProfit !== null && takeProfit >= quote.bid) result.takeProfitError = '做空止盈必须低于当前买价 (Bid)';
  }
  return result;
}

const EXIT_REASON_LABELS: Record<string, string> = {
  MANUAL: '手动平仓',
  SL: '止损',
  STOP_LOSS: '止损',
  TP: '止盈',
  TAKE_PROFIT: '止盈',
  STOP_OUT: '强制平仓',
  COPY: '跟单平仓',
  COPY_EXIT: '跟随对方平仓',
  PARTIAL: '部分平仓',
  ZERO_OVERNIGHT: '零过夜自动平仓',
  EOD_ZERO_SWAP: '零过夜自动平仓', // name used by trades closed before the rename
};

/**
 * Display text of a position's / trade's sourceTag: "COPY:@Handle" -> "跟单 @Handle", manual -> null.
 * Unknown tags are shown verbatim.
 */
export function sourceTagLabel(tag: string | null | undefined): string | null {
  const t = (tag ?? '').trim();
  if (!t || t.toUpperCase() === 'MANUAL') return null;
  if (t.toUpperCase().startsWith('COPY')) {
    const leader = t.slice(4).replace(/^[:\s]+/, '');
    return leader ? `跟单 ${leader}` : '跟单';
  }
  return t;
}

/** Display text of PaperClosedTradeDto.exitReason. Unknown server values are shown verbatim. */
export function exitReasonLabel(reason: string | null | undefined): string {
  const raw = (reason ?? '').trim();
  if (!raw) return '—';
  const key = raw.toUpperCase();
  if (EXIT_REASON_LABELS[key]) return EXIT_REASON_LABELS[key];
  const partial = /^PARTIAL_(\d+)%?$/.exec(key);
  if (partial) return `部分平仓 ${partial[1]}%`;
  if (key.includes('OVERNIGHT') || key.includes('CUTOFF')) return '零过夜自动平仓';
  return raw;
}
