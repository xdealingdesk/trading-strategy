//+------------------------------------------------------------------+
//|                                                      TxCore.mqh  |
//|  Trading X Strategy Library - shared execution / risk / telemetry |
//|                                                                  |
//|  Every library EA includes this file. It provides:               |
//|   * a unified position book that works in two run modes          |
//|       LIVE   - real orders through CTrade (magic-isolated)       |
//|       SHADOW - virtual fills at the real Bid/Ask, PnL through    |
//|                OrderCalcProfit (broker contract math), no orders |
//|   * REAL-account lock: on a non-demo account the EA stays in     |
//|     SHADOW mode until a human sets InpAllowLiveTrading = true    |
//|   * per-strategy sub-ledger: equity = allocated capital          |
//|     + realized(magic) + floating(magic), so several strategies   |
//|     can share one account without sharing risk numbers           |
//|   * risk guards: daily loss breaker, drawdown kill switch,       |
//|     spread guard, lot cap, weekend / no-overnight flatten        |
//|   * signal-stage telemetry + trade / signal journals written to  |
//|     MetaQuotes Common\Files for the Trading X backend            |
//|                                                                  |
//|  Files (Common\Files, UTF-8, LF line ends, all times UTC ISO):   |
//|     tx_strategy_<magic>.json   live snapshot, rewritten ~15 s    |
//|     tx_signals_<magic>.csv     append-only open / close events   |
//|     tx_trades_<magic>.csv      append-only closed round trips    |
//|     tx_state_<magic>.txt       private restart state             |
//+------------------------------------------------------------------+
#ifndef __TX_CORE_MQH__
#define __TX_CORE_MQH__

#include <Trade\Trade.mqh>

#ifndef TX_STRATEGY_ID
#define TX_STRATEGY_ID "tx-unnamed"
#endif
#ifndef TX_STRATEGY_NAME
#define TX_STRATEGY_NAME "Unnamed Strategy"
#endif
#ifndef TX_FAMILY
#define TX_FAMILY "TREND"          // TREND | BREAKOUT | MEAN_REVERSION | MOMENTUM | GRID | MARTINGALE
#endif
#ifndef TX_RISK_CLASS
#define TX_RISK_CLASS "MEDIUM"     // LOW | MEDIUM | HIGH | EXTREME
#endif
#ifndef TX_DEFAULT_MAGIC
#define TX_DEFAULT_MAGIC 20263000
#endif
#ifndef TX_DEFAULT_FRIDAY_FLAT
#define TX_DEFAULT_FRIDAY_FLAT false   // swing strategies hold over the weekend like their originals; intraday ones set TX_DEFAULT_NO_OVERNIGHT
#endif
#ifndef TX_DEFAULT_NO_OVERNIGHT
#define TX_DEFAULT_NO_OVERNIGHT false
#endif
#ifndef TX_DEFAULT_MAX_DD
#define TX_DEFAULT_MAX_DD 20.0
#endif
#ifndef TX_DEFAULT_MAX_LOTS
#define TX_DEFAULT_MAX_LOTS 2.0
#endif
#ifndef TX_DEFAULT_SIZING
#define TX_DEFAULT_SIZING TX_SIZE_RISK_PCT
#endif
#ifndef TX_DEFAULT_FIXED_LOTS
#define TX_DEFAULT_FIXED_LOTS 0.10
#endif
#ifndef TX_DEFAULT_DAILY_LOSS
#define TX_DEFAULT_DAILY_LOSS 3.0
#endif
//--- Session schedule defaults, on the session clock (UTC in US winter = New York time + 5 h; see TxSessionMinutes).
//--- A strategy that carries its own schedule defines these before including this file.
#ifndef TX_DEFAULT_FLAT_HOUR
#define TX_DEFAULT_FLAT_HOUR 21           // daily flatten 21:30 = 16:30 New York
#endif
#ifndef TX_DEFAULT_FLAT_MIN
#define TX_DEFAULT_FLAT_MIN 30
#endif
#ifndef TX_DEFAULT_FRIDAY_FLAT_HOUR
#define TX_DEFAULT_FRIDAY_FLAT_HOUR 20    // Friday flatten 20:45 = 15:45 New York
#endif
#ifndef TX_DEFAULT_FRIDAY_FLAT_MIN
#define TX_DEFAULT_FRIDAY_FLAT_MIN 45
#endif
#ifndef TX_DEFAULT_ENTRY_STOP_MINUTES
#define TX_DEFAULT_ENTRY_STOP_MINUTES 60  // new entries stop this many minutes before a scheduled flatten
#endif
#ifndef TX_PENDING_WAIT_SEC
#define TX_PENDING_WAIT_SEC 30            // an unconfirmed live order request is looked up again, then forgotten
#endif

#define TX_CORE_VERSION "1.5.0"

enum ENUM_TX_RUN_MODE
{
   TX_RUN_AUTO   = 0, // Auto: real orders on demo/tester, shadow on REAL unless unlocked
   TX_RUN_SHADOW = 1, // Shadow: virtual fills only, never sends an order
   TX_RUN_LIVE   = 2  // Live: real orders (REAL accounts still need the unlock input)
};

enum ENUM_TX_SIZING
{
   TX_SIZE_FIXED    = 0, // Fixed lots
   TX_SIZE_RISK_PCT = 1  // Risk % of strategy equity by stop distance
};

enum ENUM_TX_STAGE
{
   TX_STAGE_IDLE        = 0, // nothing forming
   TX_STAGE_SETUP       = 1, // conditions partly met
   TX_STAGE_ARMED       = 2, // one step from the trigger
   TX_STAGE_IN_POSITION = 3, // holding
   TX_STAGE_COOLDOWN    = 4, // blocked by session / daily breaker
   TX_STAGE_HALTED      = 5  // kill switch engaged
};

//--- Inputs shared by every library EA ------------------------------
input group "=== TX Capital & Sizing ==="
input double           InpAllocatedCapital  = 10000.0;          // Capital allocated to this strategy (account ccy)
input ENUM_TX_SIZING   InpSizingMode        = TX_DEFAULT_SIZING; // Sizing mode
input double           InpFixedLots         = TX_DEFAULT_FIXED_LOTS; // Fixed lots / base lot for grid & martingale
input double           InpRiskPct           = 0.50;             // Risk % of strategy equity per trade
input double           InpMaxLots           = TX_DEFAULT_MAX_LOTS; // Hard cap on total lots held by this strategy

input group "=== TX Risk Guard ==="
input double           InpDailyLossPct      = TX_DEFAULT_DAILY_LOSS; // Daily loss breaker, % of day-start equity (0=off)
input double           InpMaxDrawdownPct    = TX_DEFAULT_MAX_DD; // Kill switch: flatten + halt at this drawdown % (0=off)
input bool             InpResetHalt         = false;            // Set true once to clear an engaged kill switch
input int              InpMaxSpreadPoints   = 0;                // Max entry spread in points (0=off)
input int              InpSlippagePoints    = 30;               // Max slippage in points

input group "=== TX Session (UTC in US winter; one hour earlier during US daylight saving) ==="
input bool             InpNoOvernight       = TX_DEFAULT_NO_OVERNIGHT; // Flatten every day before rollover (zero swap)
input int              InpFlatUtcHour       = TX_DEFAULT_FLAT_HOUR;    // Daily flatten hour (New York + 5 h)
input int              InpFlatUtcMin        = TX_DEFAULT_FLAT_MIN;     // Daily flatten minute
input bool             InpFridayFlat        = TX_DEFAULT_FRIDAY_FLAT;  // Flatten before the weekend
input int              InpFridayFlatUtcHour = TX_DEFAULT_FRIDAY_FLAT_HOUR; // Friday flatten hour (New York + 5 h)
input int              InpFridayFlatUtcMin  = TX_DEFAULT_FRIDAY_FLAT_MIN;  // Friday flatten minute
input int              InpEntryStopMinutes  = TX_DEFAULT_ENTRY_STOP_MINUTES; // New entries stop this many minutes before a flatten
input int              InpServerGmtWinter   = 2;                // Tester only: server GMT offset in winter (+1 in US DST)

input group "=== TX Safety & Isolation ==="
input ENUM_TX_RUN_MODE InpRunMode           = TX_RUN_AUTO;      // Run mode
input bool             InpAllowLiveTrading  = false;            // REAL-account unlock (a human must set this to true)
input long             InpAllowedAccount    = 0;                // Required broker login outside the tester
input string           InpAllowedServer     = "";               // Exact broker server of the bound login
input ulong            InpMagicNumber       = TX_DEFAULT_MAGIC; // Magic number, unique per strategy instance
input double           InpShadowCommission  = 7.0;              // Shadow mode round-turn commission per lot
input bool             InpShowHud           = true;             // Chart HUD

//--- Unified position record ----------------------------------------
struct TxPos
{
   ulong    ticket;   // live: position ticket, shadow: synthetic id
   int      dir;      // +1 long, -1 short
   double   lots;
   double   price;
   double   sl;
   double   tp;
   datetime time;     // open time, server clock
   double   profit;   // floating profit in account currency (without swap)
   double   swap;
   string   comment;
};

//--- Framework state ------------------------------------------------
CTrade        g_txTrade;
bool          g_txLive              = false;
bool          g_txHalted            = false;
string        g_txHaltReason        = "";
bool          g_txDayBlocked        = false;
TxPos         g_txBook[];
ulong         g_txNextShadowTicket  = 1;

double        g_txRealized          = 0.0;   // net realized (profit + swap + commission) since inception
double        g_txGrossProfit       = 0.0;
double        g_txGrossLoss         = 0.0;
int           g_txTrades            = 0;
int           g_txWins              = 0;
double        g_txPeakEquity        = 0.0;
double        g_txMaxDdPct          = 0.0;
double        g_txWorstFloating     = 0.0;   // most negative floating PnL ever seen
int           g_txMaxLayers         = 0;     // most simultaneous positions ever held

int           g_txDayKey            = 0;
double        g_txDayStartEquity    = 0.0;
double        g_txDayRealized       = 0.0;
int           g_txDayTrades         = 0;
int           g_txDayWins           = 0;

ENUM_TX_STAGE g_txStage             = TX_STAGE_IDLE;
double        g_txScore             = 0.0;
int           g_txBias              = 0;
double        g_txTriggerPrice      = 0.0;
string        g_txNote              = "";

string        g_txLastSignalAction  = "";
datetime      g_txLastSignalTime    = 0;
double        g_txLastSignalPrice   = 0.0;
string        g_txLastSignalReason  = "";
long          g_txSignalSeq         = 0;

datetime      g_txLastBarTime       = 0;
datetime      g_txLastTelemetry     = 0;
bool          g_txStatsDirty        = true;
struct TxPendingRequest
{
   ulong    order;           // order ticket of a live request the server accepted but has not confirmed yet
   ulong    closingTicket;   // 0 = an open, else the position the request closes
   datetime since;           // TimeLocal() when remembered (bounds the wait)
   datetime placedAt;        // TimeCurrent() when remembered (history window of the re-check)
   bool     warned;          // the "still working at the server" line was printed
};
TxPendingRequest g_txPending[];
datetime      g_txLastSwapDay       = 0;
datetime      g_txNextFlattenTry    = 0;
datetime      g_txNextCloseTry      = 0;      // live closes pause briefly after a rejected attempt
string        g_txLastBlockLog      = "";
int           g_txBlockLogDay       = 0;

bool          g_txInitDone          = false;   // TxInit() completed (guards TxDeinit after a failed OnInit)
datetime      g_txPrevBarTime       = 0;       // bar committed before the one being processed
datetime      g_txRetryBarTime      = 0;       // bar the per-bar logic is currently attempting
bool          g_txInBarPass         = false;   // the strategy ran its per-bar logic on this tick
bool          g_txBarMiss           = false;   // an indicator / price read failed during that pass
int           g_txBarActions        = 0;       // positions opened or closed since the bar was first attempted
int           g_txBarOpens          = 0;       // positions opened since the bar was first attempted
int           g_txBarRetries        = 0;
bool          g_txBarEntryDeferred  = false;   // an entry of this pass was refused for a passing reason (window / spread)
bool          g_txWaitEntry         = false;   // the bar is re-armed until entries are possible again (same bar only)
bool          g_txStageByCore       = false;   // the stage was set by the framework (halt / session flat)

#define TX_BAR_RETRY_MAX 120

//+------------------------------------------------------------------+
//| Small helpers                                                    |
//+------------------------------------------------------------------+
bool TxIsTester()
{
   return (MQLInfoInteger(MQL_TESTER) != 0 || MQLInfoInteger(MQL_OPTIMIZATION) != 0);
}

string TxJsonEscape(string s)
{
   StringReplace(s, "\\", "\\\\");
   StringReplace(s, "\"", "\\\"");
   StringReplace(s, "\r", " ");
   StringReplace(s, "\n", " ");
   StringReplace(s, "\t", " ");
   return s;
}

string TxCsvSafe(string s)
{
   StringReplace(s, ",", ";");
   StringReplace(s, "|", "/");
   StringReplace(s, "\r", " ");
   StringReplace(s, "\n", " ");
   return s;
}

string TxIso(const datetime t)
{
   if(t <= 0)
      return "";
   MqlDateTime d;
   TimeToStruct(t, d);
   return StringFormat("%04d-%02d-%02dT%02d:%02d:%02dZ", d.year, d.mon, d.day, d.hour, d.min, d.sec);
}

bool TxValid(const double v)
{
   return (v != EMPTY_VALUE && MathIsValidNumber(v));
}

//--- A data read failed while the strategy was running its per-bar logic. If that pass placed no
//--- order, TxOnTickBegin() re-arms the bar so the logic runs again on the next tick instead of
//--- losing the bar (typical right after a terminal restart, while indicators are still building).
void TxNoteMiss()
{
   if(g_txInBarPass)
      g_txBarMiss = true;
}

//--- An entry of the current per-bar pass was refused for a reason that passes (entry window closed, e.g. the
//--- weekly open, or a wide spread). TxOnTickBegin() re-arms the bar and TxIsNewBar() offers it once more as soon
//--- as entries are possible, as long as the same bar lasts: an H4 / D1 signal from Friday's close is then taken
//--- when the window opens on Monday instead of being dropped. Exits already ran in the first pass.
void TxDeferBarEntry()
{
   if(g_txInBarPass)
      g_txBarEntryDeferred = true;
}

//--- Indicator buffer value at a bar shift (EMPTY_VALUE when not ready)
double TxBuf(const int handle, const int buffer, const int shift)
{
   double v[1];
   if(handle == INVALID_HANDLE)
      return EMPTY_VALUE;
   if(CopyBuffer(handle, buffer, shift, 1, v) != 1)
   {
      TxNoteMiss();
      return EMPTY_VALUE;
   }
   return v[0];
}

double TxPriceOrMiss(const double v) { if(v <= 0.0) TxNoteMiss(); return v; }
double TxClose(const int shift)     { return TxPriceOrMiss(iClose(_Symbol, _Period, shift)); }
double TxOpenPrice(const int shift) { return TxPriceOrMiss(iOpen(_Symbol, _Period, shift)); }
double TxHigh(const int shift)      { return TxPriceOrMiss(iHigh(_Symbol, _Period, shift)); }
double TxLow(const int shift)       { return TxPriceOrMiss(iLow(_Symbol, _Period, shift)); }

//--- Highest high / lowest low over count bars starting at startShift (0.0 when not ready)
double TxHighest(const int count, const int startShift)
{
   int idx = iHighest(_Symbol, _Period, MODE_HIGH, count, startShift);
   return TxPriceOrMiss((idx < 0) ? 0.0 : iHigh(_Symbol, _Period, idx));
}

double TxLowest(const int count, const int startShift)
{
   int idx = iLowest(_Symbol, _Period, MODE_LOW, count, startShift);
   return TxPriceOrMiss((idx < 0) ? 0.0 : iLow(_Symbol, _Period, idx));
}

//--- a crossed above b between the previous closed bar (2) and the last closed bar (1)
bool TxCrossUp(const double a1, const double b1, const double a2, const double b2)   { return (a2 <= b2 && a1 > b1); }
bool TxCrossDown(const double a1, const double b1, const double a2, const double b2) { return (a2 >= b2 && a1 < b1); }

bool TxBarsReady(const int minBars)
{
   if(Bars(_Symbol, _Period) >= minBars)
      return true;
   TxNoteMiss();
   return false;
}

//--- Decimal places of the symbol's volume step (2 at least), so 0.001-step symbols are not rounded away
int TxVolDigits()
{
   double step = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_STEP);
   if(step <= 0.0)
      return 2;
   return (int)MathMax(2.0, MathCeil(-MathLog10(step) - 1e-9));
}
string TxLotsStr(const double lots) { return DoubleToString(lots, TxVolDigits()); }

double TxBid()    { return SymbolInfoDouble(_Symbol, SYMBOL_BID); }
double TxAsk()    { return SymbolInfoDouble(_Symbol, SYMBOL_ASK); }
double TxPoint()  { return SymbolInfoDouble(_Symbol, SYMBOL_POINT); }
int    TxDigits() { return (int)SymbolInfoInteger(_Symbol, SYMBOL_DIGITS); }

double TxNormPrice(const double price)
{
   double tick = SymbolInfoDouble(_Symbol, SYMBOL_TRADE_TICK_SIZE);
   if(tick > 0.0)
      return NormalizeDouble(MathRound(price / tick) * tick, TxDigits());
   return NormalizeDouble(price, TxDigits());
}

//--- Wilder (RMA) ATR computed from rates: matches TradingView ta.atr
double TxAtrRma(const int period, const int shift, const int warmupBars = 300)
{
   MqlRates r[];
   ArraySetAsSeries(r, false);
   int need = MathMax(period * 4, warmupBars);
   int got = CopyRates(_Symbol, _Period, shift, need, r);
   if(got < period + 1)
   {
      TxNoteMiss();
      return EMPTY_VALUE;
   }
   double atr = 0.0;
   for(int i = 0; i < got; i++)
   {
      double tr = r[i].high - r[i].low;
      if(i > 0)
      {
         double pc = r[i - 1].close;
         tr = MathMax(tr, MathMax(MathAbs(r[i].high - pc), MathAbs(r[i].low - pc)));
      }
      if(i < period)
      {
         atr += tr;
         if(i == period - 1)
            atr /= period;
      }
      else
         atr = (atr * (period - 1) + tr) / period;
   }
   return atr;
}

//+------------------------------------------------------------------+
//| Time                                                             |
//+------------------------------------------------------------------+
bool TxIsUsDst(const datetime t)
{
   MqlDateTime d;
   TimeToStruct(t, d);
   if(d.mon < 3 || d.mon > 11)
      return false;
   if(d.mon > 3 && d.mon < 11)
      return true;
   MqlDateTime first;
   TimeToStruct(t, first);
   first.day = 1; first.hour = 0; first.min = 0; first.sec = 0;
   MqlDateTime f;
   TimeToStruct(StructToTime(first), f);
   int firstSunday = 1 + ((7 - f.day_of_week) % 7);
   if(d.mon == 3)
      return (d.day >= firstSunday + 7);
   return (d.day < firstSunday);
}

//--- Server clock minus UTC, in seconds
int TxServerGmtOffsetSec()
{
   if(TxIsTester())
      return (InpServerGmtWinter + (TxIsUsDst(TimeCurrent()) ? 1 : 0)) * 3600;
   double diff = (double)((long)TimeTradeServer() - (long)TimeGMT());
   return (int)(MathRound(diff / 1800.0) * 1800.0);
}

datetime TxToUtc(const datetime serverTime)
{
   if(serverTime <= 0)
      return 0;
   return (datetime)((long)serverTime - TxServerGmtOffsetSec());
}

//--- UTC "now". The tester has no real GMT clock, so derive it from server time.
datetime TxUtcNow()
{
   if(!TxIsTester())
      return TimeGMT();
   return TxToUtc(TimeCurrent());
}

int TxUtcMinutesOfDay()
{
   MqlDateTime g;
   TimeToStruct(TxUtcNow(), g);
   return g.hour * 60 + g.min;
}

//--- UTC minute-of-day / yyyymmdd day key of a server-clock time (e.g. a bar open time)
int TxUtcMinutesOf(const datetime serverTime)
{
   MqlDateTime g;
   TimeToStruct(TxToUtc(serverTime), g);
   return g.hour * 60 + g.min;
}

int TxUtcDayKeyOf(const datetime serverTime)
{
   MqlDateTime g;
   TimeToStruct(TxToUtc(serverTime), g);
   return g.year * 10000 + g.mon * 100 + g.day;
}

int TxUtcDayKey() { return TxUtcDayKeyOf(TimeCurrent()); }

int TxUtcDayOfWeek()
{
   MqlDateTime g;
   TimeToStruct(TxUtcNow(), g);
   return g.day_of_week;
}

int TxServerDayKey()
{
   MqlDateTime s;
   TimeToStruct(TimeCurrent(), s);
   return s.year * 10000 + s.mon * 100 + s.day;
}

datetime TxServerDayStart()
{
   MqlDateTime s;
   TimeToStruct(TimeCurrent(), s);
   s.hour = 0; s.min = 0; s.sec = 0;
   return StructToTime(s);
}

//--- Minute of the UTC day on the US-winter clock. The rollover is 17:00 New York, i.e. 22:00 UTC in
//--- winter and 21:00 UTC during US daylight saving, so the whole session schedule moves one hour
//--- earlier in summer. Values run past 1440 in the last UTC hour of a summer day; the windows below
//--- only compare with >= / <, which keeps that correct.
int TxSessionMinutes()
{
   datetime now = TxUtcNow();
   MqlDateTime g;
   TimeToStruct(now, g);
   return g.hour * 60 + g.min + (TxIsUsDst(now) ? 60 : 0);
}

//--- The same session clock for a server-clock time, e.g. the close time of the bar a signal came from
int TxSessionMinutesOf(const datetime serverTime)
{
   datetime utc = TxToUtc(serverTime);
   MqlDateTime g;
   TimeToStruct(utc, g);
   return g.hour * 60 + g.min + (TxIsUsDst(utc) ? 60 : 0);
}

//--- True when every position must be flat (weekend guard / no-overnight)
bool TxInFlatWindow()
{
   int dow  = TxUtcDayOfWeek();
   int mins = TxSessionMinutes();
   if(InpFridayFlat)
   {
      if(dow == 6) return true;
      if(dow == 5 && mins >= InpFridayFlatUtcHour * 60 + InpFridayFlatUtcMin) return true;
      if(dow == 0 && mins < 22 * 60 + 5) return true;
   }
   if(InpNoOvernight)
   {
      if(dow == 6 || dow == 0) return true;
      if(mins >= InpFlatUtcHour * 60 + InpFlatUtcMin) return true;
      if(mins < 10) return true;
   }
   return false;
}

//--- New entries stop InpEntryStopMinutes (default one hour) before a scheduled flatten
bool TxEntryWindowOpen()
{
   if(TxInFlatWindow())
      return false;
   int dow  = TxUtcDayOfWeek();
   int mins = TxSessionMinutes();
   if(dow == 0 || dow == 6)
      return false;
   int stop = MathMax(0, InpEntryStopMinutes);
   if(InpFridayFlat && dow == 5 && mins >= InpFridayFlatUtcHour * 60 + InpFridayFlatUtcMin - stop)
      return false;
   if(InpNoOvernight && mins >= InpFlatUtcHour * 60 + InpFlatUtcMin - stop)
      return false;
   return true;
}

//--- False when the symbol has not quoted recently (market closed / feed down)
bool TxQuotesFresh()
{
   if(TxIsTester())
      return true;
   datetime last = (datetime)SymbolInfoInteger(_Symbol, SYMBOL_TIME);
   if(last <= 0)
      return false;
   return ((long)TimeTradeServer() - (long)last <= 180);
}

//+------------------------------------------------------------------+
//| Book queries                                                     |
//+------------------------------------------------------------------+
int TxCount(const int dir = 0)
{
   int n = 0;
   for(int i = 0; i < ArraySize(g_txBook); i++)
      if(dir == 0 || g_txBook[i].dir == dir) n++;
   return n;
}

double TxLots(const int dir = 0)
{
   double v = 0.0;
   for(int i = 0; i < ArraySize(g_txBook); i++)
      if(dir == 0 || g_txBook[i].dir == dir) v += g_txBook[i].lots;
   return v;
}

double TxFloating(const int dir = 0)
{
   double v = 0.0;
   for(int i = 0; i < ArraySize(g_txBook); i++)
      if(dir == 0 || g_txBook[i].dir == dir) v += g_txBook[i].profit + g_txBook[i].swap;
   return v;
}

//--- Volume-weighted average entry of one side (0 when flat)
double TxAvgPrice(const int dir)
{
   double lots = 0.0, sum = 0.0;
   for(int i = 0; i < ArraySize(g_txBook); i++)
   {
      if(g_txBook[i].dir != dir) continue;
      lots += g_txBook[i].lots;
      sum  += g_txBook[i].lots * g_txBook[i].price;
   }
   return (lots > 0.0) ? sum / lots : 0.0;
}

//--- Index of the most recently opened position of one side, 0 = either side (-1 when none)
int TxNewestIndex(const int dir)
{
   int best = -1;
   for(int i = 0; i < ArraySize(g_txBook); i++)
   {
      if(dir != 0 && g_txBook[i].dir != dir) continue;
      if(best < 0 || g_txBook[i].time > g_txBook[best].time
         || (g_txBook[i].time == g_txBook[best].time && g_txBook[i].ticket > g_txBook[best].ticket))
         best = i;
   }
   return best;
}

//--- Lowest (long) / highest (short) entry price: the worst-placed layer of an averaging basket
double TxExtremeEntry(const int dir)
{
   double v = 0.0;
   for(int i = 0; i < ArraySize(g_txBook); i++)
   {
      if(g_txBook[i].dir != dir) continue;
      if(v == 0.0) v = g_txBook[i].price;
      else if(dir > 0) v = MathMin(v, g_txBook[i].price);
      else v = MathMax(v, g_txBook[i].price);
   }
   return v;
}

//--- +1 only longs, -1 only shorts, 0 flat or hedged
int TxNetDirection()
{
   int l = TxCount(1), s = TxCount(-1);
   if(l > 0 && s == 0) return 1;
   if(s > 0 && l == 0) return -1;
   return 0;
}

//--- Strategy sub-ledger equity: allocated capital + realized + floating of this magic
double TxEquity()
{
   return InpAllocatedCapital + g_txRealized + TxFloating(0);
}

//+------------------------------------------------------------------+
//| Strategy-private numbers that must survive a restart (basket     |
//| step, trades taken today, ...). Stored as terminal global        |
//| variables named TX_<magic>_<key>.                                |
//+------------------------------------------------------------------+
string TxStateKey(const string key)
{
   return StringFormat("TX_%I64u_%s", InpMagicNumber, key);
}

void TxStateSet(const string key, const double value)
{
   GlobalVariableSet(TxStateKey(key), value);
   if(!TxIsTester())
      GlobalVariablesFlush();
}

double TxStateGet(const string key, const double fallback = 0.0)
{
   string name = TxStateKey(key);
   return GlobalVariableCheck(name) ? GlobalVariableGet(name) : fallback;
}

//+------------------------------------------------------------------+
//| Files: journals + persisted state (MetaQuotes Common\Files)      |
//+------------------------------------------------------------------+
string TxFileName(const string kind, const string ext)
{
   return StringFormat("tx_%s_%I64u.%s", kind, InpMagicNumber, ext);
}

//--- Write a whole file through a temp name so readers never see a half-written file
bool TxWriteFileAtomic(const string fileName, const string text)
{
   string tmp = fileName + ".tmp";
   int h = FileOpen(tmp, FILE_WRITE | FILE_BIN | FILE_ANSI | FILE_COMMON, '\t', CP_UTF8);
   if(h == INVALID_HANDLE)
      return false;
   FileWriteString(h, text);
   FileClose(h);
   return FileMove(tmp, FILE_COMMON, fileName, FILE_COMMON | FILE_REWRITE);
}

void TxAppendLine(const string fileName, const string header, const string line)
{
   if(TxIsTester())
      return;
   int h = FileOpen(fileName, FILE_READ | FILE_WRITE | FILE_BIN | FILE_ANSI | FILE_COMMON | FILE_SHARE_READ, '\t', CP_UTF8);
   if(h == INVALID_HANDLE)
      return;
   if(FileSize(h) == 0 && header != "")
      FileWriteString(h, header + "\n");
   FileSeek(h, 0, SEEK_END);
   FileWriteString(h, line + "\n");
   FileClose(h);
}

string TxRunModeLabel()
{
   if(TxIsTester()) return g_txLive ? "TESTER" : "TESTER_SHADOW";
   return g_txLive ? "LIVE" : "SHADOW";
}

//--- One row per fill. ticket identifies the position the fill opened or closed (the position ticket
//--- on a live account, the shadow book's own number otherwise), so a follower can pair them exactly.
void TxRecordSignal(const string action, const double price, const double lots,
                    const double sl, const double tp, const string reason, const ulong ticket = 0)
{
   g_txLastSignalAction = action;
   g_txLastSignalTime   = TxUtcNow();
   g_txLastSignalPrice  = price;
   g_txLastSignalReason = reason;
   g_txSignalSeq++;
   TxAppendLine(TxFileName("signals", "csv"),
                "utc,seq,strategy_id,magic,symbol,mode,action,price,lots,sl,tp,reason,ticket",
                StringFormat("%s,%I64d,%s,%I64u,%s,%s,%s,%s,%s,%s,%s,%s,%I64u",
                             TxIso(g_txLastSignalTime), g_txSignalSeq,
                             TX_STRATEGY_ID, InpMagicNumber, _Symbol, TxRunModeLabel(), action,
                             DoubleToString(price, TxDigits()), TxLotsStr(lots),
                             DoubleToString(sl, TxDigits()), DoubleToString(tp, TxDigits()), TxCsvSafe(reason), ticket));
}

void TxJournalTrade(const TxPos &p, const double exitPrice, const double gross, const double commission,
                    const double swap, const string reason, const datetime exitTime = 0)
{
   TxAppendLine(TxFileName("trades", "csv"),
                "exit_utc,strategy_id,magic,symbol,mode,ticket,side,lots,entry_utc,entry_price,exit_price,sl,tp,gross,commission,swap,net,reason",
                StringFormat("%s,%s,%I64u,%s,%s,%I64u,%s,%s,%s,%s,%s,%s,%s,%.2f,%.2f,%.2f,%.2f,%s",
                             TxIso(exitTime > 0 ? TxToUtc(exitTime) : TxUtcNow()), TX_STRATEGY_ID, InpMagicNumber, _Symbol,
                             TxRunModeLabel(), p.ticket, (p.dir > 0 ? "LONG" : "SHORT"), TxLotsStr(p.lots),
                             TxIso(TxToUtc(p.time)),
                             DoubleToString(p.price, TxDigits()), DoubleToString(exitPrice, TxDigits()),
                             DoubleToString(p.sl, TxDigits()), DoubleToString(p.tp, TxDigits()),
                             gross, commission, swap, gross + commission + swap, TxCsvSafe(reason)));
}

//--- Persisted state: kill switch, peaks, day anchors and (shadow mode) the virtual book
void TxSaveState()
{
   if(TxIsTester())
      return;
   string s = "v=1\n";
   s += StringFormat("mode=%s\n", g_txLive ? "LIVE" : "SHADOW");
   s += StringFormat("signal_seq=%I64d\n", g_txSignalSeq);
   // the last fill, so telemetry's last_signal survives a restart (it describes the journal, like the seq)
   if(g_txLastSignalAction != "")
      s += StringFormat("last_signal=%s|%I64d|%s|%s\n", g_txLastSignalAction, (long)g_txLastSignalTime,
                        DoubleToString(g_txLastSignalPrice, 8), TxCsvSafe(g_txLastSignalReason));
   s += StringFormat("halted=%d\n", g_txHalted ? 1 : 0);
   s += StringFormat("halt_reason=%s\n", TxCsvSafe(g_txHaltReason));
   s += StringFormat("peak=%.2f\n", g_txPeakEquity);
   s += StringFormat("max_dd=%.4f\n", g_txMaxDdPct);
   s += StringFormat("worst_floating=%.2f\n", g_txWorstFloating);
   s += StringFormat("max_layers=%d\n", g_txMaxLayers);
   s += StringFormat("day=%d\n", g_txDayKey);
   s += StringFormat("day_blocked=%d\n", g_txDayBlocked ? 1 : 0);
   s += StringFormat("day_start=%.2f\n", g_txDayStartEquity);
   // a bar whose pass is still waiting for its data, or for its entry window, is offered again after a restart
   bool pending = g_txInBarPass && ((g_txBarMiss && g_txBarActions == 0) || (g_txBarEntryDeferred && g_txBarOpens == 0));
   datetime lastBar = pending ? g_txPrevBarTime : g_txLastBarTime;
   s += StringFormat("last_bar=%I64d\n", (long)lastBar);
   // the published signal: a restart inside a bar keeps the radar instead of showing an empty stage
   s += StringFormat("sig=%d|%.1f|%d|%s|%s\n", (int)g_txStage, g_txScore, g_txBias,
                     DoubleToString(g_txTriggerPrice, 8), TxCsvSafe(g_txNote));
   if(!g_txLive)
   {
      s += StringFormat("swap_day=%I64d\n", (long)g_txLastSwapDay);
      s += StringFormat("realized=%.2f\n", g_txRealized);
      s += StringFormat("gross_profit=%.2f\n", g_txGrossProfit);
      s += StringFormat("gross_loss=%.2f\n", g_txGrossLoss);
      s += StringFormat("trades=%d\n", g_txTrades);
      s += StringFormat("wins=%d\n", g_txWins);
      s += StringFormat("day_realized=%.2f\n", g_txDayRealized);
      s += StringFormat("day_trades=%d\n", g_txDayTrades);
      s += StringFormat("day_wins=%d\n", g_txDayWins);
      s += StringFormat("next_ticket=%I64u\n", g_txNextShadowTicket);
      for(int i = 0; i < ArraySize(g_txBook); i++)
      {
         s += StringFormat("pos=%I64u|%d|%s|%s|%s|%s|%I64d|%.2f|%s\n",
                           g_txBook[i].ticket, g_txBook[i].dir, DoubleToString(g_txBook[i].lots, 4),
                           DoubleToString(g_txBook[i].price, 8), DoubleToString(g_txBook[i].sl, 8),
                           DoubleToString(g_txBook[i].tp, 8), (long)g_txBook[i].time,
                           g_txBook[i].swap, TxCsvSafe(g_txBook[i].comment));
      }
   }
   TxWriteFileAtomic(TxFileName("state", "txt"), s);
}

void TxLoadState()
{
   if(TxIsTester())
      return;
   string fn = TxFileName("state", "txt");
   if(!FileIsExist(fn, FILE_COMMON))
      return;
   int h = FileOpen(fn, FILE_READ | FILE_BIN | FILE_ANSI | FILE_COMMON | FILE_SHARE_READ, '\t', CP_UTF8);
   if(h == INVALID_HANDLE)
      return;
   int size = (int)FileSize(h);
   string all = (size > 0) ? FileReadString(h, size) : "";
   FileClose(h);
   StringReplace(all, "\r", "");
   string lines[];
   int n = StringSplit(all, '\n', lines);

   // a ledger written in the other run mode is not comparable: keep only the signal counter
   bool haveMode = false, savedLive = false;
   for(int i = 0; i < n; i++)
   {
      if(StringFind(lines[i], "mode=") == 0)
      {
         haveMode = true;
         savedLive = (StringSubstr(lines[i], 5) == "LIVE");
      }
   }
   bool sameMode = (haveMode && savedLive == g_txLive);
   if(haveMode && !sameMode)
      PrintFormat("[TX %s] run mode changed since the last session: risk statistics start fresh.", TX_STRATEGY_ID);

   for(int i = 0; i < n; i++)
   {
      int eq = StringFind(lines[i], "=");
      if(eq <= 0) continue;
      string k = StringSubstr(lines[i], 0, eq);
      string v = StringSubstr(lines[i], eq + 1);
      if(k == "signal_seq") { g_txSignalSeq = StringToInteger(v); continue; }
      if(k == "last_signal")
      {
         string ls[];
         int ln = StringSplit(v, '|', ls);
         if(ln >= 4)
         {
            g_txLastSignalAction = ls[0];
            g_txLastSignalTime   = (datetime)StringToInteger(ls[1]);
            g_txLastSignalPrice  = StringToDouble(ls[2]);
            g_txLastSignalReason = ls[3];
            for(int q = 4; q < ln; q++) g_txLastSignalReason += "|" + ls[q];
         }
         continue;
      }
      if(!sameMode) continue;

      if(k == "halted")              g_txHalted = (StringToInteger(v) != 0);
      else if(k == "halt_reason")    g_txHaltReason = v;
      else if(k == "peak")           g_txPeakEquity = StringToDouble(v);
      else if(k == "max_dd")         g_txMaxDdPct = StringToDouble(v);
      else if(k == "worst_floating") g_txWorstFloating = StringToDouble(v);
      else if(k == "max_layers")     g_txMaxLayers = (int)StringToInteger(v);
      else if(k == "day")            g_txDayKey = (int)StringToInteger(v);
      else if(k == "day_blocked")    g_txDayBlocked = (StringToInteger(v) != 0);
      else if(k == "day_start")      g_txDayStartEquity = StringToDouble(v);
      else if(k == "last_bar")       g_txLastBarTime = (datetime)StringToInteger(v);
      else if(k == "sig")
      {
         string sp[];
         int sn = StringSplit(v, '|', sp);
         int st = (sn >= 5) ? (int)StringToInteger(sp[0]) : -1;
         if(st >= (int)TX_STAGE_IDLE && st <= (int)TX_STAGE_HALTED)
         {
            g_txStage = (ENUM_TX_STAGE)st;
            g_txScore = StringToDouble(sp[1]);
            g_txBias = (int)StringToInteger(sp[2]);
            g_txTriggerPrice = StringToDouble(sp[3]);
            g_txNote = sp[4];
            for(int q = 5; q < sn; q++) g_txNote += "|" + sp[q];
            // a stage the framework had set (halt / session flat) is cleared by it again on the first tick outside
            if(g_txStage == TX_STAGE_COOLDOWN || g_txStage == TX_STAGE_HALTED)
               g_txStageByCore = true;
         }
      }
      if(g_txLive) continue;

      // shadow ledger
      if(k == "swap_day")            g_txLastSwapDay = (datetime)StringToInteger(v);
      else if(k == "realized")       g_txRealized = StringToDouble(v);
      else if(k == "gross_profit")   g_txGrossProfit = StringToDouble(v);
      else if(k == "gross_loss")     g_txGrossLoss = StringToDouble(v);
      else if(k == "trades")         g_txTrades = (int)StringToInteger(v);
      else if(k == "wins")           g_txWins = (int)StringToInteger(v);
      else if(k == "day_realized")   g_txDayRealized = StringToDouble(v);
      else if(k == "day_trades")     g_txDayTrades = (int)StringToInteger(v);
      else if(k == "day_wins")       g_txDayWins = (int)StringToInteger(v);
      else if(k == "next_ticket")    g_txNextShadowTicket = (ulong)StringToInteger(v);
      else if(k == "pos")
      {
         string parts[];
         int np = StringSplit(v, '|', parts);
         if(np < 8) continue;
         int m = ArraySize(g_txBook);
         ArrayResize(g_txBook, m + 1, 16);
         g_txBook[m].ticket  = (ulong)StringToInteger(parts[0]);
         g_txBook[m].dir     = (int)StringToInteger(parts[1]);
         g_txBook[m].lots    = StringToDouble(parts[2]);
         g_txBook[m].price   = StringToDouble(parts[3]);
         g_txBook[m].sl      = StringToDouble(parts[4]);
         g_txBook[m].tp      = StringToDouble(parts[5]);
         g_txBook[m].time    = (datetime)StringToInteger(parts[6]);
         g_txBook[m].swap    = StringToDouble(parts[7]);
         g_txBook[m].profit  = 0.0;
         g_txBook[m].comment = (np > 8) ? parts[8] : "";
      }
   }
   if(g_txNextShadowTicket < 1)
      g_txNextShadowTicket = 1;
}

//+------------------------------------------------------------------+
//| Live statistics from the deal history (matched by position id,   |
//| so SL/TP deals generated by the server are counted correctly)    |
//+------------------------------------------------------------------+
struct TxEntryPool
{
   double volume;
   double cost;
   double price;
   datetime opened;
};

struct TxExitPart
{
   double volume;
   double cost;
   double price;
   datetime opened;
};

// Consume entry commission/fees pro rata from the outstanding position. Both the dashboard
// and the exit-deal journal use this chronological allocation; INOUT first closes then reverses.
bool TxAllocateDeal(const ulong ticket, TxEntryPool &pool, TxExitPart &exit)
{
   ZeroMemory(exit);
   long side = HistoryDealGetInteger(ticket, DEAL_TYPE);
   if(side != DEAL_TYPE_BUY && side != DEAL_TYPE_SELL) return false;
   long entry = HistoryDealGetInteger(ticket, DEAL_ENTRY);
   double volume = HistoryDealGetDouble(ticket, DEAL_VOLUME);
   if(volume <= 0) return false;
   double cost = HistoryDealGetDouble(ticket, DEAL_COMMISSION) + HistoryDealGetDouble(ticket, DEAL_FEE);
   double price = HistoryDealGetDouble(ticket, DEAL_PRICE);
   datetime time = (datetime)HistoryDealGetInteger(ticket, DEAL_TIME);
   if(entry == DEAL_ENTRY_OUT || entry == DEAL_ENTRY_OUT_BY || entry == DEAL_ENTRY_INOUT)
   {
      exit.volume = entry == DEAL_ENTRY_INOUT ? MathMin(volume, pool.volume) : volume;
      double fraction = pool.volume > 0 ? MathMin(1.0, exit.volume / pool.volume) : 0.0;
      exit.cost = pool.cost * fraction + cost * exit.volume / volume;
      exit.price = pool.price;
      exit.opened = pool.opened;
      pool.cost *= 1.0 - fraction;
      pool.volume = MathMax(0.0, pool.volume - exit.volume);
      if(pool.volume < 1e-9) ZeroMemory(pool);
   }
   if(entry == DEAL_ENTRY_IN || entry == DEAL_ENTRY_INOUT)
   {
      double added = volume - exit.volume;
      if(added > 1e-9)
      {
         if(pool.volume == 0) pool.opened = time;
         pool.price = (pool.price * pool.volume + price * added) / (pool.volume + added);
         pool.volume += added;
         pool.cost += cost * added / volume;
      }
   }
   return exit.volume > 0;
}

void TxLoadLiveStats()
{
   double realized = 0.0, gp = 0.0, gl = 0.0, dayRealized = 0.0;
   int trades = 0, wins = 0, dayTrades = 0, dayWins = 0;
   if(!HistorySelect(0, TimeCurrent() + 86400))
      return;                                   // stays dirty: read again on the next tick
   g_txStatsDirty = false;
   int n = HistoryDealsTotal();
   long ids[];
   ArrayResize(ids, 0, 256);
   for(int i = 0; i < n; i++)
   {
      ulong tk = HistoryDealGetTicket(i);
      if(tk == 0) continue;
      if((ulong)HistoryDealGetInteger(tk, DEAL_MAGIC) != InpMagicNumber) continue;
      if(HistoryDealGetString(tk, DEAL_SYMBOL) != _Symbol) continue;
      long entry = HistoryDealGetInteger(tk, DEAL_ENTRY);
      if(entry != DEAL_ENTRY_IN && entry != DEAL_ENTRY_INOUT) continue;
      int m = ArraySize(ids);
      ArrayResize(ids, m + 1, 256);
      ids[m] = HistoryDealGetInteger(tk, DEAL_POSITION_ID);
   }
   int idCount = ArraySize(ids);
   if(idCount > 0)
   {
      ArraySort(ids);
      TxEntryPool pools[];
      ArrayResize(pools, idCount);
      for(int k = 0; k < idCount; ++k) ZeroMemory(pools[k]);
      datetime dayStart = TxServerDayStart();
      for(int i = 0; i < n; i++)
      {
         ulong tk = HistoryDealGetTicket(i);
         if(tk == 0) continue;
         if(HistoryDealGetString(tk, DEAL_SYMBOL) != _Symbol) continue;
         long pid = HistoryDealGetInteger(tk, DEAL_POSITION_ID);
         int at = ArrayBsearch(ids, pid);
         if(at < 0 || at >= idCount || ids[at] != pid) continue;
         double net = HistoryDealGetDouble(tk, DEAL_PROFIT) + HistoryDealGetDouble(tk, DEAL_SWAP)
                    + HistoryDealGetDouble(tk, DEAL_COMMISSION) + HistoryDealGetDouble(tk, DEAL_FEE);
         datetime dt = (datetime)HistoryDealGetInteger(tk, DEAL_TIME);
         realized += net;
         if(dt >= dayStart) dayRealized += net;
         TxExitPart exit;
         if(!TxAllocateDeal(tk, pools[at], exit)) continue;
         net = HistoryDealGetDouble(tk, DEAL_PROFIT) + HistoryDealGetDouble(tk, DEAL_SWAP) + exit.cost;
         trades++;
         if(net > 0.0) { wins++; gp += net; }
         else gl += -net;
         if(dt >= dayStart)
         {
            dayTrades++;
            if(net > 0.0) dayWins++;
         }
      }
   }
   g_txRealized = realized; g_txGrossProfit = gp; g_txGrossLoss = gl;
   g_txTrades = trades; g_txWins = wins;
   g_txDayRealized = dayRealized; g_txDayTrades = dayTrades; g_txDayWins = dayWins;
}

//+------------------------------------------------------------------+
//| Book refresh                                                     |
//+------------------------------------------------------------------+
double TxCalcProfit(const int dir, const double lots, const double entry, const double exitPrice)
{
   double profit = 0.0;
   if(OrderCalcProfit(dir > 0 ? ORDER_TYPE_BUY : ORDER_TYPE_SELL, _Symbol, lots, entry, exitPrice, profit))
      return profit;
   double tickSize  = SymbolInfoDouble(_Symbol, SYMBOL_TRADE_TICK_SIZE);
   double tickValue = SymbolInfoDouble(_Symbol, SYMBOL_TRADE_TICK_VALUE);
   if(tickSize <= 0.0) return 0.0;
   return (exitPrice - entry) * dir / tickSize * tickValue * lots;
}

//--- Account-currency value of a price move of `distance` for one lot, from the broker's own contract
//--- math. SYMBOL_TRADE_TICK_VALUE is only the fallback: some CFD symbols report a tick value that does
//--- not match their contract size, which would size positions several times too large.
double TxMoneyPerLot(const double distance)
{
   if(distance <= 0.0)
      return 0.0;
   double ref = TxBid();
   if(ref > 0.0)
   {
      // measure over a 1% move so that rounding to account-currency cents does not matter
      double span = MathMax(ref * 0.01, 100.0 * TxPoint());
      double profit = 0.0;
      if(OrderCalcProfit(ORDER_TYPE_BUY, _Symbol, 1.0, ref, ref + span, profit) && profit > 0.0)
         return profit / span * distance;
   }
   double tickSize  = SymbolInfoDouble(_Symbol, SYMBOL_TRADE_TICK_SIZE);
   double tickValue = SymbolInfoDouble(_Symbol, SYMBOL_TRADE_TICK_VALUE);
   if(tickSize <= 0.0 || tickValue <= 0.0)
      return 0.0;
   return distance / tickSize * tickValue;
}

void TxRefreshBook()
{
   if(g_txLive)
   {
      ArrayResize(g_txBook, 0, 16);
      int total = PositionsTotal();
      for(int i = 0; i < total; i++)
      {
         ulong tk = PositionGetTicket(i);
         if(tk == 0) continue;
         if(PositionGetString(POSITION_SYMBOL) != _Symbol) continue;
         if((ulong)PositionGetInteger(POSITION_MAGIC) != InpMagicNumber) continue;
         int n = ArraySize(g_txBook);
         ArrayResize(g_txBook, n + 1, 16);
         g_txBook[n].ticket  = tk;
         g_txBook[n].dir     = (PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY) ? 1 : -1;
         g_txBook[n].lots    = PositionGetDouble(POSITION_VOLUME);
         g_txBook[n].price   = PositionGetDouble(POSITION_PRICE_OPEN);
         g_txBook[n].sl      = PositionGetDouble(POSITION_SL);
         g_txBook[n].tp      = PositionGetDouble(POSITION_TP);
         g_txBook[n].time    = (datetime)PositionGetInteger(POSITION_TIME);
         g_txBook[n].profit  = PositionGetDouble(POSITION_PROFIT);
         g_txBook[n].swap    = PositionGetDouble(POSITION_SWAP);
         g_txBook[n].comment = PositionGetString(POSITION_COMMENT);
      }
      return;
   }
   double bid = TxBid(), ask = TxAsk();
   if(bid <= 0.0 || ask <= 0.0)
      return;
   for(int i = 0; i < ArraySize(g_txBook); i++)
      g_txBook[i].profit = TxCalcProfit(g_txBook[i].dir, g_txBook[i].lots, g_txBook[i].price,
                                        g_txBook[i].dir > 0 ? bid : ask);
}

//+------------------------------------------------------------------+
//| Entry gates                                                      |
//+------------------------------------------------------------------+
void TxLogBlockOnce(const string why)
{
   // every distinct reason is printed once per server day
   int day = TxServerDayKey();
   if(day != g_txBlockLogDay) { g_txBlockLogDay = day; g_txLastBlockLog = "|"; }
   if(StringFind(g_txLastBlockLog, "|" + why + "|") >= 0)
      return;
   g_txLastBlockLog += why + "|";
   PrintFormat("[TX %s] entries blocked: %s", TX_STRATEGY_ID, why);
}

bool TxSpreadOk()
{
   if(InpMaxSpreadPoints <= 0)
      return true;
   return (SymbolInfoInteger(_Symbol, SYMBOL_SPREAD) <= InpMaxSpreadPoints);
}

//--- All guards a strategy must pass before opening or adding a position (TxOpen enforces it too)
bool TxCanEnter()
{
   if(g_txLive && g_txStatsDirty) { TxLoadLiveStats(); if(g_txStatsDirty) { TxLogBlockOnce("waiting for deal history"); return false; } }
   if(g_txHalted)            { TxLogBlockOnce("kill switch engaged"); return false; }
   if(g_txDayBlocked)        { TxLogBlockOnce("daily loss breaker"); return false; }
   if(!TxEntryWindowOpen())  { TxLogBlockOnce("outside the entry window (session / weekend guard)"); TxDeferBarEntry(); return false; }
   if(!TxSpreadOk())         { TxLogBlockOnce("spread above InpMaxSpreadPoints"); TxDeferBarEntry(); return false; }
   if(g_txLive && !TxIsTester())
   {
      if(!TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) || !MQLInfoInteger(MQL_TRADE_ALLOWED))
      {
         TxLogBlockOnce("algo trading disabled in terminal or EA properties");
         return false;
      }
   }
   return true;
}

//+------------------------------------------------------------------+
//| Sizing                                                           |
//+------------------------------------------------------------------+
//--- Clamp to broker volume rules and to the room left under InpMaxLots (0 when nothing fits)
double TxNormalizeLots(const double rawLots)
{
   double minVol  = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_MIN);
   double maxVol  = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_MAX);
   double stepVol = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_STEP);
   if(stepVol <= 0.0) stepVol = 0.01;
   if(minVol <= 0.0)  minVol = stepVol;
   if(maxVol <= 0.0)  maxVol = 100.0;
   double room = InpMaxLots - TxLots(0);
   double cap  = MathMin(maxVol, room);
   if(cap < minVol - 1e-9 || rawLots <= 0.0)
      return 0.0;
   double v = MathMax(minVol, MathMin(cap, rawLots));
   v = MathFloor(v / stepVol + 1e-9) * stepVol;
   if(v < minVol) v = minVol;
   int volDigits = (int)MathMax(0.0, MathCeil(-MathLog10(stepVol) - 1e-9));
   return NormalizeDouble(v, volDigits);
}

//--- Lots that lose at most InpRiskPct of strategy equity if price travels stopDistance against us.
//--- Returns 0 (skip the trade) when even the minimum lot would exceed the configured risk budget.
double TxLotsForRisk(const double stopDistance)
{
   if(InpSizingMode == TX_SIZE_FIXED)
      return TxNormalizeLots(InpFixedLots);
   // risk-% sizing without a usable stop distance or contract value cannot be sized: skip the trade
   double lossPerLot = TxMoneyPerLot(stopDistance);
   if(stopDistance <= 0.0 || lossPerLot <= 0.0)
   {
      TxLogBlockOnce("no valid stop distance / contract value to size the position from");
      return 0.0;
   }
   double riskMoney  = MathMax(TxEquity(), 0.0) * InpRiskPct / 100.0;
   if(riskMoney <= 0.0)
      return 0.0;
   double raw = riskMoney / lossPerLot;
   double minVol = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_MIN);
   if(minVol <= 0.0) minVol = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_STEP);
   if(minVol <= 0.0) minVol = 0.01;
   if(raw < minVol - 1e-9 || minVol * lossPerLot > riskMoney + 1e-9)
   {
      TxLogBlockOnce("stop is too wide for the risk budget at the minimum lot");
      return 0.0;
   }
   return TxNormalizeLots(raw);
}

//--- Shadow margin estimation for one order (account currency)
double TxShadowCalcMargin(const int dir, const double lots, const double price)
{
   if(lots <= 0.0 || price <= 0.0) return 0.0;
   double margin = 0.0;
   ENUM_ORDER_TYPE ot = (dir > 0) ? ORDER_TYPE_BUY : ORDER_TYPE_SELL;
   if(OrderCalcMargin(ot, _Symbol, lots, price, margin) && margin > 0.0 && MathIsValidNumber(margin))
      return margin;
   long lev = AccountInfoInteger(ACCOUNT_LEVERAGE);
   if(lev <= 0) lev = 100;
   double notional = TxMoneyPerLot(price) * lots;
   return (notional > 0.0) ? (notional / (double)lev) : 0.0;
}

double TxShadowUsedMargin()
{
   double total = 0.0;
   for(int i = 0; i < ArraySize(g_txBook); i++)
      total += TxShadowCalcMargin(g_txBook[i].dir, g_txBook[i].lots, g_txBook[i].price);
   return total;
}

//--- Keep stops on the right side of the market and outside the broker's stop level
void TxSanitizeStops(const int dir, const double refPrice, double &sl, double &tp)
{
   double point   = TxPoint();
   double spread  = MathMax(0.0, TxAsk() - TxBid());
   double minDist = (double)SymbolInfoInteger(_Symbol, SYMBOL_TRADE_STOPS_LEVEL) * point + spread + point;
   if(sl > 0.0)
   {
      if(dir > 0 && sl > refPrice - minDist) sl = refPrice - minDist;
      if(dir < 0 && sl < refPrice + minDist) sl = refPrice + minDist;
      sl = TxNormPrice(sl);
   }
   if(tp > 0.0)
   {
      if(dir > 0 && tp < refPrice + minDist) tp = refPrice + minDist;
      if(dir < 0 && tp > refPrice - minDist) tp = refPrice - minDist;
      tp = TxNormPrice(tp);
   }
}

//+------------------------------------------------------------------+
//| Orders                                                           |
//+------------------------------------------------------------------+
void TxRemoveBookIndex(const int idx)
{
   int n = ArraySize(g_txBook);
   if(idx < 0 || idx >= n) return;
   for(int i = idx; i < n - 1; i++)
      g_txBook[i] = g_txBook[i + 1];
   ArrayResize(g_txBook, n - 1, 16);
}

void TxShadowSettle(const int idx, const double exitPrice, const string reason)
{
   if(idx < 0 || idx >= ArraySize(g_txBook)) return;
   TxPos p = g_txBook[idx];
   double gross = TxCalcProfit(p.dir, p.lots, p.price, exitPrice);
   double comm  = -InpShadowCommission * p.lots;
   double net   = gross + comm + p.swap;
   g_txRealized += net;
   g_txDayRealized += net;
   g_txTrades++;
   g_txDayTrades++;
   if(net > 0.0) { g_txWins++; g_txDayWins++; g_txGrossProfit += net; }
   else g_txGrossLoss += -net;
   TxJournalTrade(p, exitPrice, gross, comm, p.swap, reason);
   TxRecordSignal(p.dir > 0 ? "CLOSE_LONG" : "CLOSE_SHORT", exitPrice, p.lots, p.sl, p.tp, reason, p.ticket);
   TxRemoveBookIndex(idx);
}

//--- Live requests the server accepted without confirming them yet (TRADE_RETCODE_PLACED / partial fills).
//--- Nothing is sent again for a request in flight. A request the terminal cannot account for after
//--- TX_PENDING_WAIT_SEC (neither working at the server nor in its history) is looked up once more in a freshly
//--- selected recent history and then forgotten with one log line, so a lost answer never blocks a close (or the
//--- kill switch / session flatten) forever. A request still working at the server is waited for, up to
//--- 20 x TX_PENDING_WAIT_SEC: sending it again could not help and could double it.
void TxRememberOrder(const ulong order, const ulong closingTicket)
{
   if(order == 0) return;
   int n = ArraySize(g_txPending);
   ArrayResize(g_txPending, n + 1);
   g_txPending[n].order = order;
   g_txPending[n].closingTicket = closingTicket;
   g_txPending[n].since = TimeLocal();
   g_txPending[n].placedAt = TimeCurrent();
   g_txPending[n].warned = false;
}

//--- The order has left the active list and the history shows it in a final state
bool TxOrderFinal(const ulong order)
{
   if(!HistoryOrderSelect(order))
      return false;
   long state = HistoryOrderGetInteger(order, ORDER_STATE);
   return (state == ORDER_STATE_FILLED || state == ORDER_STATE_CANCELED ||
           state == ORDER_STATE_REJECTED || state == ORDER_STATE_EXPIRED);
}

//--- Select the recent history again (the terminal may not have loaded it) and look the order up there
bool TxOrderInRecentHistory(const ulong order, const datetime placedAt)
{
   datetime from = (placedAt > 3600) ? (datetime)((long)placedAt - 3600) : (datetime)0;
   if(!HistorySelect(from, TimeCurrent() + 86400))
      return false;
   for(int i = HistoryOrdersTotal() - 1; i >= 0; --i)
      if(HistoryOrderGetTicket(i) == order)
         return true;
   return false;
}

bool TxAwaitingOrder(const ulong closingTicket)
{
   bool waiting = false;
   for(int i = ArraySize(g_txPending) - 1; i >= 0; --i)
   {
      ulong order = g_txPending[i].order;
      bool active = OrderSelect(order);
      if(!active && TxOrderFinal(order))
      {
         ArrayRemove(g_txPending, i, 1);
         continue;
      }
      long age = (long)TimeLocal() - (long)g_txPending[i].since;
      string what = (g_txPending[i].closingTicket == 0) ? "open"
                    : StringFormat("close of #%I64u", g_txPending[i].closingTicket);
      if(age >= TX_PENDING_WAIT_SEC)
      {
         if(!active)
         {
            bool known = TxOrderInRecentHistory(order, g_txPending[i].placedAt);
            if(!known)
               PrintFormat("[TX %s] order %I64u (%s) unconfirmed after %I64d s and not in the history: marker dropped",
                           TX_STRATEGY_ID, order, what, age);
            g_txStatsDirty = true;
            ArrayRemove(g_txPending, i, 1);
            continue;
         }
         if(age >= 20L * TX_PENDING_WAIT_SEC)
         {
            PrintFormat("[TX %s] order %I64u (%s) still working at the server after %I64d s: marker dropped",
                        TX_STRATEGY_ID, order, what, age);
            g_txStatsDirty = true;
            ArrayRemove(g_txPending, i, 1);
            continue;
         }
         if(!g_txPending[i].warned)
         {
            g_txPending[i].warned = true;
            PrintFormat("[TX %s] order %I64u (%s) still working at the server after %I64d s: waiting for it",
                        TX_STRATEGY_ID, order, what, age);
         }
      }
      if(g_txPending[i].closingTicket == closingTicket) waiting = true;
   }
   return waiting;
}

//--- Open one position at market. Enforces TxCanEnter(). reason becomes the order comment (31 chars max).
//--- sl / tp are absolute prices, 0 = none. Returns false when blocked or rejected.
bool TxOpen(const int dir, const double rawLots, double sl, double tp, const string reason)
{
   if(dir == 0 || !TxCanEnter())
      return false;
   double lots = TxNormalizeLots(rawLots);
   if(lots <= 0.0)
   {
      TxLogBlockOnce("lot cap reached or lots below broker minimum");
      return false;
   }
   double ask = TxAsk(), bid = TxBid();
   if(ask <= 0.0 || bid <= 0.0)
      return false;
   double price = (dir > 0) ? ask : bid;
   TxSanitizeStops(dir, price, sl, tp);
   // Enforce risk budget AFTER stop sanitization so broker min-stop / spread widening never oversizes the trade
   if(InpSizingMode == TX_SIZE_RISK_PCT && sl > 0.0)
   {
      double actualStopDist = MathAbs(price - sl);
      double maxRiskLots = TxLotsForRisk(actualStopDist);
      if(maxRiskLots <= 0.0)
      {
         TxLogBlockOnce("sanitized stop exceeds risk budget at minimum lot");
         return false;
      }
      if(maxRiskLots < lots - 1e-9)
         lots = maxRiskLots;
   }
   string comment = StringSubstr(reason, 0, 31);

   if(g_txLive)
   {
      if(TxAwaitingOrder(0))
      {
         TxLogBlockOnce("an earlier open request is not confirmed yet");
         return false;
      }
      bool sent = (dir > 0) ? g_txTrade.Buy(lots, _Symbol, 0.0, sl, tp, comment)
                            : g_txTrade.Sell(lots, _Symbol, 0.0, sl, tp, comment);
      uint rc = g_txTrade.ResultRetcode();
      if(!sent || (rc != TRADE_RETCODE_DONE && rc != TRADE_RETCODE_PLACED && rc != TRADE_RETCODE_DONE_PARTIAL))
      {
         PrintFormat("[TX %s] open %s %.2f failed: retcode=%u %s", TX_STRATEGY_ID, dir > 0 ? "LONG" : "SHORT",
                     lots, rc, g_txTrade.ResultRetcodeDescription());
         return false;
      }
      if(rc == TRADE_RETCODE_PLACED || rc == TRADE_RETCODE_DONE_PARTIAL)
         TxRememberOrder(g_txTrade.ResultOrder(), 0);
      if(rc == TRADE_RETCODE_PLACED || g_txTrade.ResultVolume() <= 0.0)
      {
         g_txBarActions++;
         g_txBarOpens++;
         return true;  // accepted request; DEAL_ADD publishes the eventual fill and its actual volume
      }
      lots = g_txTrade.ResultVolume();
      if(g_txTrade.ResultPrice() > 0.0)
         price = g_txTrade.ResultPrice();
      g_txStatsDirty = true;
   }
   else
   {
      // Enforce virtual free margin so Shadow mode cannot accumulate unbounded exposure beyond allocated equity
      double eq = TxEquity();
      double reqMargin = TxShadowCalcMargin(dir, lots, price);
      double freeMargin = eq - TxShadowUsedMargin();
      if(eq <= 0.0 || (reqMargin > 0.0 && freeMargin < reqMargin - 1e-6))
      {
         TxLogBlockOnce("shadow insufficient free margin");
         return false;
      }
      int n = ArraySize(g_txBook);
      ArrayResize(g_txBook, n + 1, 16);
      g_txBook[n].ticket  = g_txNextShadowTicket++;
      g_txBook[n].dir     = dir;
      g_txBook[n].lots    = lots;
      g_txBook[n].price   = price;
      g_txBook[n].sl      = sl;
      g_txBook[n].tp      = tp;
      g_txBook[n].time    = TimeCurrent();
      g_txBook[n].profit  = 0.0;
      g_txBook[n].swap    = 0.0;
      g_txBook[n].comment = comment;
   }
   g_txBarActions++;
   g_txBarOpens++;
   ulong tk = g_txLive ? g_txTrade.ResultOrder() : 0;   // hedging: a position carries its opening order's ticket
   if(!g_txLive)
      TxRecordSignal(dir > 0 ? "OPEN_LONG" : "OPEN_SHORT", price, lots, sl, tp, reason, g_txNextShadowTicket - 1);
   if(g_txLive && tk != 0
      && (ENUM_ACCOUNT_MARGIN_MODE)AccountInfoInteger(ACCOUNT_MARGIN_MODE) == ACCOUNT_MARGIN_MODE_RETAIL_HEDGING)
   {
      // Book the deal from the server's answer instead of re-reading the terminal: right after a deal its
      // position list can still miss the new position, or still show one that was just closed, and the
      // strategy would act on that within the same bar. The next tick reads the real list.
      bool listed = false;
      for(int i = 0; i < ArraySize(g_txBook) && !listed; i++)
         if(g_txBook[i].ticket == tk) listed = true;
      if(!listed)
      {
         int n = ArraySize(g_txBook);
         ArrayResize(g_txBook, n + 1, 16);
         g_txBook[n].ticket  = tk;
         g_txBook[n].dir     = dir;
         g_txBook[n].lots    = (g_txTrade.ResultVolume() > 0.0) ? g_txTrade.ResultVolume() : lots;
         g_txBook[n].price   = price;
         g_txBook[n].sl      = sl;
         g_txBook[n].tp      = tp;
         g_txBook[n].time    = TimeCurrent();
         g_txBook[n].profit  = 0.0;
         g_txBook[n].swap    = 0.0;
         g_txBook[n].comment = comment;
      }
   }
   else
      TxRefreshBook();
   if(TxCount(0) > g_txMaxLayers) g_txMaxLayers = TxCount(0);
   TxSaveState();
   return true;
}

bool TxBuy(const double lots, const double sl, const double tp, const string reason)  { return TxOpen(1, lots, sl, tp, reason); }
bool TxSell(const double lots, const double sl, const double tp, const string reason) { return TxOpen(-1, lots, sl, tp, reason); }

//--- Close one book entry by index. On success the entry is removed and later entries shift down.
bool TxCloseIndex(const int idx, const string reason)
{
   if(idx < 0 || idx >= ArraySize(g_txBook))
      return false;
   if(g_txLive)
   {
      if(TimeLocal() < g_txNextCloseTry)
         return false;                          // a close was just rejected: do not hammer the server every tick
      TxPos p = g_txBook[idx];
      if(TxAwaitingOrder(p.ticket)) return false;
      // re-verify before (re)sending: a position that is already gone (its stop, an earlier close whose answer
      // was lost, a manual close) is never closed twice. The next book refresh drops it.
      if(!PositionSelectByTicket(p.ticket))
      {
         PrintFormat("[TX %s] close of #%I64u not sent: the terminal does not list the position (already closed?)",
                     TX_STRATEGY_ID, p.ticket);
         g_txStatsDirty = true;
         return false;
      }
      bool sent = g_txTrade.PositionClose(p.ticket, (ulong)InpSlippagePoints);
      uint rc = g_txTrade.ResultRetcode();
      if(!sent || (rc != TRADE_RETCODE_DONE && rc != TRADE_RETCODE_DONE_PARTIAL && rc != TRADE_RETCODE_PLACED))
      {
         PrintFormat("[TX %s] close ticket=%I64u failed: retcode=%u %s", TX_STRATEGY_ID, p.ticket,
                     g_txTrade.ResultRetcode(), g_txTrade.ResultRetcodeDescription());
         if(!TxIsTester())
            g_txNextCloseTry = TimeLocal() + 5;
         return false;
      }
      if(rc == TRADE_RETCODE_PLACED || rc == TRADE_RETCODE_DONE_PARTIAL)
         TxRememberOrder(g_txTrade.ResultOrder(), p.ticket);
      if(rc == TRADE_RETCODE_PLACED || g_txTrade.ResultVolume() <= 0.0) return false;
      if(g_txTrade.ResultVolume() < p.lots - 1e-9)
      {
         g_txBook[idx].lots = p.lots - g_txTrade.ResultVolume();
         g_txStatsDirty = true;
         g_txBarActions++;
         return false;  // outstanding volume remains open
      }
      TxRemoveBookIndex(idx);
      g_txStatsDirty = true;
      g_txBarActions++;
      return true;
   }
   double exitPrice = (g_txBook[idx].dir > 0) ? TxBid() : TxAsk();
   if(exitPrice <= 0.0)
      return false;
   TxShadowSettle(idx, exitPrice, reason);
   g_txBarActions++;
   return true;
}

//--- Close every position (dirFilter 0) or one side (+1 / -1). Returns how many were closed.
int TxCloseAll(const int dirFilter, const string reason)
{
   int closed = 0;
   for(int i = ArraySize(g_txBook) - 1; i >= 0; i--)
   {
      if(dirFilter != 0 && g_txBook[i].dir != dirFilter) continue;
      if(TxCloseIndex(i, reason)) closed++;
   }
   if(closed > 0)
   {
      // live: the closed entries are already off the book, and re-reading the terminal now could bring
      // one back that it has not dropped yet. The next tick refreshes the book.
      if(!g_txLive) TxRefreshBook();
      TxSaveState();
   }
   return closed;
}

//--- Move the stops of one book entry (0 keeps that side unchanged)
bool TxModifyIndex(const int idx, double sl, double tp)
{
   if(idx < 0 || idx >= ArraySize(g_txBook))
      return false;
   // only a side the caller asked to move is checked against the market: the other one stays as it is
   double reqSl = sl, reqTp = tp;
   double refPrice = (g_txBook[idx].dir > 0) ? TxBid() : TxAsk();
   TxSanitizeStops(g_txBook[idx].dir, refPrice, reqSl, reqTp);
   sl = (sl > 0.0) ? reqSl : g_txBook[idx].sl;
   tp = (tp > 0.0) ? reqTp : g_txBook[idx].tp;
   if(MathAbs(sl - g_txBook[idx].sl) < TxPoint() * 0.5 && MathAbs(tp - g_txBook[idx].tp) < TxPoint() * 0.5)
      return true;
   if(g_txLive)
   {
      bool sent = g_txTrade.PositionModify(g_txBook[idx].ticket, sl, tp);
      uint rc = g_txTrade.ResultRetcode();
      if(!sent || (rc != TRADE_RETCODE_DONE && rc != TRADE_RETCODE_NO_CHANGES))
      {
         PrintFormat("[TX %s] modify ticket=%I64u failed: retcode=%u %s", TX_STRATEGY_ID, g_txBook[idx].ticket,
                     rc, g_txTrade.ResultRetcodeDescription());
         return false;
      }
      if(rc == TRADE_RETCODE_NO_CHANGES &&
         (!PositionSelectByTicket(g_txBook[idx].ticket) || MathAbs(PositionGetDouble(POSITION_SL) - sl) >= TxPoint() * 0.5 ||
          MathAbs(PositionGetDouble(POSITION_TP) - tp) >= TxPoint() * 0.5)) return false;
   }
   g_txBook[idx].sl = sl;
   g_txBook[idx].tp = tp;
   return true;
}

//--- Trail the stop of every position of one side to newSl, never loosening it
void TxTrailStops(const int dir, const double newSl)
{
   if(newSl <= 0.0) return;
   if(dir > 0 && newSl >= TxBid()) return;
   if(dir < 0 && newSl <= TxAsk()) return;
   // judge the level the broker will actually accept: close to the market a stop is pulled back to the
   // minimum distance, and that must never end up behind the stop already in place
   double sl = newSl, noTp = 0.0;
   TxSanitizeStops(dir, dir > 0 ? TxBid() : TxAsk(), sl, noTp);
   if(sl <= 0.0) return;
   bool changed = false;
   for(int i = 0; i < ArraySize(g_txBook); i++)
   {
      if(g_txBook[i].dir != dir) continue;
      double cur = g_txBook[i].sl;
      bool better = (dir > 0) ? (cur <= 0.0 || sl > cur + TxPoint()) : (cur <= 0.0 || sl < cur - TxPoint());
      if(!better) continue;
      if(TxModifyIndex(i, sl, 0.0)) changed = true;
   }
   if(changed && !g_txLive) TxSaveState();
}

//--- Forced flatten used by the kill switch and the session guard; throttled after a failed attempt
void TxForceFlat(const string reason)
{
   int before = TxCount(0);
   if(before == 0)
      return;
   if(TimeLocal() < g_txNextFlattenTry)
      return;
   int closed = TxCloseAll(0, reason);
   if(closed < before)
      g_txNextFlattenTry = TimeLocal() + 20;
}

//+------------------------------------------------------------------+
//| Shadow-mode stops and swap                                       |
//+------------------------------------------------------------------+
void TxShadowProcessStops()
{
   double bid = TxBid(), ask = TxAsk();
   if(bid <= 0.0 || ask <= 0.0)
      return;
   bool changed = false;
   for(int i = ArraySize(g_txBook) - 1; i >= 0; i--)
   {
      if(g_txBook[i].dir > 0)
      {
         if(g_txBook[i].sl > 0.0 && bid <= g_txBook[i].sl)       { TxShadowSettle(i, bid, "SL"); changed = true; }
         else if(g_txBook[i].tp > 0.0 && bid >= g_txBook[i].tp)  { TxShadowSettle(i, g_txBook[i].tp, "TP"); changed = true; }
      }
      else
      {
         if(g_txBook[i].sl > 0.0 && ask >= g_txBook[i].sl)       { TxShadowSettle(i, ask, "SL"); changed = true; }
         else if(g_txBook[i].tp > 0.0 && ask <= g_txBook[i].tp)  { TxShadowSettle(i, g_txBook[i].tp, "TP"); changed = true; }
      }
   }
   // Shadow margin-level stop-out simulation (liquidates worst-losing position first until margin level recovers)
   if(ArraySize(g_txBook) > 0)
   {
      TxRefreshBook();
      double soLevel = AccountInfoDouble(ACCOUNT_MARGIN_SO_SO);
      long   soMode  = AccountInfoInteger(ACCOUNT_MARGIN_SO_MODE);
      if(soLevel <= 0.0 && soMode != ACCOUNT_STOPOUT_MODE_MONEY) soLevel = 50.0;
      while(ArraySize(g_txBook) > 0)
      {
         double eq = TxEquity();
         double usedMargin = TxShadowUsedMargin();
         bool stopOut = false;
         if(eq <= 0.0)
            stopOut = true;
         else if(usedMargin > 0.0)
         {
            if(soMode == ACCOUNT_STOPOUT_MODE_MONEY)
               stopOut = (eq <= soLevel);
            else
               stopOut = ((eq / usedMargin) * 100.0 <= soLevel);
         }
         if(!stopOut) break;
         int worstIdx = 0;
         double worstPnl = g_txBook[0].profit + g_txBook[0].swap;
         for(int j = 1; j < ArraySize(g_txBook); j++)
         {
            double pnl = g_txBook[j].profit + g_txBook[j].swap;
            if(pnl < worstPnl) { worstPnl = pnl; worstIdx = j; }
         }
         double exitPx = (g_txBook[worstIdx].dir > 0) ? bid : ask;
         TxShadowSettle(worstIdx, exitPx, "STOP_OUT");
         changed = true;
         TxRefreshBook();
      }
   }
   if(changed) TxSaveState();
}

//--- Charge broker swap on the virtual book for every server-day rollover crossed
//--- (triple on the broker's 3-day rollover weekday, nothing for Saturday / Sunday)
void TxShadowApplySwap()
{
   datetime dayStart = TxServerDayStart();
   if(g_txLastSwapDay == 0) { g_txLastSwapDay = dayStart; return; }
   if(dayStart <= g_txLastSwapDay) return;
   int book = ArraySize(g_txBook);
   if(book > 0)
   {
      long   mode      = SymbolInfoInteger(_Symbol, SYMBOL_SWAP_MODE);
      double swapLong  = SymbolInfoDouble(_Symbol, SYMBOL_SWAP_LONG);
      double swapShort = SymbolInfoDouble(_Symbol, SYMBOL_SWAP_SHORT);
      int    tripleDow = (int)SymbolInfoInteger(_Symbol, SYMBOL_SWAP_ROLLOVER3DAYS);
      double mid       = (TxBid() + TxAsk()) / 2.0;
      double pointMoney = TxMoneyPerLot(TxPoint());     // one point, one lot, account currency
      double midMoney   = TxMoneyPerLot(mid);           // notional of one lot at the current price
      for(datetime d = g_txLastSwapDay; d < dayStart; d += 86400)
      {
         MqlDateTime ds;
         TimeToStruct(d, ds);
         if(ds.day_of_week == 0 || ds.day_of_week == 6) continue;
         int mult = (ds.day_of_week == tripleDow) ? 3 : 1;
         for(int i = 0; i < book; i++)
         {
            if(g_txBook[i].time >= d + 86400) continue; // opened after this rollover
            double rate = (g_txBook[i].dir > 0) ? swapLong : swapShort;
            double perLot = 0.0;
            if(mode == SYMBOL_SWAP_MODE_POINTS)
               perLot = rate * pointMoney;
            else if(mode == SYMBOL_SWAP_MODE_CURRENCY_DEPOSIT || mode == SYMBOL_SWAP_MODE_CURRENCY_SYMBOL
                    || mode == SYMBOL_SWAP_MODE_CURRENCY_MARGIN)
               perLot = rate; // symbol / margin currency treated as deposit currency (approximation)
            else if(mode == SYMBOL_SWAP_MODE_INTEREST_CURRENT)
               perLot = midMoney * rate / 100.0 / 360.0;
            else if(mode == SYMBOL_SWAP_MODE_INTEREST_OPEN)
               perLot = TxMoneyPerLot(g_txBook[i].price) * rate / 100.0 / 360.0;
            g_txBook[i].swap += perLot * g_txBook[i].lots * mult;
         }
      }
   }
   g_txLastSwapDay = dayStart;
   TxSaveState();
}

//+------------------------------------------------------------------+
//| Risk bookkeeping                                                 |
//+------------------------------------------------------------------+
void TxRollDay()
{
   int key = TxServerDayKey();
   if(key == g_txDayKey)
      return;
   g_txDayKey = key;
   g_txDayStartEquity = TxEquity();
   g_txDayBlocked = false;
   if(!g_txLive)
   {
      g_txDayRealized = 0.0;
      g_txDayTrades = 0;
      g_txDayWins = 0;
   }
   else
      g_txStatsDirty = true;
   TxSaveState();
}

void TxUpdateRisk()
{
   double eq = TxEquity();
   double fl = TxFloating(0);
   if(fl < g_txWorstFloating) g_txWorstFloating = fl;
   if(g_txPeakEquity <= 0.0) g_txPeakEquity = MathMax(InpAllocatedCapital, eq);
   if(eq > g_txPeakEquity) g_txPeakEquity = eq;
   double dd = (g_txPeakEquity > 0.0) ? (g_txPeakEquity - eq) / g_txPeakEquity * 100.0 : 0.0;
   if(dd > g_txMaxDdPct) g_txMaxDdPct = dd;

   if(!g_txHalted && InpMaxDrawdownPct > 0.0 && dd >= InpMaxDrawdownPct)
   {
      g_txHalted = true;
      g_txHaltReason = StringFormat("drawdown %.2f%% >= %.2f%%", dd, InpMaxDrawdownPct);
      PrintFormat("[TX %s] KILL SWITCH: %s. Flattening and halting.", TX_STRATEGY_ID, g_txHaltReason);
      TxSaveState();
   }
   if(!g_txDayBlocked && InpDailyLossPct > 0.0 && g_txDayStartEquity > 0.0)
   {
      double dayPct = (eq - g_txDayStartEquity) / g_txDayStartEquity * 100.0;
      if(dayPct <= -InpDailyLossPct)
      {
         g_txDayBlocked = true;
         PrintFormat("[TX %s] daily loss breaker: %.2f%% today, no new entries until tomorrow.", TX_STRATEGY_ID, dayPct);
         TxSaveState();
      }
   }
}

//+------------------------------------------------------------------+
//| Signal stage (what the Trading X signal radar shows)             |
//+------------------------------------------------------------------+
//--- stage: where the setup is in its life cycle; score 0..100: how close to the trigger;
//--- bias: +1 long / -1 short / 0 neutral; triggerPrice: level that would fire the entry (0 = n/a)
void TxSignal(const ENUM_TX_STAGE stage, const double score, const int bias, const double triggerPrice, const string note)
{
   g_txStage = stage;
   g_txScore = MathMax(0.0, MathMin(100.0, score));
   g_txBias = bias;
   g_txTriggerPrice = triggerPrice;
   g_txNote = note;
}

void TxSignalHolding(const string note)
{
   TxSignal(TX_STAGE_IN_POSITION, 100.0, TxNetDirection(), 0.0, note);
}

//--- Keeps the published stage in step with the book between bars (e.g. after an intrabar SL / TP,
//--- which the strategy itself only notices on its next bar)
void TxReconcileStage()
{
   if(g_txHalted)
   {
      g_txStage = TX_STAGE_HALTED;
      return;
   }
   int n = TxCount(0);
   if(n > 0 && g_txStage != TX_STAGE_IN_POSITION)
   {
      g_txStage = TX_STAGE_IN_POSITION;
      g_txScore = 100.0;
      g_txBias = TxNetDirection();
      g_txTriggerPrice = 0.0;
   }
   else if(n == 0 && g_txStage == TX_STAGE_IN_POSITION)
   {
      g_txStage = TX_STAGE_IDLE;
      g_txScore = 0.0;
      g_txBias = 0;
      g_txTriggerPrice = 0.0;
      g_txNote = "flat";
   }
}

string TxStageLabel()
{
   switch(g_txStage)
   {
      case TX_STAGE_SETUP:       return "SETUP";
      case TX_STAGE_ARMED:       return "ARMED";
      case TX_STAGE_IN_POSITION: return "IN_POSITION";
      case TX_STAGE_COOLDOWN:    return "COOLDOWN";
      case TX_STAGE_HALTED:      return "HALTED";
   }
   return "IDLE";
}

string TxAccountModeLabel()
{
   ENUM_ACCOUNT_TRADE_MODE m = (ENUM_ACCOUNT_TRADE_MODE)AccountInfoInteger(ACCOUNT_TRADE_MODE);
   if(m == ACCOUNT_TRADE_MODE_DEMO) return "DEMO";
   if(m == ACCOUNT_TRADE_MODE_CONTEST) return "CONTEST";
   return "REAL";
}

string TxTimeframeLabel()
{
   string s = EnumToString((ENUM_TIMEFRAMES)_Period);
   StringReplace(s, "PERIOD_", "");
   return s;
}

//+------------------------------------------------------------------+
//| Telemetry JSON                                                   |
//+------------------------------------------------------------------+
void TxWriteTelemetry()
{
   if(TxIsTester())
      return;
   g_txLastTelemetry = TimeLocal();
   TxReconcileStage();
   int dir = TxNetDirection();
   int nl = TxCount(1), ns = TxCount(-1);
   double eq = TxEquity();
   double pf = (g_txGrossLoss > 0.0) ? g_txGrossProfit / g_txGrossLoss : (g_txGrossProfit > 0.0 ? 99.0 : 0.0);
   double wr = (g_txTrades > 0) ? 100.0 * g_txWins / g_txTrades : 0.0;
   double dayPnl = eq - g_txDayStartEquity;
   double dd = (g_txPeakEquity > 0.0) ? MathMax(0.0, (g_txPeakEquity - eq) / g_txPeakEquity * 100.0) : 0.0;
   string posSide = (nl > 0 && ns > 0) ? "HEDGED" : (dir > 0 ? "LONG" : (dir < 0 ? "SHORT" : "FLAT"));
   int side = (dir != 0) ? dir : (nl >= ns ? 1 : -1);
   int newest = TxNewestIndex(0);

   string j = "{\n";
   j += StringFormat("  \"schema\": 1,\n  \"core_version\": \"%s\",\n", TX_CORE_VERSION);
   j += StringFormat("  \"strategy_id\": \"%s\",\n  \"strategy_name\": \"%s\",\n", TX_STRATEGY_ID, TxJsonEscape(TX_STRATEGY_NAME));
   j += StringFormat("  \"family\": \"%s\",\n  \"risk_class\": \"%s\",\n", TX_FAMILY, TX_RISK_CLASS);
   j += StringFormat("  \"magic\": %I64u,\n  \"login\": %I64d,\n", InpMagicNumber, AccountInfoInteger(ACCOUNT_LOGIN));
   j += StringFormat("  \"server\": \"%s\",\n  \"account_mode\": \"%s\",\n", TxJsonEscape(AccountInfoString(ACCOUNT_SERVER)), TxAccountModeLabel());
   j += StringFormat("  \"run_mode\": \"%s\",\n", TxRunModeLabel());
   j += StringFormat("  \"real_account_unlocked\": %s,\n", InpAllowLiveTrading ? "true" : "false");
   j += StringFormat("  \"terminal_algo_allowed\": %s,\n  \"ea_algo_allowed\": %s,\n",
                     TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) ? "true" : "false",
                     MQLInfoInteger(MQL_TRADE_ALLOWED) ? "true" : "false");
   j += StringFormat("  \"symbol\": \"%s\",\n  \"timeframe\": \"%s\",\n  \"digits\": %d,\n", _Symbol, TxTimeframeLabel(), TxDigits());
   j += StringFormat("  \"updated_utc\": \"%s\",\n  \"quotes_fresh\": %s,\n", TxIso(TimeGMT()), TxQuotesFresh() ? "true" : "false");
   j += StringFormat("  \"bid\": %s,\n  \"ask\": %s,\n  \"spread_points\": %I64d,\n",
                     DoubleToString(TxBid(), TxDigits()), DoubleToString(TxAsk(), TxDigits()), SymbolInfoInteger(_Symbol, SYMBOL_SPREAD));
   j += StringFormat("  \"stage\": \"%s\",\n  \"score\": %.1f,\n  \"bias\": \"%s\",\n", TxStageLabel(), g_txScore,
                     g_txBias > 0 ? "LONG" : (g_txBias < 0 ? "SHORT" : "NEUTRAL"));
   j += StringFormat("  \"trigger_price\": %s,\n  \"note\": \"%s\",\n", DoubleToString(g_txTriggerPrice, TxDigits()), TxJsonEscape(g_txNote));
   j += StringFormat("  \"halted\": %s,\n  \"halt_reason\": \"%s\",\n  \"day_blocked\": %s,\n  \"entry_window_open\": %s,\n",
                     g_txHalted ? "true" : "false", TxJsonEscape(g_txHaltReason), g_txDayBlocked ? "true" : "false",
                     TxEntryWindowOpen() ? "true" : "false");
   j += StringFormat("  \"position\": {\"side\": \"%s\", \"layers\": %d, \"long_layers\": %d, \"short_layers\": %d, \"lots\": %s, ",
                     posSide, nl + ns, nl, ns, TxLotsStr(TxLots(0)));
   j += StringFormat("\"avg_price\": %s, \"floating_pnl\": %.2f, ", DoubleToString(TxAvgPrice(side), TxDigits()), TxFloating(0));
   j += StringFormat("\"sl\": %s, \"tp\": %s, \"opened_utc\": \"%s\"},\n",
                     DoubleToString(newest >= 0 ? g_txBook[newest].sl : 0.0, TxDigits()),
                     DoubleToString(newest >= 0 ? g_txBook[newest].tp : 0.0, TxDigits()),
                     newest >= 0 ? TxIso(TxToUtc(g_txBook[newest].time)) : "");
   // every open position with the ticket its fills carry in tx_signals_<magic>.csv
   j += "  \"positions\": [";
   for(int i = 0; i < ArraySize(g_txBook); i++)
      j += StringFormat("%s\n    {\"ticket\": %I64u, \"side\": \"%s\", \"lots\": %s, \"price\": %s, \"sl\": %s, \"tp\": %s, \"opened_utc\": \"%s\", \"pnl\": %.2f}",
                        i > 0 ? "," : "", g_txBook[i].ticket, g_txBook[i].dir > 0 ? "LONG" : "SHORT", TxLotsStr(g_txBook[i].lots),
                        DoubleToString(g_txBook[i].price, TxDigits()), DoubleToString(g_txBook[i].sl, TxDigits()),
                        DoubleToString(g_txBook[i].tp, TxDigits()), TxIso(TxToUtc(g_txBook[i].time)),
                        g_txBook[i].profit + g_txBook[i].swap);
   j += (ArraySize(g_txBook) > 0) ? "\n  ],\n" : "],\n";
   j += StringFormat("  \"allocated_capital\": %.2f,\n  \"equity\": %.2f,\n  \"realized_pnl\": %.2f,\n  \"return_pct\": %.4f,\n",
                     InpAllocatedCapital, eq, g_txRealized, InpAllocatedCapital > 0.0 ? (eq - InpAllocatedCapital) / InpAllocatedCapital * 100.0 : 0.0);
   j += StringFormat("  \"today_pnl\": %.2f,\n  \"today_return_pct\": %.4f,\n  \"today_trades\": %d,\n  \"today_wins\": %d,\n",
                     dayPnl, g_txDayStartEquity > 0.0 ? dayPnl / g_txDayStartEquity * 100.0 : 0.0, g_txDayTrades, g_txDayWins);
   j += StringFormat("  \"total_trades\": %d,\n  \"total_wins\": %d,\n  \"win_rate_pct\": %.2f,\n  \"profit_factor\": %.3f,\n",
                     g_txTrades, g_txWins, wr, pf);
   j += StringFormat("  \"gross_profit\": %.2f,\n  \"gross_loss\": %.2f,\n", g_txGrossProfit, g_txGrossLoss);
   j += StringFormat("  \"drawdown_pct\": %.3f,\n  \"max_drawdown_pct\": %.3f,\n  \"peak_equity\": %.2f,\n", dd, g_txMaxDdPct, g_txPeakEquity);
   j += StringFormat("  \"worst_floating_pnl\": %.2f,\n  \"max_layers_seen\": %d,\n", g_txWorstFloating, g_txMaxLayers);
   if(g_txLastSignalAction == "")
      j += "  \"last_signal\": null\n";   // no fill recorded yet
   else
      j += StringFormat("  \"last_signal\": {\"seq\": %I64d, \"action\": \"%s\", \"utc\": \"%s\", \"price\": %s, \"reason\": \"%s\"}\n",
                        g_txSignalSeq, g_txLastSignalAction, TxIso(g_txLastSignalTime),
                        DoubleToString(g_txLastSignalPrice, TxDigits()), TxJsonEscape(g_txLastSignalReason));
   j += "}\n";
   TxWriteFileAtomic(TxFileName("strategy", "json"), j);
}

void TxMaybeTelemetry(const int everySeconds = 15)
{
   if(TxIsTester())
      return;
   if(TimeLocal() - g_txLastTelemetry >= everySeconds)
      TxWriteTelemetry();
}

void TxHud()
{
   if(!InpShowHud || (TxIsTester() && !MQLInfoInteger(MQL_VISUAL_MODE)))
      return;
   TxReconcileStage();
   string s = StringFormat("TX %s  [%s]  magic %I64u\n", TX_STRATEGY_NAME, TX_FAMILY, InpMagicNumber);
   s += StringFormat("mode %s  account %s%s\n", TxRunModeLabel(), TxAccountModeLabel(),
                     (!g_txLive && !TxIsTester()) ? "  (no real orders)" : "");
   s += StringFormat("stage %s  score %.0f  bias %s  %s\n", TxStageLabel(), g_txScore,
                     g_txBias > 0 ? "LONG" : (g_txBias < 0 ? "SHORT" : "-"), g_txNote);
   s += StringFormat("pos L%d/S%d  %.2f lots  floating %.2f\n", TxCount(1), TxCount(-1), TxLots(0), TxFloating(0));
   s += StringFormat("equity %.2f  realized %.2f  today %.2f\n", TxEquity(), g_txRealized, TxEquity() - g_txDayStartEquity);
   s += StringFormat("trades %d  win %.1f%%  maxDD %.2f%%", g_txTrades,
                     g_txTrades > 0 ? 100.0 * g_txWins / g_txTrades : 0.0, g_txMaxDdPct);
   if(g_txHalted)
      s += "\nHALTED: " + g_txHaltReason;
   Comment(s);
}

//+------------------------------------------------------------------+
//| Lifecycle hooks called by every strategy EA                      |
//+------------------------------------------------------------------+
bool TxProductionAccountMatches()
{
   return InpAllowedAccount > 0 && InpAllowedServer != ""
          && AccountInfoInteger(ACCOUNT_LOGIN) == InpAllowedAccount
          && AccountInfoString(ACCOUNT_SERVER) == InpAllowedServer;
}

bool TxInit()
{
   if(TxIsTester())
      g_txLive = (InpRunMode != TX_RUN_SHADOW);
   else
   {
      if(InpRunMode != TX_RUN_LIVE || !InpAllowLiveTrading || !TxProductionAccountMatches())
      {
         PrintFormat("[TX %s] production initialization refused: verify LIVE mode, trading unlock and bound login/server.", TX_STRATEGY_ID);
         return false;
      }
      g_txLive = true;
   }

#ifndef TX_ALLOW_NETTING
   if(g_txLive && (ENUM_ACCOUNT_MARGIN_MODE)AccountInfoInteger(ACCOUNT_MARGIN_MODE) != ACCOUNT_MARGIN_MODE_RETAIL_HEDGING)
   {
      PrintFormat("[TX %s] REFUSING LIVE START: account %I64d is not in hedging mode (margin_mode=%I64d). Multi-strategy / multi-layer strategies require a hedging account.",
                  TX_STRATEGY_ID, AccountInfoInteger(ACCOUNT_LOGIN), AccountInfoInteger(ACCOUNT_MARGIN_MODE));
      return false;
   }
#endif

   g_txTrade.SetExpertMagicNumber(InpMagicNumber);
   g_txTrade.SetDeviationInPoints((ulong)InpSlippagePoints);
   g_txTrade.SetTypeFillingBySymbol(_Symbol);
   g_txTrade.LogLevel(LOG_LEVEL_ERRORS);

   ArrayResize(g_txBook, 0, 16);
   ArrayResize(g_txPending, 0);
   g_txHalted = false; g_txHaltReason = ""; g_txDayBlocked = false;
   g_txRealized = 0.0; g_txGrossProfit = 0.0; g_txGrossLoss = 0.0; g_txTrades = 0; g_txWins = 0;
   g_txDayRealized = 0.0; g_txDayTrades = 0; g_txDayWins = 0;
   g_txPeakEquity = 0.0; g_txMaxDdPct = 0.0; g_txWorstFloating = 0.0; g_txMaxLayers = 0;
   g_txDayKey = 0; g_txDayStartEquity = 0.0; g_txLastSwapDay = 0; g_txLastBarTime = 0;
   g_txNextShadowTicket = 1; g_txNextFlattenTry = 0; g_txStatsDirty = true;
   g_txPrevBarTime = 0; g_txRetryBarTime = 0; g_txInBarPass = false; g_txBarMiss = false;
   g_txBarActions = 0; g_txBarOpens = 0; g_txBarRetries = 0; g_txStageByCore = false;
   g_txBarEntryDeferred = false; g_txWaitEntry = false;

   TxLoadState();
   if(InpResetHalt && g_txHalted)
   {
      PrintFormat("[TX %s] kill switch cleared by InpResetHalt.", TX_STRATEGY_ID);
      g_txHalted = false;
      g_txHaltReason = "";
      g_txPeakEquity = 0.0;
   }
   if(g_txLive)
      TxLoadLiveStats();
   TxRefreshBook();
   if(g_txDayKey != TxServerDayKey())
   {
      g_txDayKey = TxServerDayKey();
      g_txDayBlocked = false;
      g_txDayStartEquity = TxEquity();
   }
   if(g_txDayStartEquity <= 0.0) g_txDayStartEquity = TxEquity();
   if(g_txPeakEquity <= 0.0) g_txPeakEquity = MathMax(InpAllocatedCapital, TxEquity());

   if(!TxIsTester())
      EventSetTimer(5);

   PrintFormat("[TX %s] init %s %s magic=%I64u mode=%s account=%s(%I64d) capital=%.2f core=%s",
               TX_STRATEGY_ID, _Symbol, TxTimeframeLabel(), InpMagicNumber, TxRunModeLabel(),
               TxAccountModeLabel(), AccountInfoInteger(ACCOUNT_LOGIN), InpAllocatedCapital, TX_CORE_VERSION);
   g_txInitDone = true;
   TxWriteTelemetry();
   return true;
}

void TxDeinit(const int reason)
{
   // OnInit failed before TxInit() ran: nothing was loaded, so nothing may be written over the
   // persisted kill switch, peaks and shadow ledger
   if(!g_txInitDone)
      return;
   g_txInitDone = false;
   if(TxIsTester())
   {
      if(g_txLive)
         TxLoadLiveStats();
      TxRefreshBook();
      PrintFormat("[TX %s] tester summary mode=%s trades=%d wins=%d net=%.2f floating=%.2f pf=%.3f maxdd=%.2f%% worst_floating=%.2f max_layers=%d halted=%d",
                  TX_STRATEGY_ID, TxRunModeLabel(), g_txTrades, g_txWins, g_txRealized, TxFloating(0),
                  g_txGrossLoss > 0.0 ? g_txGrossProfit / g_txGrossLoss : 0.0, g_txMaxDdPct,
                  g_txWorstFloating, g_txMaxLayers, g_txHalted ? 1 : 0);
   }
   else
   {
      EventKillTimer();
      TxSaveState();
      TxWriteTelemetry();
   }
   if(InpShowHud) Comment("");
}

//--- Housekeeping at the top of OnTick. Returns false when the strategy must not act on this tick.
bool TxOnTickBegin()
{
   if(!TxIsTester() && !TxProductionAccountMatches()) return false;
   if(g_txInBarPass)
   {
      if(g_txBarMiss && g_txBarActions == 0 && g_txBarRetries < TX_BAR_RETRY_MAX)
      {
         // the previous tick ran the per-bar logic without all of its data and placed nothing: retry that bar
         g_txLastBarTime = g_txPrevBarTime;
         g_txBarRetries++;
      }
      else if(g_txBarEntryDeferred && g_txBarOpens == 0)
      {
         // its entry was refused because the entry window was closed or the spread too wide: offer the bar
         // once more when entries are possible again (TxIsNewBar waits for that, within the same bar)
         g_txLastBarTime = g_txPrevBarTime;
         g_txWaitEntry = true;
      }
      g_txInBarPass = false;
      g_txBarMiss = false;
      g_txBarEntryDeferred = false;
   }
   TxRollDay();
   if(!g_txLive)
   {
      TxShadowApplySwap();
      TxShadowProcessStops();
   }
   else if(g_txStatsDirty)
      TxLoadLiveStats();
   TxRefreshBook();
   TxUpdateRisk();

   if(g_txHalted)
   {
      TxForceFlat("TX_KILL_SWITCH");
      TxSignal(TX_STAGE_HALTED, 0.0, 0, 0.0, g_txHaltReason);
      g_txStageByCore = true;
      TxMaybeTelemetry();
      TxHud();
      return false;
   }
   if(TxInFlatWindow())
   {
      TxForceFlat("TX_SESSION_FLAT");
      TxSignal(TX_STAGE_COOLDOWN, 0.0, 0, 0.0, "session flat window");
      g_txStageByCore = true;
      TxMaybeTelemetry();
      TxHud();
      return false;
   }
   if(g_txStageByCore)
   {
      // the halt / flat window is over: do not leave its stage standing until the next bar
      g_txStageByCore = false;
      TxSignal(TX_STAGE_IDLE, 0.0, 0, 0.0, "");
   }
   TxMaybeTelemetry();
   return true;
}

//--- Call once per tick after TxOnTickBegin(); true on the first tick of a new bar, and again on
//--- later ticks of that bar when the first pass could not read its data (see TxNoteMiss), or once
//--- entries are possible again after its entry was refused by the entry window / spread (see TxDeferBarEntry)
bool TxIsNewBar()
{
   datetime t = iTime(_Symbol, _Period, 0);
   if(t == 0 || t == g_txLastBarTime)
      return false;
   if(t != g_txRetryBarTime)
   {
      g_txRetryBarTime = t;
      g_txBarActions = 0;
      g_txBarOpens = 0;
      g_txBarRetries = 0;
      g_txWaitEntry = false;                     // a new bar: a deferred entry of the last one has lapsed
   }
   else if(g_txWaitEntry)
   {
      if(!TxEntryWindowOpen() || !TxSpreadOk())
         return false;                           // still closed: keep the bar waiting
      g_txWaitEntry = false;
   }
   g_txPrevBarTime = g_txLastBarTime;
   g_txLastBarTime = t;
   g_txInBarPass = true;
   g_txBarMiss = false;
   return true;
}

//--- Call at the end of the per-bar logic
void TxOnBarEnd()
{
   if(TxCount(0) > 0 && g_txStage != TX_STAGE_IN_POSITION)
      g_txStage = TX_STAGE_IN_POSITION;
   TxHud();
}

//--- Keeps the session guard and telemetry alive when the market sends no ticks
void TxOnTimer()
{
   if(!TxIsTester() && !TxProductionAccountMatches()) return;
   if(TxIsTester())
      return;
   if(g_txLive && g_txStatsDirty) TxLoadLiveStats();
   TxRefreshBook();
   if((g_txHalted || TxInFlatWindow()) && TxCount(0) > 0 && TxQuotesFresh())
      TxForceFlat(g_txHalted ? "TX_KILL_SWITCH" : "TX_SESSION_FLAT");
   TxMaybeTelemetry();
   TxHud();
}

//--- Forward OnTradeTransaction here: keeps live statistics current and journals every closed deal,
//--- including the ones closed by the server (SL / TP / stop-out) or by hand
void TxOnTradeTransaction(const MqlTradeTransaction &trans, const MqlTradeRequest &request, const MqlTradeResult &result)
{
   if(!TxIsTester() && !TxProductionAccountMatches()) return;
   if(!g_txLive || trans.type != TRADE_TRANSACTION_DEAL_ADD || trans.deal == 0)
      return;
   if(TxIsTester())
   {
      // a server-side SL / TP changed the realized result: reload it before the next sizing / risk check
      g_txStatsDirty = true;
      return;
   }
   if(!HistoryDealSelect(trans.deal))
      return;
   if(HistoryDealGetString(trans.deal, DEAL_SYMBOL) != _Symbol)
      return;
   g_txStatsDirty = true;
   long entry = HistoryDealGetInteger(trans.deal, DEAL_ENTRY);
   long type = HistoryDealGetInteger(trans.deal, DEAL_TYPE);
   if(type != DEAL_TYPE_BUY && type != DEAL_TYPE_SELL) return;
   long pid = HistoryDealGetInteger(trans.deal, DEAL_POSITION_ID);
   bool ours = ((ulong)HistoryDealGetInteger(trans.deal, DEAL_MAGIC) == InpMagicNumber);
   double volume = HistoryDealGetDouble(trans.deal, DEAL_VOLUME);
   double price = HistoryDealGetDouble(trans.deal, DEAL_PRICE);
   double sl = HistoryDealGetDouble(trans.deal, DEAL_SL), tp = HistoryDealGetDouble(trans.deal, DEAL_TP);
   string comment = HistoryDealGetString(trans.deal, DEAL_COMMENT);
   if(entry == DEAL_ENTRY_IN)
   {
      if(ours)
      {
         TxRecordSignal(type == DEAL_TYPE_BUY ? "OPEN_LONG" : "OPEN_SHORT", price, volume, sl, tp, comment, (ulong)pid);
         TxSaveState();
      }
      return;
   }
   if(!HistorySelectByPosition(pid)) return;
   TxEntryPool pool = {};
   TxExitPart exit = {};
   bool found = false;
   for(int i = 0; i < HistoryDealsTotal(); ++i)
   {
      ulong tk = HistoryDealGetTicket(i);
      if(tk == 0) continue;
      long kind = HistoryDealGetInteger(tk, DEAL_ENTRY);
      if((kind == DEAL_ENTRY_IN || kind == DEAL_ENTRY_INOUT) &&
         (ulong)HistoryDealGetInteger(tk, DEAL_MAGIC) == InpMagicNumber) ours = true;
      TxAllocateDeal(tk, pool, exit);
      if(tk == trans.deal) { found = true; break; }
   }
   if(!ours || !found || !HistoryDealSelect(trans.deal)) return;
   TxPos p;
   p.ticket  = (ulong)pid;
   p.dir     = (HistoryDealGetInteger(trans.deal, DEAL_TYPE) == DEAL_TYPE_SELL) ? 1 : -1; // a sell deal closes a long
   p.lots    = exit.volume;
   p.price   = exit.price;
   p.sl      = HistoryDealGetDouble(trans.deal, DEAL_SL);
   p.tp      = HistoryDealGetDouble(trans.deal, DEAL_TP);
   p.time    = exit.opened;
   p.profit  = 0.0;
   p.swap    = 0.0;
   p.comment = "";
   double exitPrice = HistoryDealGetDouble(trans.deal, DEAL_PRICE);
   long reason = HistoryDealGetInteger(trans.deal, DEAL_REASON);
   string why = (reason == DEAL_REASON_SL) ? "SL" : (reason == DEAL_REASON_TP) ? "TP"
              : (reason == DEAL_REASON_SO) ? "STOP_OUT"
              : (reason == DEAL_REASON_EXPERT) ? HistoryDealGetString(trans.deal, DEAL_COMMENT) : "MANUAL";
   if(exit.volume > 0)
   {
      TxJournalTrade(p, exitPrice, HistoryDealGetDouble(trans.deal, DEAL_PROFIT), exit.cost,
                     HistoryDealGetDouble(trans.deal, DEAL_SWAP), why, (datetime)HistoryDealGetInteger(trans.deal, DEAL_TIME));
      TxRecordSignal(p.dir > 0 ? "CLOSE_LONG" : "CLOSE_SHORT", exitPrice, p.lots, p.sl, p.tp, why, p.ticket);
   }
   if(entry == DEAL_ENTRY_INOUT && volume - exit.volume > 1e-9)
      TxRecordSignal(type == DEAL_TYPE_BUY ? "OPEN_LONG" : "OPEN_SHORT", price, volume - exit.volume,
                     sl, tp, comment, (ulong)pid);
   TxSaveState();
}

#endif // __TX_CORE_MQH__
