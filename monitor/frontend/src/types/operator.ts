import type { MqTradeRoundTripDto, OpenPositionDto } from './quant';

export interface OperatorPerformance {
  currency: string;
  balance: number | null;
  equity: number | null;
  realizedPnl: number | null;
  floatingPnl: number | null;
  totalPnl: number | null;
  returnPct: number | null;
}

export interface OperatorReviewEdit {
  note: string;
  nextReviewDate: string | null;
  version: number;
}

export interface OperatorReview extends OperatorReviewEdit {
  updatedUtc: string | null;
}

export interface OperatorStrategy extends OperatorPerformance {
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
  closedTrades: number | null;
  positions: OpenPositionDto[];
  recentTrades: MqTradeRoundTripDto[];
}

export interface OperatorPortfolio extends OperatorPerformance {
  asOfUtc: string;
  complete: boolean;
  accountsComplete: boolean;
  verifiedCount: number;
  totalCount: number;
  strategies: OperatorStrategy[];
}
