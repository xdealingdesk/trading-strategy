//+------------------------------------------------------------------+
//|                                                 TX_GoldS1_EA.mq5 |
//|  Trading X - Gold S1: SuperTrend(14, 3) + EMA 50/200 regime      |
//|  XAUUSD M30, intraday, never holds overnight                     |
//|                                                                  |
//|  Port of pine/gold_trad_supertrend_intraday_cfd.pine. Like the   |
//|  Pine strategy (process_orders_on_close = false) it decides on   |
//|  the bar that has just closed and fills at the next bar's open.  |
//|   Entry : the SuperTrend direction flips on that bar, in the EMA |
//|           regime (long: close > EMA200 and EMA50 > EMA200, short |
//|           mirrored), inside the entry window, while flat         |
//|   Stop  : broker-side catastrophe stop, the further of the       |
//|           SuperTrend line and 3 x ATR14 from the signal close    |
//|   Exit  : the SuperTrend points against the position (in Pine:   |
//|           the flip bar), the stop, or the session flatten        |
//|   Same bar: a bar that closes a position never opens the         |
//|           opposite one; Pine's position is still open while that |
//|           bar is evaluated                                       |
//|  Session clock = UTC in US winter = New York time + 5 h          |
//|  (one hour earlier in UTC during US daylight saving):            |
//|   entries from 01:00 (20:00 NY the evening before) until 90 min  |
//|   before the flatten; flatten Mon-Thu 21:30 (16:30 NY), Friday   |
//|   20:30 (15:30 NY). A signal bar must close before 20:00 Mon-Thu |
//|   (15:00 NY) / 19:00 Friday (14:00 NY).                          |
//|  Restart safety: TxBarEntry.mqh (fresh adjacent signal bar,      |
//|  one reserved attempt per signal, unknown exposure = no entry).  |
//+------------------------------------------------------------------+
#property copyright "Trading X"
#property version   "1.00"
#property description "Trading X - Gold S1 SuperTrend + EMA 50/200, XAUUSD M30, intraday (TxCore)"

#define TX_STRATEGY_ID   "gold-s1-supertrend-ema"
#define TX_STRATEGY_NAME "Gold S1 SuperTrend + EMA"
#define TX_FAMILY        "TREND"
#define TX_RISK_CLASS    "MEDIUM"
#define TX_DEFAULT_MAGIC 20262101
#define TX_DEFAULT_NO_OVERNIGHT       true
#define TX_DEFAULT_FRIDAY_FLAT        true
#define TX_DEFAULT_FLAT_HOUR          21
#define TX_DEFAULT_FLAT_MIN           30
#define TX_DEFAULT_FRIDAY_FLAT_HOUR   20
#define TX_DEFAULT_FRIDAY_FLAT_MIN    30
#define TX_DEFAULT_ENTRY_STOP_MINUTES 90
#define TX_DEFAULT_SIZING             TX_SIZE_FIXED
#define TX_DEFAULT_FIXED_LOTS         0.10
#define TX_DEFAULT_MAX_LOTS           0.25
#define TX_DEFAULT_DAILY_LOSS         3.0
#define TX_DEFAULT_MAX_DD             30.0   // kill switch ~1.5x the Pine backtest max drawdown (19.9%), so normal drawdown does not halt it

#define S1_SYMBOL    "XAUUSD"
#define S1_TIMEFRAME PERIOD_M30

input group "=== Strategy: Gold S1 SuperTrend + EMA ==="
input int    InpAtrLen         = 14;    // SuperTrend ATR period (Wilder)
input double InpStMult         = 3.0;   // SuperTrend multiplier
input int    InpEmaFastLen     = 50;    // Regime EMA fast
input int    InpEmaSlowLen     = 200;   // Regime EMA slow
input bool   InpAllowLong      = true;  // Allow long
input bool   InpAllowShort     = true;  // Allow short
input double InpSlAtrGuard     = 3.0;   // Catastrophe stop: x ATR from the signal close (or the SuperTrend line)
input int    InpEntryStartHour = 1;     // Entries from this hour (session clock, New York + 5 h)

#include <TradingX\TxCore.mqh>
#include <TradingX\TxPineSeries.mqh>
#include <TradingX\TxBarEntry.mqh>

//--- bars of history: the EMA200 starts from an SMA and needs about 1000 bars before that start has decayed
int S1BarsWanted() { return MathMax(3000, 15 * InpEmaSlowLen); }
int S1BarsNeeded() { return MathMax(1200, 6 * InpEmaSlowLen); }

int OnInit()
{
   if(InpAtrLen < 2 || InpAtrLen > 500 || InpStMult < 0.5 || InpStMult > 20.0 || InpEmaFastLen < 5
      || InpEmaSlowLen < 20 || InpEmaFastLen >= InpEmaSlowLen || InpEmaSlowLen > 1000 || InpSlAtrGuard < 1.0
      || InpSlAtrGuard > 6.0 || InpEntryStartHour < 0 || InpEntryStartHour > 12 || InpFixedLots <= 0.0
      || InpMaxLots <= 0.0 || InpAllocatedCapital <= 0.0 || (!InpAllowLong && !InpAllowShort))
   {
      PrintFormat("[TX %s] check inputs: ATR 2..500, multiplier 0.5..20, EMA fast 5.. below slow 20..1000, "
                  "stop 1..6 ATR, start hour 0..12, lots / capital above 0, at least one side allowed", TX_STRATEGY_ID);
      return INIT_PARAMETERS_INCORRECT;
   }
   if(!TxBeChartOk(S1_SYMBOL, S1_TIMEFRAME))
      return INIT_PARAMETERS_INCORRECT;
   return TxInit() ? INIT_SUCCEEDED : INIT_FAILED;
}

void OnDeinit(const int reason)
{
   TxDeinit(reason);
}

void OnTimer() { TxOnTimer(); }

void OnTradeTransaction(const MqlTradeTransaction &trans, const MqlTradeRequest &request, const MqlTradeResult &result)
{
   TxOnTradeTransaction(trans, request, result);
}

//--- Entry on a flip bar. Returns the note for the radar when it does not enter.
string S1Enter(const int dir, const datetime sigBar, const double close1, const double stLine, const double atr)
{
   datetime closeTime = sigBar + PeriodSeconds(_Period);
   if(!TxBeAfterSessionStart(closeTime, InpEntryStartHour))
      return "flip before the entry window opens";
   if(!TxBeFresh(sigBar))
      return "flip bar is not the bar that has just closed (restart / late tick): no entry";
   if(TxBeLastEntryBar() >= sigBar)
      return "entry already attempted for this flip";
   if(!TxCanEnter())
      return "entry blocked by the risk / session guard";
   int exposure = TxBeExposure();
   if(exposure != 0)
      return (exposure < 0) ? "position state unknown (offline / query failed): no entry" : "an order or position is already open";
   double sl = (dir > 0) ? MathMin(stLine, close1 - InpSlAtrGuard * atr)
                         : MathMax(stLine, close1 + InpSlAtrGuard * atr);
   double price = (dir > 0) ? TxAsk() : TxBid();
   if(price <= 0.0)
   {
      TxNoteMiss();
      return "waiting for a quote";
   }
   // Pine fills at the open with this stop: an open beyond it is stopped out at once, so no trade
   if(dir * (price - sl) <= 0.0)
      return "price already beyond the catastrophe stop: no entry";
   double lots = TxLotsForRisk(MathAbs(price - sl));
   if(lots <= 0.0)
      return "no lot size (cap / risk budget)";
   if(!TxBeReserveEntry(sigBar))
      return "entry reservation unavailable";
   if(!TxOpen(dir, lots, sl, 0.0, dir > 0 ? "ST_Long" : "ST_Short"))
      return "order rejected; this flip stays used";
   return "";
}

void S1OnBar()
{
   MqlRates r[];
   ArraySetAsSeries(r, false);
   int n = CopyRates(_Symbol, _Period, 1, S1BarsWanted(), r);   // r[n-1] = the bar that has just closed
   if(n < S1BarsNeeded())
   {
      TxNoteMiss();   // history still loading: the framework runs this bar again on the next tick
      TxSignal(TX_STAGE_IDLE, 0.0, 0, 0.0, StringFormat("loading history (%d of %d bars)", MathMax(n, 0), S1BarsNeeded()));
      return;
   }
   double closes[];
   ArrayResize(closes, n);
   for(int i = 0; i < n; i++) closes[i] = r[i].close;
   double stLine[], atr[], emaFast[], emaSlow[];
   int stDir[];
   PineSupertrend(r, n, InpStMult, InpAtrLen, stLine, stDir);
   PineAtr(r, n, InpAtrLen, atr);
   PineEma(closes, n, InpEmaFastLen, emaFast);
   PineEma(closes, n, InpEmaSlowLen, emaSlow);

   int i1 = n - 1, i2 = n - 2;
   if(PineIsNa(atr[i1]) || atr[i1] <= 0.0 || PineIsNa(stLine[i1]) || PineIsNa(emaFast[i1]) || PineIsNa(emaSlow[i1]))
   {
      TxNoteMiss();
      return;
   }
   datetime sigBar = r[i1].time;
   double c1 = r[i1].close;
   int dir1 = stDir[i1], dir2 = stDir[i2];         // ta.supertrend encoding: -1 up, +1 down
   bool bullRegime = (c1 > emaSlow[i1] && emaFast[i1] > emaSlow[i1]);
   bool bearRegime = (c1 < emaSlow[i1] && emaFast[i1] < emaSlow[i1]);
   bool flipLong   = (dir1 < 0 && dir2 > 0);
   bool flipShort  = (dir1 > 0 && dir2 < 0);

   // exits: the SuperTrend against the position closes it (dir1 = -1 closes shorts, +1 closes longs).
   // The bar is recorded first, so it can never also open the opposite side.
   int heldAtStart = TxCount(0);
   int against = TxCount(dir1);
   if(against > 0)
   {
      TxBeMarkExit(sigBar);
      if(TxCloseAll(dir1, dir1 < 0 ? "ST_Flip_Long" : "ST_Flip_Short") < against)
         TxNoteMiss();   // a close did not go through (rejected / unconfirmed): run this bar again on the next tick
   }

   // entries: only on the flip bar, only when this bar started flat and closed nothing
   string note = "";
   ENUM_TX_STAGE noteStage = TX_STAGE_COOLDOWN;
   int want = flipLong ? 1 : (flipShort ? -1 : 0);
   if(want != 0)
   {
      bool sideOk = (want > 0) ? (InpAllowLong && bullRegime) : (InpAllowShort && bearRegime);
      if(TxBeExitedOn(sigBar))
         note = "this bar closed the open position: no reversal on the same bar";
      else if(heldAtStart > 0)
         note = "a position was open when the bar closed";
      else if(!sideOk)
      {
         noteStage = TX_STAGE_IDLE;
         note = (want > 0) ? (InpAllowLong ? "flip up outside the bull regime" : "flip up, longs disabled")
                           : (InpAllowShort ? "flip down outside the bear regime" : "flip down, shorts disabled");
      }
      else
         note = S1Enter(want, sigBar, c1, stLine[i1], atr[i1]);
   }

   // signal stage for the radar
   double dist = MathAbs(c1 - stLine[i1]) / atr[i1];     // last close to the line it must cross, in ATR
   if(TxCount(0) > 0)
      TxSignalHolding(StringFormat("SuperTrend %s, line %.2f ATR away", dir1 < 0 ? "up" : "down", dist));
   else if(want != 0 && note != "")
      TxSignal(noteStage, 0.0, noteStage == TX_STAGE_IDLE ? 0 : want, 0.0, note);
   else
   {
      int regime = bullRegime ? 1 : (bearRegime ? -1 : 0);
      bool sideOn = (regime > 0) ? InpAllowLong : InpAllowShort;
      if(regime == 0)
         TxSignal(TX_STAGE_IDLE, 0.0, 0, 0.0, "no EMA 50/200 regime");
      else if(!sideOn)
         TxSignal(TX_STAGE_IDLE, 0.0, 0, 0.0, regime > 0 ? "bull regime, longs disabled" : "bear regime, shorts disabled");
      else if(dir1 == -regime)
         TxSignal(TX_STAGE_IDLE, 0.0, regime, 0.0, "SuperTrend already with the regime: waiting for the next flip");
      else if(dist < 0.5)
         TxSignal(TX_STAGE_ARMED, 100.0 - dist * 60.0, regime, stLine[i1],
                  StringFormat("%s regime, close %.2f ATR from the SuperTrend flip", regime > 0 ? "bull" : "bear", dist));
      else
         TxSignal(TX_STAGE_SETUP, MathMax(10.0, 70.0 - dist * 20.0), regime, stLine[i1],
                  StringFormat("%s regime, close %.2f ATR from the SuperTrend flip", regime > 0 ? "bull" : "bear", dist));
   }
}

void OnTick()
{
   if(!TxOnTickBegin())
      return;
   if(!TxIsNewBar())
      return;
   S1OnBar();
   TxOnBarEnd();
}
//+------------------------------------------------------------------+
