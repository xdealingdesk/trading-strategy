import { useMemo, useState } from 'react';
import { usePaperAccount } from '../../hooks/useArenaData';
import {
  defaultLotsText,
  FALLBACK_LOT_SPEC,
  lotSpecOf,
  parseLots,
  quickLotOptions,
  validateLots,
  type LotSpec,
} from '../../lib/lots';
import type { CfdMarketTickerDto } from '../../types/arena';

/**
 * Preset label sent with one-click orders. The server only records it on the position: one-click orders
 * carry no stop loss / take profit (the user sets them on the open position afterwards).
 */
export const QUICK_ORDER_PRESET = 'P1';

export const DEFAULT_QUICK_LOT_CANDIDATES: readonly number[] = [0.01, 0.05, 0.1, 0.5, 1, 2, 5];

/** Settings shared by the one-click order buttons of one list (radar, market table, dock, callout). */
export interface QuickOrderSettings {
  /** What the user typed. Never rewritten; each order validates it against its own market's spec. */
  lotsText: string;
  setLotsText: (text: string) => void;
  /** Spec that every listed market accepts: drives the field's stepper, hint and quick picks. */
  spec: LotSpec;
  /** Quick-pick sizes valid for EVERY listed market, or false when there is none. */
  quickOptions: number[] | false;
  /** true = the text is valid for the shared spec (otherwise the lot field already shows the error). */
  lotsValid: boolean;
  /** Explicit choice of the user; until then the account's default (true while the account is unknown). */
  zeroOvernight: boolean;
  setZeroOvernight: (on: boolean) => void;
  /** true while the value still follows the paper account's zeroOvernightDefault. */
  zeroOvernightFromAccount: boolean;
}

/**
 * Tightest lot spec accepted by all the given markets. When no size fits every market, the first market's
 * spec is used: each order is still validated against its own market before it is sent.
 */
export function commonLotSpec(markets: readonly CfdMarketTickerDto[]): LotSpec {
  const specs = markets.map((m) => lotSpecOf(m));
  if (specs.length === 0) return FALLBACK_LOT_SPEC;
  const minLot = Math.max(...specs.map((s) => s.minLot));
  const maxLot = Math.min(...specs.map((s) => s.maxLot));
  const lotStep = Math.max(...specs.map((s) => s.lotStep));
  if (maxLot < minLot) return specs[0];
  return { minLot, lotStep, maxLot };
}

export function useQuickOrderSettings(
  markets: readonly CfdMarketTickerDto[],
  candidates: readonly number[] = DEFAULT_QUICK_LOT_CANDIDATES,
): QuickOrderSettings {
  const { data: account } = usePaperAccount();
  // null = the user has not chosen yet: the defaults keep following the markets / the account.
  const [lotsChoice, setLotsChoice] = useState<string | null>(null);
  const [zeroChoice, setZeroChoice] = useState<boolean | null>(null);

  const { spec, quickOptions } = useMemo(() => {
    const specs = markets.map((m) => lotSpecOf(m));
    const shared = commonLotSpec(markets);
    const valid = quickLotOptions(shared, [...candidates]).filter(
      (q) => validateLots(q, shared).ok && specs.every((s) => validateLots(q, s).ok),
    );
    return { spec: shared, quickOptions: valid.length > 0 ? valid : (false as const) };
  }, [markets, candidates]);

  const lotsText = lotsChoice ?? defaultLotsText(spec);
  const lotsValid = parseLots(lotsText, spec).ok;
  const accountDefault = typeof account?.zeroOvernightDefault === 'boolean' ? account.zeroOvernightDefault : null;
  const zeroOvernight = zeroChoice ?? accountDefault ?? true;
  const zeroOvernightFromAccount = zeroChoice === null && accountDefault !== null;

  return useMemo<QuickOrderSettings>(
    () => ({
      lotsText,
      setLotsText: setLotsChoice,
      spec,
      quickOptions,
      lotsValid,
      zeroOvernight,
      setZeroOvernight: setZeroChoice,
      zeroOvernightFromAccount,
    }),
    [lotsText, spec, quickOptions, lotsValid, zeroOvernight, zeroOvernightFromAccount],
  );
}
