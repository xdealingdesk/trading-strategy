//+------------------------------------------------------------------+
//|                                     TX_VolatilityBreakout_EA.mq5 |
//|  Trading X Strategy Library                                      |
//|                                                                  |
//|  Volatility Breakout                                             |
//|  Larry Williams' volatility breakout on the daily range.         |
//|   Entry : a tick through today's D1 open +/- InpK x yesterday's  |
//|           D1 range (emulated stop order), at most                |
//|           InpMaxTradesPerDay entries per day; days after a small |
//|           range (below InpMinRangeAtr x D1 ATR) are skipped      |
//|   Stop  : InpStopK x yesterday's range from entry                |
//|   Exit  : the stop, or the framework's daily flatten             |
//|           (no-overnight is on by default for this EA)            |
//+------------------------------------------------------------------+
#property copyright "Trading X"
#property version   "1.00"
#property description "Trading X Strategy Library - Volatility Breakout"

#define TX_STRATEGY_ID          "tx-vol-breakout"
#define TX_STRATEGY_NAME        "Volatility Breakout"
#define TX_FAMILY               "BREAKOUT"
#define TX_RISK_CLASS           "MEDIUM"
#define TX_DEFAULT_MAGIC        20263120
#define TX_DEFAULT_NO_OVERNIGHT true

input group "=== Strategy: Volatility Breakout ==="
input double InpK               = 0.5;   // Breakout distance from today's open, x yesterday's range
input double InpStopK           = 0.5;   // Stop distance, x yesterday's range
input double InpMinRangeAtr     = 0.5;   // Skip the day when yesterday's range < this many D1 ATR
input int    InpAtrPeriod       = 14;    // D1 ATR period
input int    InpMaxTradesPerDay = 1;     // Max entries per day
input bool   InpAllowShort      = true;  // Trade short breakouts

#include <TradingX\TxCore.mqh>

bool     g_ready = false;                         // the levels below belong to the current D1 bar
datetime g_dayBar = 0;                            // open time of that D1 bar
double   g_prevRange = 0.0, g_upLevel = 0.0, g_downLevel = 0.0;
bool     g_skipDay = false;                       // yesterday's range was too small
bool     g_armUp = false, g_armDown = false;      // price was seen inside the level: the next tick through it is an event
datetime g_tradeDay = 0;                          // persisted: D1 bar the trade count belongs to
int      g_trades = 0;                            // persisted: entries taken on that day
int      g_hudCount = -1;                         // position count last drawn on the HUD

int OnInit()
{
   if(InpK <= 0.0 || InpStopK <= 0.0 || InpMinRangeAtr < 0.0 || InpAtrPeriod < 1 || InpMaxTradesPerDay < 1)
   {
      Print("TX_VolatilityBreakout: need InpK > 0, InpStopK > 0, InpMinRangeAtr >= 0, InpAtrPeriod >= 1, InpMaxTradesPerDay >= 1");
      return INIT_PARAMETERS_INCORRECT;
   }
   if(PeriodSeconds() > 86400)
   {
      Print("TX_VolatilityBreakout: attach to a D1 or lower timeframe chart");
      return INIT_PARAMETERS_INCORRECT;
   }
   g_ready = false; g_dayBar = 0; g_armUp = false; g_armDown = false; g_hudCount = -1;
   g_tradeDay = (datetime)TxStateGet("day", 0.0);
   g_trades   = (int)TxStateGet("count", 0.0);
   return TxInit() ? INIT_SUCCEEDED : INIT_FAILED;
}

void OnDeinit(const int reason) { TxDeinit(reason); }

void OnTimer() { TxOnTimer(); }

void OnTradeTransaction(const MqlTradeTransaction &trans, const MqlTradeRequest &request, const MqlTradeResult &result)
{
   TxOnTradeTransaction(trans, request, result);
}

//--- Wilder (RMA) ATR of the closed D1 bars (TxAtrRma works on the chart timeframe only)
double DailyAtr()
{
   MqlRates r[];
   ArraySetAsSeries(r, false);
   int got = CopyRates(_Symbol, PERIOD_D1, 1, MathMax(InpAtrPeriod * 4, 300), r);
   if(got < InpAtrPeriod + 1)
      return EMPTY_VALUE;
   double atr = 0.0;
   for(int i = 0; i < got; i++)
   {
      double tr = r[i].high - r[i].low;
      if(i > 0)
         tr = MathMax(tr, MathMax(MathAbs(r[i].high - r[i - 1].close), MathAbs(r[i].low - r[i - 1].close)));
      if(i < InpAtrPeriod)
         atr = (i == InpAtrPeriod - 1) ? (atr + tr) / InpAtrPeriod : atr + tr;
      else
         atr = (atr * (InpAtrPeriod - 1) + tr) / InpAtrPeriod;
   }
   return atr;
}

//--- Today's breakout levels: D1 open +/- K x the range of yesterday's closed D1 bar
bool UpdateLevels()
{
   datetime dayBar = iTime(_Symbol, PERIOD_D1, 0);
   if(dayBar == 0 || TimeCurrent() - dayBar >= 86400)
      return false;                               // the D1 series is not built yet, or has not rolled to today yet
   if(g_ready && dayBar == g_dayBar)
      return true;                                // same day: the levels do not change
   double dayOpen = iOpen(_Symbol, PERIOD_D1, 0), prevHigh = iHigh(_Symbol, PERIOD_D1, 1), prevLow = iLow(_Symbol, PERIOD_D1, 1);
   if(dayOpen <= 0.0 || prevHigh <= 0.0 || prevLow <= 0.0)
      return false;
   double atr = DailyAtr();
   if(!TxValid(atr) || atr <= 0.0)
      return false;
   g_dayBar = dayBar;
   g_prevRange = prevHigh - prevLow;
   g_upLevel = dayOpen + InpK * g_prevRange;
   g_downLevel = dayOpen - InpK * g_prevRange;
   g_skipDay = (g_prevRange <= 0.0 || g_prevRange < InpMinRangeAtr * atr);
   g_armUp = false; g_armDown = false;
   if(dayBar != g_tradeDay) { g_tradeDay = dayBar; g_trades = 0; }
   return true;
}

//--- One market entry per crossing: a blocked or rejected attempt waits for the next crossing
void TryEnter(const int dir)
{
   if(!TxSpreadOk())
      return;                                     // spread guard: stay armed until the spread is back to normal
   if(dir > 0) g_armUp = false; else g_armDown = false;
   double stopDist = InpStopK * g_prevRange;
   double price = (dir > 0) ? TxAsk() : TxBid();
   double lots = TxLotsForRisk(stopDist);
   if(lots <= 0.0 || !TxOpen(dir, lots, price - dir * stopDist, 0.0, dir > 0 ? "Vol breakout long" : "Vol breakout short"))
      return;
   g_trades++;
   TxStateSet("day", (double)g_tradeDay);         // day first: a torn write can only under-trade
   TxStateSet("count", g_trades);
}

//--- Radar: closeness of price to the nearer tradable level, as a fraction of yesterday's range
void PublishRadar()
{
   if(TxCount(0) > 0)
   {
      TxSignalHolding(StringFormat("holding %s until the stop or the daily flatten", TxNetDirection() > 0 ? "long" : "short"));
      return;
   }
   if(g_skipDay || g_trades >= InpMaxTradesPerDay)
   {
      TxSignal(TX_STAGE_IDLE, 0.0, 0, 0.0, g_skipDay ? "previous day range too small, day skipped" : "no trades left today");
      return;
   }
   double up = (g_upLevel - TxAsk()) / g_prevRange, down = (TxBid() - g_downLevel) / g_prevRange;
   int side = (!InpAllowShort || up <= down) ? 1 : -1;
   double dist = (side > 0) ? up : down, level = (side > 0) ? g_upLevel : g_downLevel;
   string note = StringFormat("%.0f%% of the previous day range from the %s level", dist * 100.0, side > 0 ? "upper" : "lower");
   if(!(side > 0 ? g_armUp : g_armDown))
      TxSignal(TX_STAGE_IDLE, 0.0, side, level, "price already beyond the level, waiting for a retest");
   else if(dist < 0.10)
      TxSignal(TX_STAGE_ARMED, 100.0 - MathMax(dist, 0.0) / 0.10 * 20.0, side, level, note);
   else if(dist < 0.40)
      TxSignal(TX_STAGE_SETUP, 80.0 - (dist - 0.10) / 0.30 * 60.0, side, level, note);
   else
      TxSignal(TX_STAGE_IDLE, MathMax(0.0, 20.0 - (dist - 0.40) * 100.0), side, level, note);
}

void OnTick()
{
   if(!TxOnTickBegin())
   {
      g_armUp = false;                            // after a flat window the levels must be seen un-breached again
      g_armDown = false;
      return;
   }
   bool fresh = (TxIsNewBar() || !g_ready);       // new bar, or the first tick after a (re)start
   g_ready = UpdateLevels();                      // every tick: no work inside a day, and the D1 bar may roll a tick late
   double ask = TxAsk(), bid = TxBid();
   if(!g_ready || ask <= 0.0 || bid <= 0.0)
      return;

   // entries: emulated stop orders at today's open +/- K x yesterday's range
   if(ask <= g_upLevel)   g_armUp = true;
   if(bid >= g_downLevel) g_armDown = true;
   if(TxCount(0) == 0 && !g_skipDay && g_trades < InpMaxTradesPerDay)
   {
      if(g_armUp && ask > g_upLevel)
         TryEnter(1);
      else if(g_armDown && InpAllowShort && bid < g_downLevel)
         TryEnter(-1);
   }

   PublishRadar();
   if(fresh || TxCount(0) != g_hudCount)          // per-bar housekeeping, also when a position opens or closes mid-bar
   {
      g_hudCount = TxCount(0);
      TxOnBarEnd();
   }
}
//+------------------------------------------------------------------+
