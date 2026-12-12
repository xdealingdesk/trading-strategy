//+------------------------------------------------------------------+
//|                                                   TxBarEntry.mqh |
//|  Trading X Strategy Library - entry guards for bar-close ports   |
//|                                                                  |
//|  For EAs ported from a TradingView strategy that decides on a    |
//|  bar's close and fills at the next bar's open. Include after     |
//|  TxCore.mqh. Restart safety:                                     |
//|   * an entry needs a fresh signal: the signal bar must be the    |
//|     bar that has just closed, and the current bar must have      |
//|     opened at most 120 s ago. A restart (or a late first tick)   |
//|     never opens from a state it did not see form.               |
//|   * one entry attempt per signal bar, reserved in a terminal     |
//|     global variable before the order goes out: it survives       |
//|     restarts and lost broker answers, a signal is never sent     |
//|     twice                                                        |
//|   * the bar on which the strategy closed a position is recorded  |
//|     before the close is sent: no opposite entry on that bar      |
//|     (in Pine the position is still open while that bar is        |
//|     evaluated), also when the bar is offered again after a       |
//|     restart or a deferred entry                                  |
//|   * the strategy's exposure is "unknown" when the terminal is    |
//|     offline or a position / order cannot be read; unknown blocks |
//|     entries and never counts as flat                             |
//+------------------------------------------------------------------+
#ifndef __TX_BAR_ENTRY_MQH__
#define __TX_BAR_ENTRY_MQH__

#ifndef __TX_CORE_MQH__
#include <TradingX\TxCore.mqh>
#endif

#define TX_BE_FRESH_SEC 120

datetime g_txBeTesterEntryBar = 0;   // the tester keeps both markers in memory
datetime g_txBeTesterExitBar  = 0;

//--- Symbol (the bare name or name + "." + suffix, e.g. XAUUSD.), timeframe and magic this build was made for
bool TxBeChartOk(const string base, const ENUM_TIMEFRAMES period)
{
   bool symbolOk = (_Symbol == base || StringFind(_Symbol, base + ".") == 0);
   if(symbolOk && _Period == period && InpMagicNumber == (ulong)TX_DEFAULT_MAGIC)
      return true;
   PrintFormat("[TX %s] refusing to start: runs on %s (or %s.<suffix>) %s with magic %I64u only, not %s %s magic %I64u",
               TX_STRATEGY_ID, base, base, EnumToString(period), (ulong)TX_DEFAULT_MAGIC,
               _Symbol, EnumToString(_Period), InpMagicNumber);
   return false;
}

//--- The signal bar is the bar that has just closed: the current bar follows it directly and opened
//--- no more than TX_BE_FRESH_SEC ago (server clock)
bool TxBeFresh(const datetime signalBar)
{
   datetime bar0 = iTime(_Symbol, _Period, 0);
   long age = (long)TimeCurrent() - (long)bar0;
   return (bar0 > 0 && signalBar > 0 && signalBar + PeriodSeconds(_Period) == bar0
           && age >= 0 && age <= TX_BE_FRESH_SEC);
}

//--- The signal bar closed at or after startHour on the session clock (UTC in US winter, New York + 5 h),
//--- as Pine's "sessMins >= openHour * 60" on time_close
bool TxBeAfterSessionStart(const datetime closeTime, const int startHour)
{
   return (TxSessionMinutesOf(closeTime) % 1440 >= startHour * 60);
}

//--- Signal bar of the last entry attempt (0 = none)
datetime TxBeLastEntryBar()
{
   return TxIsTester() ? g_txBeTesterEntryBar : (datetime)TxStateGet("entryBar");
}

//--- Reserve the one entry attempt of a signal bar. False when it was already used or cannot be stored.
bool TxBeReserveEntry(const datetime signalBar)
{
   if(TxIsTester())
   {
      if(g_txBeTesterEntryBar >= signalBar) return false;
      g_txBeTesterEntryBar = signalBar;
      return true;
   }
   string name = TxStateKey("entryBar");
   if(!GlobalVariableCheck(name) && GlobalVariableSet(name, 0.0) == 0) return false;
   double previous = GlobalVariableGet(name);
   if(previous >= (double)signalBar || !GlobalVariableSetOnCondition(name, (double)signalBar, previous)) return false;
   GlobalVariablesFlush();
   return true;
}

//--- Record the signal bar on which the strategy closes a position (call before sending the close)
void TxBeMarkExit(const datetime signalBar)
{
   if(TxIsTester())
   {
      g_txBeTesterExitBar = signalBar;
      return;
   }
   TxStateSet("exitBar", (double)signalBar);
}

bool TxBeExitedOn(const datetime signalBar)
{
   datetime last = TxIsTester() ? g_txBeTesterExitBar : (datetime)TxStateGet("exitBar");
   return (signalBar > 0 && last == signalBar);
}

//--- This strategy's exposure: 1 = a position (book or broker) or a working order of this magic on this
//--- symbol, 0 = none, -1 = unknown (terminal offline, or a position / order could not be read)
int TxBeExposure()
{
   if(TxCount(0) > 0)
      return 1;
   if(!TxIsTester() && !TerminalInfoInteger(TERMINAL_CONNECTED))
      return -1;
   if(!g_txLive)
      return 0;                                  // shadow: the virtual book above is the whole truth
   for(int i = PositionsTotal() - 1; i >= 0; --i)
   {
      ulong tk = PositionGetTicket(i);
      if(tk == 0) return -1;
      if(PositionGetString(POSITION_SYMBOL) == _Symbol && (ulong)PositionGetInteger(POSITION_MAGIC) == InpMagicNumber)
         return 1;
   }
   for(int i = OrdersTotal() - 1; i >= 0; --i)
   {
      ulong tk = OrderGetTicket(i);
      if(tk == 0) return -1;
      if(OrderGetString(ORDER_SYMBOL) == _Symbol && (ulong)OrderGetInteger(ORDER_MAGIC) == InpMagicNumber)
         return 1;
   }
   return 0;
}

#endif // __TX_BAR_ENTRY_MQH__
