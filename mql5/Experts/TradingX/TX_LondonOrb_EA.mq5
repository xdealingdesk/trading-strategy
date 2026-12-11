//+------------------------------------------------------------------+
//|                                              TX_LondonOrb_EA.mq5 |
//|  Trading X Strategy Library                                      |
//|                                                                  |
//|  London Opening Range Breakout                                   |
//|  Trades the break of the range built before the London open.     |
//|  All hours are UTC. Attach to an M5..H1 chart.                   |
//|   Range : high / low of the closed bars that opened inside       |
//|           [InpRangeStartHour, InpRangeEndHour) of the UTC day    |
//|   Entry : until InpTradeEndHour, a tick through the range plus   |
//|           an ATR buffer (emulated stop order); one position at   |
//|           a time, never two entries in one direction per day     |
//|   Stop  : the opposite side of the range                         |
//|   Exit  : R-multiple target, the stop, or the InpExitHour exit   |
//+------------------------------------------------------------------+
#property copyright "Trading X"
#property version   "1.00"
#property description "Trading X Strategy Library - London Opening Range Breakout"

#define TX_STRATEGY_ID          "tx-london-orb"
#define TX_STRATEGY_NAME        "London Opening Range Breakout"
#define TX_FAMILY               "BREAKOUT"
#define TX_RISK_CLASS           "MEDIUM"
#define TX_DEFAULT_MAGIC        20263100
#define TX_DEFAULT_NO_OVERNIGHT true

input group "=== Strategy: London ORB (hours in UTC) ==="
input int    InpRangeStartHour  = 0;     // Range window start hour (UTC)
input int    InpRangeEndHour    = 7;     // Range window end hour (UTC), breakouts trade from here
input int    InpTradeEndHour    = 12;    // No new entries from this hour (UTC)
input int    InpExitHour        = 20;    // Time exit hour (UTC)
input double InpBufferAtr       = 0.1;   // Breakout buffer beyond the range, ATR multiples
input int    InpAtrPeriod       = 14;    // ATR period
input double InpMaxRangePct     = 1.5;   // Skip the day when the range is wider than this % of price
input double InpMinRangeAtr     = 1.0;   // Skip the day when the range is smaller than this many ATR
input double InpTakeProfitR     = 1.5;   // Take profit in R multiples (0 = time exit only)
input int    InpMaxTradesPerDay = 2;     // Max entries per UTC day (never two in one direction)

#include <TradingX\TxCore.mqh>

bool     g_ready = false;                         // the range data below belongs to the current bar
int      g_day = 0;                               // UTC day (yyyymmdd) of the range
int      g_rangeBars = 0;                         // closed bars inside the range window so far
bool     g_rangeOk = false;                       // range complete and inside the size filters
string   g_rangeNote = "";                        // why the range is not tradable (radar)
double   g_rangeHigh = 0.0, g_rangeLow = 0.0, g_upLevel = 0.0, g_downLevel = 0.0, g_atr = 0.0;
bool     g_armUp = false, g_armDown = false;      // price was seen inside the level: the next tick through it is an event
int      g_tradeDay = 0, g_tradeCount = 0, g_dirsUsed = 0;   // persisted: day key, entries, directions (1 long | 2 short)
datetime g_closeRetry = 0;                        // no time-exit attempt before this time (after a rejected close)
int      g_hudCount = -1;                         // position count last drawn on the HUD

int OnInit()
{
   if(InpRangeStartHour < 0 || InpRangeEndHour <= InpRangeStartHour || InpTradeEndHour <= InpRangeEndHour
      || InpExitHour < InpTradeEndHour || InpExitHour > 23)
   {
      Print("TX_LondonOrb: hours must satisfy 0 <= range start < range end < trade end <= exit <= 23 (UTC)");
      return INIT_PARAMETERS_INCORRECT;
   }
   if(InpBufferAtr < 0.0 || InpAtrPeriod < 1 || InpMaxRangePct <= 0.0 || InpMinRangeAtr < 0.0
      || InpTakeProfitR < 0.0 || InpMaxTradesPerDay < 1)
   {
      Print("TX_LondonOrb: check InpBufferAtr / InpAtrPeriod / InpMaxRangePct / InpMinRangeAtr / InpTakeProfitR / InpMaxTradesPerDay");
      return INIT_PARAMETERS_INCORRECT;
   }
   if(PeriodSeconds() < 300 || PeriodSeconds() > 3600)
   {
      Print("TX_LondonOrb: attach to an M5..H1 chart (the range is read from the last 300 chart bars)");
      return INIT_PARAMETERS_INCORRECT;
   }
   g_ready = false; g_day = 0; g_armUp = false; g_armDown = false; g_closeRetry = 0; g_hudCount = -1;
   g_tradeDay   = (int)TxStateGet("day", 0.0);
   g_tradeCount = (int)TxStateGet("count", 0.0);
   g_dirsUsed   = (int)TxStateGet("dirs", 0.0);
   return TxInit() ? INIT_SUCCEEDED : INIT_FAILED;
}

void OnDeinit(const int reason) { TxDeinit(reason); }

void OnTimer() { TxOnTimer(); }

void OnTradeTransaction(const MqlTradeTransaction &trans, const MqlTradeRequest &request, const MqlTradeResult &result)
{
   TxOnTradeTransaction(trans, request, result);
}

//--- Opening range of the current UTC day from closed bars, breakout levels and day filters
bool UpdateRange()
{
   MqlRates r[];
   ArraySetAsSeries(r, true);                     // r[i] = bar at shift i
   int got = CopyRates(_Symbol, _Period, 0, 301, r);
   int day = TxUtcDayKey(), bars = 0, last = 1;
   bool forming = false;                          // a bar of the range window is still open
   double hi = 0.0, lo = 0.0;
   for(int i = 0; i < got; i++)
   {
      if(TxUtcDayKeyOf(r[i].time) != day)
         break;
      int m = TxUtcMinutesOf(r[i].time);
      if(m < InpRangeStartHour * 60 || m >= InpRangeEndHour * 60)
         continue;
      if(i == 0) { forming = true; continue; }    // levels come from closed bars only
      if(bars == 0) last = i;
      hi = (bars == 0) ? r[i].high : MathMax(hi, r[i].high);
      lo = (bars == 0) ? r[i].low  : MathMin(lo, r[i].low);
      bars++;
   }
   // ATR as of the last range bar: buffer and filters stay fixed once the range is complete
   double atr = TxAtrRma(InpAtrPeriod, last);
   if(got < 2 || !TxValid(atr) || atr <= 0.0)
      return false;
   if(day != g_day) { g_armUp = false; g_armDown = false; }
   if(day != g_tradeDay) { g_tradeDay = day; g_tradeCount = 0; g_dirsUsed = 0; }
   g_day = day; g_rangeBars = bars; g_atr = atr; g_rangeHigh = hi; g_rangeLow = lo;
   g_upLevel = hi + InpBufferAtr * atr;
   g_downLevel = lo - InpBufferAtr * atr;
   g_rangeNote = "";
   if(forming || bars == 0)
      g_rangeNote = "no complete range today";
   else if(hi - lo > InpMaxRangePct / 100.0 * (hi + lo) / 2.0)
      g_rangeNote = "range too wide, day skipped";
   else if(hi - lo < InpMinRangeAtr * atr)
      g_rangeNote = "range too narrow, day skipped";
   g_rangeOk = (g_rangeNote == "");
   return true;
}

//--- One market entry per crossing: a blocked or rejected attempt waits for the next crossing
void TryEnter(const int dir)
{
   if(!TxSpreadOk())
      return;                                     // spread guard: stay armed until the spread is back to normal
   if(dir > 0) g_armUp = false; else g_armDown = false;
   double price = (dir > 0) ? TxAsk() : TxBid();
   double sl = (dir > 0) ? g_rangeLow : g_rangeHigh;          // the opposite side of the range
   double stopDist = (price - sl) * dir;
   double tp = (InpTakeProfitR > 0.0) ? price + dir * stopDist * InpTakeProfitR : 0.0;
   double lots = TxLotsForRisk(stopDist);
   if(lots <= 0.0 || !TxOpen(dir, lots, sl, tp, dir > 0 ? "ORB long" : "ORB short"))
      return;
   g_tradeCount++;
   g_dirsUsed |= (dir > 0 ? 1 : 2);
   TxStateSet("day", g_tradeDay);                 // day first: a torn write can only under-trade
   TxStateSet("count", g_tradeCount);
   TxStateSet("dirs", g_dirsUsed);
}

void PublishRadar(const int nowMin)
{
   if(TxCount(0) > 0)
   {
      TxSignalHolding(StringFormat("holding ORB %s, time exit at %02d:00 UTC", TxNetDirection() > 0 ? "long" : "short", InpExitHour));
      return;
   }
   string range = DoubleToString(g_rangeLow, TxDigits()) + "-" + DoubleToString(g_rangeHigh, TxDigits());
   if(nowMin >= InpRangeStartHour * 60 && nowMin < InpRangeEndHour * 60)
   {
      double done = (nowMin - InpRangeStartHour * 60) / ((InpRangeEndHour - InpRangeStartHour) * 60.0);
      TxSignal(TX_STAGE_SETUP, 20.0 + 40.0 * done, 0, 0.0, g_rangeBars > 0 ? "building range " + range : "building range");
   }
   else if(nowMin < InpRangeEndHour * 60 || nowMin >= InpTradeEndHour * 60)
      TxSignal(TX_STAGE_IDLE, 0.0, 0, 0.0, "outside the ORB windows");
   else if(!g_rangeOk)
      TxSignal(TX_STAGE_IDLE, 0.0, 0, 0.0, g_rangeNote);
   else if(g_tradeCount >= InpMaxTradesPerDay || g_dirsUsed == 3)
      TxSignal(TX_STAGE_IDLE, 0.0, 0, 0.0, "no ORB trades left today");
   else
   {
      double up = (g_upLevel - TxAsk()) / g_atr, down = (TxBid() - g_downLevel) / g_atr;
      int side = ((g_dirsUsed & 1) == 0 && ((g_dirsUsed & 2) != 0 || up <= down)) ? 1 : -1;
      double dist = (side > 0) ? up : down, level = (side > 0) ? g_upLevel : g_downLevel;
      double half = MathMax((g_upLevel - g_downLevel) / 2.0 / g_atr, 0.5);   // farthest a price inside the range can be
      string note = StringFormat("%.2f ATR from the range %s (%s)", dist, side > 0 ? "high" : "low", range);
      if(!(side > 0 ? g_armUp : g_armDown))
         TxSignal(TX_STAGE_IDLE, 0.0, side, level, "price already beyond the range " + range + ", waiting for a retest");
      else if(dist < 0.25)
         TxSignal(TX_STAGE_ARMED, 100.0 - MathMax(dist, 0.0) / 0.25 * 20.0, side, level, note);
      else
         TxSignal(TX_STAGE_SETUP, 20.0 + 60.0 * MathMax(0.0, 1.0 - (dist - 0.25) / half), side, level, note);
   }
}

void OnTick()
{
   if(!TxOnTickBegin())
      return;
   bool fresh = (TxIsNewBar() || !g_ready);       // new bar, or the first tick after a (re)start
   if(fresh)
      g_ready = UpdateRange();
   double ask = TxAsk(), bid = TxBid();
   if(!g_ready || ask <= 0.0 || bid <= 0.0)
      return;
   int nowMin = TxUtcMinutesOf(TimeCurrent());    // tick clock, the same one the bars are classified with

   // time exit, also for a position left over from an earlier day (a rejected close is retried after a pause)
   if(TxCount(0) > 0 && (nowMin >= InpExitHour * 60 || TxUtcDayKeyOf(g_txBook[0].time) != g_day)
      && TimeCurrent() >= g_closeRetry && TxCloseAll(0, "ORB time exit") == 0)
      g_closeRetry = TimeCurrent() + 15;

   // entries: emulated stop orders beyond the finished range, from the range end to the trade end
   if(g_rangeBars > 0)
   {
      if(ask <= g_upLevel)   g_armUp = true;
      if(bid >= g_downLevel) g_armDown = true;
   }
   if(g_rangeOk && nowMin >= InpRangeEndHour * 60 && nowMin < InpTradeEndHour * 60
      && TxCount(0) == 0 && g_tradeCount < InpMaxTradesPerDay)
   {
      if(g_armUp && (g_dirsUsed & 1) == 0 && ask > g_upLevel)
         TryEnter(1);
      else if(g_armDown && (g_dirsUsed & 2) == 0 && bid < g_downLevel)
         TryEnter(-1);
   }

   PublishRadar(nowMin);
   if(fresh || TxCount(0) != g_hudCount)          // per-bar housekeeping, also when a position opens or closes mid-bar
   {
      g_hudCount = TxCount(0);
      TxOnBarEnd();
   }
}
//+------------------------------------------------------------------+
