/**
 * All react-query keys.
 *
 * Rules:
 *  - The access token is NEVER part of a key. It rotates hourly; a key that contains it would wipe every
 *    cache, restart the replay session and reconnect SignalR on each refresh.
 *  - Data that belongs to a user is keyed by USER_SCOPE + user id, so that a different user never sees the
 *    previous user's cache and sign-out can remove everything with one call:
 *    queryClient.removeQueries({ queryKey: [USER_SCOPE] }).
 */

export const USER_SCOPE = 'user';
export const ANON = 'anon';

const user = (uid: string | null | undefined, ...rest: readonly unknown[]) =>
  [USER_SCOPE, uid || ANON, ...rest] as const;

export const qk = {
  operatorPortfolio: (uid: string) => user(uid, 'operator-portfolio'),
  // ---- public ----
  me: (sessionUserId: string | null | undefined) => ['auth-me', sessionUserId || ANON] as const,
  config: () => ['arena-config'] as const,
  markets: () => ['arena-markets'] as const,
  trenches: (category: string) => ['arena-trenches', category] as const,
  traders: () => ['arena-traders'] as const,
  callouts: (symbol: string) => ['arena-callouts', symbol] as const,
  calloutsRoot: () => ['arena-callouts'] as const,
  leaderboard: (mode: string) => ['arena-leaderboard', mode] as const,
  replay: (symbol: string, tf: string) => ['arena-replay', symbol, tf] as const,

  // ---- strategy library (the same data for every user) ----
  libraryStatus: () => ['library-status'] as const,
  libraryArchive: () => ['library-archive'] as const,
  libraryStrategies: () => ['library-strategies'] as const,
  libraryStrategy: (magic: number) => ['library-strategy', magic] as const,
  librarySignals: (limit: number) => ['library-signals', limit] as const,

  // ---- per user ----
  terminal: (uid: string | null, symbol: string, tf: string) => user(uid, 'arena-terminal', symbol, tf),
  terminalRoot: (uid: string | null) => user(uid, 'arena-terminal'),
  flash: (uid: string | null, symbol: string) => user(uid, 'arena-flash', symbol),
  paperAccount: (uid: string | null) => user(uid, 'paper-account'),
  paperPositions: (uid: string | null) => user(uid, 'paper-positions'),
  paperTrades: (uid: string | null) => user(uid, 'paper-trades'),
  copyTasks: (uid: string | null) => user(uid, 'copy-tasks'),
  profile: (uid: string | null) => user(uid, 'arena-profile'),

  // ---- strategy monitor (sign-in required) ----
  health: (uid: string | null) => user(uid, 'health'),
  overview: (uid: string | null) => user(uid, 'overview'),
  strategies: (uid: string | null) => user(uid, 'strategies'),
  strategyDetail: (uid: string | null, id: string) => user(uid, 'strategy-detail', id),
  strategyDeals: (uid: string | null, id: string) => user(uid, 'strategy-deals', id),
  strategyCandles: (uid: string | null, id: string, tf: string) => user(uid, 'strategy-candles', id, tf),
  compare: (uid: string | null, ids: readonly string[]) => user(uid, "compare", ids.join(",")),
  mt5Pool: (uid: string | null) => user(uid, 'mt5-pool'),
};
