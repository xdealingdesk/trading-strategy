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

input group "=== Gold trading session ==="
input bool InpGoldSessionGuard = true; // Earlier broker cutoff. Off for the archived tester control only.
input string InpSkipServerDates = ""; // Optional blocked server dates, comma-separated YYYY.MM.DD

int g_beMinLotSkips = 0;

// Shorten exposure around recurring US holiday weeks. This is a portfolio rule,
// not a prediction of the actual hours published for any individual holiday.
bool TxBeEarlyDay(const MqlDateTime &d)
{
   int week = (d.day - 1) / 7 + 1;
   if(d.day_of_week == 1 && ((week == 3 && (d.mon == 1 || d.mon == 2)) ||
      (d.mon == 5 && d.day >= 25) || (d.mon == 9 && week == 1))) return true;
   if(d.mon == 11 && ((d.day_of_week == 4 && week == 4) ||
      (d.day_of_week == 5 && d.day >= 23 && d.day <= 29))) return true;
   return (d.mon == 1 && d.day <= 2) || (d.mon == 6 && d.day >= 18 && d.day <= 20) ||
          (d.mon == 7 && d.day >= 2 && d.day <= 5) || (d.mon == 12 && d.day >= 23);
}

// Cap the strategy clock by the end of the first contiguous GR gold session.
// Use only today's weekday schedule and configured cutoffs, never future bars.
datetime TxBeDeadline(const datetime now)
{
   static datetime day = 0, limit = 0;
   if(now >= day && now < day + 86400 && day > 0) return limit;
   MqlDateTime d;
   TimeToStruct(now, d);
   day = now - d.hour * 3600 - d.min * 60 - d.sec;
   limit = day;
   if(d.day_of_week == 0 || d.day_of_week == 6 ||
      StringFind("," + InpSkipServerDates + ",", "," + TimeToString(day, TIME_DATE) + ",") >= 0)
      return limit;
   datetime start = 0, end = 0;
   if(!SymbolInfoSessionTrade(_Symbol, (ENUM_DAY_OF_WEEK)d.day_of_week, 0, start, end))
   {
      day = 0; // try again once session data have synchronized
      return limit;
   }
   int last = (int)((long)end % 86400);
   if(last <= (int)((long)start % 86400)) last += 86400;
   int cap = TxBeEarlyDay(d) ? 18 * 3600 + 30 * 60 : 22 * 3600 + 30 * 60;
   limit = day + MathMax(0, MathMin(cap, last - 15 * 60));
   return limit;
}

bool TxBeEntryWindow()
{
   datetime now = TimeCurrent();
   return !InpGoldSessionGuard || now + InpEntryStopMinutes * 60 < TxBeDeadline(now);
}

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

// These strategies require a dedicated flat account. Never add to another strategy's
// position, assume an unconfirmed request failed, or trade while login is in progress.
int TxBeExposure()
{
   if(!g_txLive || (!TxIsTester() && (!TerminalInfoInteger(TERMINAL_CONNECTED) ||
      !TxProductionAccountMatches()))) return -1;
   if(TxAwaitingOrder(0) || ArraySize(g_txPending) > 0) return -1;
   return (TxCount() > 0 || PositionsTotal() > 0 || OrdersTotal() > 0) ? 1 : 0;
}

bool g_beClosing = false;

bool TxBeReady()
{
   if(!TxIsTester() && (!TerminalInfoInteger(TERMINAL_CONNECTED) || !TxProductionAccountMatches()))
      return false;
   if(g_txInitDone) return true;
   if(!TxInit()) return false;
   g_beClosing = !TxIsTester() && TxStateGet("goldClosing") > 0;
   return true;
}

int TxBeStart()
{
   g_txBeTesterEntryBar = 0;
   g_txBeTesterExitBar = 0;
   g_beClosing = false;
   if(!InpNoOvernight || !InpFridayFlat || InpRunMode == TX_RUN_SHADOW ||
      InpDailyLossPct <= 0 || InpMaxDrawdownPct <= 0 || InpRiskPct <= 0 ||
      InpShadowCommission < 0 || InpSlippagePoints < 0 || InpMaxSpreadPoints < 0 || InpEntryStopMinutes < 0)
      return INIT_PARAMETERS_INCORRECT;
   if(!TxIsTester())
   {
      // Historical fixed lots are for the control run only. No legacy login is embedded.
      if(!InpGoldSessionGuard || InpRunMode != TX_RUN_LIVE || !InpAllowLiveTrading || InpAllowedAccount <= 0 ||
         InpAllowedServer == "" || InpSizingMode != TX_SIZE_RISK_PCT ||
         InpRiskPct > 0.25 || InpDailyLossPct > 1.5 || InpMaxDrawdownPct > 8.0 ||
         InpMaxSpreadPoints <= 0) return INIT_PARAMETERS_INCORRECT;
      if(!TerminalInfoInteger(TERMINAL_CONNECTED) || AccountInfoInteger(ACCOUNT_LOGIN) <= 0)
         return EventSetTimer(5) ? INIT_SUCCEEDED : INIT_FAILED;
   }
   return TxBeReady() ? INIT_SUCCEEDED : INIT_FAILED;
}

void TxBeClosing(const bool active)
{
   g_beClosing = active;
   if(!TxIsTester()) TxStateSet("goldClosing", active ? 1.0 : 0.0);
}

void TxBeExit(const datetime signalBar, const string reason)
{
   TxBeMarkExit(signalBar);
   TxBeClosing(true);
   TxForceFlat(reason);
}

// A partial fill must not defer the remaining exit until the next M30/H1 signal.
// TxForceFlat checks in-flight closes and throttles retries. Only clear on confirmed flat.
bool TxBeRecover()
{
   if(TxCount() > 0)
   {
      datetime today = TxServerDayStart();
      if(!g_beClosing && (g_txBook[0].time < today ||
         (InpGoldSessionGuard && TimeCurrent() >= TxBeDeadline(TimeCurrent()))))
      {
         TxBeMarkExit(iTime(_Symbol, _Period, 1));
         TxBeClosing(true);
      }
      if(g_beClosing)
      {
         TxForceFlat("Gold_Pending_Exit");
         return false;
      }
   }
   if(g_beClosing)
   {
      if(TxBeExposure() != 0) return false;
      TxBeClosing(false);
   }
   return true;
}

void OnTimer()
{
   if(!TxBeReady()) return;
   TxOnTimer();
   if(!TxIsTester() && TxQuotesFresh()) TxBeRecover();
}

void OnTradeTransaction(const MqlTradeTransaction &trans, const MqlTradeRequest &request, const MqlTradeResult &result)
{
   if(g_txInitDone && (TxIsTester() || TxProductionAccountMatches()))
      TxOnTradeTransaction(trans, request, result);
}

// Value the sanitized protective stop in account currency. Do not round up to the
// broker minimum or let a low-volatility S2 multiplier raise the risk ceiling.
double TxBeRiskLots(const int dir, const double price, double &sl, double &tp, const double volMult,
                    const double testerCeiling = 0.25)
{
   if(!TxValid(price) || !TxValid(sl) || !TxValid(tp) || !TxValid(volMult) ||
      price <= 0 || sl <= 0 || tp < 0 || volMult <= 0) return 0;
   double tick = SymbolInfoDouble(_Symbol, SYMBOL_TRADE_TICK_SIZE);
   double step = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_STEP);
   double minimum = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_MIN);
   if(tick <= 0 || step <= 0 || minimum <= 0) return 0;
   double target = tp;
   TxSanitizeStops(dir, price, sl, tp);
   sl = TxNormPrice((dir > 0 ? MathFloor(sl / tick + 1e-9) : MathCeil(sl / tick - 1e-9)) * tick);
   if(tp > 0)
   {
      if(MathAbs(target - tp) > tick * 0.51) return 0;
      tp = TxNormPrice((dir > 0 ? MathFloor(tp / tick + 1e-9) : MathCeil(tp / tick - 1e-9)) * tick);
   }
   double slip = InpSlippagePoints * TxPoint();
   double entry = price + dir * slip;
   double stop = sl - dir * slip;
   double pnl = 0, margin = 0;
   ENUM_ORDER_TYPE side = dir > 0 ? ORDER_TYPE_BUY : ORDER_TYPE_SELL;
   if(stop <= 0 || !OrderCalcProfit(side, _Symbol, 1.0, entry, stop, pnl) ||
      !TxValid(pnl) || pnl >= 0) return 0;
   double loss = InpShadowCommission - pnl;
   if(tp > 0 && (!OrderCalcProfit(side, _Symbol, 1.0, entry, tp - dir * slip, pnl) ||
      !TxValid(pnl) || pnl - InpShadowCommission < loss)) return 0;
   double equity = MathMin(TxEquity(), AccountInfoDouble(ACCOUNT_EQUITY));
   double ceiling = TxIsTester() ? MathMin(testerCeiling, 0.75) : 0.25;
   double budget = equity * MathMin(InpRiskPct, ceiling) * MathMin(volMult, 1.0) / 100;
   budget = MathMin(budget, equity - g_txDayStartEquity * (1 - InpDailyLossPct / 100));
   budget = MathMin(budget, equity - g_txPeakEquity * (1 - InpMaxDrawdownPct / 100));
   if(!TxValid(budget) || budget <= 0) return 0;
   if(minimum * loss > budget)
   {
      ++g_beMinLotSkips;
      return 0;
   }
   double lots = TxNormalizeLots(MathFloor(budget / loss / step + 1e-9) * step);
   if(lots < minimum || lots * loss > budget + 1e-8 ||
      !OrderCalcMargin(side, _Symbol, lots, entry, margin) || !TxValid(margin) ||
      margin <= 0 || margin > AccountInfoDouble(ACCOUNT_MARGIN_FREE)) return 0;
   return lots;
}

#endif // __TX_BAR_ENTRY_MQH__
