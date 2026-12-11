//+------------------------------------------------------------------+
//|                                                   TX_Rsi2_EA.mq5 |
//|  Trading X Strategy Library                                      |
//|                                                                  |
//|  Connors RSI-2                                                   |
//|  Larry Connors' short-term mean reversion: buy a sharp pullback  |
//|  inside an uptrend, sell a sharp rally inside a downtrend, and   |
//|  leave on the first close back across a short SMA.               |
//|   Entry : RSI(2) crosses below the buy level on a closed bar     |
//|           while the close is above the trend SMA; shorts         |
//|           mirrored (RSI(2) crosses above the sell level while    |
//|           the close is below the trend SMA). Skipped when the    |
//|           close is already beyond the exit SMA                   |
//|   Stop  : protective stop, ATR multiple from entry               |
//|   Exit  : close above (long) / below (short) the exit SMA, time  |
//|           stop after a maximum number of bars, or the stop       |
//+------------------------------------------------------------------+
#property copyright "Trading X"
#property version   "1.00"
#property description "Trading X Strategy Library - Connors RSI-2"

#define TX_STRATEGY_ID   "tx-rsi2"
#define TX_STRATEGY_NAME "Connors RSI-2"
#define TX_FAMILY        "MEAN_REVERSION"
#define TX_RISK_CLASS    "MEDIUM"
#define TX_DEFAULT_MAGIC 20263140

input group "=== Strategy: Connors RSI-2 ==="
input int    InpRsiPeriod   = 2;     // RSI period
input double InpBuyBelow    = 10.0;  // Buy when RSI crosses below this level
input double InpSellAbove   = 90.0;  // Sell when RSI crosses above this level
input int    InpTrendSma    = 200;   // Trend filter SMA
input int    InpExitSma     = 5;     // Exit SMA
input int    InpAtrPeriod   = 14;    // ATR period
input double InpAtrStopMult = 3.0;   // Protective stop, ATR multiples
input int    InpMaxBarsHeld = 10;    // Time stop: close after this many bars (0 = off)
input bool   InpAllowShort  = true;  // Trade short signals

#include <TradingX\TxCore.mqh>

int g_hRsi = INVALID_HANDLE, g_hTrend = INVALID_HANDLE, g_hExit = INVALID_HANDLE;

//--- a price-like indicator value that is calculated (not EMPTY_VALUE, not a 0.0 warm-up filler)
bool PriceReady(const double v) { return (TxValid(v) && v > 0.0); }

//--- closed bars since the oldest open position was opened (0 when flat).
//--- Derived from the position open time, so the time stop survives a restart.
int BarsHeld()
{
   int held = 0;
   for(int i = 0; i < ArraySize(g_txBook); i++)
      held = MathMax(held, iBarShift(_Symbol, _Period, g_txBook[i].time));
   return held;
}

int OnInit()
{
   if(InpRsiPeriod < 2 || InpBuyBelow <= 0.0 || InpSellAbove >= 100.0 || InpBuyBelow >= InpSellAbove
      || InpExitSma < 2 || InpTrendSma <= InpExitSma || InpAtrPeriod < 1 || InpAtrStopMult <= 0.0 || InpMaxBarsHeld < 0)
   {
      Print("TX_Rsi2: need InpRsiPeriod >= 2, 0 < InpBuyBelow < InpSellAbove < 100, 2 <= InpExitSma < InpTrendSma, ",
            "InpAtrPeriod >= 1, InpAtrStopMult > 0 and InpMaxBarsHeld >= 0");
      return INIT_PARAMETERS_INCORRECT;
   }
   g_hRsi   = iRSI(_Symbol, _Period, InpRsiPeriod, PRICE_CLOSE);
   g_hTrend = iMA(_Symbol, _Period, InpTrendSma, 0, MODE_SMA, PRICE_CLOSE);
   g_hExit  = iMA(_Symbol, _Period, InpExitSma, 0, MODE_SMA, PRICE_CLOSE);
   if(g_hRsi == INVALID_HANDLE || g_hTrend == INVALID_HANDLE || g_hExit == INVALID_HANDLE)
      return INIT_FAILED;
   return TxInit() ? INIT_SUCCEEDED : INIT_FAILED;
}

void OnDeinit(const int reason)
{
   TxDeinit(reason);
   if(g_hRsi != INVALID_HANDLE)   IndicatorRelease(g_hRsi);
   if(g_hTrend != INVALID_HANDLE) IndicatorRelease(g_hTrend);
   if(g_hExit != INVALID_HANDLE)  IndicatorRelease(g_hExit);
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

   double rsi1 = TxBuf(g_hRsi, 0, 1), rsi2 = TxBuf(g_hRsi, 0, 2);
   double trend1 = TxBuf(g_hTrend, 0, 1);
   double exit1  = TxBuf(g_hExit, 0, 1);
   double atr = TxAtrRma(InpAtrPeriod, 1);
   double close1 = TxClose(1);
   if(!TxBarsReady(MathMax(InpTrendSma, InpRsiPeriod) + 3))
      return;
   if(!TxValid(rsi1) || !TxValid(rsi2) || !PriceReady(trend1) || !PriceReady(exit1) || !TxValid(atr) || atr <= 0.0
      || close1 <= 0.0)
      return;

   // exits: the first close back across the short SMA, or the time stop
   if(TxCount(1) > 0 && close1 > exit1)   TxCloseAll(1, "close above exit SMA");
   if(TxCount(-1) > 0 && close1 < exit1)  TxCloseAll(-1, "close below exit SMA");
   if(InpMaxBarsHeld > 0 && TxCount(0) > 0 && BarsHeld() >= InpMaxBarsHeld)
      TxCloseAll(0, "time stop");

   // entries: RSI crosses its level on the last closed bar, on the pullback side of the trend SMA
   // (not when the close is already beyond the exit SMA: the exit rule would be true from the start)
   if(TxCount(0) == 0)
   {
      int dir = 0;
      if(close1 > trend1 && close1 <= exit1 && rsi2 >= InpBuyBelow && rsi1 < InpBuyBelow) dir = 1;
      if(close1 < trend1 && close1 >= exit1 && rsi2 <= InpSellAbove && rsi1 > InpSellAbove && InpAllowShort) dir = -1;
      if(dir != 0)
      {
         double stopDist = atr * InpAtrStopMult;
         double price = (dir > 0) ? TxAsk() : TxBid();
         TxOpen(dir, TxLotsForRisk(stopDist), price - dir * stopDist, 0.0, dir > 0 ? "RSI2 pullback long" : "RSI2 rally short");
      }
   }

   // signal stage for the radar
   if(TxCount(0) > 0)
      TxSignalHolding(StringFormat("holding %d bar(s), RSI %.1f, exit on a close %s the exit SMA", BarsHeld(), rsi1,
                                   TxNetDirection() > 0 ? "above" : "below"));
   else
   {
      int want = (close1 > trend1) ? 1 : ((close1 < trend1 && InpAllowShort) ? -1 : 0);
      double dist = (want > 0) ? (rsi1 - InpBuyBelow) : (InpSellAbove - rsi1);   // >= 0: level not crossed yet
      bool toward = (want > 0) ? (rsi1 < rsi2) : (rsi1 > rsi2);
      if(want == 0)
         TxSignal(TX_STAGE_IDLE, 0.0, 0, 0.0, "no tradable trend side");
      else if(dist < 0.0)
         TxSignal(TX_STAGE_IDLE, 0.0, want, 0.0, StringFormat("RSI %.1f already past the level, waiting for a reset", rsi1));
      else if(dist <= 5.0 && toward)
         TxSignal(TX_STAGE_ARMED, 100.0 - dist / 5.0 * 20.0, want, 0.0,
                  StringFormat("RSI %.1f, %.1f points from the trigger level", rsi1, dist));
      else if(dist <= 15.0 && toward)
         TxSignal(TX_STAGE_SETUP, 80.0 - (dist - 5.0) / 10.0 * 40.0, want, 0.0,
                  StringFormat("RSI %.1f, %.1f points from the trigger level", rsi1, dist));
      else
         TxSignal(TX_STAGE_IDLE, 0.0, want, 0.0, StringFormat("RSI %.1f, no pullback forming", rsi1));
   }
   TxOnBarEnd();
}
//+------------------------------------------------------------------+
