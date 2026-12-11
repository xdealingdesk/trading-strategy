import { requestJson } from './http';
import type {
  AddMt5PoolAccountRequest,
  MonitorHealthDto,
  MqDealDto,
  MqTradeRoundTripDto,
  Mt5PoolAccountDto,
  PortfolioOverviewDto,
  StrategyCandlesResponseDto,
  StrategyComparisonResponseDto,
  StrategyDetailDto,
  StrategySummaryDto,
} from '../types/quant';

const enc = encodeURIComponent;

/** Strategy monitor REST API (requires sign-in; pool management and diagnostics are admin-only on the server). */
export const quantApi = {
  getHealth: (signal?: AbortSignal) => requestJson<MonitorHealthDto>('/api/health', { signal }),

  getOverview: (signal?: AbortSignal) => requestJson<PortfolioOverviewDto>('/api/portfolio/overview', { signal }),

  getStrategies: (signal?: AbortSignal) => requestJson<StrategySummaryDto[]>('/api/strategies', { signal }),

  getStrategyDetail: (id: string, signal?: AbortSignal) =>
    requestJson<StrategyDetailDto>(`/api/strategies/${enc(id)}`, { signal }),

  getStrategyDeals: (id: string, limit = 500, signal?: AbortSignal) =>
    requestJson<MqDealDto[]>(`/api/strategies/${enc(id)}/deals?limit=${limit}`, { signal }),

  getStrategyTrades: (id: string, limit = 500, signal?: AbortSignal) =>
    requestJson<MqTradeRoundTripDto[]>(`/api/strategies/${enc(id)}/trades?limit=${limit}`, { signal }),

  getStrategyCandles: (id: string, tf: string, bars = 360, symbol?: string, signal?: AbortSignal) => {
    const q = new URLSearchParams({ tf, bars: String(bars) });
    if (symbol) q.set('symbol', symbol);
    return requestJson<StrategyCandlesResponseDto>(`/api/strategies/${enc(id)}/candles?${q.toString()}`, { signal });
  },

  compareStrategies: (ids: string[], signal?: AbortSignal) => {
    const q = ids.length > 0 ? `?ids=${enc(ids.join(','))}` : '';
    return requestJson<StrategyComparisonResponseDto>(`/api/portfolio/compare${q}`, { signal });
  },

  // ---- admin only ----
  getMt5Pool: (signal?: AbortSignal) => requestJson<Mt5PoolAccountDto[]>('/api/mt5/pool', { signal }),

  addMt5PoolAccount: (req: AddMt5PoolAccountRequest) =>
    requestJson<Mt5PoolAccountDto>('/api/mt5/pool', { method: 'POST', json: req }),

  removeMt5PoolAccount: (login: number) =>
    requestJson<{ removed: number }>(`/api/mt5/pool/${enc(String(login))}`, { method: 'DELETE' }),
};
