//+------------------------------------------------------------------+
//|                                              TX_MacdTrend_EA.mq5 |
//|  Trading X Strategy Library                                      |
//|                                                                  |
//|  MACD Trend                                                      |
//|  The popular "MACD + 200 EMA" strategy: MACD / signal line       |
//|  crosses taken only with the long-term EMA and, optionally,      |
//|  only on the pullback side of the zero line.                     |
//|   Entry : MACD crosses above its signal line on a closed bar     |
//|           while price is above the trend EMA and the MACD is     |
//|           below zero; shorts mirrored (cross down, price below   |
//|           the EMA, MACD above zero)                              |
//|   Stop  : ATR multiple from entry                                |
//|   Exit  : opposite MACD cross, stop, or R-multiple target        |
//|  Note  : the signal line is an EMA of the MACD line, as on       |
//|          TradingView (MT5's built-in iMACD signal is an SMA).    |
//+------------------------------------------------------------------+
#property copyright "Trading X"
#property version   "1.00"
#property description "Trading X Strategy Library - MACD Trend"

#define TX_STRATEGY_ID   "tx-macd-trend"
#define TX_STRATEGY_NAME "MACD Trend"
#define TX_FAMILY        "MOMENTUM"
#define TX_RISK_CLASS    "MEDIUM"
#define TX_DEFAULT_MAGIC 20263030

input group "=== Strategy: MACD Trend ==="
input int    InpFast            = 12;    // MACD fast EMA
input int    InpSlow            = 26;    // MACD slow EMA
input int    InpSignal          = 9;     // MACD signal period
input int    InpTrendEma        = 200;   // Trend filter EMA (0 = off)
input bool   InpRequireZeroSide = true;  // Long crosses only below zero, short crosses only above
input int    InpAtrPeriod       = 14;    // ATR period
input double InpAtrStopMult     = 2.0;   // Stop distance, ATR multiples
input double InpTakeProfitR     = 2.0;   // Take profit in R multiples (0 = no target)
input bool   InpAllowShort      = true;  // Trade short signals

#include <TradingX\TxCore.mqh>

int g_hMacd = INVALID_HANDLE, g_hSignal = INVALID_HANDLE, g_hTrend = INVALID_HANDLE;

int OnInit()
{
   if(InpFast < 1 || InpSlow <= InpFast || InpSignal < 2 || InpTrendEma < 0 || InpTrendEma == 1 || InpAtrPeriod < 1
      || InpAtrStopMult <= 0.0 || InpTakeProfitR < 0.0)
   {
      Print("TX_MacdTrend: need InpSlow > InpFast >= 1, InpSignal >= 2, InpTrendEma = 0 or >= 2, InpAtrPeriod >= 1, ",
            "InpAtrStopMult > 0 and InpTakeProfitR >= 0");
      return INIT_PARAMETERS_INCORRECT;
   }
   g_hMacd = iMACD(_Symbol, _Period, InpFast, InpSlow, InpSignal, PRICE_CLOSE);
   if(g_hMacd != INVALID_HANDLE)
      g_hSignal = iMA(_Symbol, _Period, InpSignal, 0, MODE_EMA, g_hMacd);   // EMA of the MACD line
   if(InpTrendEma > 0)
      g_hTrend = iMA(_Symbol, _Period, InpTrendEma, 0, MODE_EMA, PRICE_CLOSE);
   if(g_hMacd == INVALID_HANDLE || g_hSignal == INVALID_HANDLE || (InpTrendEma > 0 && g_hTrend == INVALID_HANDLE))
      return INIT_FAILED;
   return TxInit() ? INIT_SUCCEEDED : INIT_FAILED;
}

void OnDeinit(const int reason)
{
   TxDeinit(reason);
   if(g_hSignal != INVALID_HANDLE) IndicatorRelease(g_hSignal);
   if(g_hMacd != INVALID_HANDLE)   IndicatorRelease(g_hMacd);
   if(g_hTrend != INVALID_HANDLE)  IndicatorRelease(g_hTrend);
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

   double macd1 = TxBuf(g_hMacd, 0, 1), macd2 = TxBuf(g_hMacd, 0, 2);
   double sig1  = TxBuf(g_hSignal, 0, 1), sig2  = TxBuf(g_hSignal, 0, 2);
   double trend1 = (InpTrendEma > 0) ? TxBuf(g_hTrend, 0, 1) : 0.0;
   double atr = TxAtrRma(InpAtrPeriod, 1);
   double close1 = TxClose(1);
   if(!TxBarsReady(MathMax(InpSlow + InpSignal, InpTrendEma) + 3))
      return;
   if(!TxValid(macd1) || !TxValid(macd2) || !TxValid(sig1) || !TxValid(sig2) || !TxValid(atr) || atr <= 0.0
      || close1 <= 0.0 || (InpTrendEma > 0 && (!TxValid(trend1) || trend1 <= 0.0)))
      return;

   bool crossUp   = TxCrossUp(macd1, sig1, macd2, sig2);
   bool crossDown = TxCrossDown(macd1, sig1, macd2, sig2);
   int  trend     = (InpTrendEma <= 0) ? 0 : (close1 > trend1 ? 1 : -1);

   // exits: the opposite cross closes the position. Checked as a state (MACD on the other side of its
   // signal line) so a cross missed while the EA was offline still gets the position out.
   if(TxCount(1) > 0 && macd1 < sig1)   TxCloseAll(1, "MACD cross down");
   if(TxCount(-1) > 0 && macd1 > sig1)  TxCloseAll(-1, "MACD cross up");

   // entries: a fresh cross on the last closed bar, with the trend, on the pullback side of zero
   if(TxCount(0) == 0)
   {
      int dir = 0;
      if(crossUp && trend >= 0 && (!InpRequireZeroSide || macd1 < 0.0)) dir = 1;
      if(crossDown && trend <= 0 && InpAllowShort && (!InpRequireZeroSide || macd1 > 0.0)) dir = -1;
      if(dir != 0)
      {
         double stopDist = atr * InpAtrStopMult;
         double price = (dir > 0) ? TxAsk() : TxBid();
         double sl = price - dir * stopDist;
         double tp = (InpTakeProfitR > 0.0) ? price + dir * stopDist * InpTakeProfitR : 0.0;
         TxOpen(dir, TxLotsForRisk(stopDist), sl, tp, dir > 0 ? "MACD cross long" : "MACD cross short");
      }
   }

   // signal stage for the radar
   if(TxCount(0) > 0)
      TxSignalHolding(StringFormat("holding, MACD %.2f ATR %s its signal line", MathAbs(macd1 - sig1) / atr,
                                   macd1 >= sig1 ? "above" : "below"));
   else
   {
      // a cross is forming when the MACD closes in on its signal line from the side the trend wants it to leave
      int want = (trend != 0) ? trend : (macd1 < sig1 ? 1 : -1);
      double gap = (want > 0) ? (sig1 - macd1) : (macd1 - sig1);        // >= 0: not crossed yet
      double gapPrev = (want > 0) ? (sig2 - macd2) : (macd2 - sig2);
      double gapAtr = gap / atr;
      bool zeroOk = (!InpRequireZeroSide || (want > 0 ? macd1 < 0.0 : macd1 > 0.0));
      bool shrinking = (gap < gapPrev);
      if((want < 0 && !InpAllowShort) || gap < 0.0)
         TxSignal(TX_STAGE_IDLE, 0.0, trend, 0.0, "waiting for a MACD pullback");
      else if(gapAtr < 0.1 && shrinking && zeroOk)
         TxSignal(TX_STAGE_ARMED, 100.0 - gapAtr / 0.1 * 20.0, want, 0.0,
                  StringFormat("MACD %.2f ATR from its signal line and closing in", gapAtr));
      else if(gapAtr < 0.4 && shrinking)
         TxSignal(TX_STAGE_SETUP, (zeroOk ? 80.0 : 40.0) - gapAtr / 0.4 * (zeroOk ? 40.0 : 20.0), want, 0.0,
                  StringFormat("MACD %.2f ATR from its signal line, closing in%s", gapAtr,
                               zeroOk ? "" : ", wrong side of zero"));
      else
         TxSignal(TX_STAGE_IDLE, 0.0, trend, 0.0, "no cross forming");
   }
   TxOnBarEnd();
}
//+------------------------------------------------------------------+
