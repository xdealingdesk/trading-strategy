//+------------------------------------------------------------------+
//|                                          TX_StochPullback_EA.mq5 |
//|  Trading X Strategy Library                                      |
//|                                                                  |
//|  Stochastic Pullback                                             |
//|  Buys an oversold stochastic turn inside an uptrend and sells an |
//|  overbought turn inside a downtrend.                             |
//|   Entry : %K crosses above %D on a closed bar, both lines below  |
//|           the oversold level on the bar before, close above the  |
//|           trend EMA; shorts mirrored (cross down from above the  |
//|           overbought level, close below the EMA)                 |
//|   Stop  : beyond the swing low / high of the last N closed bars  |
//|           by an ATR buffer, never closer than 0.75 ATR           |
//|   Exit  : R-multiple target, or the stop                         |
//+------------------------------------------------------------------+
#property copyright "Trading X"
#property version   "1.00"
#property description "Trading X Strategy Library - Stochastic Pullback"

#define TX_STRATEGY_ID   "tx-stoch-pullback"
#define TX_STRATEGY_NAME "Stochastic Pullback"
#define TX_FAMILY        "MEAN_REVERSION"
#define TX_RISK_CLASS    "MEDIUM"
#define TX_DEFAULT_MAGIC 20263150

input group "=== Strategy: Stochastic Pullback ==="
input int    InpK             = 14;    // Stochastic %K period
input int    InpD             = 3;     // Stochastic %D period
input int    InpSlowing       = 3;     // Stochastic slowing
input double InpOversold      = 25.0;  // Oversold level (longs)
input double InpOverbought    = 75.0;  // Overbought level (shorts)
input int    InpTrendEma      = 200;   // Trend EMA
input int    InpSwingBars     = 5;     // Closed bars scanned for the swing low / high
input int    InpAtrPeriod     = 14;    // ATR period
input double InpStopBufferAtr = 0.3;   // Stop buffer beyond the swing, ATR multiples
input double InpTakeProfitR   = 2.0;   // Take profit in R multiples of the stop distance
input bool   InpAllowShort    = true;  // Trade short signals

#include <TradingX\TxCore.mqh>

int g_hStoch = INVALID_HANDLE, g_hTrend = INVALID_HANDLE;

//--- a price-like indicator value that is calculated (not EMPTY_VALUE, not a 0.0 warm-up filler)
bool PriceReady(const double v) { return (TxValid(v) && v > 0.0); }

int OnInit()
{
   if(InpK < 1 || InpD < 1 || InpSlowing < 1 || InpOversold <= 0.0 || InpOverbought >= 100.0 || InpOversold >= InpOverbought
      || InpTrendEma < 2 || InpSwingBars < 1 || InpAtrPeriod < 1 || InpStopBufferAtr < 0.0 || InpTakeProfitR <= 0.0)
   {
      Print("TX_StochPullback: need InpK, InpD, InpSlowing >= 1, 0 < InpOversold < InpOverbought < 100, InpTrendEma >= 2, ",
            "InpSwingBars >= 1, InpAtrPeriod >= 1, InpStopBufferAtr >= 0 and InpTakeProfitR > 0");
      return INIT_PARAMETERS_INCORRECT;
   }
   g_hStoch = iStochastic(_Symbol, _Period, InpK, InpD, InpSlowing, MODE_SMA, STO_LOWHIGH);
   g_hTrend = iMA(_Symbol, _Period, InpTrendEma, 0, MODE_EMA, PRICE_CLOSE);
   if(g_hStoch == INVALID_HANDLE || g_hTrend == INVALID_HANDLE)
      return INIT_FAILED;
   return TxInit() ? INIT_SUCCEEDED : INIT_FAILED;
}

void OnDeinit(const int reason)
{
   TxDeinit(reason);
   if(g_hStoch != INVALID_HANDLE) IndicatorRelease(g_hStoch);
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

   double k1 = TxBuf(g_hStoch, 0, 1), k2 = TxBuf(g_hStoch, 0, 2);   // %K
   double d1 = TxBuf(g_hStoch, 1, 1), d2 = TxBuf(g_hStoch, 1, 2);   // %D
   double ema1 = TxBuf(g_hTrend, 0, 1);
   double atr = TxAtrRma(InpAtrPeriod, 1);
   double close1 = TxClose(1);
   double swingLow = TxLowest(InpSwingBars, 1), swingHigh = TxHighest(InpSwingBars, 1);
   if(!TxBarsReady(MathMax(InpTrendEma, InpK + InpD + InpSlowing + InpSwingBars) + 3))
      return;
   if(!TxValid(k1) || !TxValid(k2) || !TxValid(d1) || !TxValid(d2) || !PriceReady(ema1) || !TxValid(atr) || atr <= 0.0
      || close1 <= 0.0 || swingLow <= 0.0 || swingHigh < swingLow)
      return;

   int trend = (close1 > ema1) ? 1 : (close1 < ema1 ? -1 : 0);   // side the pullback is expected to resume to

   // exits: only the stop and the target, both attached to the position

   // entries: %K turns up through %D out of the oversold zone in an uptrend (mirrored for shorts)
   if(TxCount(0) == 0)
   {
      int dir = 0;
      if(trend > 0 && TxCrossUp(k1, d1, k2, d2) && k2 < InpOversold && d2 < InpOversold) dir = 1;
      if(trend < 0 && TxCrossDown(k1, d1, k2, d2) && k2 > InpOverbought && d2 > InpOverbought && InpAllowShort) dir = -1;
      if(dir != 0)
      {
         double price = (dir > 0) ? TxAsk() : TxBid();
         double swing = (dir > 0) ? swingLow : swingHigh;
         double stopDist = MathMax(dir * (price - swing) + InpStopBufferAtr * atr, 0.75 * atr);   // floor 0.75 ATR
         TxOpen(dir, TxLotsForRisk(stopDist), price - dir * stopDist, price + dir * stopDist * InpTakeProfitR,
                dir > 0 ? "Stoch pullback long" : "Stoch pullback short");
      }
   }

   // signal stage for the radar
   if(TxCount(0) > 0)
      TxSignalHolding(StringFormat("holding to stop or target, %%K %.1f / %%D %.1f", k1, d1));
   else
   {
      int want = (trend < 0 && !InpAllowShort) ? 0 : trend;
      bool kInZone = (want > 0 && k1 < InpOversold) || (want < 0 && k1 > InpOverbought);
      bool dInZone = (want > 0 && d1 < InpOversold) || (want < 0 && d1 > InpOverbought);
      double gap = want * (d1 - k1);          // >= 0: %K has not crossed %D yet
      double gapPrev = want * (d2 - k2);
      if(want == 0 || !kInZone)
         TxSignal(TX_STAGE_IDLE, 0.0, want, 0.0, StringFormat("%%K %.1f, waiting for a pullback into the zone", k1));
      else if(dInZone && gap >= 0.0 && gap < 3.0 && gap < gapPrev)
         TxSignal(TX_STAGE_ARMED, 100.0 - gap / 3.0 * 20.0, want, 0.0,
                  StringFormat("%%K %.1f turning toward %%D %.1f inside the zone", k1, d1));
      else
         TxSignal(TX_STAGE_SETUP, (gap >= 0.0) ? MathMax(40.0, 80.0 - gap * 4.0) : 40.0, want, 0.0,
                  StringFormat("pullback in the zone: %%K %.1f, %%D %.1f", k1, d1));
   }
   TxOnBarEnd();
}
//+------------------------------------------------------------------+
