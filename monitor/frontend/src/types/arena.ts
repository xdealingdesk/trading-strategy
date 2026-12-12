import type { OhlcBarDto } from './quant';

// =====================================================================================================
// Identity / configuration
// =====================================================================================================

/** GET /api/auth/me */
export interface AuthMeDto {
  authenticated: boolean;
  hasAccount?: boolean;
  userId: string | null;
  email: string | null;
  /** Server-side authorization. The UI only hides controls; the server enforces it. */
  isAdmin: boolean;
  authMode: 'supabase' | 'apikey' | 'anonymous' | string;
}

/** GET/PUT /api/arena/profile */
export interface ArenaProfileDto {
  traderId: string;
  handle: string | null;
  publicProfile: boolean;
  zeroOvernightDefault: boolean;
  arenaPoints: number;
  activeAccountMode: string;
}

export interface UpdateArenaProfileRequest {
  handle?: string | null;
  publicProfile?: boolean | null;
  zeroOvernightDefault?: boolean | null;
}

export interface ArenaAccountModeDto {
  mode: string;
  leverage: number;
  initialCapital: number;
  /** Counts for the leaderboard. */
  ranked: boolean;
  /** Only resettable modes accept `resetBalance`. */
  resettable: boolean;
}

export interface ArenaFeaturesDto {
  flashPredict: boolean;
  callouts: boolean;
  copyTrade: boolean;
  barReplay: boolean;
}

/** GET /api/arena/config */
export interface ArenaConfigDto {
  /** LIVE = real broker data source, DEMO = simulated data source. */
  environment: 'LIVE' | 'DEMO' | string;
  /** Charged on open and again on close. */
  commissionPerLotPerSideUsd: number;
  accountModes: ArenaAccountModeDto[];
  features: ArenaFeaturesDto;
  /** Positions flagged zero-overnight are closed at this local time. */
  zeroOvernightCutoff: { timeZone: string; localTime: string };
  quoteStaleSeconds: number;
  stopOutMarginLevelPct: number;
  maxOpenPositions: number;
  disclaimer: string | null;
}

/**
 * LIVE_STRATEGY only for a verified real-money account. UNVERIFIED: not established as real money (shown as
 * simulated). 'UNKNOWN' is what older servers sent for the same case.
 */
export type TraderAccountKind = 'LIVE_STRATEGY' | 'TEST_STRATEGY' | 'SHADOW_STRATEGY' | 'PAPER_USER' | 'UNVERIFIED' | 'UNKNOWN';

/** GET /api/arena/leaderboard?mode=&limit= */
export interface LeaderboardEntryDto {
  handle: string;
  accountKind: TraderAccountKind | string;
  returnPct: number;
  netPnl: number;
  trades: number;
  winRatePct: number;
  maxDrawdownPct: number;
  // Optional: sent by the rebuilt backend, not part of the v1 brief contract.
  rank?: number;
  /** null for users without a public profile. */
  traderId?: string | null;
  isSelf?: boolean;
}

// =====================================================================================================
// Markets
// =====================================================================================================

/** LONDON_MT5 = broker feed, DELAYED_PROXY = delayed third-party proxy, SIMULATED = generated quotes. */
export type QuoteSource = 'LONDON_MT5' | 'DELAYED_PROXY' | 'SIMULATED';
export type MarketStatus = 'OPEN' | 'CLOSED' | 'STALE';

export interface CfdAuditDto {
  /** Spread in points (1 point = tickSize). */
  spreadPts: number;
  spreadHealthy: boolean;
  longCrowdingPct: number;
  eaResonanceLabel: string;
  eaResonancePositive: boolean;
  smartMoneyNetLots: number;
  adrUsedPct: number;
  sessionQuality: string;
  /** USD per lot per night, credited (+) or charged (-). */
  overnightSwapLong: number;
  overnightSwapShort: number;
}

export interface CfdMarketTickerDto {
  symbol: string;
  displayName: string;
  category: 'METALS' | 'INDICES' | 'FOREX' | 'ENERGY' | string;
  bid: number;
  ask: number;
  mid: number;
  /** Spread in points (1 point = tickSize). */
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
  /** Live USD value per lot of one pip. Use lib/contract.ts instead of reading it directly. */
  pipValuePerLotUsd: number;
  /** Price move that pipValuePerLotUsd refers to (FX: one pip, metals / oil: one tick). Optional: not in the v1 contract. */
  pipSize?: number;
  /** Live USD margin of one lot at 100x leverage. */
  marginPerLot100xUsd: number;
  minLot: number;
  lotStep: number;
  maxLot: number;
  quoteSource: QuoteSource | string;
  /** Age of the quote when the server built this ticker. */
  quoteAgeMs: number;
  /** false = the server rejects orders for this symbol right now. */
  tradable: boolean;
  marketStatus: MarketStatus | string;
  tickSize: number;
  digits: number;
  minStopDistancePoints?: number;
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

/** Every column may be an empty array. */
export interface TrenchesBoardDto {
  setup: TrenchCardDto[];
  breakout: TrenchCardDto[];
  live: TrenchCardDto[];
  updatedAtUtc: string;
}

// =====================================================================================================
// Social (all counters are real and may be 0, all lists may be empty)
// =====================================================================================================

export interface SmartMoneyAvatarMarkerDto {
  markerId: string;
  traderId: string;
  handle: string;
  badge: string;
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
  /** LIVE_STRATEGY = real strategy account, SHADOW_STRATEGY = test/demo strategy account, PAPER_USER = opted-in paper user. */
  accountKind: TraderAccountKind | string;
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
  copyable?: boolean;
  copyBlockedReason?: string | null;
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
  /** true = the post is bound to an open paper position of its author. */
  verifiedPosition: boolean;
  likedByMe?: boolean;
  canDelete?: boolean;
}

// =====================================================================================================
// Paper account (per user, persistent)
// =====================================================================================================

export interface PaperAccountDto {
  accountMode: string;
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
  /** 0 = not set. */
  stopLoss: number;
  /** 0 = not set. */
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
  // Optional: sent by the rebuilt backend, not part of the v1 brief contract.
  /** Leader trades that could not be mirrored (e.g. insufficient free margin). */
  skippedCount?: number;
  lastSkipReason?: string | null;
  lastSkipUnix?: number | null;
}

export interface PlaceOrderRequest {
  symbol: string;
  side: 'LONG' | 'SHORT';
  lots: number;
  stopLoss?: number | null;
  takeProfit?: number | null;
  zeroOvernight: boolean;
  preset: string;
  comment?: string;
}

/**
 * POST /api/paper/positions/{id}/modify. Server semantics for SL / TP:
 * absent or null = leave unchanged, 0 = remove the level, a price = set it.
 * zeroOvernight absent = unchanged.
 */
export interface ModifyPositionRequest {
  stopLoss?: number | null;
  takeProfit?: number | null;
  zeroOvernight?: boolean;
}

export interface CreateCopyTaskRequest {
  targetTraderId: string;
  sizingMode: string;
  fixedLots: number;
  maxRiskUsd: number;
  exitMode: string;
  customTpPct?: number | null;
  customSlPct?: number | null;
  forceZeroOvernight: boolean;
}

// =====================================================================================================
// Terminal / live push
// =====================================================================================================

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

/**
 * SignalR "ArenaTick". The account fields are only applied when present: accounts are per user, so a
 * broadcast may not carry them (the REST polling of account / positions is the fallback).
 */
export interface ArenaLiveTickDto {
  markets: CfdMarketTickerDto[];
  paperAccount?: PaperAccountDto | null;
  openPositions?: PaperPositionDto[] | null;
  latestActivity?: ArenaActivityItemDto | null;
  surgeToastMessage?: string | null;
  emittedAtUtc: string;
}

// =====================================================================================================
// Flash prediction (feature-flagged: features.flashPredict)
// =====================================================================================================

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

// =====================================================================================================
// Bar replay
// =====================================================================================================

export interface BarReplayDatasetDto {
  symbol: string;
  displayName: string;
  timeframe: string;
  contractSize: number;
  contractUnitLabel: string;
  pipValuePerLotUsd: number;
  /** Spread in points (1 point = tickSize). */
  spreadPts: number;
  tickSize: number;
  digits: number;
  bars: OhlcBarDto[];
}
