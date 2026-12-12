import { useQuery } from '@tanstack/react-query';
import { libraryApi } from '../lib/libraryApi';
import { qk } from '../lib/queryKeys';

/**
 * Strategy library polling (contract v1 has no push): strategies and details every ~10 s, the signal tape
 * every ~5 s. `refetchIntervalInBackground: false` pauses every poll while the browser tab is hidden;
 * TanStack Query refetches stale data when the tab becomes visible again.
 */
const STRATEGIES_MS = 10_000;
const SIGNALS_MS = 5_000;

export function useLibraryArchive() {
  return useQuery({
    queryKey: qk.libraryArchive(),
    queryFn: ({ signal }) => libraryApi.getArchive(signal),
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
  });
}

export function useLibraryStatus() {
  return useQuery({
    queryKey: qk.libraryStatus(),
    queryFn: ({ signal }) => libraryApi.getStatus(signal),
    refetchInterval: STRATEGIES_MS,
    refetchIntervalInBackground: false,
  });
}

export function useLibraryStrategies(enabled = true) {
  return useQuery({
    queryKey: qk.libraryStrategies(),
    queryFn: async ({ signal }) => (await libraryApi.getStrategies(signal)) ?? [],
    enabled,
    refetchInterval: STRATEGIES_MS,
    refetchIntervalInBackground: false,
  });
}

/** Detail of one instance; a 404 (unknown magic) is not retried (see main.tsx). */
export function useLibraryStrategy(magic: number | null) {
  return useQuery({
    queryKey: qk.libraryStrategy(magic ?? -1),
    queryFn: ({ signal }) => libraryApi.getStrategy(magic as number, signal),
    enabled: magic !== null,
    refetchInterval: STRATEGIES_MS,
    refetchIntervalInBackground: false,
  });
}

/** Newest fills across the library. */
export function useLibrarySignals(limit = 30, enabled = true) {
  return useQuery({
    queryKey: qk.librarySignals(limit),
    queryFn: async ({ signal }) => (await libraryApi.getSignals(limit, signal)) ?? [],
    enabled,
    refetchInterval: SIGNALS_MS,
    refetchIntervalInBackground: false,
  });
}
