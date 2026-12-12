#property copyright "Trading X"
#property version "1.00"
#property description "NAS100 M15 New York cash opening-range breakout and retest"

#define TX_STRATEGY_ID "tx-ny-orb-retest"
#define TX_STRATEGY_NAME "New York ORB Retest"
#define TX_FAMILY "BREAKOUT"
#define TX_RISK_CLASS "MEDIUM"
#define TX_DEFAULT_MAGIC 20263250
#define TX_DEFAULT_DAILY_LOSS 1.5
#define TX_DEFAULT_MAX_DD 8.0
#define TX_DEFAULT_NO_OVERNIGHT true
#define TX_DEFAULT_FRIDAY_FLAT true

input string InpExtraClosedNyDates = "2012.10.29,2012.10.30,2018.12.05,2025.01.09"; // Additional cash market closures, NY dates

#include <TradingX\TxSingleEntry.mqh>

int OnInit()
{
   if(!PilotChartOk("NAS100", PERIOD_M15)) return INIT_PARAMETERS_INCORRECT;
   return PilotStart();
}
void OnDeinit(const int reason) { TxDeinit(reason); }

int EasterSundayDayOfMonth(const int year, int &month)
{
   // Gregorian computus. Good Friday can fall in the preceding month.
   int a = year % 19, b = year / 100, c = year % 100;
   int h = (19 * a + b - b / 4 - (b - (b + 8) / 25 + 1) / 3 + 15) % 30;
   int l = (32 + 2 * (b % 4) + 2 * (c / 4) - h - c % 4) % 7;
   int n = h + l - 7 * ((a + 11 * h + 22 * l) / 451) + 114;
   month = n / 31;
   return n % 31 + 1;
}

bool ObservedFixedHoliday(const MqlDateTime &d, const int month, const int day)
{
   return d.mon == month && (d.day == day || (d.day_of_week == 5 && d.day == day - 1)
                             || (d.day_of_week == 1 && d.day == day + 1));
}

bool NyCashDay(const datetime day)
{
   MqlDateTime d; TimeToStruct(day, d);
   if(d.year < 2007 || d.day_of_week == 0 || d.day_of_week == 6) return false;
   if(StringFind("," + InpExtraClosedNyDates + ",", "," + TimeToString(day, TIME_DATE) + ",") >= 0) return false;
   if(d.mon == 1 && (d.day == 1 || (d.day_of_week == 1 && d.day == 2))) return false;
   int week = (d.day - 1) / 7 + 1;
   if(d.day_of_week == 1 && ((week == 3 && (d.mon == 1 || d.mon == 2)) ||
      (d.mon == 5 && d.day >= 25) || (d.mon == 9 && week == 1))) return false;
   if(d.mon == 11 && d.day_of_week == 4 && week == 4) return false;
   if((d.year >= 2022 && ObservedFixedHoliday(d, 6, 19)) ||
      ObservedFixedHoliday(d, 7, 4) || ObservedFixedHoliday(d, 12, 25)) return false;
   if(d.day_of_week == 5 && (d.mon == 3 || d.mon == 4))
   {
      int month = 0;
      int date = EasterSundayDayOfMonth(d.year, month);
      MqlDateTime sunday = d;
      sunday.mon = month; sunday.day = date;
      if(day + 2 * 86400 == StructToTime(sunday)) return false;
   }
   return true;
}

// The first outside close must occur on an earlier bar. Any intervening close inside cancels it.
bool RetestConfirmed(const MqlRates &bars[], const int last, const int dir,
                     const double edge, const double atr)
{
   double wick = dir > 0 ? bars[last].low : bars[last].high;
   if(MathAbs(wick - edge) > 0.20 * atr || dir * (bars[last].close - edge) <= 0 ||
      dir * (bars[last].close - bars[last].open) <= 0) return false;
   for(int i = last - 1; i >= 2 && last - i <= 4; --i)
   {
      if(dir * (bars[i].close - edge) <= 0) return false;
      if(dir * (bars[i - 1].close - edge) <= 0) return true;
   }
   return false;
}

void NyBar(const datetime day, const datetime serverOpen, const datetime bar)
{
   if(TxCount()) { TxSignalHolding("2R target or 12:45 New York exit"); return; }
   if(bar < serverOpen + 3600 || bar >= serverOpen + 135 * 60 || !NyCashDay(day))
   {
      TxSignal(TX_STAGE_IDLE, 0, 0, 0, "awaiting NY cash opening range and separate retest");
      return;
   }
   if(!PilotFresh(bar, iTime(_Symbol, _Period, 1)) || !TxBarsReady(310)) return;
   MqlRates bars[];
   if(!PilotRates(serverOpen, bar, bars)) return;
   int last = ArraySize(bars) - 1;
   double high = MathMax(bars[0].high, bars[1].high);
   double low = MathMin(bars[0].low, bars[1].low);
   double atr = TxAtrRma(14, 2);
   if(!TxValid(atr) || atr <= 0 || high <= low) return;
   int dir = 0;
   if(RetestConfirmed(bars, last, 1, high, atr)) dir = 1;
   if(RetestConfirmed(bars, last, -1, low, atr)) dir = -1;
   if(dir == 0) { TxSignal(TX_STAGE_SETUP, 45, 0, 0, "opening range set; awaiting breakout and retest"); return; }
   double edge = dir > 0 ? high : low;
   double entry = dir > 0 ? TxAsk() : TxBid();
   double spread = TxAsk() - TxBid();
   // The live quote must still be outside; for buys compare bid to the bid-chart edge.
   if(dir * (TxBid() - edge) <= 0 || MathAbs(entry - bars[last].close) > 0.30 * atr) return;
   double stop = dir > 0 ? MathMin(edge, bars[last].low) - 0.15 * atr
                         : MathMax(edge, bars[last].high) + spread + 0.15 * atr;
   double target = entry + 2.0 * (entry - stop);
   TxSignal(TX_STAGE_ARMED, 90, dir, edge, "outside close and separate confirmed NY retest");
   PilotEnter(dir, stop, target, atr, 2.5, 1.2, day, "NY ORB retest");
}

void OnTick()
{
   if(!PilotReady() || !TxOnTickBegin()) return;
   datetime utc = TxToUtc(TimeCurrent());
   int nyOffset = TxIsUsDst(utc) ? -4 * 3600 : -5 * 3600;
   datetime local = utc + nyOffset, day = PilotMidnight(local);
   datetime openLocal = day + 9 * 3600 + 30 * 60;
   if(TxCount() && (local >= openLocal + 195 * 60 ||
      PilotMidnight(TxToUtc(g_txBook[0].time) + nyOffset) != day))
   {
      TxForceFlat("NY retest 12:45 ET");
      return;
   }
   if(!TxIsNewBar()) return;
   NyBar(day, openLocal - nyOffset + TxServerGmtOffsetSec(), iTime(_Symbol, _Period, 0));
   TxOnBarEnd();
}
