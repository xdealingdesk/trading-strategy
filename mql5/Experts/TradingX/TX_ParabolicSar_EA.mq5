//+------------------------------------------------------------------+
//|                                           TX_ParabolicSar_EA.mq5 |
//|  Trading X Strategy Library                                      |
//|                                                                  |
//|  Parabolic SAR Trend                                             |
//|  Trades the flips of the Parabolic SAR, filtered by the long-    |
//|  term EMA and by trend strength (ADX).                           |
//|   Entry : the SAR flips to the other side of price on a closed   |
//|           bar while the close is on the same side of the trend   |
//|           EMA and ADX is at or above the minimum                 |
//|   Stop  : the SAR of the last closed bar (at least 0.5 ATR away  |
//|           at entry), trailed to the SAR on every bar             |
//|   Exit  : the SAR flips against the position, or the stop        |
//+------------------------------------------------------------------+
#property copyright "Trading X"
#property version   "1.00"
#property description "Trading X Strategy Library - Parabolic SAR Trend"

#define TX_STRATEGY_ID   "tx-psar"
#define TX_STRATEGY_NAME "Parabolic SAR Trend"
#define TX_FAMILY        "TREND"
#define TX_RISK_CLASS    "MEDIUM"
#define TX_DEFAULT_MAGIC 20263050

input group "=== Strategy: Parabolic SAR ==="
input double InpSarStep    = 0.02;  // SAR acceleration step
input double InpSarMax     = 0.2;   // SAR acceleration maximum
input int    InpTrendEma   = 200;   // Trend filter EMA (0 = off)
input int    InpAdxPeriod  = 14;    // ADX period (Wilder)
input double InpMinAdx     = 20.0;  // Minimum ADX to enter (0 = off)
input bool   InpAllowShort = true;  // Trade short signals

#include <TradingX\TxCore.mqh>

int g_hSar = INVALID_HANDLE, g_hTrend = INVALID_HANDLE, g_hAdx = INVALID_HANDLE;

int OnInit()
{
   if(InpSarStep <= 0.0 || InpSarMax < InpSarStep || InpSarMax > 1.0 || InpTrendEma < 0 || InpMinAdx < 0.0
      || InpAdxPeriod < 1 || InpAdxPeriod > 99)
   {
      Print("TX_ParabolicSar: need 0 < InpSarStep <= InpSarMax <= 1, InpTrendEma >= 0, InpMinAdx >= 0, InpAdxPeriod 1..99");
      return INIT_PARAMETERS_INCORRECT;
   }
   g_hSar = iSAR(_Symbol, _Period, InpSarStep, InpSarMax);
   if(InpTrendEma > 0)
      g_hTrend = iMA(_Symbol, _Period, InpTrendEma, 0, MODE_EMA, PRICE_CLOSE);
   if(InpMinAdx > 0.0)
      g_hAdx = iADXWilder(_Symbol, _Period, InpAdxPeriod);
   if(g_hSar == INVALID_HANDLE || (InpTrendEma > 0 && g_hTrend == INVALID_HANDLE)
      || (InpMinAdx > 0.0 && g_hAdx == INVALID_HANDLE))
      return INIT_FAILED;
   return TxInit() ? INIT_SUCCEEDED : INIT_FAILED;
}

void OnDeinit(const int reason)
{
   TxDeinit(reason);
   if(g_hSar != INVALID_HANDLE)   IndicatorRelease(g_hSar);
   if(g_hTrend != INVALID_HANDLE) IndicatorRelease(g_hTrend);
   if(g_hAdx != INVALID_HANDLE)   IndicatorRelease(g_hAdx);
}

void OnTimer() { TxOnTimer(); }

void OnTradeTransaction(const MqlTradeTransaction &trans, const MqlTradeRequest &request, const MqlTradeResult &result)
{
   TxOnTradeTransaction(trans, request, result);
}

//--- Side of the SAR on a closed bar: +1 below the close (up), -1 above it (down). A bar that closes
//--- exactly on its SAR is decided by the end of the bar the SAR sits at (0 = cannot tell).
int SarSide(const double sar, const double barClose, const double barHigh, const double barLow)
{
   if(sar < barClose) return 1;
   if(sar > barClose) return -1;
   if(barLow >= sar && barHigh > sar) return 1;
   if(barHigh <= sar && barLow < sar) return -1;
   return 0;
}

void OnTick()
{
   if(!TxOnTickBegin())
      return;
   if(!TxIsNewBar())
      return;

   double sar1 = TxBuf(g_hSar, 0, 1), sar2 = TxBuf(g_hSar, 0, 2);
   double close1 = TxClose(1), close2 = TxClose(2);
   double high1 = TxHigh(1), low1 = TxLow(1), high2 = TxHigh(2), low2 = TxLow(2);
   double ema1 = (InpTrendEma > 0) ? TxBuf(g_hTrend, 0, 1) : 0.0;
   double adx1 = (InpMinAdx > 0.0) ? TxBuf(g_hAdx, 0, 1) : 0.0;
   double atr = TxAtrRma(14, 1);   // only sizes the stop floor and the radar distance
   if(!TxValid(sar1) || !TxValid(sar2) || sar1 <= 0.0 || sar2 <= 0.0 || !TxValid(ema1) || !TxValid(adx1)
      || !TxValid(atr) || atr <= 0.0 || close1 <= 0.0 || close2 <= 0.0
      || high1 <= 0.0 || low1 <= 0.0 || high2 <= 0.0 || low2 <= 0.0)
      return;

   int  side     = SarSide(sar1, close1, high1, low1);   // SAR below price = up
   int  sidePrev = SarSide(sar2, close2, high2, low2);
   bool flipUp   = (sidePrev < 0 && side > 0);
   bool flipDown = (sidePrev > 0 && side < 0);
   bool adxOk    = (InpMinAdx <= 0.0 || adx1 >= InpMinAdx);

   // exits: a SAR on the wrong side of the position always closes it; a position that stays gets its
   // stop trailed to the SAR. What is left is counted here because right after a live close the
   // terminal can still list the position for a moment.
   int held = TxCount(0);
   if(side != 0)
   {
      held -= TxCloseAll(-side, side > 0 ? "SAR flip up" : "SAR flip down");
      TxTrailStops(side, sar1);
   }

   // entries: only on the bar where the SAR flipped
   int dir = flipUp ? 1 : ((flipDown && InpAllowShort) ? -1 : 0);
   if(held == 0 && dir != 0 && adxOk && (InpTrendEma <= 0 || (dir > 0 ? close1 > ema1 : close1 < ema1)))
   {
      double price = (dir > 0) ? TxAsk() : TxBid();
      double stopDist = MathMax(dir * (price - sar1), 0.5 * atr);
      TxOpen(dir, TxLotsForRisk(stopDist), price - dir * stopDist, 0.0, dir > 0 ? "SAR flip long" : "SAR flip short");
   }

   // signal stage for the radar
   double dist = MathAbs(close1 - sar1) / atr;   // last close to the SAR, in ATR
   if(TxCount(0) > 0)
      TxSignalHolding(StringFormat("holding, SAR %.2f ATR away", dist));
   else
   {
      int want = -side;                          // the flip that can happen next
      // price has to trade through the SAR to flip it, so the EMA filter is judged at the SAR level
      bool filtersOk = (adxOk && (InpTrendEma <= 0 || (want > 0 ? sar1 > ema1 : sar1 < ema1)));
      if(want == 0 || (want < 0 && !InpAllowShort))
         TxSignal(TX_STAGE_IDLE, 0.0, 0, 0.0, want < 0 ? "SAR below price, shorts disabled" : "close on the SAR");
      else if(dist < 0.25 && filtersOk)
         TxSignal(TX_STAGE_ARMED, 100.0 - dist * 80.0, want, sar1,
                  StringFormat("close %.2f ATR from the SAR, filters agree", dist));
      else if(dist < 1.0)
         TxSignal(TX_STAGE_SETUP, 80.0 - dist * 60.0, want, sar1,
                  StringFormat("close %.2f ATR from the SAR%s", dist, filtersOk ? "" : ", filters against"));
      else
         TxSignal(TX_STAGE_IDLE, MathMax(0.0, 30.0 - dist * 10.0), 0, 0.0,
                  StringFormat("close %.2f ATR from the SAR", dist));
   }
   TxOnBarEnd();
}
//+------------------------------------------------------------------+
