import { requestJson } from './http';
import type {
  ArenaConfigDto,
  ArenaProfileDto,
  AuthMeDto,
  BarReplayDatasetDto,
  BattleTerminalResponseDto,
  CalloutPostDto,
  CfdMarketTickerDto,
  CreateCopyTaskRequest,
  FlashArenaStateDto,
  FlashBetDto,
  LeaderboardEntryDto,
  ModifyPositionRequest,
  PaperAccountDto,
  PaperClosedTradeDto,
  PaperCopyTaskDto,
  PaperPositionDto,
  PlaceOrderRequest,
  SmartTraderProfileDto,
  TrenchesBoardDto,
  UpdateArenaProfileRequest,
} from '../types/arena';

const enc = encodeURIComponent;

/**
 * Arena + paper-trading REST API. The bearer token is attached by lib/http.ts.
 * Mutations are validated by the server and rejected with `{ error }`; that text arrives as ApiError.message.
 */
export const arenaApi = {
  getMe: (signal?: AbortSignal) => requestJson<AuthMeDto>('/api/auth/me', { signal }),

  getConfig: (signal?: AbortSignal) => requestJson<ArenaConfigDto>('/api/arena/config', { signal }),

  getLeaderboard: (mode: string, limit = 50, signal?: AbortSignal) =>
    requestJson<LeaderboardEntryDto[]>(`/api/arena/leaderboard?mode=${enc(mode)}&limit=${limit}`, { signal }),

  getMarkets: (category = 'ALL', signal?: AbortSignal) =>
    requestJson<CfdMarketTickerDto[]>(`/api/arena/markets?category=${enc(category)}`, { signal }),

  getTrenches: (category = 'ALL', signal?: AbortSignal) =>
    requestJson<TrenchesBoardDto>(`/api/arena/trenches?category=${enc(category)}`, { signal }),

  getTerminal: (symbol: string, tf = 'M15', bars = 260, signal?: AbortSignal) =>
    requestJson<BattleTerminalResponseDto>(`/api/arena/terminal/${enc(symbol)}?tf=${enc(tf)}&bars=${bars}`, {
      signal,
    }),

  getTraders: (signal?: AbortSignal) => requestJson<SmartTraderProfileDto[]>('/api/arena/traders', { signal }),

  getProfile: (signal?: AbortSignal) => requestJson<ArenaProfileDto>('/api/arena/profile', { signal }),

  updateProfile: (payload: UpdateArenaProfileRequest) =>
    requestJson<ArenaProfileDto>('/api/arena/profile', { method: 'PUT', json: payload }),

  getCallouts: (symbol = 'ALL', limit = 60, signal?: AbortSignal) => {
    const sym = symbol.trim();
    const qs = !sym || sym.toUpperCase() === 'ALL' ? `limit=${limit}` : `symbol=${enc(sym)}&limit=${limit}`;
    return requestJson<CalloutPostDto[]>(`/api/arena/callouts?${qs}`, { signal });
  },

  createCallout: (payload: { symbol: string; side: string; content: string; positionId?: string }) =>
    requestJson<CalloutPostDto>('/api/arena/callouts', { method: 'POST', json: payload }),

  toggleCalloutLike: (calloutId: string) =>
    requestJson<{ calloutId: string; liked: boolean; likes: number }>(`/api/arena/callouts/${enc(calloutId)}/like`, {
      method: 'POST',
    }),

  deleteCallout: (calloutId: string) =>
    requestJson<{ deleted: string }>(`/api/arena/callouts/${enc(calloutId)}`, { method: 'DELETE' }),

  getCopyTasks: (signal?: AbortSignal) => requestJson<PaperCopyTaskDto[]>('/api/arena/copy-tasks', { signal }),

  createCopyTask: (payload: CreateCopyTaskRequest) =>
    requestJson<PaperCopyTaskDto>('/api/arena/copy-tasks', { method: 'POST', json: payload }),

  toggleCopyTask: (taskId: string, active: boolean) =>
    requestJson<{ taskId: string; active: boolean }>(
      `/api/arena/copy-tasks/${enc(taskId)}/toggle?active=${active ? 'true' : 'false'}`,
      { method: 'POST' },
    ),

  deleteCopyTask: (taskId: string) =>
    requestJson<{ deleted: string }>(`/api/arena/copy-tasks/${enc(taskId)}`, { method: 'DELETE' }),

  getPaperAccount: (signal?: AbortSignal) => requestJson<PaperAccountDto>('/api/paper/account', { signal }),

  switchAccountMode: (accountMode: string, resetBalance = false) =>
    requestJson<PaperAccountDto>('/api/paper/account/mode', {
      method: 'POST',
      json: { accountMode, resetBalance },
    }),

  getOpenPositions: (signal?: AbortSignal) => requestJson<PaperPositionDto[]>('/api/paper/positions', { signal }),

  getClosedTrades: (limit = 200, signal?: AbortSignal) =>
    requestJson<PaperClosedTradeDto[]>(`/api/paper/trades?limit=${limit}`, { signal }),

  placeOrder: (payload: PlaceOrderRequest) =>
    requestJson<{ position: PaperPositionDto; account: PaperAccountDto }>('/api/paper/orders', {
      method: 'POST',
      json: payload,
    }),

  closePosition: (positionId: string, closePercent = 100, reason = 'MANUAL') =>
    requestJson<{ closedTrade: PaperClosedTradeDto; account: PaperAccountDto }>(
      `/api/paper/positions/${enc(positionId)}/close`,
      { method: 'POST', json: { closePercent, reason } },
    ),

  modifyPosition: (positionId: string, payload: ModifyPositionRequest) =>
    requestJson<PaperPositionDto>(`/api/paper/positions/${enc(positionId)}/modify`, {
      method: 'POST',
      json: payload,
    }),

  // Feature-flagged (features.flashPredict): the routes return 404 when the feature is off.
  getFlashState: (symbol: string, signal?: AbortSignal) =>
    requestJson<FlashArenaStateDto>(`/api/arena/flash?symbol=${enc(symbol)}`, { signal }),

  placeFlashBet: (payload: { symbol: string; direction: 'UP' | 'DOWN'; stakePts: number }) =>
    requestJson<{ bet: FlashBetDto; state: FlashArenaStateDto }>('/api/arena/flash/bet', {
      method: 'POST',
      json: payload,
    }),

  getBarReplay: (symbol: string, tf = 'M15', bars = 420, signal?: AbortSignal) =>
    requestJson<BarReplayDatasetDto>(`/api/arena/replay/${enc(symbol)}?tf=${enc(tf)}&bars=${bars}`, { signal }),
};
