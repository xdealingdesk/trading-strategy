/**
 * The one place where lot sizes are parsed and validated.
 *
 * Rules come from the market (CfdMarketTickerDto.minLot / lotStep / maxLot). User input is never rewritten
 * silently: invalid input yields an error message for inline display and the order is not sent.
 * The server validates again and is the authority.
 */

export interface LotSpec {
  minLot: number;
  lotStep: number;
  maxLot: number;
}

/** Used only while a market's own spec is not loaded or is malformed. */
export const FALLBACK_LOT_SPEC: LotSpec = Object.freeze({ minLot: 0.01, lotStep: 0.01, maxLot: 50 });

export type LotParseResult = { ok: true; lots: number } | { ok: false; error: string };

const EPS = 1e-9;

function positive(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0;
}

/** Sanitised spec: a malformed server spec falls back instead of producing NaN maths. */
export function lotSpecOf(market: Partial<LotSpec> | null | undefined): LotSpec {
  if (!market || !positive(market.minLot) || !positive(market.lotStep) || !positive(market.maxLot)) {
    return FALLBACK_LOT_SPEC;
  }
  if (market.maxLot < market.minLot) return FALLBACK_LOT_SPEC;
  return { minLot: market.minLot, lotStep: market.lotStep, maxLot: market.maxLot };
}

function decimalsOf(n: number): number {
  if (!Number.isFinite(n)) return 0;
  const text = n.toString();
  if (text.includes('e-')) return Number(text.split('e-')[1]) || 0;
  const dot = text.indexOf('.');
  return dot < 0 ? 0 : text.length - dot - 1;
}

export function lotDecimals(spec: LotSpec): number {
  return Math.min(8, Math.max(decimalsOf(spec.lotStep), decimalsOf(spec.minLot)));
}

export function formatLots(lots: number, spec: LotSpec = FALLBACK_LOT_SPEC): string {
  if (!Number.isFinite(lots)) return '';
  return String(Number(lots.toFixed(lotDecimals(spec))));
}

function isOnStep(lots: number, spec: LotSpec): boolean {
  const steps = (lots - spec.minLot) / spec.lotStep;
  return Math.abs(steps - Math.round(steps)) < 1e-6;
}

/** Validates a number against the spec. */
export function validateLots(lots: number, spec: LotSpec): LotParseResult {
  if (!Number.isFinite(lots) || lots <= 0) return { ok: false, error: '手数必须大于 0' };
  if (lots < spec.minLot - EPS) return { ok: false, error: `最小手数为 ${formatLots(spec.minLot, spec)}` };
  if (lots > spec.maxLot + EPS) return { ok: false, error: `最大手数为 ${formatLots(spec.maxLot, spec)}` };
  if (!isOnStep(lots, spec)) {
    return { ok: false, error: `手数步长为 ${formatLots(spec.lotStep, spec)}（从 ${formatLots(spec.minLot, spec)} 起）` };
  }
  return { ok: true, lots: Number(lots.toFixed(lotDecimals(spec))) };
}

/** Parses what the user typed. Empty, non-numeric, out of range or off-step input is an error, never a default. */
export function parseLots(input: string, spec: LotSpec): LotParseResult {
  const text = input.trim();
  if (!text) return { ok: false, error: '请输入手数' };
  if (!/^\d+\.?\d*$|^\.\d+$/.test(text)) return { ok: false, error: '手数格式不正确，请输入数字' };
  return validateLots(Number(text), spec);
}

/** Largest valid lot size that is <= `lots` (for "use maximum affordable" style helpers). null if below minLot. */
export function floorToLotStep(lots: number, spec: LotSpec): number | null {
  if (!Number.isFinite(lots)) return null;
  const capped = Math.min(lots, spec.maxLot);
  if (capped < spec.minLot - EPS) return null;
  const steps = Math.floor((capped - spec.minLot) / spec.lotStep + 1e-6);
  return Number((spec.minLot + steps * spec.lotStep).toFixed(lotDecimals(spec)));
}

/** Quick-pick buttons: only the candidates that are valid for this market (never a value the submit would reject). */
export function quickLotOptions(spec: LotSpec, candidates: number[] = [0.01, 0.05, 0.1, 0.5, 1, 2, 5]): number[] {
  const valid = candidates.filter((c) => validateLots(c, spec).ok);
  if (valid.length > 0) return valid;
  return [spec.minLot];
}

/** Default text for a lot input: the preferred size when valid for the market, otherwise the market minimum. */
export function defaultLotsText(spec: LotSpec, preferred = 0.1): string {
  return formatLots(validateLots(preferred, spec).ok ? preferred : spec.minLot, spec);
}
