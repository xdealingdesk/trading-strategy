import { useEffect, useState } from 'react';
import { HubConnectionBuilder, HubConnectionState, LogLevel } from '@microsoft/signalr';
import { buildApiUrl, type ConnectionConfig } from '../lib/connection';
import type { LiveSnapshotBroadcastDto } from '../types/quant';
import type { ArenaLiveTickDto } from '../types/arena';

export type SignalRStatus = 'connecting' | 'live' | 'reconnecting' | 'disconnected';

export function useLiveMonitor(
  conn: ConnectionConfig,
  onSnapshot: (snapshot: LiveSnapshotBroadcastDto) => void,
  onArenaTick?: (tick: ArenaLiveTickDto) => void,
): { status: SignalRStatus; latencyMs: number; lastTickAt: string | null } {
  const [status, setStatus] = useState<SignalRStatus>('connecting');
  const [latencyMs, setLatencyMs] = useState<number>(18);
  const [lastTickAt, setLastTickAt] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const hubUrl = buildApiUrl('/hub/strategies', conn.apiBaseUrl);

    const connection = new HubConnectionBuilder()
      .withUrl(hubUrl, {
        accessTokenFactory: () => conn.apiKey || '',
      })
      .withAutomaticReconnect([0, 2000, 5000, 10000, 20000])
      .configureLogging(LogLevel.Warning)
      .build();

    connection.on('PortfolioSnapshot', (payload: LiveSnapshotBroadcastDto) => {
      if (!active) return;
      setLastTickAt(payload.emittedAtUtc);
      onSnapshot(payload);
    });

    connection.on('ArenaTick', (tick: ArenaLiveTickDto) => {
      if (!active) return;
      const diff = Math.max(8, Math.min(95, Math.abs(Date.now() - Date.parse(tick.emittedAtUtc))));
      setLatencyMs(Number.isFinite(diff) ? Math.round(diff) : 18);
      setLastTickAt(tick.emittedAtUtc);
      onArenaTick?.(tick);
    });

    connection.onreconnecting(() => {
      if (active) setStatus('reconnecting');
    });

    connection.onreconnected(() => {
      if (active) setStatus('live');
    });

    connection.onclose(() => {
      if (active) setStatus('disconnected');
    });

    setStatus('connecting');
    let started = false;
    const startTimer = window.setTimeout(() => {
      if (!active) return;
      started = true;
      connection
        .start()
        .then(() => {
          if (active) setStatus('live');
        })
        .catch(() => {
          if (active) setStatus('disconnected');
        });
    }, 60);

    return () => {
      active = false;
      window.clearTimeout(startTimer);
      if (started && connection.state !== HubConnectionState.Disconnected) {
        void connection.stop().catch(() => {});
      }
    };
  }, [conn.apiBaseUrl, conn.apiKey, onSnapshot, onArenaTick]);

  return { status, latencyMs, lastTickAt };
}
