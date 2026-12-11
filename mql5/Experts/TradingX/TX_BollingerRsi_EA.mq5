//+------------------------------------------------------------------+
//|                                           TX_BollingerRsi_EA.mq5 |
//|  Trading X Strategy Library                                      |
//|                                                                  |
//|  Bollinger RSI Reversion                                         |
//|  Fades an excursion outside the Bollinger Bands once the close   |
//|  comes back inside, confirmed by an RSI extreme, and only in a   |
//|  ranging market (ADX below a ceiling).                           |
//|   Entry : close re-enters the bands from below the lower band    |
//|           with RSI oversold on one of the last two bars and ADX  |
//|           below the limit; shorts mirrored at the upper band     |
//|           with RSI overbought. Skipped when the close is already |
//|           at / beyond the middle band                            |
//|   Stop  : beyond the low / high of the last two bars by an ATR   |
//|           buffer, never closer than 0.5 ATR to the entry         |
//|   Exit  : close reaches the middle band, or the stop             |
//+------------------------------------------------------------------+
#property copyright "Trading X"
#property version   "1.00"
#property description "Trading X Strategy Library - Bollinger RSI Reversion"

#define TX_STRATEGY_ID   "tx-bb-rsi"
#define TX_STRATEGY_NAME "Bollinger RSI Reversion"
#define TX_FAMILY        "MEAN_REVERSION"
#define TX_RISK_CLASS    "MEDIUM"
#define TX_DEFAULT_MAGIC 20263130

input group "=== Strategy: Bollinger RSI Reversion ==="
input int    InpBbPeriod      = 20;    // Bollinger Bands period
input double InpBbDev         = 2.0;   // Bollinger Bands deviations
input int    InpRsiPeriod     = 14;    // RSI period
input double InpRsiOversold   = 30.0;  // RSI oversold level (longs)
input double InpRsiOverbought = 70.0;  // RSI overbought level (shorts)
input int    InpAdxPeriod     = 14;    // ADX period (range regime filter)
input double InpMaxAdx        = 25.0;  // Trade only while ADX is below this (0 = off)
input int    InpAtrPeriod     = 14;    // ATR period
input double InpStopBufferAtr = 0.5;   // Stop buffer beyond the 2-bar low / high, ATR multiples
input bool   InpAllowShort    = true;  // Trade short signals

#include <TradingX\TxCore.mqh>

int g_hBands = INVALID_HANDLE, g_hRsi = INVALID_HANDLE, g_hAdx = INVALID_HANDLE;

//--- a price-like indicator value that is calculated (not EMPTY_VALUE, not a 0.0 warm-up filler)
bool PriceReady(const double v) { return (TxValid(v) && v > 0.0); }

int OnInit()
{
   if(InpBbPeriod < 2 || InpBbDev <= 0.0 || InpRsiPeriod < 2 || InpRsiOversold <= 0.0 || InpRsiOverbought >= 100.0
      || InpRsiOversold >= InpRsiOverbought || InpAdxPeriod < 1 || InpMaxAdx < 0.0 || InpAtrPeriod < 1
      || InpStopBufferAtr < 0.0)
   {
      Print("TX_BollingerRsi: need InpBbPeriod >= 2, InpBbDev > 0, InpRsiPeriod >= 2, 0 < InpRsiOversold < InpRsiOverbought < 100, ",
            "InpAdxPeriod >= 1, InpMaxAdx >= 0, InpAtrPeriod >= 1 and InpStopBufferAtr >= 0");
      return INIT_PARAMETERS_INCORRECT;
   }
   g_hBands = iBands(_Symbol, _Period, InpBbPeriod, 0, InpBbDev, PRICE_CLOSE);
   g_hRsi   = iRSI(_Symbol, _Period, InpRsiPeriod, PRICE_CLOSE);
   if(InpMaxAdx > 0.0)
      g_hAdx = iADXWilder(_Symbol, _Period, InpAdxPeriod);
   if(g_hBands == INVALID_HANDLE || g_hRsi == INVALID_HANDLE || (InpMaxAdx > 0.0 && g_hAdx == INVALID_HANDLE))
      return INIT_FAILED;
   return TxInit() ? INIT_SUCCEEDED : INIT_FAILED;
}

void OnDeinit(const int reason)
{
   TxDeinit(reason);
   if(g_hBands != INVALID_HANDLE) IndicatorRelease(g_hBands);
   if(g_hRsi != INVALID_HANDLE)   IndicatorRelease(g_hRsi);
   if(g_hAdx != INVALID_HANDLE)   IndicatorRelease(g_hAdx);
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

   double mid1 = TxBuf(g_hBands, 0, 1);
   double up1  = TxBuf(g_hBands, 1, 1), up2  = TxBuf(g_hBands, 1, 2);
   double lo1  = TxBuf(g_hBands, 2, 1), lo2  = TxBuf(g_hBands, 2, 2);
   double rsi1 = TxBuf(g_hRsi, 0, 1),   rsi2 = TxBuf(g_hRsi, 0, 2);
   double adx1 = (InpMaxAdx > 0.0) ? TxBuf(g_hAdx, 0, 1) : 0.0;
   double atr  = TxAtrRma(InpAtrPeriod, 1);
   double close1 = TxClose(1), close2 = TxClose(2);
   double swingLow = MathMin(TxLow(1), TxLow(2)), swingHigh = MathMax(TxHigh(1), TxHigh(2));
   if(!TxBarsReady(MathMax(InpBbPeriod, MathMax(InpRsiPeriod, 2 * InpAdxPeriod)) + 3))
      return;
   if(!PriceReady(mid1) || !PriceReady(up1) || !PriceReady(up2) || !TxValid(lo1) || !TxValid(lo2)
      || !TxValid(rsi1) || !TxValid(rsi2) || !TxValid(adx1) || !TxValid(atr) || atr <= 0.0
      || close1 <= 0.0 || close2 <= 0.0 || swingLow <= 0.0 || swingHigh < swingLow)
      return;

   bool rangeOk = (InpMaxAdx <= 0.0 || adx1 < InpMaxAdx);

   // exits: the mean (middle band) is the target
   if(TxCount(1) > 0 && close1 >= mid1)   TxCloseAll(1, "middle band reached");
   if(TxCount(-1) > 0 && close1 <= mid1)  TxCloseAll(-1, "middle band reached");

   // entries: the close comes back inside the band after an excursion with an RSI extreme
   if(TxCount(0) == 0 && rangeOk)
   {
      int dir = 0;
      if(close2 < lo2 && close1 > lo1 && close1 < mid1 && MathMin(rsi1, rsi2) < InpRsiOversold) dir = 1;
      if(close2 > up2 && close1 < up1 && close1 > mid1 && MathMax(rsi1, rsi2) > InpRsiOverbought && InpAllowShort) dir = -1;
      if(dir != 0)
      {
         double price = (dir > 0) ? TxAsk() : TxBid();
         double swing = (dir > 0) ? swingLow : swingHigh;
         // stop beyond the 2-bar extreme; the 0.5 ATR floor keeps a gap open from producing a near-zero stop
         double stopDist = MathMax(dir * (price - swing) + InpStopBufferAtr * atr, 0.5 * atr);
         TxOpen(dir, TxLotsForRisk(stopDist), price - dir * stopDist, 0.0, dir > 0 ? "BB re-entry long" : "BB re-entry short");
      }
   }

   // signal stage for the radar
   if(TxCount(0) > 0)
      TxSignalHolding(StringFormat("holding, %.2f ATR to the middle band", MathAbs(mid1 - close1) / atr));
   else
   {
      // a setup exists while the close sits outside a band with RSI at an extreme, waiting to come back in
      int want = 0;
      if(close1 < lo1 && rsi1 < InpRsiOversold) want = 1;
      if(close1 > up1 && rsi1 > InpRsiOverbought && InpAllowShort) want = -1;
      double band = (want > 0) ? lo1 : up1;
      double dist = MathAbs(close1 - band) / atr;
      if(want == 0)
         TxSignal(TX_STAGE_IDLE, 0.0, 0, 0.0, "no band excursion with an RSI extreme");
      else if(!rangeOk)
         TxSignal(TX_STAGE_SETUP, 30.0, want, band,
                  StringFormat("outside the band, RSI %.1f, but ADX %.1f is above the range limit", rsi1, adx1));
      else if(dist <= 0.2)
         TxSignal(TX_STAGE_ARMED, 100.0 - dist / 0.2 * 20.0, want, band,
                  StringFormat("%.2f ATR outside the band, RSI %.1f, re-entry is close", dist, rsi1));
      else
         TxSignal(TX_STAGE_SETUP, MathMax(30.0, 80.0 - dist * 25.0), want, band,
                  StringFormat("%.2f ATR outside the band, RSI %.1f, waiting to re-enter", dist, rsi1));
   }
   TxOnBarEnd();
}
//+------------------------------------------------------------------+
