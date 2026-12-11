//+------------------------------------------------------------------+
//|                                               TX_Ichimoku_EA.mq5 |
//|  Trading X Strategy Library                                      |
//|                                                                  |
//|  Ichimoku Cloud Breakout                                         |
//|  Trend following with the Ichimoku cloud: a close out of the     |
//|  cloud backed by Tenkan / Kijun, or a Tenkan / Kijun cross while |
//|  price is already beyond the cloud.                              |
//|   Entry : (a) close crosses above the cloud top with Tenkan      |
//|           above Kijun, or (b) Tenkan crosses above Kijun with    |
//|           the close above the cloud; shorts mirrored at the      |
//|           cloud bottom. Skipped when the close is already on     |
//|           the exit side of the Kijun                             |
//|   Stop  : beyond the Kijun / cloud edge by an ATR buffer, never  |
//|           closer than 1 ATR to the entry                         |
//|   Exit  : close back across the Kijun, or the stop               |
//+------------------------------------------------------------------+
#property copyright "Trading X"
#property version   "1.00"
#property description "Trading X Strategy Library - Ichimoku Cloud Breakout"

#define TX_STRATEGY_ID   "tx-ichimoku"
#define TX_STRATEGY_NAME "Ichimoku Cloud Breakout"
#define TX_FAMILY        "TREND"
#define TX_RISK_CLASS    "MEDIUM"
#define TX_DEFAULT_MAGIC 20263040

input group "=== Strategy: Ichimoku Cloud Breakout ==="
input int    InpTenkan        = 9;     // Tenkan-sen period
input int    InpKijun         = 26;    // Kijun-sen period (also the cloud displacement)
input int    InpSenkouB       = 52;    // Senkou Span B period
input int    InpAtrPeriod     = 14;    // ATR period
input double InpStopBufferAtr = 0.5;   // Stop buffer beyond Kijun / cloud, ATR multiples
input bool   InpAllowShort    = true;  // Trade short signals

#include <TradingX\TxCore.mqh>

int g_hIchi = INVALID_HANDLE;

//--- a price-like indicator value that is calculated (not EMPTY_VALUE, not a 0.0 warm-up filler)
bool PriceReady(const double v) { return (TxValid(v) && v > 0.0); }

int OnInit()
{
   if(InpTenkan < 1 || InpKijun <= InpTenkan || InpSenkouB <= InpKijun || InpAtrPeriod < 1 || InpStopBufferAtr < 0.0)
   {
      Print("TX_Ichimoku: need 1 <= InpTenkan < InpKijun < InpSenkouB, InpAtrPeriod >= 1 and InpStopBufferAtr >= 0");
      return INIT_PARAMETERS_INCORRECT;
   }
   g_hIchi = iIchimoku(_Symbol, _Period, InpTenkan, InpKijun, InpSenkouB);
   if(g_hIchi == INVALID_HANDLE)
      return INIT_FAILED;
   return TxInit() ? INIT_SUCCEEDED : INIT_FAILED;
}

void OnDeinit(const int reason)
{
   TxDeinit(reason);
   if(g_hIchi != INVALID_HANDLE) IndicatorRelease(g_hIchi);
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

   // buffers 2 / 3 at shift s already hold the cloud drawn AT bar s (the forward displacement is built in)
   double tenkan1 = TxBuf(g_hIchi, 0, 1), tenkan2 = TxBuf(g_hIchi, 0, 2);
   double kijun1  = TxBuf(g_hIchi, 1, 1), kijun2  = TxBuf(g_hIchi, 1, 2);
   double spanA1  = TxBuf(g_hIchi, 2, 1), spanA2  = TxBuf(g_hIchi, 2, 2);
   double spanB1  = TxBuf(g_hIchi, 3, 1), spanB2  = TxBuf(g_hIchi, 3, 2);
   double atr = TxAtrRma(InpAtrPeriod, 1);
   double close1 = TxClose(1), close2 = TxClose(2);
   if(!TxBarsReady(InpSenkouB + InpKijun + 3))
      return;
   if(!PriceReady(tenkan1) || !PriceReady(tenkan2) || !PriceReady(kijun1) || !PriceReady(kijun2)
      || !PriceReady(spanA1) || !PriceReady(spanA2) || !PriceReady(spanB1) || !PriceReady(spanB2)
      || !TxValid(atr) || atr <= 0.0 || close1 <= 0.0 || close2 <= 0.0)
      return;

   double top1 = MathMax(spanA1, spanB1), bot1 = MathMin(spanA1, spanB1);
   double top2 = MathMax(spanA2, spanB2), bot2 = MathMin(spanA2, spanB2);
   // events on the last closed bar: (a) close leaves the cloud with Tenkan / Kijun aligned,
   // (b) Tenkan crosses Kijun while the close is already beyond the cloud
   bool longEvent  = (close1 > top1 && ((close2 <= top2 && tenkan1 > kijun1) || TxCrossUp(tenkan1, kijun1, tenkan2, kijun2)));
   bool shortEvent = (close1 < bot1 && ((close2 >= bot2 && tenkan1 < kijun1) || TxCrossDown(tenkan1, kijun1, tenkan2, kijun2)));

   // exits: a close back across the Kijun ends the trade
   if(TxCount(1) > 0 && close1 < kijun1)   TxCloseAll(1, "close below Kijun");
   if(TxCount(-1) > 0 && close1 > kijun1)  TxCloseAll(-1, "close above Kijun");

   // entries (not when the close is already on the exit side of the Kijun)
   if(TxCount(0) == 0)
   {
      int dir = 0;
      if(longEvent && close1 >= kijun1) dir = 1;
      if(shortEvent && close1 <= kijun1 && InpAllowShort) dir = -1;
      if(dir != 0)
      {
         double price = (dir > 0) ? TxAsk() : TxBid();
         double ref = (dir > 0) ? MathMin(kijun1, top1) - InpStopBufferAtr * atr
                                : MathMax(kijun1, bot1) + InpStopBufferAtr * atr;
         double stopDist = MathMax(dir * (price - ref), atr);       // never closer than 1 ATR to the entry
         TxOpen(dir, TxLotsForRisk(stopDist), price - dir * stopDist, 0.0, dir > 0 ? "Ichimoku long" : "Ichimoku short");
      }
   }

   // signal stage for the radar
   if(TxCount(0) > 0)
      TxSignalHolding(StringFormat("holding, close %.2f ATR from the Kijun", MathAbs(close1 - kijun1) / atr));
   else
   {
      bool inside = (close1 <= top1 && close1 >= bot1);
      ENUM_TX_STAGE stage = TX_STAGE_IDLE;
      double score = 0.0, trigger = 0.0;
      int    bias  = (close1 > top1) ? 1 : (close1 < bot1 ? -1 : 0);
      string note  = "no cloud break forming";
      for(int d = 1; d >= -1; d -= 2)
      {
         if(d < 0 && !InpAllowShort)
            continue;
         double edge  = (d > 0) ? top1 : bot1;
         double dist  = d * (edge - close1) / atr;      // >= 0: the cloud edge is still ahead of the close
         double tkGap = d * (kijun1 - tenkan1) / atr;   // <  0: Tenkan already on the trade side of Kijun
         ENUM_TX_STAGE st = TX_STAGE_IDLE;
         double sc = 0.0, trig = 0.0;
         string txt = "";
         if(tkGap < 0.0 && dist >= 0.0 && (dist <= 0.3 || inside))
         {
            // route (a): Tenkan / Kijun aligned, waiting for the close beyond the cloud edge
            st   = (dist <= 0.3) ? TX_STAGE_ARMED : TX_STAGE_SETUP;
            sc   = (dist <= 0.3) ? 100.0 - dist / 0.3 * 20.0 : MathMax(30.0, 80.0 - dist * 20.0);
            trig = edge;
            txt  = StringFormat("%.2f ATR %s, Tenkan/Kijun aligned", dist, d > 0 ? "below the cloud top" : "above the cloud bottom");
         }
         else if(tkGap >= 0.0 && tkGap < 1.0 && dist < 0.0)
         {
            // route (b): close already beyond the cloud, waiting for the Tenkan / Kijun cross
            st  = (tkGap < 0.15) ? TX_STAGE_ARMED : TX_STAGE_SETUP;
            sc  = (tkGap < 0.15) ? 100.0 - tkGap / 0.15 * 20.0 : 80.0 - tkGap * 50.0;
            txt = StringFormat("beyond the cloud, Tenkan %.2f ATR from crossing Kijun", tkGap);
         }
         if(st > stage || (st == stage && sc > score))
         {
            stage = st; score = sc; trigger = trig; bias = d; note = txt;
         }
      }
      TxSignal(stage, score, bias, trigger, note);
   }
   TxOnBarEnd();
}
//+------------------------------------------------------------------+
