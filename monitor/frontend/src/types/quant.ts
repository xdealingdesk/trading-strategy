export interface MonitorHealthDto {
  status: string;
  mode: 'Demo' | 'Live' | string;
  mt5SdkCompiled: boolean;
  mt5Connected: boolean;
  mt5Server: string | null;
  strategyCount: number;
  activePositionsCount: number;
  dotNetRuntime: string;
  serverTimeUtc: string;
  lastError: string | null;
}

export interface PortfolioOverviewDto {
  totalInitialCapital: number;
  totalBalance: number;
  totalEquity: number;
  totalFloatingPnl: number;
  todayRealizedPnl: number;
  todayTotalPnl: number;
  todayReturnPct: number;
  cumulativeNetProfit: number;
  cumulativeReturnPct: number;
  portfolioMaxDrawdownPct: number;
  averageWinRatePct: number;
  averageProfitFactor: number;
  totalStrategies: number;
  onlineStrategies: number;
  openPositionsCount: number;
  totalClosedTrades: number;
  totalSwapPaid: number;
  zeroSwapViolations: number;
  updatedAtUtc: string;
  /** Strategies left out of the today figures (no day-start baseline yet, or an incomplete snapshot). */
  todayPnlUnavailableCount?: number;
}

export interface StrategySummaryDto {
  strategyId: string;
  name: string;
  accountLogin: number;
  accountGroup: string;
  magicNumber: number;
  primarySymbol: string;
  timeframe: string;
  tag: string;
  status: string;
  initialCapital: number;
  balance: number;
  equity: number;
  floatingPnl: number;
  todayPnl: number;
  todayReturnPct: number;
  netProfit: number;
  returnPct: number;
  maxDrawdownUsd: number;
  maxDrawdownPct: number;
  winRatePct: number;
  profitFactor: number;
  expectancyUsd: number;
  sharpeRatio: number;
  sortinoRatio: number;
  calmarRatio: number;
  totalTrades: number;
  openPositionsCount: number;
  totalCommission: number;
  totalSwap: number;
  zeroOvernightCompliant: boolean;
  sparkline: number[];
  lastUpdatedUtc: string;
  realizedProfit?: number | null;
  accountTradeMode?: string;
  accountCurrency?: string;
  todayPnlAvailable?: boolean;
  /** Account, positions and deal history were all read successfully this round. */
  snapshotComplete?: boolean;
  /** Net P&L of round trips closed since 00:00 UTC (part of todayPnl). */
  todayRealizedPnl?: number;
  /** Equity the today return is measured against; 0 when unknown. */
  todayBaseEquity?: number;
}

export interface EquityPointDto {
  timeUnix: number;
  dateLabel: string;
  balance: number;
  equity: number;
  normalizedEquity: number;
  cumulativePnl: number;
  drawdownPct: number;
  drawdownUsd: number;
}

export interface MonthlyReturnCellDto {
  year: number;
  month: number;
  returnPct: number;
  netProfitUsd: number;
  tradeCount: number;
}

export interface MqDealDto {
  ticket: number;
  orderTicket: number;
  positionId: number;
  login: number;
  magicNumber: number;
  symbol: string;
  side: string;
  entryType: string;
  lots: number;
  price: number;
  stopLoss: number;
  takeProfit: number;
  profit: number;
  commission: number;
  swap: number;
  fee: number;
  netProfit: number;
  timeUnix: number;
  reason: string;
  comment: string;
}

export interface MqTradeRoundTripDto {
  positionId: number;
  entryDealTicket: number;
  exitDealTicket: number;
  login: number;
  magicNumber: number;
  symbol: string;
  side: 'LONG' | 'SHORT' | string;
  lots: number;
  entryTimeUnix: number;
  exitTimeUnix: number;
  entryPrice: number;
  exitPrice: number;
  stopLoss: number;
  takeProfit: number;
  grossProfit: number;
  commission: number;
  swap: number;
  fee: number;
  netProfit: number;
  returnOnEquityPct: number;
  holdMinutes: number;
  exitReason: string;
  comment: string;
}

export interface OpenPositionDto {
  positionId: number;
  positionTicket?: string;
  login: number;
  magicNumber: number;
  symbol: string;
  side: 'LONG' | 'SHORT' | string;
  lots: number;
  priceOpen: number;
  priceCurrent: number;
  stopLoss: number;
  takeProfit: number;
  floatingProfit: number;
  swap: number;
  openTimeUnix: number;
  comment: string;
}

export interface OhlcBarDto {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface StrategyDetailDto {
  summary: StrategySummaryDto;
  equityCurve: EquityPointDto[];
  monthlyReturns: MonthlyReturnCellDto[];
  openPositions: OpenPositionDto[];
  recentTrades: MqTradeRoundTripDto[];
  avgWinUsd: number;
  avgLossUsd: number;
  bestTradeUsd: number;
  worstTradeUsd: number;
  avgHoldMinutes: number;
  maxConsecutiveWins: number;
  maxConsecutiveLosses: number;
  grossProfitUsd: number;
  grossLossUsd: number;
}

export interface StrategyCandlesResponseDto {
  strategyId: string;
  symbol: string;
  timeframe: string;
  bars: OhlcBarDto[];
  tradesInRange: MqTradeRoundTripDto[];
  openPositions: OpenPositionDto[];
}

export interface StrategyComparisonSeriesDto {
  strategyId: string;
  name: string;
  symbol: string;
  tag: string;
  returnPct: number;
  maxDrawdownPct: number;
  sharpeRatio: number;
  points: EquityPointDto[];
}

export interface CorrelationMatrixDto {
  strategyIds: string[];
  strategyNames: string[];
  matrix: number[][];
}

export interface StrategyComparisonResponseDto {
  series: StrategyComparisonSeriesDto[];
  correlation: CorrelationMatrixDto;
}

export interface LiveSnapshotBroadcastDto {
  overview: PortfolioOverviewDto;
  strategies: StrategySummaryDto[];
  emittedAtUtc: string;
}

export interface Mt5PoolAccountDto {
  login: number;
  name: string;
  group: string;
  server: string;
  timeframe: string;
  tag: string;
  connected: boolean;
  tradeMode: string;
  leverage: number;
  balance: number;
  equity: number;
  dealsCount: number;
  openPositionsCount: number;
  error: string | null;
}

export interface AddMt5PoolAccountRequest {
  login: number;
  password: string;
  server: string;
  name?: string;
  group?: string;
  timeframe?: string;
  tag?: string;
}
