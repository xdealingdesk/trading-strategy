//+------------------------------------------------------------------+
//|                                               TX_Donchian_EA.mq5 |
//|  Trading X Strategy Library                                      |
//|                                                                  |
//|  Donchian Turtle Breakout                                        |
//|  Turtle "system 1": buy a new N-bar high, sell a new N-bar low,  |
//|  leave on the shorter opposite channel.                          |
//|   Entry : a tick through the highest high / lowest low of the    |
//|           last InpEntryPeriod closed bars (emulated stop order,  |
//|           one entry per bar, optional trend EMA filter)          |
//|   Stop  : ATR multiple from entry (the Turtle "2N" stop)         |
//|   Exit  : a tick through the opposite InpExitPeriod channel,     |
//|           or the stop                                            |
//+------------------------------------------------------------------+
#property copyright "Trading X"
#property version   "1.00"
#property description "Trading X Strategy Library - Donchian Turtle Breakout"

#define TX_STRATEGY_ID   "tx-donchian"
#define TX_STRATEGY_NAME "Donchian Turtle Breakout"
#define TX_FAMILY        "BREAKOUT"
#define TX_RISK_CLASS    "MEDIUM"
#define TX_DEFAULT_MAGIC 20263090

input group "=== Strategy: Donchian Turtle ==="
input int    InpEntryPeriod = 20;    // Entry channel length, bars
input int    InpExitPeriod  = 10;    // Exit channel length, bars
input int    InpAtrPeriod   = 20;    // ATR period (the Turtle "N")
input double InpAtrStopMult = 2.0;   // Stop distance, ATR multiples
input int    InpTrendEma    = 0;     // Trend filter EMA (0 = off)
input bool   InpAllowShort  = true;  // Trade short breakouts

#include <TradingX\TxCore.mqh>

int      g_hTrend = INVALID_HANDLE;
bool     g_ready = false;                         // the levels below belong to the current bar
double   g_entryHigh = 0.0, g_entryLow = 0.0, g_exitHigh = 0.0, g_exitLow = 0.0, g_atr = 0.0;
bool     g_canLong = false, g_canShort = false;   // sides the trend filter allows on this bar
bool     g_armLong = false, g_armShort = false;   // price was seen inside the level: the next tick through it is an event
datetime g_barTime = 0;                           // open time of the bar the levels belong to
datetime g_lastEntryBar = 0;                      // bar of the last entry (persisted)
datetime g_closeRetry = 0;                        // no channel-exit attempt before this time (after a rejected close)
int      g_hudCount = -1;                         // position count last drawn on the HUD

int OnInit()
{
   if(InpEntryPeriod < 2 || InpExitPeriod < 1 || InpExitPeriod > InpEntryPeriod || InpAtrPeriod < 1
      || InpAtrStopMult <= 0.0 || InpTrendEma < 0)
   {
      Print("TX_Donchian: need InpEntryPeriod >= 2, 1 <= InpExitPeriod <= InpEntryPeriod, InpAtrPeriod >= 1, InpAtrStopMult > 0, InpTrendEma >= 0");
      return INIT_PARAMETERS_INCORRECT;
   }
   if(InpTrendEma > 0)
   {
      g_hTrend = iMA(_Symbol, _Period, InpTrendEma, 0, MODE_EMA, PRICE_CLOSE);
      if(g_hTrend == INVALID_HANDLE)
         return INIT_FAILED;
   }
   g_ready = false; g_armLong = false; g_armShort = false; g_closeRetry = 0; g_hudCount = -1;
   g_lastEntryBar = (datetime)TxStateGet("entry_bar", 0.0);
   return TxInit() ? INIT_SUCCEEDED : INIT_FAILED;
}

void OnDeinit(const int reason)
{
   TxDeinit(reason);
   if(g_hTrend != INVALID_HANDLE) IndicatorRelease(g_hTrend);
   g_hTrend = INVALID_HANDLE;
}

void OnTimer() { TxOnTimer(); }

void OnTradeTransaction(const MqlTradeTransaction &trans, const MqlTradeRequest &request, const MqlTradeResult &result)
{
   TxOnTradeTransaction(trans, request, result);
}

//--- Channel levels, ATR and trend filter, all from closed bars (shift >= 1)
bool UpdateLevels()
{
   if(!TxBarsReady(InpEntryPeriod + 2))
      return false;
   bool canLong = true, canShort = InpAllowShort;
   if(InpTrendEma > 0)
   {
      double ema1 = TxBuf(g_hTrend, 0, 1), close1 = TxClose(1);
      if(!TxValid(ema1) || close1 <= 0.0)
         return false;
      canLong  = (close1 > ema1);
      canShort = (InpAllowShort && close1 < ema1);
   }
   double entryHigh = TxHighest(InpEntryPeriod, 1), entryLow = TxLowest(InpEntryPeriod, 1);
   double exitHigh  = TxHighest(InpExitPeriod, 1),  exitLow  = TxLowest(InpExitPeriod, 1);
   double atr = TxAtrRma(InpAtrPeriod, 1);
   if(entryHigh <= 0.0 || entryLow <= 0.0 || exitHigh <= 0.0 || exitLow <= 0.0 || !TxValid(atr) || atr <= 0.0)
      return false;
   g_entryHigh = entryHigh; g_entryLow = entryLow; g_exitHigh = exitHigh; g_exitLow = exitLow;
   g_atr = atr; g_canLong = canLong; g_canShort = canShort;
   g_barTime = iTime(_Symbol, _Period, 0);
   return true;
}

//--- One market entry per crossing: a blocked or rejected attempt waits for the next crossing
void TryEnter(const int dir)
{
   if(!TxSpreadOk())
      return;                                     // spread guard: stay armed until the spread is back to normal
   if(dir > 0) g_armLong = false; else g_armShort = false;
   double stopDist = g_atr * InpAtrStopMult;      // "2N"
   double price = (dir > 0) ? TxAsk() : TxBid();
   double lots = TxLotsForRisk(stopDist);
   if(lots <= 0.0 || !TxOpen(dir, lots, price - dir * stopDist, 0.0, dir > 0 ? "Donchian breakout long" : "Donchian breakout short"))
      return;
   g_lastEntryBar = g_barTime;                    // at most one entry per bar, also across a restart
   TxStateSet("entry_bar", (double)g_lastEntryBar);
}

//--- Radar: distance from price to the nearer tradable breakout level, in ATR units
void PublishRadar()
{
   if(TxCount(0) > 0)
   {
      bool isLong = (TxNetDirection() > 0);
      TxSignalHolding(StringFormat("holding %s, exit channel at %s", isLong ? "long" : "short",
                                   DoubleToString(isLong ? g_exitLow : g_exitHigh, TxDigits())));
      return;
   }
   double up = (g_entryHigh - TxAsk()) / g_atr, down = (TxBid() - g_entryLow) / g_atr;
   int side = (g_canLong && (!g_canShort || up <= down)) ? 1 : (g_canShort ? -1 : 0);
   double dist = (side > 0) ? up : down, level = (side > 0) ? g_entryHigh : g_entryLow;
   string note = StringFormat("%.2f ATR from the %d-bar %s", dist, InpEntryPeriod, side > 0 ? "high" : "low");
   if(side == 0)
      TxSignal(TX_STAGE_IDLE, 0.0, 0, 0.0, "trend filter allows no side");
   else if(g_barTime == g_lastEntryBar || !(side > 0 ? g_armLong : g_armShort))
      TxSignal(TX_STAGE_IDLE, 0.0, side, level, "breakout already traded or missed, waiting for the next one");
   else if(dist < 0.25)
      TxSignal(TX_STAGE_ARMED, 100.0 - MathMax(dist, 0.0) / 0.25 * 20.0, side, level, note);
   else if(dist < 1.0)
      TxSignal(TX_STAGE_SETUP, 80.0 - (dist - 0.25) / 0.75 * 60.0, side, level, note);
   else
      TxSignal(TX_STAGE_IDLE, MathMax(0.0, 20.0 - (dist - 1.0) * 10.0), side, level, note);
}

void OnTick()
{
   if(!TxOnTickBegin())
      return;
   bool fresh = (TxIsNewBar() || !g_ready);       // new bar, or the first tick after a (re)start
   if(fresh)
      g_ready = UpdateLevels();
   double ask = TxAsk(), bid = TxBid();
   if(!g_ready || ask <= 0.0 || bid <= 0.0)
      return;

   // exits: a tick through the opposite exit channel (a rejected close is retried after a pause)
   bool exitLong = (TxCount(1) > 0 && bid < g_exitLow), exitShort = (TxCount(-1) > 0 && ask > g_exitHigh);
   if((exitLong || exitShort) && TimeCurrent() >= g_closeRetry
      && TxCloseAll(exitLong ? 1 : -1, exitLong ? "Donchian exit low" : "Donchian exit high") == 0)
      g_closeRetry = TimeCurrent() + 15;

   // entries: emulated stop orders on the entry channel, at most one entry per bar
   if(ask <= g_entryHigh) g_armLong = true;
   if(bid >= g_entryLow)  g_armShort = true;
   if(TxCount(0) == 0 && g_barTime != g_lastEntryBar)
   {
      if(g_armLong && g_canLong && ask > g_entryHigh)
         TryEnter(1);
      else if(g_armShort && g_canShort && bid < g_entryLow)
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
