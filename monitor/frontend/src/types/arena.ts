import type { OhlcBarDto } from './quant';

export interface CfdAuditDto {
  spreadPts: number;
  spreadHealthy: boolean;
  longCrowdingPct: number;
  eaResonanceLabel: string;
  eaResonancePositive: boolean;
  smartMoneyNetLots: number;
  adrUsedPct: number;
  macroRiskLabel: string;
  macroSafe: boolean;
  sessionQuality: string;
  overnightSwapLong: number;
  overnightSwapShort: number;
  zeroOvernightShieldReady: boolean;
  londonDirectFeed: boolean;
  realSlippageMode: boolean;
}

export interface CfdMarketTickerDto {
  symbol: string;
  displayName: string;
  category: 'METALS' | 'INDICES' | 'FOREX' | 'ENERGY' | string;
  bid: number;
  ask: number;
  mid: number;
  spreadPts: number;
  change5mPct: number;
  change1hPct: number;
  change6hPct: number;
  change24hPct: number;
  dayHigh: number;
  dayLow: number;
  atr14: number;
  vol24hUsd: number;
  tx24h: number;
  buys24h: number;
  sells24h: number;
  onlineViewers: number;
  activeTradersCount: number;
  longRatioPct: number;
  contractSize: number;
  contractUnitLabel: string;
  pipValuePerLotUsd: number;
  marginPerLot100xUsd: number;
  minLot: number;
  lotStep: number;
  maxLot: number;
  quoteSource: 'LONDON_MT5' | 'LIVE_FEED' | 'ECN_SIM' | string;
  tickSize: number;
  digits: number;
  sparkline: number[];
  audit: CfdAuditDto;
  updatedAtUtc: string;
}

export interface TrenchCardDto {
  cardId: string;
  column: 'SETUP' | 'BREAKOUT' | 'LIVE' | string;
  symbol: string;
  displayName: string;
  category: string;
  directionBias: 'LONG' | 'SHORT' | 'NEUTRAL' | string;
  setupTitle: string;
  catalystTag: string;
  ageSeconds: number;
  progressPct: number;
  price: number;
  changePct: number;
  volUsd: number;
  txCount: number;
  viewers: number;
  smartMoneyCount: number;
  primaryEaName: string;
  audit: CfdAuditDto;
}

export interface TrenchesBoardDto {
  setup: TrenchCardDto[];
  breakout: TrenchCardDto[];
  live: TrenchCardDto[];
  updatedAtUtc: string;
}

export interface SmartMoneyAvatarMarkerDto {
  markerId: string;
  traderId: string;
  handle: string;
  badge: 'EA' | 'TOP1' | 'WHALE' | 'KOL' | 'SELF' | string;
  avatarColor: string;
  initials: string;
  winRatePct: number;
  symbol: string;
  side: 'BUY' | 'SELL' | 'CLOSE' | string;
  lots: number;
  price: number;
  pnlUsd: number;
  timeUnix: number;
  note: string;
}

export interface ArenaActivityItemDto {
  activityId: string;
  timeUnix: number;
  symbol: string;
  action: string;
  price: number;
  lots: number;
  notionalUsd: number;
  spreadCostUsd: number;
  realizedPnlUsd: number | null;
  traderId: string;
  traderHandle: string;
  traderBadge: string;
  avatarColor: string;
  traderTxCount: number;
}

export interface SmartTraderProfileDto {
  traderId: string;
  handle: string;
  displayName: string;
  badge: string;
  avatarColor: string;
  initials: string;
  primarySymbol: string;
  isOfficialEa: boolean;
  linkedStrategyId: string | null;
  equityUsd: number;
  return30dPct: number;
  realizedPnlUsd: number;
  unrealizedPnlUsd: number;
  winRatePct: number;
  profitFactor: number;
  maxDrawdownPct: number;
  followersCount: number;
  totalTrades: number;
  avgLongLots: number;
  avgShortLots: number;
  zeroOvernightCompliant: boolean;
}

export interface CalloutPostDto {
  calloutId: string;
  traderId: string;
  handle: string;
  badge: string;
  avatarColor: string;
  initials: string;
  followersCount: number;
  symbol: string;
  side: 'LONG' | 'SHORT' | string;
  entryPrice: number;
  currentPnlUsd: number;
  currentReturnPct: number;
  lots: number;
  content: string;
  likes: number;
  views: number;
  createdUnix: number;
  verifiedPosition: boolean;
}

export interface PaperAccountDto {
  accountMode: 'SANDBOX' | 'RANKED_100X' | 'PRO_500X' | string;
  leverage: number;
  initialCapital: number;
  balance: number;
  equity: number;
  floatingPnl: number;
  usedMargin: number;
  freeMargin: number;
  marginLevelPct: number;
  todayPnl: number;
  todayReturnPct: number;
  cumulativeReturnPct: number;
  maxDrawdownPct: number;
  winRatePct: number;
  profitFactor: number;
  totalCommissionPaid: number;
  totalSwapPaid: number;
  zeroOvernightDefault: boolean;
  openPositionsCount: number;
  closedTradesCount: number;
  rankPosition: number;
  arenaPoints: number;
  updatedAtUtc: string;
}

export interface PaperPositionDto {
  positionId: string;
  symbol: string;
  side: 'LONG' | 'SHORT' | string;
  lots: number;
  entryPrice: number;
  currentPrice: number;
  stopLoss: number;
  takeProfit: number;
  usedMargin: number;
  floatingPnl: number;
  returnOnMarginPct: number;
  commission: number;
  swap: number;
  zeroOvernight: boolean;
  presetUsed: string;
  sourceTag: string;
  openTimeUnix: number;
  comment: string;
}

export interface PaperClosedTradeDto {
  tradeId: string;
  positionId: string;
  symbol: string;
  side: 'LONG' | 'SHORT' | string;
  lots: number;
  entryPrice: number;
  exitPrice: number;
  stopLoss: number;
  takeProfit: number;
  grossPnl: number;
  commission: number;
  swap: number;
  netPnl: number;
  returnPct: number;
  holdMinutes: number;
  exitReason: string;
  sourceTag: string;
  entryTimeUnix: number;
  exitTimeUnix: number;
}

export interface PaperCopyTaskDto {
  taskId: string;
  targetTraderId: string;
  targetHandle: string;
  targetBadge: string;
  sizingMode: string;
  fixedLots: number;
  maxRiskUsd: number;
  exitMode: string;
  customTpPct: number | null;
  customSlPct: number | null;
  forceZeroOvernight: boolean;
  active: boolean;
  copiedTradesCount: number;
  copiedNetPnlUsd: number;
  createdAtUtc: string;
}

export interface BattleTerminalResponseDto {
  market: CfdMarketTickerDto;
  timeframe: string;
  bars: OhlcBarDto[];
  avatarMarkers: SmartMoneyAvatarMarkerDto[];
  recentActivity: ArenaActivityItemDto[];
  topTradersOnSymbol: SmartTraderProfileDto[];
  userOpenPositions: PaperPositionDto[];
  userClosedTrades: PaperClosedTradeDto[];
  symbolCallouts: CalloutPostDto[];
}

export interface ArenaLiveTickDto {
  markets: CfdMarketTickerDto[];
  paperAccount: PaperAccountDto;
  openPositions: PaperPositionDto[];
  latestActivity: ArenaActivityItemDto | null;
  surgeToastMessage: string | null;
  emittedAtUtc: string;
}

export interface FlashSettledRoundDto {
  roundNumber: number;
  symbol: string;
  openPrice: number;
  closePrice: number;
  outcome: 'UP' | 'DOWN' | 'FLAT' | string;
  settledUnix: number;
}

export interface FlashBetDto {
  betId: string;
  roundNumber: number;
  symbol: string;
  direction: 'UP' | 'DOWN' | string;
  stakePts: number;
  strikePrice: number;
  lockedMultiplier: number;
  status: 'OPEN' | 'WON' | 'LOST' | 'PUSH' | string;
  payoutPts: number;
  placedUnix: number;
}

export interface FlashArenaStateDto {
  symbol: string;
  currentRoundNumber: number;
  roundStartUnix: number;
  roundEndUnix: number;
  secondsRemaining: number;
  strikePrice: number;
  currentPrice: number;
  priceDelta: number;
  priceDeltaPct: number;
  upPoolPts: number;
  downPoolPts: number;
  upMultiplier: number;
  downMultiplier: number;
  arenaPoints: number;
  winStreak: number;
  totalWins: number;
  totalBets: number;
  activeBets: FlashBetDto[];
  recentBets: FlashBetDto[];
  recentRounds: FlashSettledRoundDto[];
  updatedAtUtc: string;
}

export interface BarReplayDatasetDto {
  symbol: string;
  displayName: string;
  timeframe: string;
  contractSize: number;
  contractUnitLabel: string;
  pipValuePerLotUsd: number;
  spreadPts: number;
  tickSize: number;
  digits: number;
  bars: OhlcBarDto[];
}
