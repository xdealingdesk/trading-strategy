//+------------------------------------------------------------------+
//|                                                 TX_AdxDmi_EA.mq5 |
//|  Trading X Strategy Library                                      |
//|                                                                  |
//|  ADX DMI Trend                                                   |
//|  Wilder's directional movement system: trade the side of the     |
//|  leading DI line once ADX confirms that a trend is on.           |
//|   Entry : the closed bar on which a trend becomes confirmed:     |
//|           the DI lines cross while ADX is at or above the        |
//|           minimum, or ADX rises through the minimum while one    |
//|           DI line already leads. (ADX falls at a DI cross by     |
//|           construction, so "cross and rising ADX on the same     |
//|           bar" would almost never trade.)                        |
//|   Stop  : ATR multiple from entry                                |
//|   Exit  : the DI lines cross against the position, the stop, or  |
//|           the optional R-multiple target                         |
//+------------------------------------------------------------------+
#property copyright "Trading X"
#property version   "1.00"
#property description "Trading X Strategy Library - ADX DMI Trend"

#define TX_STRATEGY_ID   "tx-adx-dmi"
#define TX_STRATEGY_NAME "ADX DMI Trend"
#define TX_FAMILY        "TREND"
#define TX_RISK_CLASS    "MEDIUM"
#define TX_DEFAULT_MAGIC 20263080

input group "=== Strategy: ADX DMI ==="
input int    InpAdxPeriod   = 14;    // ADX / DI period (Wilder)
input double InpMinAdx      = 20.0;  // Minimum ADX to enter
input int    InpAtrPeriod   = 14;    // ATR period
input double InpAtrStopMult = 2.0;   // Stop distance, ATR multiples
input double InpTakeProfitR = 2.5;   // Take profit in R multiples (0 = exit only on the opposite DI cross)
input bool   InpAllowShort  = true;  // Trade short signals

#include <TradingX\TxCore.mqh>

int g_hAdx = INVALID_HANDLE;

int OnInit()
{
   if(InpAdxPeriod < 1 || InpAdxPeriod > 99 || InpMinAdx < 0.0 || InpAtrPeriod < 1 || InpAtrStopMult <= 0.0
      || InpTakeProfitR < 0.0)
   {
      Print("TX_AdxDmi: need InpAdxPeriod 1..99, InpMinAdx >= 0, InpAtrPeriod >= 1, InpAtrStopMult > 0, InpTakeProfitR >= 0");
      return INIT_PARAMETERS_INCORRECT;
   }
   g_hAdx = iADXWilder(_Symbol, _Period, InpAdxPeriod);
   if(g_hAdx == INVALID_HANDLE)
      return INIT_FAILED;
   return TxInit() ? INIT_SUCCEEDED : INIT_FAILED;
}

void OnDeinit(const int reason)
{
   TxDeinit(reason);
   if(g_hAdx != INVALID_HANDLE) IndicatorRelease(g_hAdx);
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

   double adx1 = TxBuf(g_hAdx, 0, 1), adx2 = TxBuf(g_hAdx, 0, 2);
   double pdi1 = TxBuf(g_hAdx, 1, 1), pdi2 = TxBuf(g_hAdx, 1, 2);   // +DI
   double mdi1 = TxBuf(g_hAdx, 2, 1), mdi2 = TxBuf(g_hAdx, 2, 2);   // -DI
   double atr = TxAtrRma(InpAtrPeriod, 1);
   if(!TxValid(adx1) || !TxValid(adx2) || !TxValid(pdi1) || !TxValid(pdi2) || !TxValid(mdi1) || !TxValid(mdi2)
      || !TxValid(atr) || atr <= 0.0)
      return;

   int lead1 = (pdi1 > mdi1) ? 1 : ((pdi1 < mdi1) ? -1 : 0);   // side of the leading DI line
   int lead2 = (pdi2 > mdi2) ? 1 : ((pdi2 < mdi2) ? -1 : 0);
   int trend1 = (adx1 >= InpMinAdx) ? lead1 : 0;               // confirmed trend on the last closed bar
   int trend2 = (adx2 >= InpMinAdx) ? lead2 : 0;               // and on the bar before it

   // exits: DI lines crossed against the position always close it. What is left is counted here
   // because right after a live close the terminal can still list the position for a moment.
   int held = TxCount(0);
   if(pdi1 < mdi1) held -= TxCloseAll(1, "DI cross down");
   if(pdi1 > mdi1) held -= TxCloseAll(-1, "DI cross up");

   // entries: only on the bar where the confirmed trend appears or changes side
   int dir = (trend1 != 0 && trend1 != trend2) ? trend1 : 0;
   if(dir < 0 && !InpAllowShort) dir = 0;
   if(held == 0 && dir != 0)
   {
      double stopDist = atr * InpAtrStopMult;
      double price = (dir > 0) ? TxAsk() : TxBid();
      double tp = (InpTakeProfitR > 0.0) ? price + dir * stopDist * InpTakeProfitR : 0.0;
      TxOpen(dir, TxLotsForRisk(stopDist), price - dir * stopDist, tp, dir > 0 ? "DMI trend long" : "DMI trend short");
   }

   // signal stage for the radar: the two ways the next entry can form
   if(TxCount(0) > 0)
      TxSignalHolding(StringFormat("holding, DI gap %.1f, ADX %.1f", MathAbs(pdi1 - mdi1), adx1));
   else if(adx1 < InpMinAdx)
   {
      // one DI line leads, ADX still has to rise through the minimum
      double need = InpMinAdx - adx1;
      if(lead1 == 0 || (lead1 < 0 && !InpAllowShort))
         TxSignal(TX_STAGE_IDLE, 0.0, 0, 0.0, StringFormat("ADX %.1f below %.0f, no side to take", adx1, InpMinAdx));
      else if(need <= 1.5 && adx1 > adx2)
         TxSignal(TX_STAGE_ARMED, 100.0 - need * 12.0, lead1, 0.0,
                  StringFormat("%s leads, ADX %.1f rising, %.1f below the minimum", lead1 > 0 ? "+DI" : "-DI", adx1, need));
      else if(need <= 5.0 && adx1 > adx2)
         TxSignal(TX_STAGE_SETUP, 80.0 - need * 10.0, lead1, 0.0,
                  StringFormat("%s leads, ADX %.1f rising, %.1f below the minimum", lead1 > 0 ? "+DI" : "-DI", adx1, need));
      else
         TxSignal(TX_STAGE_IDLE, MathMax(0.0, 20.0 - need), 0, 0.0,
                  StringFormat("ADX %.1f below %.0f, no trend", adx1, InpMinAdx));
   }
   else
   {
      // ADX is strong and this side was already traded or skipped: the next entry is the opposite DI cross
      int want = -lead1;
      double gap = MathAbs(pdi1 - mdi1), gapPrev = MathAbs(pdi2 - mdi2);
      bool shrinking = (gap < gapPrev);
      if(want == 0 || (want < 0 && !InpAllowShort))
         TxSignal(TX_STAGE_IDLE, 0.0, 0, 0.0, StringFormat("ADX %.1f, waiting for the DI lines", adx1));
      else if(gap < 2.0 && shrinking)
         TxSignal(TX_STAGE_ARMED, 100.0 - gap * 10.0, want, 0.0,
                  StringFormat("DI gap %.1f and closing, ADX %.1f", gap, adx1));
      else if(gap < 6.0 && shrinking)
         TxSignal(TX_STAGE_SETUP, 80.0 - gap * 10.0, want, 0.0,
                  StringFormat("DI gap %.1f and closing, ADX %.1f", gap, adx1));
      else
         TxSignal(TX_STAGE_IDLE, MathMax(0.0, 20.0 - gap), 0, 0.0,
                  StringFormat("trend already confirmed, DI gap %.1f, no cross forming", gap));
   }
   TxOnBarEnd();
}
//+------------------------------------------------------------------+
