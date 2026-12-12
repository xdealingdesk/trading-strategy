/**
 * Strategy library – API contract v1 (GET /api/library/*).
 *
 * The library instances are MT5 EAs running in SHADOW mode: real signals, virtual fills at live bid / ask
 * with commission and swap, no real orders. Every DTO carries `isSimulated`; the UI labels such results
 * 影子盘 / 模拟 and never presents them as real-money results. Times are ISO-8601 UTC strings, money is USD.
 * Missing data arrives as null / 0 / empty array – nothing is invented on either side.
 */

export type LibraryStage = 'IDLE' | 'SETUP' | 'ARMED' | 'IN_POSITION' | 'COOLDOWN' | 'HALTED';
export type LibraryFamily = 'TREND' | 'MOMENTUM' | 'BREAKOUT' | 'MEAN_REVERSION' | 'MARTINGALE' | 'GRID';
export type LibraryRiskClass = 'MEDIUM' | 'HIGH' | 'EXTREME';
export type LibrarySignalAction = 'OPEN_LONG' | 'OPEN_SHORT' | 'CLOSE_LONG' | 'CLOSE_SHORT';

/** GET /api/library/status */
export interface LibraryStatusDto {
  /** false = the server has no strategy-library telemetry source configured (策略库未连接). */
  configured: boolean;
  strategies: number;
  online: number;
  lastUpdateUtc: string | null;
}

export interface LibraryBacktestDto {
  strategyId?: string;
  /** "2025", "2026 (to 1 Dec)" */
  label: string;
  fromUtc: string;
  toUtc: string;
  engine: 'TESTER' | 'TESTER_SHADOW' | string;
  /** "1-minute OHLC" */
  model: string;
  trades: number;
  winRatePct: number;
  netPnl: number;
  /** netPnl / deposit * 100 */
  returnPct: number | null;
  endFloatingPnl?: number | null;
  equityChangePnl?: number | null;
  equityReturnPct?: number | null;
  deposit?: number | null;
  expertSha256?: string | null;
  inputsSha256?: string | null;
  historyQualityPct?: number | null;
  htmlSha256?: string | null;
  leverage?: number | null;
  profitFactor: number;
  maxDrawdownPct: number;
  /** The kill switch fired during the test. */
  halted: boolean;
}

export interface LibraryArchiveDto {
  rejectedRows: number;
  studies?: { magic: number; id: string; title: string; symbol: string; timeframe: string; expert: string; inputs: string;
    deposit: number; leverage: number; benchmark: boolean }[] | null;
  correlation?: { fromDate: string; throughDate: string; note: string;
    pairs: { left: number; right: number; activeDays: number; mtmRho: number; overlapPctUnion: number }[] } | null;
  groups: { magic: number; ea: string; strategyId: string; symbol: string; timeframe: string; runs: LibraryBacktestDto[] }[];
  coverageGaps?: { magic: number; strategyId: string; ea: string; symbol: string; timeframe: string;
    status: 'MISSING_DATA'; reason: string; from: string; to: string }[];
}

export interface LibraryPositionSummaryDto {
  side: 'FLAT' | 'LONG' | 'SHORT' | 'HEDGED' | string;
  layers: number;
  lots: number;
  avgPrice: number | null;
  floatingPnl: number;
}

export interface LibraryLastSignalDto {
  action: LibrarySignalAction | string;
  utc: string;
  price: number;
  reason: string;
}

export interface LibraryStrategyDto {
  /** Primary key: one magic = one instance = one track record. */
  magic: number;
  /** "tx-grid" – several instances can share it. Key of the Chinese display copy (lib/strategyCatalog.ts). */
  strategyId: string;
  /** English name from the EA, e.g. "Hedged Grid". */
  name: string;
  family: LibraryFamily | string;
  riskClass: LibraryRiskClass | string;
  runMode: 'SHADOW' | 'LIVE' | string;
  /** false only when the EA sends real orders (LIVE) on a REAL account; SHADOW and LIVE-on-demo are simulated. */
  isSimulated: boolean;
  accountKind?: string;
  hasGrossLoss?: boolean | null;
  hasGrossProfit?: boolean | null;
  /** Canonical arena symbol (broker suffix stripped). */
  symbol: string;
  timeframe: string;
  /** false = telemetry older than the server's stale limit: shown as 离线. */
  online: boolean;
  execution?: {
    status: string;
    coreVersion: string | null;
    quotesFresh: boolean | null;
    entryWindowOpen: boolean | null;
    dayBlocked: boolean | null;
    terminalAlgoAllowed: boolean | null;
    eaAlgoAllowed: boolean | null;
  } | null;
  updatedUtc: string;
  stage: LibraryStage | string;
  /** 0..100: how close the next entry is. */
  score: number;
  bias: 'LONG' | 'SHORT' | 'NEUTRAL' | string;
  /** null when the EA reports none. */
  triggerPrice: number | null;
  /** One-line English status from the EA, shown as is. */
  note: string;
  halted: boolean;
  haltReason: string | null;
  position: LibraryPositionSummaryDto;
  allocatedCapital: number;
  equity: number;
  realizedPnl: number;
  returnPct: number;
  todayPnl: number;
  todayTrades: number;
  totalTrades: number;
  winRatePct: number;
  profitFactor: number;
  drawdownPct: number;
  maxDrawdownPct: number;
  lastSignal: LibraryLastSignalDto | null;
  /** This strategy's id in /api/arena/traders and in copy tasks. */
  traderId: string;
  /** May be empty. */
  backtests: LibraryBacktestDto[];
  copyable?: boolean;
  copyBlockedReason?: string | null;
}

export interface LibraryPositionDto {
  ticket: number;
  side: 'LONG' | 'SHORT' | string;
  lots: number;
  price: number;
  sl: number | null;
  tp: number | null;
  openedUtc: string;
  pnl: number;
}

export interface LibrarySignalDto {
  utc: string;
  seq: number;
  magic: number;
  strategyId: string;
  name: string;
  symbol: string;
  action: LibrarySignalAction | string;
  price: number;
  lots: number;
  sl: number | null;
  tp: number | null;
  reason: string;
  ticket: number | null;
  isSimulated: boolean;
  accountKind?: string;
}

export interface LibraryTradeDto {
  exitUtc: string;
  magic: number;
  strategyId: string;
  symbol: string;
  ticket: number;
  side: 'LONG' | 'SHORT' | string;
  lots: number;
  entryUtc: string;
  entryPrice: number;
  exitPrice: number;
  sl: number | null;
  tp: number | null;
  gross: number;
  commission: number;
  swap: number;
  net: number;
  reason: string;
  isSimulated: boolean;
  accountKind?: string;
}

/** allocatedCapital + cumulative net of closed trades. */
export interface LibraryEquityPointDto {
  t: string;
  equity: number;
}

/** GET /api/library/strategies/{magic} (404 when the magic is unknown). */
export interface LibraryStrategyDetailDto {
  strategy: LibraryStrategyDto;
  positions: LibraryPositionDto[];
  /** Newest first, max 100. */
  signals: LibrarySignalDto[];
  /** Newest first, max 200. */
  trades: LibraryTradeDto[];
  equityCurve: LibraryEquityPointDto[];
}
