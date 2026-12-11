import type { FlashArenaStateDto, FlashBetDto } from '../../../types/arena';

/**
 * Pool multiplier of the 5-minute prediction, mirrored from the server (monitor/backend
 * PaperTradingArenaService.GetFlashState / PlaceFlashBet):
 *
 *   multiplier = clamp(round2(max(1, up + down) * 0.96 / max(sidePool, 100)), 1.25, 3.80)
 *
 * round2 = .NET Math.Round(x, 2) (banker's rounding). A bet LOCKS the multiplier computed after its own stake was
 * added to its pool, so the server's current (pre-bet) multiplier overstates the payout of the user's bet.
 *
 * The backend is being reworked (its new options declare a fixed, published multiplier), so the mirror is used
 * only while it reproduces BOTH multipliers the server reports for the current pools. Otherwise callers must show
 * the server's current multiplier as indicative only and compute no payout.
 */

type PoolState = Pick<FlashArenaStateDto, 'upPoolPts' | 'downPoolPts' | 'upMultiplier' | 'downMultiplier'>;
export type FlashDirection = 'UP' | 'DOWN';

const PAYOUT_SHARE = 0.96;
const MIN_POOL = 100;
const MIN_MULTIPLIER = 1.25;
const MAX_MULTIPLIER = 3.8;

/** .NET Math.Round(double): round half to even. */
function roundHalfEven(value: number): number {
  const floor = Math.floor(value);
  const diff = value - floor;
  if (diff > 0.5) return floor + 1;
  if (diff < 0.5) return floor;
  return floor % 2 === 0 ? floor : floor + 1;
}

/** .NET Math.Round(value, 2): scale, round half to even, unscale (the same IEEE operations as the server). */
function round2(value: number): number {
  return roundHalfEven(value * 100) / 100;
}

function poolMultiplier(upPool: number, downPool: number, side: FlashDirection): number {
  const total = Math.max(1, upPool + downPool);
  const sidePool = side === 'UP' ? upPool : downPool;
  const raw = (total * PAYOUT_SHARE) / Math.max(sidePool, MIN_POOL);
  return Math.min(Math.max(round2(raw), MIN_MULTIPLIER), MAX_MULTIPLIER);
}

function poolAmount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= MIN_POOL;
}

/**
 * true while the mirror reproduces the multipliers the server reports for the current pools.
 * Pools below 100 are excluded: there the formula degenerates to a constant that another model could match by chance.
 */
export function poolFormulaConfirmed(state: PoolState): boolean {
  const { upPoolPts: up, downPoolPts: down } = state;
  if (!poolAmount(up) || !poolAmount(down)) return false;
  return poolMultiplier(up, down, 'UP') === state.upMultiplier && poolMultiplier(up, down, 'DOWN') === state.downMultiplier;
}

/**
 * Multiplier the bet would lock if nobody else bets first (the server adds the stake to its pool before
 * computing it). null = the server's formula is not confirmed: show the current multiplier as indicative only.
 */
export function lockedMultiplierPreview(state: PoolState, direction: FlashDirection, stake: number): number | null {
  if (!Number.isSafeInteger(stake) || stake <= 0 || !poolFormulaConfirmed(state)) return null;
  const up = state.upPoolPts + (direction === 'UP' ? stake : 0);
  const down = state.downPoolPts + (direction === 'DOWN' ? stake : 0);
  return poolMultiplier(up, down, direction);
}

/** Points paid back on a win, stake included (server: (int)Math.Round(stake * lockedMultiplier)). */
export function winPayout(stake: number, multiplier: number): number {
  return roundHalfEven(stake * multiplier);
}

export function directionLabel(direction: string): string {
  return direction === 'UP' ? '看涨' : direction === 'DOWN' ? '看跌' : direction || '—';
}

/** Settled round outcome. FLAT is its own outcome (the bets are refunded), never "down". */
export function roundOutcomeMeta(outcome: string): { label: string; className: string } {
  switch ((outcome ?? '').toUpperCase()) {
    case 'UP':
      return { label: '涨', className: 'border-[#86D99F]/40 bg-[#121D18] text-[#86D99F]' };
    case 'DOWN':
      return { label: '跌', className: 'border-[#F26682]/40 bg-[#231418] text-[#F26682]' };
    case 'FLAT':
      return { label: '持平', className: 'border-[#3A3E4A] bg-[#1A1B1F] text-[#C4CCCC]' };
    default:
      return { label: outcome || '—', className: 'border-[#3A3E4A] bg-[#1A1B1F] text-[#757E80]' };
  }
}

/** Result of one of the user's bets; `net` is the change of the user's points (null while open / unknown). */
export function betOutcome(bet: FlashBetDto): { label: string; net: number | null; className: string } {
  const payout = Number.isFinite(bet.payoutPts) ? bet.payoutPts : 0;
  switch ((bet.status ?? '').toUpperCase()) {
    case 'OPEN':
      return { label: '待结算', net: null, className: 'text-[#54ADFF]' };
    case 'WON':
      return { label: `命中 · 返还 ${payout.toLocaleString('en-US')} 积分`, net: payout - bet.stakePts, className: 'text-[#86D99F]' };
    case 'LOST':
      return { label: '未命中', net: -bet.stakePts, className: 'text-[#F26682]' };
    case 'PUSH':
      return {
        label: payout > 0 ? `持平 · 退还 ${payout.toLocaleString('en-US')} 积分` : '持平 · 退还',
        net: payout > 0 ? payout - bet.stakePts : 0,
        className: 'text-[#C4CCCC]',
      };
    default:
      return { label: bet.status || '—', net: null, className: 'text-[#757E80]' };
  }
}
