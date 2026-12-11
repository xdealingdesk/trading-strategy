//+------------------------------------------------------------------+
//|                                                TX_Pyramid_EA.mq5 |
//|  Trading X Strategy Library                                      |
//|                                                                  |
//|  Trend Pyramid  (anti-martingale, risk class HIGH)               |
//|   Entry : a closed bar breaks the Donchian channel in the        |
//|           direction of the trend EMA                             |
//|   Add   : one smaller layer every N ATR the trade moves in       |
//|           favour (lots x factor), up to InpMaxLayers             |
//|   Stop  : one shared stop for the whole stack, trailed N ATR     |
//|           behind the close; it never moves against the trade     |
//|   Exit  : the trailing stop                                      |
//|                                                                  |
//|  The opposite of a martingale: it adds to winners and cuts the   |
//|  whole stack on a reversal, so it loses small and often and      |
//|  wins rarely and large.                                          |
//+------------------------------------------------------------------+
#property copyright "Trading X"
#property version   "1.00"
#property description "Trading X Strategy Library - Trend Pyramid (anti-martingale)"

#define TX_STRATEGY_ID    "tx-pyramid"
#define TX_STRATEGY_NAME  "Trend Pyramid"
#define TX_FAMILY         "TREND"
#define TX_RISK_CLASS     "HIGH"
#define TX_DEFAULT_MAGIC  20263220
#define TX_DEFAULT_MAX_DD 25.0

input group "=== Strategy: Trend Pyramid ==="
input int    InpBreakoutPeriod = 20;    // Donchian breakout period
input int    InpTrendEma       = 100;   // Trend filter EMA (0 = off)
input int    InpAtrPeriod      = 14;    // ATR period
input double InpStopAtr        = 2.0;   // Initial stop and trailing distance, in ATR
input double InpAddStepAtr     = 1.0;   // Add a layer every this many ATR in favour
input double InpAddLotFactor   = 0.7;   // Each added layer = previous layer lots x this factor
input int    InpMaxLayers      = 4;     // Maximum layers in the stack
input bool   InpAllowShort     = true;  // Trade short breakouts

#include <TradingX\TxCore.mqh>

int g_hEma = INVALID_HANDLE;

int OnInit()
{
   if(InpBreakoutPeriod < 2 || InpStopAtr <= 0.0 || InpAddStepAtr <= 0.0 || InpAddLotFactor <= 0.0 || InpMaxLayers < 1)
   {
      Print("TX_Pyramid: check InpBreakoutPeriod / InpStopAtr / InpAddStepAtr / InpAddLotFactor / InpMaxLayers");
      return INIT_PARAMETERS_INCORRECT;
   }
   if(InpTrendEma > 0)
   {
      g_hEma = iMA(_Symbol, _Period, InpTrendEma, 0, MODE_EMA, PRICE_CLOSE);
      if(g_hEma == INVALID_HANDLE)
         return INIT_FAILED;
   }
   return TxInit() ? INIT_SUCCEEDED : INIT_FAILED;
}

void OnDeinit(const int reason)
{
   TxDeinit(reason);
   if(g_hEma != INVALID_HANDLE) IndicatorRelease(g_hEma);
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

   double atr = TxAtrRma(InpAtrPeriod, 1);
   double close1 = TxClose(1), close2 = TxClose(2);
   double ema1 = (InpTrendEma > 0) ? TxBuf(g_hEma, 0, 1) : 0.0;
   if(!TxValid(atr) || atr <= 0.0 || (InpTrendEma > 0 && !TxValid(ema1)) || !TxBarsReady(InpBreakoutPeriod + 5))
      return;
   int trend = (InpTrendEma <= 0) ? 0 : (close1 > ema1 ? 1 : -1);

   int dir = TxNetDirection();
   int layers = TxCount(0);
   if(layers > 0 && dir != 0)
   {
      // the stack keeps the ATR it was opened with, so spacing and trail stay consistent
      double atr0 = TxStateGet("atr0", atr);
      if(atr0 <= 0.0) atr0 = atr;
      double trail = close1 - dir * atr0 * InpStopAtr;
      TxTrailStops(dir, trail);

      double lastAdd = TxStateGet("last_add", TxAvgPrice(dir));
      bool advanced = (dir > 0) ? (close1 >= lastAdd + atr0 * InpAddStepAtr) : (close1 <= lastAdd - atr0 * InpAddStepAtr);
      if(advanced && layers < InpMaxLayers)
      {
         int newest = TxNewestIndex(dir);
         double sharedSl = (newest >= 0) ? g_txBook[newest].sl : trail;
         double lots = TxStateGet("last_lots", 0.0) * InpAddLotFactor;
         double price = (dir > 0) ? TxAsk() : TxBid();
         if(lots > 0.0 && TxOpen(dir, lots, sharedSl, 0.0, StringFormat("Pyramid add %d", layers + 1)))
         {
            TxStateSet("last_add", price);
            TxStateSet("last_lots", lots);
         }
      }
      int idx = TxNewestIndex(dir);
      TxSignal(TX_STAGE_IN_POSITION, 100.0 * TxCount(0) / InpMaxLayers, dir, 0.0,
               StringFormat("stack %d/%d, %.2f lots, shared stop %s, floating %.2f", TxCount(0), InpMaxLayers, TxLots(0),
                            DoubleToString(idx >= 0 ? g_txBook[idx].sl : 0.0, TxDigits()), TxFloating(0)));
      TxOnBarEnd();
      return;
   }

   // flat: breakout of the channel formed by the bars before the last closed one
   double chHigh = TxHighest(InpBreakoutPeriod, 2), chLow = TxLowest(InpBreakoutPeriod, 2);
   double prevHigh = TxHighest(InpBreakoutPeriod, 3), prevLow = TxLowest(InpBreakoutPeriod, 3);
   if(chHigh <= 0.0 || chLow <= 0.0 || prevHigh <= 0.0 || prevLow <= 0.0)
      return;
   bool breakUp   = (close1 > chHigh && close2 <= prevHigh);
   bool breakDown = (close1 < chLow && close2 >= prevLow);
   int want = 0;
   if(breakUp && trend >= 0) want = 1;
   if(breakDown && trend <= 0 && InpAllowShort) want = -1;
   if(want != 0)
   {
      double stopDist = atr * InpStopAtr;
      double price = (want > 0) ? TxAsk() : TxBid();
      double lots = TxLotsForRisk(stopDist);
      if(TxOpen(want, lots, price - want * stopDist, 0.0, want > 0 ? "Pyramid long" : "Pyramid short"))
      {
         int idx = TxNewestIndex(want);
         TxStateSet("atr0", atr);
         TxStateSet("last_add", price);
         TxStateSet("last_lots", idx >= 0 ? g_txBook[idx].lots : lots);
      }
   }

   if(TxCount(0) > 0)
      TxSignalHolding("stack opened");
   else
   {
      double upGap = (chHigh - close1) / atr, downGap = (close1 - chLow) / atr;
      bool upOk = (trend >= 0), downOk = (trend <= 0 && InpAllowShort);
      double gap = 99.0;
      int side = 0;
      double level = 0.0;
      if(upOk && upGap >= 0.0 && upGap < gap)       { gap = upGap; side = 1; level = chHigh; }
      if(downOk && downGap >= 0.0 && downGap < gap) { gap = downGap; side = -1; level = chLow; }
      if(side != 0 && gap < 0.25)
         TxSignal(TX_STAGE_ARMED, 100.0 - gap * 80.0, side, level, StringFormat("%.2f ATR from the %d-bar channel", gap, InpBreakoutPeriod));
      else if(side != 0 && gap < 1.0)
         TxSignal(TX_STAGE_SETUP, 80.0 - gap * 60.0, side, level, StringFormat("%.2f ATR from the %d-bar channel", gap, InpBreakoutPeriod));
      else
         TxSignal(TX_STAGE_IDLE, 0.0, trend, 0.0, "inside the channel");
   }
   TxOnBarEnd();
}
//+------------------------------------------------------------------+
