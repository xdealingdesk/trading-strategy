import { buildApiUrl, type ConnectionConfig } from './connection';
import type {
  BarReplayDatasetDto,
  BattleTerminalResponseDto,
  CalloutPostDto,
  CfdMarketTickerDto,
  FlashArenaStateDto,
  FlashBetDto,
  PaperAccountDto,
  PaperClosedTradeDto,
  PaperCopyTaskDto,
  PaperPositionDto,
  SmartTraderProfileDto,
  TrenchesBoardDto,
} from '../types/arena';

async function requestJson<T>(
  path: string,
  conn: ConnectionConfig,
  init?: RequestInit,
): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
  };
  if (conn.apiKey) {
    headers.Authorization = `Bearer ${conn.apiKey}`;
  }

  const res = await fetch(buildApiUrl(path, conn.apiBaseUrl), {
    ...init,
    headers: { ...headers, ...(init?.headers as Record<string, string> | undefined) },
  });

  if (!res.ok) {
    let msg = res.statusText;
    try {
      const errJson = (await res.json()) as { error?: string };
      if (errJson?.error) msg = errJson.error;
    } catch {
      // ignore
    }
    throw new Error(msg || `HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

export const arenaApi = {
  getMarkets: (conn: ConnectionConfig, category = 'ALL') =>
    requestJson<CfdMarketTickerDto[]>(`/api/arena/markets?category=${encodeURIComponent(category)}`, conn),

  getTrenches: (conn: ConnectionConfig, category = 'ALL') =>
    requestJson<TrenchesBoardDto>(`/api/arena/trenches?category=${encodeURIComponent(category)}`, conn),

  getTerminal: (conn: ConnectionConfig, symbol: string, tf = 'M15', bars = 260) =>
    requestJson<BattleTerminalResponseDto>(
      `/api/arena/terminal/${encodeURIComponent(symbol)}?tf=${encodeURIComponent(tf)}&bars=${bars}`,
      conn,
    ),

  getTraders: (conn: ConnectionConfig) =>
    requestJson<SmartTraderProfileDto[]>('/api/arena/traders', conn),

  getCallouts: (conn: ConnectionConfig, symbol = 'ALL', limit = 60) =>
    requestJson<CalloutPostDto[]>(
      `/api/arena/callouts?symbol=${encodeURIComponent(symbol)}&limit=${limit}`,
      conn,
    ),

  createCallout: (
    conn: ConnectionConfig,
    payload: { symbol: string; side: string; content: string; positionId?: string },
  ) =>
    requestJson<CalloutPostDto>('/api/arena/callouts', conn, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getCopyTasks: (conn: ConnectionConfig) =>
    requestJson<PaperCopyTaskDto[]>('/api/arena/copy-tasks', conn),

  createCopyTask: (
    conn: ConnectionConfig,
    payload: {
      targetTraderId: string;
      sizingMode: string;
      fixedLots: number;
      maxRiskUsd: number;
      exitMode: string;
      customTpPct?: number | null;
      customSlPct?: number | null;
      forceZeroOvernight: boolean;
    },
  ) =>
    requestJson<PaperCopyTaskDto>('/api/arena/copy-tasks', conn, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  toggleCopyTask: (conn: ConnectionConfig, taskId: string, active: boolean) =>
    requestJson<{ taskId: string; active: boolean }>(
      `/api/arena/copy-tasks/${encodeURIComponent(taskId)}/toggle?active=${active}`,
      conn,
      { method: 'POST' },
    ),

  deleteCopyTask: (conn: ConnectionConfig, taskId: string) =>
    requestJson<{ deleted: string }>(`/api/arena/copy-tasks/${encodeURIComponent(taskId)}`, conn, {
      method: 'DELETE',
    }),

  getPaperAccount: (conn: ConnectionConfig) =>
    requestJson<PaperAccountDto>('/api/paper/account', conn),

  switchAccountMode: (conn: ConnectionConfig, accountMode: string, resetBalance = false) =>
    requestJson<PaperAccountDto>('/api/paper/account/mode', conn, {
      method: 'POST',
      body: JSON.stringify({ accountMode, resetBalance }),
    }),

  getOpenPositions: (conn: ConnectionConfig) =>
    requestJson<PaperPositionDto[]>('/api/paper/positions', conn),

  getClosedTrades: (conn: ConnectionConfig, limit = 200) =>
    requestJson<PaperClosedTradeDto[]>(`/api/paper/trades?limit=${limit}`, conn),

  placeOrder: (
    conn: ConnectionConfig,
    payload: {
      symbol: string;
      side: 'LONG' | 'SHORT';
      lots: number;
      stopLoss?: number | null;
      takeProfit?: number | null;
      zeroOvernight: boolean;
      preset: string;
      comment?: string;
    },
  ) =>
    requestJson<{ position: PaperPositionDto; account: PaperAccountDto }>('/api/paper/orders', conn, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  closePosition: (conn: ConnectionConfig, positionId: string, closePercent = 100, reason = 'MANUAL') =>
    requestJson<{ closedTrade: PaperClosedTradeDto; account: PaperAccountDto }>(
      `/api/paper/positions/${encodeURIComponent(positionId)}/close`,
      conn,
      {
        method: 'POST',
        body: JSON.stringify({ closePercent, reason }),
      },
    ),

  modifyPosition: (
    conn: ConnectionConfig,
    positionId: string,
    payload: { stopLoss?: number | null; takeProfit?: number | null; zeroOvernight?: boolean },
  ) =>
    requestJson<PaperPositionDto>(
      `/api/paper/positions/${encodeURIComponent(positionId)}/modify`,
      conn,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  getFlashState: (conn: ConnectionConfig, symbol = 'XAUUSD') =>
    requestJson<FlashArenaStateDto>(`/api/arena/flash?symbol=${encodeURIComponent(symbol)}`, conn),

  placeFlashBet: (
    conn: ConnectionConfig,
    payload: { symbol: string; direction: 'UP' | 'DOWN'; stakePts: number },
  ) =>
    requestJson<{ bet: FlashBetDto; state: FlashArenaStateDto }>('/api/arena/flash/bet', conn, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getBarReplay: (conn: ConnectionConfig, symbol: string, tf = 'M15', bars = 420) =>
    requestJson<BarReplayDatasetDto>(
      `/api/arena/replay/${encodeURIComponent(symbol)}?tf=${encodeURIComponent(tf)}&bars=${bars}`,
      conn,
    ),
};
