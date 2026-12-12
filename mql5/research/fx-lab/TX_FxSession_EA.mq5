#property copyright "Trading X"
#property version "1.00"
#property description "FX session research. One setup, one symbol, one attempt per day."

#define TX_STRATEGY_ID "tx-fx-session"
#define TX_STRATEGY_NAME "FX Session"
#define TX_FAMILY "INTRADAY"
#define TX_RISK_CLASS "MEDIUM"
#define TX_DEFAULT_MAGIC 20263530
#define TX_DEFAULT_DAILY_LOSS 1.5
#define TX_DEFAULT_MAX_DD 8.0
#define TX_DEFAULT_FRIDAY_FLAT true
#define TX_DEFAULT_NO_OVERNIGHT true

#include <TradingX\TxSingleEntry.mqh>

enum Setup { TOKYO_YEN_FLOW, LONDON_FIX_FADE, OVERLAP_BREAK };
Setup setup;
int atrHandle = INVALID_HANDLE;
int observations = 0;

int OnInit()
{
   // A magic locks both hypothesis and symbol. The two London studies use the same pair universe.
   string pairs[] = {"USDJPY", "EURJPY", "EURUSD", "GBPUSD", "USDJPY", "USDCAD",
                     "EURUSD", "GBPUSD", "USDJPY", "USDCAD"};
   if(InpMagicNumber < TX_DEFAULT_MAGIC || InpMagicNumber >= (ulong)(TX_DEFAULT_MAGIC + ArraySize(pairs)))
      return INIT_PARAMETERS_INCORRECT;
   int index = (int)InpMagicNumber - TX_DEFAULT_MAGIC;
   setup = index < 2 ? TOKYO_YEN_FLOW : (index < 6 ? LONDON_FIX_FADE : OVERLAP_BREAK);
   if((_Symbol != pairs[index] && StringFind(_Symbol, pairs[index] + ".") != 0) || _Period != PERIOD_H1 ||
      (!TxIsTester() && InpAllowedAccount <= 0) || !InpNoOvernight || !InpFridayFlat ||
      InpRiskPct <= 0 || InpRiskPct > 0.25 || InpDailyLossPct <= 0 || InpDailyLossPct > 1.5 ||
      InpMaxDrawdownPct <= 0 || InpMaxDrawdownPct > 8 || InpAllocatedCapital <= 0 ||
      InpSlippagePoints < 0 || InpShadowCommission < 0)
      return INIT_PARAMETERS_INCORRECT;
   atrHandle = iATR(_Symbol, PERIOD_H4, 14);
   if(atrHandle == INVALID_HANDLE) return INIT_FAILED;
   return PilotStart();
}

void OnDeinit(const int reason)
{
   if(TxIsTester() && observations == 0) Print("[TX_DATA_UNAVAILABLE] no complete FX session bars");
   TxDeinit(reason);
   if(atrHandle != INVALID_HANDLE) IndicatorRelease(atrHandle);
}

// UK summer time starts and ends on the last Sunday of March and October. FX entries are weekdays.
bool UkSummer(const datetime utc)
{
   MqlDateTime t;
   TimeToStruct(utc, t);
   if(t.mon != 3 && t.mon != 10) return t.mon > 3 && t.mon < 10;
   bool lastSundayPassed = t.day - t.day_of_week >= 25;
   return t.mon == 3 ? lastSundayPassed : !lastSundayPassed;
}

int SessionHour(const datetime bar)
{
   if(setup == TOKYO_YEN_FLOW) return TxUtcMinutesOf(bar) / 60;
   if(setup == LONDON_FIX_FADE) return TxUtcMinutesOf(bar) / 60 + (UkSummer(TxToUtc(bar)) ? 1 : 0);
   return TxSessionMinutesOf(bar) / 60;  // New York local hour + 5
}

bool SessionClosed(const int hour)
{
   if(setup == TOKYO_YEN_FLOW) return hour < 1 || hour >= 7;
   if(setup == LONDON_FIX_FADE) return hour < 16 || hour >= 20;
   return hour < 13 || hour >= 19;
}

void EvaluateSession(const datetime bar, const int hour)
{
   if(TxCount() || SessionClosed(hour)) return;
   if((setup == TOKYO_YEN_FLOW && hour != 1) || (setup == LONDON_FIX_FADE && hour != 16) ||
      (setup == OVERLAP_BREAK && hour > 15)) return;
   if(!TxBarsReady(310)) return;
   MqlRates last[1];
   if(CopyRates(_Symbol, PERIOD_H1, 1, 1, last) != 1) { TxNoteMiss(); return; }
   if(!PilotFresh(bar, last[0].time)) return;
   double atr = TxBuf(atrHandle, 0, 1);
   if(!TxValid(atr) || atr <= 0) return;
   int side = 0;
   string note = "";
   if(setup == TOKYO_YEN_FLOW)
   {
      // 10:00 to 16:00 Tokyo. Japan does not use daylight saving.
      side = 1;
      note = "Tokyo JPY flow";
   }
   else if(setup == LONDON_FIX_FADE)
   {
      MqlRates morning[];
      if(!PilotRates(bar - 9 * 3600, bar, morning)) return;
      int sellUsd = StringFind(_Symbol, "USD") == 0 ? -1 : 1;
      if(sellUsd * (last[0].close - morning[0].open) <= -0.75 * atr) side = sellUsd;
      note = "London USD fade";
   }
   else
   {
      // First H1 close outside the pre-US range; check 08:00, 09:00 and 10:00 NY.
      datetime end = bar - (hour - 12) * 3600;
      MqlRates morning[];
      if(!PilotRates(end - 6 * 3600, end, morning)) return;
      double high = morning[0].high, low = morning[0].low;
      for(int i = 1; i < ArraySize(morning); i++)
      {
         high = MathMax(high, morning[i].high);
         low = MathMin(low, morning[i].low);
      }
      side = last[0].close > high ? 1 : (last[0].close < low ? -1 : 0);
      note = "FX overlap break";
   }
   observations++;
   if(!side) { TxSignal(TX_STAGE_IDLE, 0, 0, 0, "no FX session signal"); return; }
   double entry = side > 0 ? TxAsk() : TxBid();
   if(MathAbs(entry - last[0].close) > 0.25 * atr) return;
   TxSignal(TX_STAGE_ARMED, 90, side, entry, note);
   PilotEnter(side, entry - side * 1.25 * atr, 0, atr, 1.75, 0, PilotMidnight(TxToUtc(bar)), note);
}

void OnTick()
{
   if(!PilotReady() || !TxOnTickBegin()) return;
   datetime bar = iTime(_Symbol, PERIOD_H1, 0);
   if(bar <= 0) return;
   int hour = SessionHour(bar);
   if(TxCount() && SessionClosed(hour)) { TxForceFlat("FX session exit"); return; }
   if(!TxIsNewBar()) return;
   EvaluateSession(bar, hour);
   TxOnBarEnd();
}
