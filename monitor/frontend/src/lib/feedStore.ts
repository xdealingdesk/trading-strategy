import { useSyncExternalStore } from 'react';

/**
 * Tiny external store for the state of the live quote feed. It lives outside React so that the data hooks,
 * the SignalR bridge and the views can share it without prop drilling and without import cycles.
 */

/** 'off' = push is not used (signed out: the hub requires authentication); quotes then come from polling only. */
export type HubStatus = 'off' | 'connecting' | 'live' | 'reconnecting' | 'disconnected';

export interface FeedHealth {
  /** State of the SignalR push connection. Polling over REST keeps working while it reconnects. */
  hubStatus: HubStatus;
  /**
   * true = no market data arrived through ANY channel (push or polling) for longer than the server's
   * stale limit, or the browser is offline. Order entry is disabled while this is true.
   */
  feedDown: boolean;
}

export interface FeedExtras {
  /**
   * Delay of the last push: receive time minus the server's emit timestamp, measured against this
   * device's clock. null when it cannot be measured credibly (no tick yet, or clocks disagree).
   */
  latencyMs: number | null;
  /** Latest server-generated market alert (ArenaTick.surgeToastMessage). Never pre-filled by the client. */
  surge: { text: string; atMs: number } | null;
}

function shallowEqual<T extends object>(a: T, b: T): boolean {
  const keys = Object.keys(a) as (keyof T)[];
  return keys.length === Object.keys(b).length && keys.every((k) => Object.is(a[k], b[k]));
}

function createStore<T extends object>(initial: T) {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    patch(partial: Partial<T>) {
      const next = { ...state, ...partial };
      if (shallowEqual(state, next)) return;
      state = next;
      listeners.forEach((l) => l());
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

const healthStore = createStore<FeedHealth>({ hubStatus: 'off', feedDown: false });
const extrasStore = createStore<FeedExtras>({ latencyMs: null, surge: null });

let lastMarketDataAtMs: number | null = null;

/** Called whenever market data arrives (SignalR tick or a successful markets request). */
export function markMarketData(atMs: number = Date.now()): void {
  lastMarketDataAtMs = atMs;
}

export function getLastMarketDataAtMs(): number | null {
  return lastMarketDataAtMs;
}

export const feedStore = {
  setHubStatus: (hubStatus: HubStatus) => healthStore.patch({ hubStatus }),
  setFeedDown: (feedDown: boolean) => healthStore.patch({ feedDown }),
  setLatency: (latencyMs: number | null) => extrasStore.patch({ latencyMs }),
  setSurge: (text: string) => extrasStore.patch({ surge: { text, atMs: Date.now() } }),
  getHealth: healthStore.get,
};

export function useFeedHealth(): FeedHealth {
  return useSyncExternalStore(healthStore.subscribe, healthStore.get);
}

export function useFeedExtras(): FeedExtras {
  return useSyncExternalStore(extrasStore.subscribe, extrasStore.get);
}
