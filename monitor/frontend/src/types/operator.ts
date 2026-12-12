import type { MqTradeRoundTripDto, OpenPositionDto } from './quant';

export interface Drawdown {
  peakEquity: number;
  currentPct: number | null;
  maxPct: number | null;
}

export interface SampledDrawdown extends Drawdown {
  sinceUtc: string;
  asOfUtc: string;
  samples: number;
  longestGapSeconds: number;
}

export interface OperatorPerformance {
  currency: string;
  balance: number | null;
  equity: number | null;
  realizedPnl: number | null;
  floatingPnl: number | null;
  totalPnl: number | null;
  returnPct: number | null;
  drawdown?: SampledDrawdown | null;
}

export interface OperatorReviewEdit {
  bindingId: string;
  note: string;
  nextReviewDate: string | null;
  version: number;
}

export interface OperatorReview extends OperatorReviewEdit {
  updatedUtc: string | null;
}

export interface OperatorStrategy extends OperatorPerformance {
  eaDrawdown?: Drawdown | null;
  review: OperatorReview;
  accountVerified: boolean;
  brokerVerified: boolean;
  accountBalance: number | null;
  accountEquity: number | null;
  accountPositions: OpenPositionDto[];
  rolling30DayRealizedPnl: number | null;
  rolling30DayFromUtc: string | null;
  rolling30DayToUtc: string | null;
  realizedSwap: number | null;
  openSwap: number | null;
  magic: number;
  strategyId: string;
  name: string;
  symbol: string;
  timeframe: string;
  login: number;
  group: string;
  server: string;
  state: string;
  reason: string | null;
  online: boolean | null;
  heartbeatUtc: string | null;
  brokerAsOfUtc: string | null;
  executionStatus: string | null;
  halted: boolean | null;
  dayBlocked: boolean | null;
  quotesFresh: boolean | null;
  commission: number | null;
  swap: number | null;
  fee: number | null;
  netFunding: number | null;
  openingBalance: number | null;
  netFundingAfterBinding: number | null;
  closedTrades: number | null;
  positions: OpenPositionDto[];
  recentTrades: MqTradeRoundTripDto[];
}

export interface OperatorPortfolio extends OperatorPerformance {
  asOfUtc: string;
  brokerAsOfUtc: string | null;
  complete: boolean;
  accountsComplete: boolean;
  verifiedCount: number;
  totalCount: number;
  strategies: OperatorStrategy[];
}

export interface OperatorQuote {
  magic: number;
  symbol: string;
  bid: number;
  ask: number;
  timeUtc: string;
  fresh: boolean;
  digits?: number | null;
}

export interface OperatorSnapshot {
  type: 'snapshot';
  seq: number;
  asOfUtc: string;
  portfolio: OperatorPortfolio;
  quotes: OperatorQuote[];
  openEnabled?: boolean;
  closeEnabled?: boolean;
}

interface TradeTarget {
  magic: number;
  login: number;
  symbol: string;
  bindingId: string;
  lots: number;
  side: 'LONG' | 'SHORT';
}

export interface OpenTarget extends TradeTarget {
  price: number;
  stopLoss: number;
  takeProfit: number;
}

export interface CloseTarget extends TradeTarget {
  positionTicket: string;
}

export interface TradeReceipt {
  requestId: string;
  target: OpenTarget | CloseTarget;
  status: 'REJECTED' | 'PENDING' | 'OPENED' | 'CLOSED' | 'UNKNOWN';
  reason: string;
}
