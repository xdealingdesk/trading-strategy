import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { HubConnectionBuilder, HubConnectionState, LogLevel, type HubConnection } from '@microsoft/signalr';
import { useAuth } from '../auth/AuthContext';
import { useWorkspace } from '../workspace/WorkspaceContext';
import { feedStore, getLastMarketDataAtMs, markMarketData } from '../lib/feedStore';
import { apiUrl, getAccessToken } from '../lib/http';
import { qk } from '../lib/queryKeys';
import type { ArenaLiveTickDto, CfdMarketTickerDto } from '../types/arena';
import type { LiveSnapshotBroadcastDto } from '../types/quant';
import { useArenaConfig } from './useArenaData';

/** Used until /api/arena/config has answered (the server's own default is the same value). */
const DEFAULT_QUOTE_STALE_SECONDS = 15;

/** A push delay outside this range is clock skew between the devices, not latency: it is not shown. */
const MAX_CREDIBLE_PUSH_DELAY_MS = 10_000;

/** Reconnect delay: immediately, then 2 s, 4 s, 8 s, 16 s, then every 30 s — forever. */
function backoffMs(previousAttempts: number): number {
  if (previousAttempts <= 0) return 0;
  const base = Math.min(30_000, 1_000 * 2 ** Math.min(previousAttempts, 5));
  return base + Math.floor(Math.random() * 500);
}

/**
 * Brings the server's watch list of this connection (presence / "online viewers") in line with the symbol on
 * screen: every other watched symbol is released with UnwatchSymbol(symbol), the desired one is watched once.
 * `watched` mirrors what this connection has told the server; a failed call is forgotten so it is retried.
 */
function syncWatchedSymbols(connection: HubConnection, watched: Set<string>, desired: string | null): void {
  for (const symbol of [...watched]) {
    if (symbol === desired) continue;
    watched.delete(symbol);
    void connection.invoke('UnwatchSymbol', symbol).catch(() => undefined);
  }
  if (desired && !watched.has(desired)) {
    watched.add(desired);
    void connection.invoke('WatchSymbol', desired).catch(() => {
      watched.delete(desired);
    });
  }
}

/** Applies a full or partial ticker list onto the cached list (matched by symbol). */
function mergeMarkets(prev: CfdMarketTickerDto[] | undefined, incoming: CfdMarketTickerDto[]): CfdMarketTickerDto[] {
  if (!prev || prev.length === 0) return incoming;
  const bySymbol = new Map(incoming.map((m) => [m.symbol, m]));
  const merged = prev.map((m) => bySymbol.get(m.symbol) ?? m);
  const known = new Set(prev.map((m) => m.symbol));
  for (const m of incoming) if (!known.has(m.symbol)) merged.push(m);
  return merged;
}

/**
 * Owns the SignalR connection and the feed watchdog. Mount exactly once (App shell).
 *
 *  - The hub requires authentication, so it is only opened when signed in; signed-out visitors get quotes
 *    by polling.
 *  - The access token is read by accessTokenFactory at (re)connect time. The connection depends on the
 *    user id, never on the token, so the hourly token refresh does not reconnect.
 *  - Reconnects forever with backoff, including when the very first connect fails.
 *  - Watchdog: when no market data arrived through any channel for longer than the server's stale limit
 *    (or the browser is offline), feedDown becomes true -> "行情中断" banner, order entry disabled.
 */
export function useLiveHub(): void {
  const { isAuthenticated, userId } = useAuth();
  const { activeTab, activeSymbol } = useWorkspace();
  const queryClient = useQueryClient();
  const { data: config } = useArenaConfig();
  const connRef = useRef<HubConnection | null>(null);
  // Symbols this connection currently watches on the server. A new connection (start / reconnect) starts empty:
  // the server forgets a closed connection's symbols.
  const watchedRef = useRef<Set<string>>(new Set());
  const desiredSymbol = activeTab === 'terminal' ? activeSymbol : null;
  const desiredSymbolRef = useRef<string | null>(desiredSymbol);
  desiredSymbolRef.current = desiredSymbol;

  const configuredStale = config?.quoteStaleSeconds;
  const staleSeconds =
    typeof configuredStale === 'number' && Number.isFinite(configuredStale) && configuredStale > 0
      ? configuredStale
      : DEFAULT_QUOTE_STALE_SECONDS;

  // ---- feed watchdog -----------------------------------------------------------------------------
  useEffect(() => {
    // Grace period start: mount, tab became visible again, or network came back. Background tabs pause
    // polling, so the age of the last data is only meaningful from the moment the page is active again.
    let graceFromMs = Date.now();

    const check = () => {
      const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
      const reference = Math.max(getLastMarketDataAtMs() ?? 0, graceFromMs);
      feedStore.setFeedDown(offline || Date.now() - reference > staleSeconds * 1000);
    };
    const resume = () => {
      graceFromMs = Date.now();
      check();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') resume();
    };

    check();
    const timer = window.setInterval(check, 1_000);
    window.addEventListener('online', resume);
    window.addEventListener('offline', check);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('online', resume);
      window.removeEventListener('offline', check);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [staleSeconds]);

  // ---- SignalR -----------------------------------------------------------------------------------
  useEffect(() => {
    if (!isAuthenticated) {
      feedStore.setHubStatus('off');
      feedStore.setLatency(null);
      return undefined;
    }

    let disposed = false;
    let retryTimer: number | undefined;
    let failedStarts = 0;

    const connection = new HubConnectionBuilder()
      .withUrl(apiUrl('/hub/strategies'), {
        accessTokenFactory: async () => (await getAccessToken()) ?? '',
      })
      .withAutomaticReconnect({
        // Never returns null: the client keeps trying for as long as the page is open.
        nextRetryDelayInMilliseconds: (ctx) => backoffMs(ctx.previousRetryCount),
      })
      .configureLogging(LogLevel.Warning)
      .build();

    connection.on('PortfolioSnapshot', (snapshot: LiveSnapshotBroadcastDto | null) => {
      if (disposed || !snapshot) return;
      if (snapshot.overview) queryClient.setQueryData(qk.overview(userId), snapshot.overview);
      if (Array.isArray(snapshot.strategies)) queryClient.setQueryData(qk.strategies(userId), snapshot.strategies);
    });

    connection.on('ArenaTick', (tick: ArenaLiveTickDto | null) => {
      if (disposed || !tick) return;
      const now = Date.now();

      if (Array.isArray(tick.markets) && tick.markets.length > 0) {
        markMarketData(now);
        queryClient.setQueryData<CfdMarketTickerDto[]>(qk.markets(), (prev) => mergeMarkets(prev, tick.markets));
      }
      // Account data is per user: only applied when this push actually carries it.
      if (tick.paperAccount) queryClient.setQueryData(qk.paperAccount(userId), tick.paperAccount);
      if (Array.isArray(tick.openPositions)) {
        queryClient.setQueryData(qk.paperPositions(userId), tick.openPositions);
      }
      if (typeof tick.surgeToastMessage === 'string' && tick.surgeToastMessage.trim()) {
        feedStore.setSurge(tick.surgeToastMessage.trim());
      }
      if (tick.latestActivity) {
        void queryClient.invalidateQueries({ queryKey: qk.terminalRoot(userId) });
      }

      const delay = now - Date.parse(tick.emittedAtUtc);
      feedStore.setLatency(
        Number.isFinite(delay) && delay >= 0 && delay <= MAX_CREDIBLE_PUSH_DELAY_MS ? Math.round(delay) : null,
      );
    });

    connection.onreconnecting(() => {
      if (!disposed) {
        feedStore.setHubStatus('reconnecting');
        feedStore.setLatency(null);
      }
    });
    connection.onreconnected(() => {
      if (!disposed) {
        feedStore.setHubStatus('live');
        watchedRef.current = new Set();
        syncWatchedSymbols(connection, watchedRef.current, desiredSymbolRef.current);
      }
    });

    const scheduleStart = () => {
      if (disposed) return;
      failedStarts += 1;
      retryTimer = window.setTimeout(() => void start(), Math.max(1_000, backoffMs(failedStarts)));
    };

    const start = async () => {
      if (disposed) return;
      feedStore.setHubStatus(failedStarts === 0 ? 'connecting' : 'reconnecting');
      try {
        await connection.start();
        if (disposed) {
          void connection.stop().catch(() => undefined);
          return;
        }
        connRef.current = connection;
        failedStarts = 0;
        feedStore.setHubStatus('live');
        watchedRef.current = new Set();
        syncWatchedSymbols(connection, watchedRef.current, desiredSymbolRef.current);
      } catch {
        // A failed FIRST connect is not covered by withAutomaticReconnect: retry it ourselves.
        if (disposed) return;
        feedStore.setHubStatus('disconnected');
        scheduleStart();
      }
    };

    // Fires when the connection is closed for good (e.g. the server aborted it): start over.
    connection.onclose(() => {
      if (disposed) return;
      connRef.current = null;
      watchedRef.current = new Set();
      feedStore.setHubStatus('disconnected');
      feedStore.setLatency(null);
      scheduleStart();
    });

    // Deferred so that React StrictMode's throw-away first mount never opens a socket.
    retryTimer = window.setTimeout(() => void start(), 50);

    return () => {
      disposed = true;
      connRef.current = null;
      watchedRef.current = new Set();
      window.clearTimeout(retryTimer);
      void connection.stop().catch(() => undefined);
    };
  }, [isAuthenticated, userId, queryClient]);

  // Keep server-side online viewer counts synchronized with the active terminal symbol. While the hub is not
  // connected nothing is sent: (re)connecting syncs from desiredSymbolRef.
  useEffect(() => {
    const conn = connRef.current;
    if (!conn || conn.state !== HubConnectionState.Connected) return;
    syncWatchedSymbols(conn, watchedRef.current, desiredSymbol);
  }, [desiredSymbol]);
}
