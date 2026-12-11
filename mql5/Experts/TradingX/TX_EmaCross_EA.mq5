//+------------------------------------------------------------------+
//|                                               TX_EmaCross_EA.mq5 |
//|  Trading X Strategy Library                                      |
//|                                                                  |
//|  EMA Cross Trend                                                 |
//|  The classic fast/slow EMA crossover, traded only in the         |
//|  direction of the long-term EMA.                                 |
//|   Entry : fast EMA crosses the slow EMA on a closed bar while    |
//|           price is on the same side of the trend EMA             |
//|   Stop  : ATR multiple from entry                                |
//|   Exit  : opposite cross, stop, or optional R-multiple target    |
//+------------------------------------------------------------------+
#property copyright "Trading X"
#property version   "1.00"
#property description "Trading X Strategy Library - EMA Cross Trend"

#define TX_STRATEGY_ID   "tx-ema-cross"
#define TX_STRATEGY_NAME "EMA Cross Trend"
#define TX_FAMILY        "TREND"
#define TX_RISK_CLASS    "MEDIUM"
#define TX_DEFAULT_MAGIC 20263010

input group "=== Strategy: EMA Cross ==="
input int    InpFastEma     = 9;     // Fast EMA
input int    InpSlowEma     = 21;    // Slow EMA
input int    InpTrendEma    = 200;   // Trend filter EMA (0 = off)
input int    InpAtrPeriod   = 14;    // ATR period
input double InpAtrStopMult = 2.0;   // Stop distance, ATR multiples
input double InpTakeProfitR = 0.0;   // Take profit in R multiples (0 = exit on opposite cross)
input bool   InpAllowShort  = true;  // Trade short signals

#include <TradingX\TxCore.mqh>

int g_hFast = INVALID_HANDLE, g_hSlow = INVALID_HANDLE, g_hTrend = INVALID_HANDLE;

int OnInit()
{
   if(InpFastEma < 1 || InpSlowEma <= InpFastEma)
   {
      Print("TX_EmaCross: InpSlowEma must be greater than InpFastEma");
      return INIT_PARAMETERS_INCORRECT;
   }
   g_hFast = iMA(_Symbol, _Period, InpFastEma, 0, MODE_EMA, PRICE_CLOSE);
   g_hSlow = iMA(_Symbol, _Period, InpSlowEma, 0, MODE_EMA, PRICE_CLOSE);
   if(InpTrendEma > 0)
      g_hTrend = iMA(_Symbol, _Period, InpTrendEma, 0, MODE_EMA, PRICE_CLOSE);
   if(g_hFast == INVALID_HANDLE || g_hSlow == INVALID_HANDLE || (InpTrendEma > 0 && g_hTrend == INVALID_HANDLE))
      return INIT_FAILED;
   return TxInit() ? INIT_SUCCEEDED : INIT_FAILED;
}

void OnDeinit(const int reason)
{
   TxDeinit(reason);
   if(g_hFast != INVALID_HANDLE)  IndicatorRelease(g_hFast);
   if(g_hSlow != INVALID_HANDLE)  IndicatorRelease(g_hSlow);
   if(g_hTrend != INVALID_HANDLE) IndicatorRelease(g_hTrend);
}

void OnTimer() { TxOnTimer(); }

void OnTradeTransaction(const MqlTradeTransaction &trans, const MqlTradeRequest &request, const MqlTradeResult &result)
{
   TxOnTradeTransaction(trans, request, result);
}

void OnTick()
{
   if(!TxOnTickBegin())
      return;
   if(!TxIsNewBar())
      return;

   double fast1 = TxBuf(g_hFast, 0, 1), fast2 = TxBuf(g_hFast, 0, 2);
   double slow1 = TxBuf(g_hSlow, 0, 1), slow2 = TxBuf(g_hSlow, 0, 2);
   double trend1 = (InpTrendEma > 0) ? TxBuf(g_hTrend, 0, 1) : 0.0;
   double atr = TxAtrRma(InpAtrPeriod, 1);
   double close1 = TxClose(1);
   if(!TxValid(fast1) || !TxValid(fast2) || !TxValid(slow1) || !TxValid(slow2) || !TxValid(atr) || atr <= 0.0
      || (InpTrendEma > 0 && !TxValid(trend1)))
      return;

   bool crossUp   = TxCrossUp(fast1, slow1, fast2, slow2);
   bool crossDown = TxCrossDown(fast1, slow1, fast2, slow2);
   int  trend     = (InpTrendEma <= 0) ? 0 : (close1 > trend1 ? 1 : -1);

   // exits: a position on the wrong side of the cross is closed. Tested as a state, not as the cross
   // event, so that a close the broker rejected is tried again on the next bar.
   if(fast1 < slow1 && TxCount(1) > 0)  TxCloseAll(1, "EMA cross down");
   if(fast1 > slow1 && TxCount(-1) > 0) TxCloseAll(-1, "EMA cross up");

   // entries
   if(TxCount(0) == 0)
   {
      int dir = 0;
      if(crossUp && trend >= 0) dir = 1;
      if(crossDown && trend <= 0 && InpAllowShort) dir = -1;
      if(dir != 0)
      {
         double stopDist = atr * InpAtrStopMult;
         double price = (dir > 0) ? TxAsk() : TxBid();
         double sl = price - dir * stopDist;
         double tp = (InpTakeProfitR > 0.0) ? price + dir * stopDist * InpTakeProfitR : 0.0;
         TxOpen(dir, TxLotsForRisk(stopDist), sl, tp, dir > 0 ? "EMA cross long" : "EMA cross short");
      }
   }

   // signal stage for the radar
   if(TxCount(0) > 0)
      TxSignal(TX_STAGE_IN_POSITION, 100.0, TxNetDirection(), 0.0,
               StringFormat("holding, fast-slow gap %.2f ATR", MathAbs(fast1 - slow1) / atr));
   else
   {
      // a cross is "forming" when the EMAs converge against the trend side they would cross to
      int want = (trend != 0) ? trend : (fast1 < slow1 ? 1 : -1);
      bool allowed = (want > 0 || InpAllowShort);
      double gap = (want > 0) ? (slow1 - fast1) : (fast1 - slow1);       // > 0: not crossed yet
      double gapPrev = (want > 0) ? (slow2 - fast2) : (fast2 - slow2);
      double gapAtr = gap / atr;
      if(!allowed || gap <= 0.0)
         TxSignal(TX_STAGE_IDLE, 0.0, trend, 0.0, "waiting for a pullback");
      else if(gapAtr < 0.15 && gap < gapPrev)
         TxSignal(TX_STAGE_ARMED, 100.0 - gapAtr / 0.15 * 20.0, want, slow1,
                  StringFormat("EMAs %.2f ATR apart and converging", gapAtr));
      else if(gapAtr < 1.0 && gap < gapPrev)
         TxSignal(TX_STAGE_SETUP, 80.0 - gapAtr * 60.0, want, slow1,
                  StringFormat("EMAs %.2f ATR apart, converging", gapAtr));
      else
         TxSignal(TX_STAGE_IDLE, MathMax(0.0, 20.0 - gapAtr * 10.0), trend, 0.0, "no cross forming");
   }
   TxOnBarEnd();
}
//+------------------------------------------------------------------+
