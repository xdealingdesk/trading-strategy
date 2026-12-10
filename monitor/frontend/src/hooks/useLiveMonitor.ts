import { useEffect, useState } from 'react';
import { HubConnectionBuilder, HubConnectionState, LogLevel } from '@microsoft/signalr';
import { buildApiUrl, type ConnectionConfig } from '../lib/connection';
import type { LiveSnapshotBroadcastDto } from '../types/quant';

export type SignalRStatus = 'connecting' | 'live' | 'reconnecting' | 'disconnected';

export function useLiveMonitor(
  conn: ConnectionConfig,
  onSnapshot: (snapshot: LiveSnapshotBroadcastDto) => void,
): { status: SignalRStatus; lastTickAt: string | null } {
  const [status, setStatus] = useState<SignalRStatus>('connecting');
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
    connection
      .start()
      .then(() => {
        if (active) setStatus('live');
      })
      .catch(() => {
        if (active) setStatus('disconnected');
      });

    return () => {
      active = false;
      if (connection.state !== HubConnectionState.Disconnected) {
        void connection.stop();
      }
    };
  }, [conn.apiBaseUrl, conn.apiKey, onSnapshot]);

  return { status, lastTickAt };
}
