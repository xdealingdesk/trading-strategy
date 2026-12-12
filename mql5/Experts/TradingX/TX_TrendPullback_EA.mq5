#property copyright "Trading X"
#property version "1.00"
#property description "XAUUSD H1 closed-bar trend pullback and resumption"

#define TX_STRATEGY_ID "tx-trend-pullback"
#define TX_STRATEGY_NAME "Gold Trend Pullback"
#define TX_FAMILY "TREND"
#define TX_RISK_CLASS "MEDIUM"
#define TX_DEFAULT_MAGIC 20263230
#define TX_DEFAULT_DAILY_LOSS 1.5
#define TX_DEFAULT_MAX_DD 8.0
#define TX_DEFAULT_FRIDAY_FLAT true

#define TX_OWNER_CLOSE
#include <TradingX\TxSingleEntry.mqh>

int fast = INVALID_HANDLE, slow = INVALID_HANDLE;

int OnInit()
{
   if(!PilotChartOk("XAUUSD", PERIOD_H1)) return INIT_PARAMETERS_INCORRECT;
   fast = iMA(_Symbol, _Period, 20, 0, MODE_EMA, PRICE_CLOSE);
   slow = iMA(_Symbol, _Period, 100, 0, MODE_EMA, PRICE_CLOSE);
   if(fast == INVALID_HANDLE || slow == INVALID_HANDLE) return INIT_FAILED;
   return PilotStart();
}

void OnDeinit(const int reason)
{
   TxDeinit(reason);
   if(fast != INVALID_HANDLE) IndicatorRelease(fast);
   if(slow != INVALID_HANDLE) IndicatorRelease(slow);
}

void GoldBar()
{
   if(!TxBarsReady(310)) return;
   MqlRates bars[];
   if(CopyRates(_Symbol, _Period, 1, 2, bars) != 2) { TxNoteMiss(); return; }
   MqlRates pullback = bars[0], signal = bars[1];
   double ema = TxBuf(fast, 0, 1), priorEma = TxBuf(fast, 0, 2);
   double trend = TxBuf(slow, 0, 1), priorTrend = TxBuf(slow, 0, 2), oldTrend = TxBuf(slow, 0, 5);
   double atr = TxAtrRma(14, 1);
   if(!TxValid(ema) || !TxValid(priorEma) || !TxValid(trend) || !TxValid(priorTrend) ||
      !TxValid(oldTrend) || !TxValid(atr) || MathMin(atr, MathMin(oldTrend, priorEma)) <= 0) return;
   int dir = TxNetDirection();
   if(dir != 0)
   {
      if(dir * (signal.close - trend) <= 0) { TxForceFlat("gold trend lost"); return; }
      if(dir * (signal.close - TxAvgPrice(dir)) >= atr)
      {
         double trail = signal.close - dir * 2.5 * atr;
         double tickSize = SymbolInfoDouble(_Symbol, SYMBOL_TRADE_TICK_SIZE);
         if(tickSize > 0) TxTrailStops(dir, PilotTickRound(trail, tickSize, dir < 0));
      }
      TxSignalHolding("protective SL; trail after 1 ATR");
      return;
   }
   datetime bar = iTime(_Symbol, _Period, 0);
   if(!PilotFresh(bar, signal.time) || signal.time - pullback.time != 3600) return;
   if(ema > trend && trend > oldTrend && pullback.low <= priorEma &&
      pullback.close > priorTrend && signal.close > ema && signal.close > pullback.high)
      dir = 1;
   if(ema < trend && trend < oldTrend && pullback.high >= priorEma &&
      pullback.close < priorTrend && signal.close < ema && signal.close < pullback.low)
      dir = -1;
   if(dir == 0) { TxSignal(TX_STAGE_IDLE, 0, 0, 0, "waiting for H1 pullback and close beyond adjacent bar"); return; }
   double entry = dir > 0 ? TxAsk() : TxBid();
   if(MathAbs(entry - signal.close) > 0.30 * atr) return;
   double spread = TxAsk() - TxBid();
   double stop = dir > 0 ? MathMin(MathMin(pullback.low, signal.low) - 0.15 * atr, entry - atr)
                         : MathMax(MathMax(pullback.high, signal.high) + 0.15 * atr + spread, entry + atr);
   TxSignal(TX_STAGE_ARMED, 90, dir, signal.close, "H1 pullback resumption");
   PilotEnter(dir, stop, 0, atr, 3.0, 0, bar, "gold pullback");
}

void OnTick()
{
   if(!PilotReady() || !TxOnTickBegin() || !TxIsNewBar()) return;
   GoldBar();
   TxOnBarEnd();
}
