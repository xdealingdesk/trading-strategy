import { buildApiUrl, type ConnectionConfig } from './connection';
import type {
  MonitorHealthDto,
  MqDealDto,
  MqTradeRoundTripDto,
  PortfolioOverviewDto,
  StrategyCandlesResponseDto,
  StrategyComparisonResponseDto,
  StrategyDetailDto,
  StrategySummaryDto,
} from '../types/quant';

async function fetchJson<T>(path: string, conn: ConnectionConfig): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (conn.apiKey) {
    headers.Authorization = `Bearer ${conn.apiKey}`;
  }

  const res = await fetch(buildApiUrl(path, conn.apiBaseUrl), { headers });
  if (!res.ok) {
    const text = await res.text().catch(() => res.statusText);
    throw new Error(`HTTP ${res.status}: ${text || res.statusText}`);
  }
  return (await res.json()) as T;
}

export const quantApi = {
  getHealth: (conn: ConnectionConfig) => fetchJson<MonitorHealthDto>('/api/health', conn),

  getOverview: (conn: ConnectionConfig) => fetchJson<PortfolioOverviewDto>('/api/portfolio/overview', conn),

  getStrategies: (conn: ConnectionConfig) => fetchJson<StrategySummaryDto[]>('/api/strategies', conn),

  getStrategyDetail: (conn: ConnectionConfig, id: string) =>
    fetchJson<StrategyDetailDto>(`/api/strategies/${encodeURIComponent(id)}`, conn),

  getStrategyDeals: (conn: ConnectionConfig, id: string, limit = 500) =>
    fetchJson<MqDealDto[]>(`/api/strategies/${encodeURIComponent(id)}/deals?limit=${limit}`, conn),

  getStrategyTrades: (conn: ConnectionConfig, id: string, limit = 500) =>
    fetchJson<MqTradeRoundTripDto[]>(`/api/strategies/${encodeURIComponent(id)}/trades?limit=${limit}`, conn),

  getStrategyCandles: (
    conn: ConnectionConfig,
    id: string,
    tf: string,
    bars = 360,
    symbol?: string,
  ) => {
    const q = new URLSearchParams({ tf, bars: String(bars) });
    if (symbol) q.set('symbol', symbol);
    return fetchJson<StrategyCandlesResponseDto>(
      `/api/strategies/${encodeURIComponent(id)}/candles?${q.toString()}`,
      conn,
    );
  },

  compareStrategies: (conn: ConnectionConfig, ids: string[]) => {
    const q = ids.length > 0 ? `?ids=${encodeURIComponent(ids.join(','))}` : '';
    return fetchJson<StrategyComparisonResponseDto>(`/api/portfolio/compare${q}`, conn);
  },
};

export function exportTradesCsv(strategyName: string, trades: MqTradeRoundTripDto[]): void {
  const header = [
    'PositionId',
    'EntryTicket',
    'ExitTicket',
    'Login',
    'Magic',
    'Symbol',
    'Side',
    'Lots',
    'EntryTimeUTC',
    'ExitTimeUTC',
    'EntryPrice',
    'ExitPrice',
    'StopLoss',
    'TakeProfit',
    'GrossProfit',
    'Commission',
    'Swap',
    'Fee',
    'NetProfit',
    'HoldMinutes',
    'ExitReason',
    'Comment',
  ];

  const escapeCsv = (val: string | number) => {
    const str = String(val ?? '');
    return str.includes(',') || str.includes('"') || str.includes('\n')
      ? `"${str.replace(/"/g, '""')}"`
      : str;
  };

  const rows = trades.map((t) =>
    [
      t.positionId,
      t.entryDealTicket,
      t.exitDealTicket,
      t.login,
      t.magicNumber,
      t.symbol,
      t.side,
      t.lots,
      new Date(t.entryTimeUnix * 1000).toISOString(),
      new Date(t.exitTimeUnix * 1000).toISOString(),
      t.entryPrice,
      t.exitPrice,
      t.stopLoss,
      t.takeProfit,
      t.grossProfit,
      t.commission,
      t.swap,
      t.fee,
      t.netProfit,
      t.holdMinutes,
      t.exitReason,
      t.comment,
    ]
      .map(escapeCsv)
      .join(','),
  );

  const csv = [header.join(','), ...rows].join('\n');
  const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${strategyName.replace(/[^a-zA-Z0-9_-]+/g, '_')}_mq_trades.csv`;
  a.click();
  URL.revokeObjectURL(url);
}
