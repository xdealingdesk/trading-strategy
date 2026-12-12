import { useCallback, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '../auth/AuthContext';
import { arenaApi } from '../lib/arenaApi';
import { markMarketData, useFeedHealth } from '../lib/feedStore';
import { qk } from '../lib/queryKeys';
import type { ArenaAccountModeDto, ArenaConfigDto, ArenaFeaturesDto, CfdMarketTickerDto } from '../types/arena';

/**
 * Data hooks of the arena / paper-trading API. Views call these directly instead of receiving a dozen
 * props from App. Rules:
 *  - keys come from lib/queryKeys.ts (no token inside, user data scoped by user id);
 *  - every caller must render isLoading / isError / empty (components/ui/QueryState.tsx);
 *  - user data is only requested when signed in.
 */

const MINUTE = 60_000;

// ---------------------------------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------------------------------

export function useArenaConfig() {
  return useQuery({
    queryKey: qk.config(),
    queryFn: ({ signal }) => arenaApi.getConfig(signal),
    staleTime: 5 * MINUTE,
    refetchInterval: 5 * MINUTE,
  });
}

/**
 * Feature switches. Flash prediction is shown ONLY when the server says so (its routes 404 otherwise).
 * The other features default to visible while the configuration is loading or unavailable; their own
 * requests then report any problem.
 */
export function useFeatures(): ArenaFeaturesDto {
  const { data } = useArenaConfig();
  return useMemo(
    () => ({
      flashPredict: data?.features?.flashPredict === true,
      callouts: data?.features?.callouts !== false,
      copyTrade: data?.features?.copyTrade !== false,
      barReplay: data?.features?.barReplay !== false,
    }),
    [data],
  );
}

/** Definition of an account mode from the server configuration, or undefined when unknown. */
export function findAccountMode(
  config: ArenaConfigDto | undefined,
  mode: string | null | undefined,
): ArenaAccountModeDto | undefined {
  if (!config || !mode) return undefined;
  return config.accountModes?.find((m) => m.mode.toUpperCase() === mode.toUpperCase());
}

// ---------------------------------------------------------------------------------------------------
// Markets (public)
// ---------------------------------------------------------------------------------------------------

/** All tickers. Kept fresh by SignalR ticks; polled faster while the push connection is not live. */
export function useAllMarkets() {
  const { hubStatus } = useFeedHealth();
  return useQuery({
    queryKey: qk.markets(),
    queryFn: async ({ signal }) => {
      const markets = await arenaApi.getMarkets('ALL', signal);
      if (markets.length > 0) markMarketData();
      return markets;
    },
    // live push: slow safety poll; signed out (no push): 5 s; push reconnecting: 2 s.
    refetchInterval: hubStatus === 'live' ? 15_000 : hubStatus === 'off' ? 5_000 : 2_000,
  });
}

/** Tickers of one category ('ALL' = everything), derived from the live list. */
export function useMarkets(category: string = 'ALL') {
  const query = useAllMarkets();
  const markets = useMemo<CfdMarketTickerDto[]>(() => {
    const all = query.data ?? [];
    return category === 'ALL' ? all : all.filter((m) => m.category === category);
  }, [query.data, category]);
  return { ...query, markets };
}

/** Live ticker of one symbol, or undefined while loading / when the symbol is not listed. */
export function useMarket(symbol: string | null | undefined): CfdMarketTickerDto | undefined {
  const { data } = useAllMarkets();
  return useMemo(() => (symbol ? data?.find((m) => m.symbol === symbol) : undefined), [data, symbol]);
}

/** Lookup of an instrument's price digits for formatting; undefined for symbols that are not listed. */
export function useSymbolDigits(): (symbol: string) => number | undefined {
  const { data } = useAllMarkets();
  const map = useMemo(() => new Map((data ?? []).map((m) => [m.symbol, m.digits])), [data]);
  return useCallback((symbol: string) => map.get(symbol), [map]);
}

export function useTrenches(category: string, enabled = true) {
  return useQuery({
    queryKey: qk.trenches(category),
    queryFn: ({ signal }) => arenaApi.getTrenches(category, signal),
    enabled,
    refetchInterval: 5_000,
  });
}

/**
 * Terminal payload of a symbol: bars, public activity and (when signed in) the user's positions on it.
 * No placeholder data across symbols: never show another instrument's chart under a new symbol name.
 */
export function useTerminal(symbol: string | null | undefined, timeframe: string, enabled = true) {
  const { userId } = useAuth();
  return useQuery({
    queryKey: qk.terminal(userId, symbol ?? '', timeframe),
    queryFn: ({ signal }) => arenaApi.getTerminal(symbol as string, timeframe, 240, signal),
    enabled: enabled && Boolean(symbol),
    refetchInterval: 4_000,
  });
}

export function useTraders(enabled = true) {
  return useQuery({
    queryKey: qk.traders(),
    queryFn: ({ signal }) => arenaApi.getTraders(signal),
    enabled,
    refetchInterval: 15_000,
  });
}

export function useCallouts(symbol: string = 'ALL', enabled = true) {
  return useQuery({
    queryKey: qk.callouts(symbol),
    queryFn: ({ signal }) => arenaApi.getCallouts(symbol, 50, signal),
    enabled,
    refetchInterval: 10_000,
  });
}

export function useLeaderboard(mode: string | null | undefined, limit = 50) {
  return useQuery({
    queryKey: qk.leaderboard(mode ?? ''),
    queryFn: ({ signal }) => arenaApi.getLeaderboard(mode as string, limit, signal),
    enabled: Boolean(mode),
    refetchInterval: MINUTE,
  });
}

/**
 * Bar-replay dataset. Deliberately static: it is not refetched in the background (a refetch would restart
 * the user's replay session) and its key contains neither the token nor the user.
 */
export function useBarReplay(symbol: string | null | undefined, timeframe: string, enabled = true) {
  return useQuery({
    queryKey: qk.replay(symbol ?? '', timeframe),
    queryFn: ({ signal }) => arenaApi.getBarReplay(symbol as string, timeframe, 420, signal),
    enabled: enabled && Boolean(symbol),
    staleTime: 30 * MINUTE,
    gcTime: 30 * MINUTE,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}

// ---------------------------------------------------------------------------------------------------
// Paper account (per user)
// ---------------------------------------------------------------------------------------------------

export function usePaperAccount() {
  const { userId, isAuthenticated } = useAuth();
  return useQuery({
    queryKey: qk.paperAccount(userId),
    queryFn: ({ signal }) => arenaApi.getPaperAccount(signal),
    enabled: isAuthenticated,
    refetchInterval: 5_000,
  });
}

export function useArenaProfile() {
  const { userId, isAuthenticated } = useAuth();
  return useQuery({
    queryKey: qk.profile(userId),
    queryFn: ({ signal }) => arenaApi.getProfile(signal),
    enabled: isAuthenticated,
    staleTime: 30_000,
  });
}

export function useOpenPositions() {
  const { userId, isAuthenticated } = useAuth();
  return useQuery({
    queryKey: qk.paperPositions(userId),
    queryFn: ({ signal }) => arenaApi.getOpenPositions(signal),
    enabled: isAuthenticated,
    refetchInterval: 5_000,
  });
}

/** Closed trades. Polled because the server closes positions on its own (SL/TP, stop-out, cutoff). */
export function useClosedTrades(enabled = true) {
  const { userId, isAuthenticated } = useAuth();
  return useQuery({
    queryKey: qk.paperTrades(userId),
    queryFn: ({ signal }) => arenaApi.getClosedTrades(200, signal),
    enabled: isAuthenticated && enabled,
    refetchInterval: 15_000,
  });
}

export function useCopyTasks(enabled = true) {
  const { userId, isAuthenticated } = useAuth();
  return useQuery({
    queryKey: qk.copyTasks(userId),
    queryFn: ({ signal }) => arenaApi.getCopyTasks(signal),
    enabled: isAuthenticated && enabled,
    refetchInterval: 15_000,
  });
}

/** Flash-prediction state. Only call when features.flashPredict is true. */
export function useFlashState(symbol: string | null | undefined, enabled = true) {
  const { userId } = useAuth();
  return useQuery({
    queryKey: qk.flash(userId, symbol ?? ''),
    queryFn: ({ signal }) => arenaApi.getFlashState(symbol as string, signal),
    enabled: enabled && Boolean(symbol),
    refetchInterval: 2_000,
  });
}
