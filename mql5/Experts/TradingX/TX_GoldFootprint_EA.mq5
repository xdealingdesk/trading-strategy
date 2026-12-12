//+------------------------------------------------------------------+
//|                                       TX_GoldFootprint_EA.mq5    |
//| Trading X - Gold NOUS Footprint / Imbalance / Key Zones           |
//| XAUUSD M15 | Magic 20263330 | Strategy Tester research only      |
//|                                                                  |
//| Port of pine/gold_nous_orderflow_strategy.pine                    |
//|                                                                  |
//| DATA CONTRACT                                                    |
//|   Run with "Every tick based on real ticks".                      |
//|   Source: COPY_TICKS_TRADE on the chart symbol exclusively.        |
//|   Require positive Last, positive volume_real, a trade event and   |
//|   exactly one aggressor flag. No CLV, inferred side, quote volume |
//|   or replacement instrument is used.                             |
//|                                                                  |
//|   Observed tester trade events are reconciled against the closed  |
//|   interval returned by CopyTicksRange. Historical warm-up cannot  |
//|   qualify a run. Missing or ambiguous trades invalidate the bar   |
//|   and its dependent rolling state.                               |
//|                                                                  |
//|   MQL5 exposes no reliable tester tick-model attestation to an EA. |
//|   The runner must also enforce real-tick modelling. A fabricated  |
//|   stream carrying authentic-looking trade fields cannot be       |
//|   distinguished from its source by those fields alone.           |
//|                                                                  |
//| EXECUTION                                                        |
//|   Signals use completed M15 bars. Entries use the next available  |
//|   fresh bar through TxCore. Pine's strategy.exit is first issued   |
//|   at the close of the entry bar. Its OCO levels are anchored to   |
//|   the signal close. Trailing uses actual average fill and closed  |
//|   bar extremes. Every execution operation goes through TxCore.    |
//|                                                                  |
//| RESEARCH CONFIGURATION                                           |
//|   Pine quantity 1 means one base unit. Lots are derived from the   |
//|   symbol contract size and rounded down to the volume step.       |
//|   InpFixedLots is intentionally unused. Set InpAllocatedCapital   |
//|   to 100000 USD for the source capital assumption. Commission     |
//|   and slippage are execution-model settings. Pine specifies USD   |
//|   2.50 per base unit per side and one tick of slippage.           |
//|                                                                  |
//|   Server midnight defines the instrument's D1 session. UTC entry  |
//|   filtering uses InpServerGmtWinter and the TxCore US DST rule.    |
//|                                                                  |
//|   Define TX_GOLD_FOOTPRINT_SELFTEST to enable isolated synthetic  |
//|   row, classification, boundary and sizing regression tests.      |
//+------------------------------------------------------------------+
#property strict
#property copyright "Trading X"
#property version   "1.00"
#property description "Trading X - Gold Footprint, XAUUSD M15, real classified trades, tester only"

#define TX_STRATEGY_ID             "tx-gold-footprint"
#define TX_STRATEGY_NAME           "Gold Footprint"
#define TX_FAMILY                  "MOMENTUM"
#define TX_RISK_CLASS              "HIGH"
#define TX_DEFAULT_MAGIC           20263330
#define TX_DEFAULT_NO_OVERNIGHT    false
#define TX_DEFAULT_FRIDAY_FLAT     false
#define TX_DEFAULT_SIZING          TX_SIZE_FIXED
#define TX_DEFAULT_FIXED_LOTS      0.01
#define TX_DEFAULT_MAX_LOTS        2.0
#define TX_DEFAULT_DAILY_LOSS      0.0
#define TX_DEFAULT_MAX_DD          0.0

// A single-position, tester-only strategy can use an isolated netting
// tester account as well as a hedging tester account.
#define TX_ALLOW_NETTING

#define GF_SYMBOL                  "XAUUSD"
#define GF_TIMEFRAME               PERIOD_M15
#define GF_BAR_SECONDS             900
#define GF_BAR_MILLISECONDS        900000
#define GF_EMA_PERIOD              200
#define GF_RVOL_PERIOD             20
#define GF_MAX_SWING               60
#define GF_MAX_ROWS                131072
#define GF_HISTORY_BATCH           8
#define GF_HISTORY_RESERVE         288

enum ENUM_GF_MODE
{
   GF_IMBALANCE  = 0,  // IMBALANCE
   GF_ABSORPTION = 1,  // ABSORPTION
   GF_SWEEP      = 2,  // SWEEP
   GF_COMBINED   = 3   // COMBINED
};

input group "=== Footprint: classified Last trades only ==="
input int          InpTicksPerRow   = 10;     // Ticks per aligned price row
input int          InpVaPct         = 70;     // Value area percentage
input int          InpImbPct        = 300;    // Diagonal imbalance percentage
input int          InpMinStack      = 2;      // Minimum consecutive imbalance rows
input double       InpMinDeltaPct   = 0.15;   // Minimum absolute delta / volume
input double       InpMinRvol       = 1.2;    // Minimum relative volume for imbalance
input int          InpSwingLen      = 20;     // Previous-bar liquidity lookback

input group "=== Order behaviour ==="
input ENUM_GF_MODE InpStratMode     = GF_IMBALANCE;
input bool         InpUseHtfReg     = false;  // Close versus M15 EMA200
input bool         InpUseSess       = false;  // Signal opens 07:00 through 18:59 UTC

input group "=== OCO and trailing risk ==="
input int          InpAtrLen        = 14;     // Wilder ATR period
input double       InpSlAtrMult     = 1.5;    // Initial risk in ATR
input int          InpMinSlTicks    = 15;     // Minimum initial risk in ticks
input double       InpTpRMult       = 2.0;    // Target R multiple
input bool         InpUseTrail      = false;
input double       InpTrailTrigR    = 1.2;    // Activate trail at this R
input double       InpTrailOffAtr   = 1.0;    // Trailing distance in ATR

input group "=== Pine daily equity guard ==="
input bool         InpUseDailyGuard = false;
input double       InpDailyLossLim  = 3000.0; // USD loss threshold, entry lock only
input double       InpDailyGoalUsd  = 5000.0; // HUD progress only
input double       InpRiskPerTrade  = 1000.0; // USD suggested quantity, HUD only

input group "=== Research quantity ==="
input double       InpBaseUnits     = 1.0;    // Pine contracts expressed in base units
input bool         InpLogFootprints = false;  // Log qualified completed-bar metrics

#include <TradingX\TxCore.mqh>
#include <TradingX\TxBarEntry.mqh>

//+------------------------------------------------------------------+
//| Data structures                                                  |
//+------------------------------------------------------------------+
struct GFRow
{
   double buy;
   double sell;
};

// Both the observed tester stream and copied trade history use this
// accumulator. The observed accumulator is a provenance check only.
// Strategy calculations always use the copied, completed interval.
struct GFTape
{
   datetime start;
   int      count;
   int      invalid;
   long     firstMs;
   long     lastMs;
   long     minTick;
   long     maxTick;
   double   open;
   double   high;
   double   low;
   double   close;
   double   buy;
   double   sell;
   ulong    fingerprint;
};

struct GFBar
{
   GFTape   tape;

   double   total;
   double   delta;
   double   deltaPct;

   double   poc;
   double   vah;
   double   val;

   int      rowCount;
   int      buyImbalances;
   int      sellImbalances;
   int      maxStackBuy;
   int      maxStackSell;

   double   buyZoneLow;
   double   buyZoneHigh;
   double   sellZoneLow;
   double   sellZoneHigh;

   double   bottomVolume;
   double   topVolume;
   double   bottomDelta;
   double   topDelta;
};

struct GFSession
{
   int      key;
   bool     complete;
   int      bars;

   double   volume;
   double   priceVolume;
   double   cvd;

   double   maxBarVolume;
   double   poc;
   double   high;
   double   low;
};

struct GFSeries
{
   int       count;
   datetime  lastTime;
   double    lastClose;

   double    atr;
   double    ema;

   double    highs[GF_MAX_SWING];
   double    lows[GF_MAX_SWING];
   double    volumes[GF_RVOL_PERIOD];

   double    swingHigh;
   double    swingLow;
   double    volumeSum;
   double    rvol;
   double    vwap;

   GFSession current;
   GFSession previous;
};

struct GFModels
{
   bool imbalanceLong;
   bool imbalanceShort;
   bool absorptionLong;
   bool absorptionShort;
   bool sweepLong;
   bool sweepShort;

   bool rawLong;
   bool rawShort;

   bool inSession;
   bool bullRegime;
   bool bearRegime;
   bool dayLocked;

   int  direction;
   int  tag;
};

struct GFPlan
{
   bool     valid;
   bool     armed;
   bool     trailOn;
   int      direction;

   datetime signalBar;
   datetime lastUpdate;

   double   signalClose;
   double   initialRisk;
   double   sl;
   double   tp;
   double   extreme;

   int      exitKind;       // 1 = stop, 2 = target, 3 = inconsistent state
   bool     syncRequired;
};

//+------------------------------------------------------------------+
//| Strategy state                                                   |
//+------------------------------------------------------------------+
double    g_gfTickSize          = 0.0;
double    g_gfContractSize      = 0.0;
double    g_gfVolumeMin         = 0.0;
double    g_gfVolumeMax         = 0.0;
double    g_gfVolumeStep        = 0.0;

int       g_gfWarmRequired      = 0;
bool      g_gfSeedAttempted     = false;
bool      g_gfStarted           = false;

GFTape    g_gfObserved;
GFBar     g_gfBar;
GFSeries  g_gfSeries;
GFModels  g_gfModels;
GFPlan    g_gfPlan;

GFRow     g_gfRows[];
MqlTick   g_gfTicks[];

datetime  g_gfSignalBar         = 0;
bool      g_gfBarValid          = false;
bool      g_gfReady             = false;
bool      g_gfHeldAtClose       = false;

int       g_gfEquityDay         = 0;
double    g_gfDayStartEquity    = 0.0;
double    g_gfDailyPnl          = 0.0;

long      g_gfObservedBars      = 0;
long      g_gfQualifiedBars     = 0;
long      g_gfQualifiedTrades   = 0;
long      g_gfReadyBars         = 0;
long      g_gfRejectedBars      = 0;
long      g_gfHistoryBars       = 0;
long      g_gfHistoryRejected   = 0;
long      g_gfHistoryErrors     = 0;
long      g_gfStreamMismatches  = 0;
long      g_gfAmbiguousTrades   = 0;
long      g_gfSizingSkips       = 0;

bool      g_gfIntegrityLost     = false;
int       g_gfLastCopyError     = 0;
string    g_gfLastDataIssue     = "";
string    g_gfBarNote           = "";

//+------------------------------------------------------------------+
//| Numeric and clock helpers                                        |
//+------------------------------------------------------------------+
bool GFPositive(const double value)
{
   return TxValid(value) && value > 0.0;
}

bool GFWithin(const double value, const double lo, const double hi)
{
   return TxValid(value) && value >= lo && value <= hi;
}

bool GFAlmostEqual(const double a, const double b)
{
   return MathAbs(a - b) <= 1.0e-10 * MathMax(1.0, MathMax(MathAbs(a), MathAbs(b)));
}

datetime GFSlot(const datetime t)
{
   return (datetime)(((long)t / GF_BAR_SECONDS) * GF_BAR_SECONDS);
}

long GFStartMs(const datetime t)
{
   return (long)t * 1000L;
}

int GFSessionKey(const datetime t)
{
   // Server-clock D1 boundary. No current-time offset is applied to
   // historical bars, so warm-up and forward processing agree.
   return (int)((long)t / 86400L);
}

int GFUtcHour(const datetime serverTime)
{
   // Use the individual bar's date for the DST decision.
   int offset = InpServerGmtWinter + (TxIsUsDst(serverTime) ? 1 : 0);
   datetime utc = (datetime)((long)serverTime - (long)offset * 3600L);

   MqlDateTime tm;
   if(!TimeToStruct(utc, tm))
      return -1;

   return tm.hour;
}

string GFModeName()
{
   switch(InpStratMode)
   {
      case GF_IMBALANCE:  return "IMBALANCE";
      case GF_ABSORPTION: return "ABSORPTION";
      case GF_SWEEP:      return "SWEEP";
      case GF_COMBINED:   return "COMBINED";
   }
   return "UNKNOWN";
}

string GFTagName(const int tag)
{
   if(tag == 1) return "STACKED_IMB";
   if(tag == 2) return "ICEBERG_ABSORB";
   if(tag == 3) return "STOP_SWEEP";
   return "";
}

//+------------------------------------------------------------------+
//| Strict trade classification                                      |
//+------------------------------------------------------------------+
bool GFTradeEvent(const MqlTick &tick)
{
   // A quote update may carry the previous Last and volume fields.
   // An actual Last/volume event is required before examining them.
   return ((tick.flags & (TICK_FLAG_LAST | TICK_FLAG_VOLUME)) != 0);
}

int GFTradeSide(const MqlTick &tick)
{
   if(!GFTradeEvent(tick))
      return 0;

   bool buy  = ((tick.flags & TICK_FLAG_BUY)  != 0);
   bool sell = ((tick.flags & TICK_FLAG_SELL) != 0);

   if(buy == sell)
      return 0;

   if(!GFPositive(tick.last) || !GFPositive(tick.volume_real))
      return 0;

   return buy ? 1 : -1;
}

bool GFPriceTick(const double price, long &tickIndex)
{
   tickIndex = 0;

   if(!GFPositive(price) || !GFPositive(g_gfTickSize))
      return false;

   double scaled = price / g_gfTickSize;

   if(!GFPositive(scaled) || scaled > 9.0e15)
      return false;

   tickIndex = (long)MathRound(scaled);

   // Reject off-grid values instead of silently assigning them to
   // a nearby exchange price.
   return (tickIndex > 0 && MathAbs(scaled - (double)tickIndex) <= 1.0e-5);
}

ulong GFMix(const ulong value, const ulong item)
{
   // Unsigned arithmetic intentionally wraps. This is an ordered
   // stream checksum, not a cryptographic authentication mechanism.
   return (value ^ item) * (ulong)16777619;
}

void GFStartTape(GFTape &tape, const datetime start)
{
   ZeroMemory(tape);
   tape.start = start;
   tape.fingerprint = (ulong)2166136261;
}

void GFRecordTick(GFTape &tape, const MqlTick &tick)
{
   if(!GFTradeEvent(tick))
      return;

   int side = GFTradeSide(tick);
   long priceTick = 0;
   long from = GFStartMs(tape.start);
   long until = from + GF_BAR_MILLISECONDS;

   if(side == 0 ||
      tick.time_msc < from ||
      tick.time_msc >= until ||
      tick.time_msc <= 0 ||
      (long)tick.time != tick.time_msc / 1000L ||
      (tape.count > 0 && tick.time_msc < tape.lastMs) ||
      !GFPriceTick(tick.last, priceTick))
   {
      tape.invalid++;
      return;
   }

   if(tape.count == 0)
   {
      tape.firstMs = tick.time_msc;
      tape.open    = tick.last;
      tape.high    = tick.last;
      tape.low     = tick.last;
      tape.minTick = priceTick;
      tape.maxTick = priceTick;
   }
   else
   {
      if(tick.last > tape.high) tape.high = tick.last;
      if(tick.last < tape.low)  tape.low  = tick.last;

      if(priceTick < tape.minTick) tape.minTick = priceTick;
      if(priceTick > tape.maxTick) tape.maxTick = priceTick;
   }

   tape.count++;
   tape.lastMs = tick.time_msc;
   tape.close  = tick.last;

   if(side > 0)
      tape.buy += tick.volume_real;
   else
      tape.sell += tick.volume_real;

   tape.fingerprint = GFMix(tape.fingerprint, (ulong)tick.time_msc);
   tape.fingerprint = GFMix(tape.fingerprint, (ulong)priceTick);
   tape.fingerprint = GFMix(tape.fingerprint, (ulong)(side > 0 ? 1 : 2));

   // The exact floating-point totals are compared separately.
   double scaledVolume = tick.volume_real * 100000000.0;
   if(TxValid(scaledVolume) && scaledVolume < 9.0e18)
      tape.fingerprint = GFMix(tape.fingerprint, (ulong)MathRound(scaledVolume));
}

bool GFTapeValid(const GFTape &tape)
{
   return tape.start > 0 &&
          tape.count > 0 &&
          tape.invalid == 0 &&
          tape.minTick > 0 &&
          tape.maxTick >= tape.minTick &&
          GFPositive(tape.open) &&
          GFPositive(tape.high) &&
          GFPositive(tape.low) &&
          GFPositive(tape.close) &&
          GFPositive(tape.buy + tape.sell);
}

bool GFSameTape(const GFTape &observed, const GFTape &copied)
{
   if(!GFTapeValid(observed) || !GFTapeValid(copied))
      return false;

   return observed.start       == copied.start &&
          observed.count       == copied.count &&
          observed.firstMs     == copied.firstMs &&
          observed.lastMs      == copied.lastMs &&
          observed.minTick     == copied.minTick &&
          observed.maxTick     == copied.maxTick &&
          observed.fingerprint == copied.fingerprint &&
          GFAlmostEqual(observed.open,  copied.open) &&
          GFAlmostEqual(observed.close, copied.close) &&
          GFAlmostEqual(observed.buy,   copied.buy) &&
          GFAlmostEqual(observed.sell,  copied.sell);
}

//+------------------------------------------------------------------+
//| Historical access                                                |
//+------------------------------------------------------------------+
int GFCopyTrades(const datetime start, const datetime endExclusive,
                 MqlTick &destination[])
{
   g_gfLastCopyError = 0;

   if(start <= 0 || endExclusive <= start || endExclusive > TimeCurrent())
      return -1;

   ulong from = (ulong)GFStartMs(start);
   ulong to   = (ulong)(GFStartMs(endExclusive) - 1L);

   ArraySetAsSeries(destination, false);
   ResetLastError();

   int copied = CopyTicksRange(_Symbol, destination, COPY_TICKS_TRADE, from, to);
   int error  = GetLastError();

   // A timeout may return a partial array. Partial history cannot be
   // treated as a complete footprint.
   if(copied < 0 || error != 0 || copied > ArraySize(destination))
   {
      g_gfLastCopyError = error;
      g_gfHistoryErrors++;
      return -1;
   }

   if(copied > 0)
   {
      if(destination[0].time_msc < (long)from ||
         destination[copied - 1].time_msc > (long)to)
      {
         g_gfHistoryErrors++;
         return -1;
      }
   }

   return copied;
}

//+------------------------------------------------------------------+
//| Footprint construction                                           |
//+------------------------------------------------------------------+
double GFRowLow(const long bucket)
{
   return (double)bucket * (double)InpTicksPerRow * g_gfTickSize;
}

double GFRowHigh(const long bucket)
{
   return (double)(bucket + 1L) * (double)InpTicksPerRow * g_gfTickSize;
}

double GFRowTotal(const int index)
{
   return g_gfRows[index].buy + g_gfRows[index].sell;
}

bool GFDiagonal(const double dominant, const double opposite)
{
   // A missing adjacent price or zero comparison volume provides no
   // finite measured ratio. It cannot establish an imbalance.
   return dominant > 0.0 &&
          opposite > 0.0 &&
          dominant * 100.0 >= opposite * (double)InpImbPct;
}

void GFValueArea(GFBar &bar, const long baseBucket, const int pocIndex)
{
   int lo = pocIndex;
   int hi = pocIndex;

   double accumulated = GFRowTotal(pocIndex);
   double target = bar.total * (double)InpVaPct / 100.0;

   // Expand from the POC using the larger immediately adjacent row.
   // Equal-volume ties expand toward the lower price first.
   while(accumulated < target && (lo > 0 || hi < bar.rowCount - 1))
   {
      double below = (lo > 0) ? GFRowTotal(lo - 1) : -1.0;
      double above = (hi < bar.rowCount - 1) ? GFRowTotal(hi + 1) : -1.0;

      if(below >= above && lo > 0)
      {
         lo--;
         accumulated += GFRowTotal(lo);
      }
      else if(hi < bar.rowCount - 1)
      {
         hi++;
         accumulated += GFRowTotal(hi);
      }
      else
         break;
   }

   bar.val = GFRowLow(baseBucket + (long)lo);
   bar.vah = GFRowHigh(baseBucket + (long)hi);
}

bool GFBuildBar(const MqlTick &ticks[], const int begin, const int end,
                const datetime start, GFBar &bar)
{
   ZeroMemory(bar);
   GFStartTape(bar.tape, start);

   if(begin < 0 || end <= begin || end > ArraySize(ticks))
      return false;

   long from  = GFStartMs(start);
   long until = from + GF_BAR_MILLISECONDS;

   // First pass establishes the trade-only OHLC and integer price span.
   for(int i = begin; i < end; i++)
   {
      if(ticks[i].time_msc < from || ticks[i].time_msc >= until)
         return false;

      GFRecordTick(bar.tape, ticks[i]);
   }

   if(!GFTapeValid(bar.tape))
      return false;

   // Buckets are globally aligned, independent of the individual bar low.
   // For positive XAUUSD prices, integer division implements floor.
   long baseBucket = bar.tape.minTick / (long)InpTicksPerRow;
   long lastBucket = bar.tape.maxTick / (long)InpTicksPerRow;
   long span = lastBucket - baseBucket + 1L;

   if(span <= 0 || span > GF_MAX_ROWS)
      return false;

   int rows = (int)span;

   if(ArrayResize(g_gfRows, rows, 256) != rows)
      return false;

   for(int j = 0; j < rows; j++)
   {
      g_gfRows[j].buy  = 0.0;
      g_gfRows[j].sell = 0.0;
   }

   // Second pass aggregates actual classified trade volume.
   for(int i = begin; i < end; i++)
   {
      if(!GFTradeEvent(ticks[i]))
         continue;

      int side = GFTradeSide(ticks[i]);
      long priceTick = 0;

      if(side == 0 || !GFPriceTick(ticks[i].last, priceTick))
         return false;

      int row = (int)(priceTick / (long)InpTicksPerRow - baseBucket);

      if(row < 0 || row >= rows)
         return false;

      if(side > 0)
         g_gfRows[row].buy += ticks[i].volume_real;
      else
         g_gfRows[row].sell += ticks[i].volume_real;
   }

   bar.rowCount = rows;
   bar.total    = bar.tape.buy + bar.tape.sell;
   bar.delta    = bar.tape.buy - bar.tape.sell;
   bar.deltaPct = bar.delta / bar.total;

   double range = MathMax(bar.tape.high - bar.tape.low, g_gfTickSize);
   double lowThirdCut  = bar.tape.low  + range * 0.333;
   double highThirdCut = bar.tape.high - range * 0.333;

   double maxVolume = -1.0;
   double checkVolume = 0.0;
   int pocIndex = -1;

   int consecutiveBuy  = 0;
   int consecutiveSell = 0;

   for(int j = 0; j < rows; j++)
   {
      long bucket = baseBucket + (long)j;
      double lower = GFRowLow(bucket);
      double upper = GFRowHigh(bucket);
      double midpoint = 0.5 * (lower + upper);

      double rowVolume = GFRowTotal(j);
      double rowDelta  = g_gfRows[j].buy - g_gfRows[j].sell;

      checkVolume += rowVolume;

      // Ascending scan resolves a POC tie to the lowest tied row.
      if(rowVolume > maxVolume)
      {
         maxVolume = rowVolume;
         pocIndex  = j;
         bar.poc   = midpoint;
      }

      if(midpoint <= lowThirdCut)
      {
         bar.bottomVolume += rowVolume;
         bar.bottomDelta  += rowDelta;
      }

      if(midpoint >= highThirdCut)
      {
         bar.topVolume += rowVolume;
         bar.topDelta  += rowDelta;
      }

      // Buy at price p is compared with sell one row below.
      // Sell at price p is compared with buy one row above.
      // Dense rows preserve holes, so a missing price bucket always
      // breaks a stack and never becomes a distant diagonal neighbour.
      bool buyImbalance = false;
      bool sellImbalance = false;

      if(j > 0)
         buyImbalance = GFDiagonal(g_gfRows[j].buy,
                                   g_gfRows[j - 1].sell);

      if(j + 1 < rows)
         sellImbalance = GFDiagonal(g_gfRows[j].sell,
                                    g_gfRows[j + 1].buy);

      if(buyImbalance)
      {
         bar.buyImbalances++;
         consecutiveBuy++;

         if(consecutiveBuy >= bar.maxStackBuy)
         {
            bar.maxStackBuy = consecutiveBuy;

            if(consecutiveBuy >= InpMinStack)
            {
               bar.buyZoneLow  = GFRowLow(bucket - (long)consecutiveBuy + 1L);
               bar.buyZoneHigh = upper;
            }
         }
      }
      else
         consecutiveBuy = 0;

      if(sellImbalance)
      {
         bar.sellImbalances++;
         consecutiveSell++;

         if(consecutiveSell >= bar.maxStackSell)
         {
            bar.maxStackSell = consecutiveSell;

            if(consecutiveSell >= InpMinStack)
            {
               bar.sellZoneLow  = GFRowLow(bucket - (long)consecutiveSell + 1L);
               bar.sellZoneHigh = upper;
            }
         }
      }
      else
         consecutiveSell = 0;
   }

   if(pocIndex < 0 || maxVolume <= 0.0 ||
      !GFAlmostEqual(checkVolume, bar.total))
      return false;

   GFValueArea(bar, baseBucket, pocIndex);

   return GFPositive(bar.poc) &&
          GFPositive(bar.vah) &&
          GFPositive(bar.val) &&
          TxValid(bar.deltaPct);
}

//+------------------------------------------------------------------+
//| Incremental historical and session state                         |
//+------------------------------------------------------------------+
void GFResetSeries()
{
   ZeroMemory(g_gfSeries);
   g_gfReady = false;
}

void GFAdvanceSession(const GFBar &bar)
{
   int key = GFSessionKey(bar.tape.start);

   if(key != g_gfSeries.current.key)
   {
      bool knownBoundary = (g_gfSeries.current.key != 0);

      g_gfSeries.previous = g_gfSeries.current;
      ZeroMemory(g_gfSeries.current);

      g_gfSeries.current.key = key;

      // A history window starting mid-session cannot establish a
      // complete previous-session POC. Wait for a witnessed boundary.
      g_gfSeries.current.complete =
         knownBoundary || ((long)bar.tape.start % 86400L == 0);

      g_gfSeries.current.high = bar.tape.high;
      g_gfSeries.current.low  = bar.tape.low;
   }

   g_gfSeries.current.bars++;
   g_gfSeries.current.volume += bar.total;

   double hlc3 = (bar.tape.high + bar.tape.low + bar.tape.close) / 3.0;

   // Pine ta.vwap(hlc3), weighted with the same classified volume
   // used by the footprint engine.
   g_gfSeries.current.priceVolume += hlc3 * bar.total;
   g_gfSeries.current.cvd += bar.delta;

   g_gfSeries.current.high =
      MathMax(g_gfSeries.current.high, bar.tape.high);

   g_gfSeries.current.low =
      MathMin(g_gfSeries.current.low, bar.tape.low);

   // Pine's prior-session POC is the POC of the highest-volume M15
   // bar, not the POC of an aggregate daily volume profile.
   // Strict comparison retains the earliest bar on equal volume.
   if(bar.total > g_gfSeries.current.maxBarVolume)
   {
      g_gfSeries.current.maxBarVolume = bar.total;
      g_gfSeries.current.poc = bar.poc;
   }

   g_gfSeries.vwap =
      g_gfSeries.current.priceVolume / g_gfSeries.current.volume;
}

bool GFAdvanceSeries(const GFBar &bar)
{
   if(!GFTapeValid(bar.tape) || !GFPositive(bar.total))
      return false;

   if(g_gfSeries.lastTime > 0 && bar.tape.start <= g_gfSeries.lastTime)
      return false;

   int n = g_gfSeries.count;

   // Exclude the incoming bar from both liquidity extrema.
   if(n >= InpSwingLen)
   {
      double high = -DBL_MAX;
      double low  = DBL_MAX;

      for(int k = 1; k <= InpSwingLen; k++)
      {
         int index = (n - k) % GF_MAX_SWING;

         high = MathMax(high, g_gfSeries.highs[index]);
         low  = MathMin(low,  g_gfSeries.lows[index]);
      }

      g_gfSeries.swingHigh = high;
      g_gfSeries.swingLow  = low;
   }

   double tr = bar.tape.high - bar.tape.low;

   if(n > 0)
   {
      tr = MathMax(tr,
                   MathMax(MathAbs(bar.tape.high - g_gfSeries.lastClose),
                           MathAbs(bar.tape.low  - g_gfSeries.lastClose)));
   }

   // Wilder RMA seeded with the arithmetic mean of the first ATR period.
   if(n < InpAtrLen)
      g_gfSeries.atr =
         (g_gfSeries.atr * (double)n + tr) / (double)(n + 1);
   else
      g_gfSeries.atr =
         (g_gfSeries.atr * (double)(InpAtrLen - 1) + tr) /
         (double)InpAtrLen;

   // Pine EMA recurrence, seeded with the first available close.
   double alpha = 2.0 / ((double)GF_EMA_PERIOD + 1.0);

   if(n == 0)
      g_gfSeries.ema = bar.tape.close;
   else
      g_gfSeries.ema += alpha * (bar.tape.close - g_gfSeries.ema);

   int swingIndex = n % GF_MAX_SWING;
   g_gfSeries.highs[swingIndex] = bar.tape.high;
   g_gfSeries.lows[swingIndex]  = bar.tape.low;

   int volumeIndex = n % GF_RVOL_PERIOD;
   g_gfSeries.volumes[volumeIndex] = bar.total;

   // Recompute a fixed twenty-element sum to avoid long-run subtraction
   // drift. The current bar participates in Pine's SMA denominator.
   g_gfSeries.volumeSum = 0.0;

   int volumeCount = (int)MathMin(n + 1, GF_RVOL_PERIOD);

   for(int j = 0; j < volumeCount; j++)
      g_gfSeries.volumeSum += g_gfSeries.volumes[j];

   if(volumeCount == GF_RVOL_PERIOD && g_gfSeries.volumeSum > 0.0)
      g_gfSeries.rvol =
         bar.total * (double)GF_RVOL_PERIOD / g_gfSeries.volumeSum;
   else
      g_gfSeries.rvol = 0.0;

   GFAdvanceSession(bar);

   g_gfSeries.count++;
   g_gfSeries.lastTime = bar.tape.start;
   g_gfSeries.lastClose = bar.tape.close;

   return TxValid(g_gfSeries.atr) &&
          TxValid(g_gfSeries.ema) &&
          GFPositive(g_gfSeries.vwap);
}

bool GFSeriesReady()
{
   return g_gfSeries.count >= g_gfWarmRequired &&
          g_gfSeries.count > InpSwingLen &&
          g_gfSeries.count >= GF_RVOL_PERIOD &&
          g_gfSeries.current.complete &&
          g_gfSeries.previous.complete &&
          g_gfSeries.previous.bars > 0 &&
          GFPositive(g_gfSeries.previous.poc) &&
          GFPositive(g_gfSeries.previous.maxBarVolume) &&
          GFPositive(g_gfSeries.swingHigh) &&
          GFPositive(g_gfSeries.swingLow) &&
          GFPositive(g_gfSeries.atr) &&
          GFPositive(g_gfSeries.ema) &&
          GFPositive(g_gfSeries.vwap) &&
          GFPositive(g_gfSeries.rvol);
}

//+------------------------------------------------------------------+
//| One-time chronological warm-up                                   |
//+------------------------------------------------------------------+
void GFRejectHistoricalBar()
{
   g_gfHistoryRejected++;
   GFResetSeries();
}

void GFSeedHistory(const datetime before)
{
   if(g_gfSeedAttempted)
      return;

   g_gfSeedAttempted = true;
   GFResetSeries();

   datetime times[];
   ArraySetAsSeries(times, false);

   int wanted = g_gfWarmRequired + GF_HISTORY_RESERVE;

   // Only open timestamps are obtained from chart history. No chart
   // prices or chart volumes enter the order-flow calculations.
   datetime lastAllowed = (datetime)((long)before - 1L);

   ResetLastError();
   int n = CopyTime(_Symbol, GF_TIMEFRAME, lastAllowed, wanted, times);

   if(n <= 0)
   {
      int error = GetLastError();

      PrintFormat("[TX %s] no closed warm-up schedule, error=%d; "
                  "building state forward from verified trades",
                  TX_STRATEGY_ID, error);

      return;
   }

   MqlTick history[];
   ArraySetAsSeries(history, false);

   int first = 0;

   while(first < n && !IsStopped())
   {
      datetime start = times[first];

      if(start <= 0 || start != GFSlot(start))
      {
         GFRejectHistoricalBar();
         first++;
         continue;
      }

      if((long)start + GF_BAR_SECONDS > (long)before)
         break;

      int limit = first + 1;

      // Bound memory by copying small contiguous batches. Never request
      // an entire weekend or multiple trading days in one tick array.
      while(limit < n && limit - first < GF_HISTORY_BATCH)
      {
         if((long)times[limit] != (long)times[limit - 1] + GF_BAR_SECONDS)
            break;

         if((long)times[limit] + GF_BAR_SECONDS > (long)before)
            break;

         limit++;
      }

      datetime endExclusive =
         (datetime)((long)times[limit - 1] + GF_BAR_SECONDS);

      int m = GFCopyTrades(start, endExclusive, history);

      if(m <= 0)
      {
         for(int k = first; k < limit; k++)
            GFRejectHistoricalBar();

         first = limit;
         continue;
      }

      int cursor = 0;
      bool ordered = true;

      for(int k = 1; k < m; k++)
      {
         if(history[k].time_msc < history[k - 1].time_msc)
         {
            ordered = false;
            break;
         }
      }

      if(!ordered)
      {
         for(int k = first; k < limit; k++)
            GFRejectHistoricalBar();

         first = limit;
         continue;
      }

      for(int k = first; k < limit; k++)
      {
         long lower = GFStartMs(times[k]);
         long upper = lower + GF_BAR_MILLISECONDS;

         int begin = cursor;

         while(cursor < m && history[cursor].time_msc < upper)
            cursor++;

         GFBar historicalBar;

         if(begin >= cursor ||
            history[begin].time_msc < lower ||
            !GFBuildBar(history, begin, cursor, times[k], historicalBar))
         {
            GFRejectHistoricalBar();
            continue;
         }

         if(!GFAdvanceSeries(historicalBar))
         {
            GFRejectHistoricalBar();
            continue;
         }

         g_gfHistoryBars++;
      }

      first = limit;
   }

   ArrayFree(history);

   PrintFormat("[TX %s] warm-up requested=%d schedule=%d "
               "verified=%I64d rejected=%I64d retained=%d required=%d "
               "previous_session=%d",
               TX_STRATEGY_ID, wanted, n,
               g_gfHistoryBars, g_gfHistoryRejected,
               g_gfSeries.count, g_gfWarmRequired,
               g_gfSeries.previous.complete ? 1 : 0);
}

//+------------------------------------------------------------------+
//| Pine order-flow models                                           |
//+------------------------------------------------------------------+
void GFEvaluateModels(const GFBar &bar, GFModels &models)
{
   ZeroMemory(models);

   double o = bar.tape.open;
   double h = bar.tape.high;
   double l = bar.tape.low;
   double c = bar.tape.close;

   double range     = MathMax(h - l, g_gfTickSize);
   double atr       = g_gfSeries.atr;
   double vwap      = g_gfSeries.vwap;
   double rvol      = g_gfSeries.rvol;
   double swingHigh = g_gfSeries.swingHigh;
   double swingLow  = g_gfSeries.swingLow;
   double priorPoc  = g_gfSeries.previous.poc;

   // A. Stacked diagonal imbalance and active-flow dominance.
   models.imbalanceLong =
      rvol >= InpMinRvol &&
      bar.maxStackBuy >= InpMinStack &&
      bar.deltaPct >= InpMinDeltaPct &&
      c > bar.poc &&
      c > vwap &&
      c > o;

   models.imbalanceShort =
      rvol >= InpMinRvol &&
      bar.maxStackSell >= InpMinStack &&
      bar.deltaPct <= -InpMinDeltaPct &&
      c < bar.poc &&
      c < vwap &&
      c < o;

   // B. Key-zone absorption / trapped aggressive flow.
   bool nearSupport =
      l <= vwap + 0.5 * atr ||
      l <= swingLow + 0.5 * atr ||
      (priorPoc > 0.0 && MathAbs(l - priorPoc) <= 0.6 * atr);

   bool nearResistance =
      h >= vwap - 0.5 * atr ||
      h >= swingHigh - 0.5 * atr ||
      (priorPoc > 0.0 && MathAbs(h - priorPoc) <= 0.6 * atr);

   models.absorptionLong =
      rvol >= 1.3 &&
      nearSupport &&
      (bar.delta < 0.0 || bar.bottomDelta < 0.0) &&
      bar.bottomVolume >= bar.total * 0.35 &&
      c > o &&
      c > bar.poc;

   models.absorptionShort =
      rvol >= 1.3 &&
      nearResistance &&
      (bar.delta > 0.0 || bar.topDelta > 0.0) &&
      bar.topVolume >= bar.total * 0.35 &&
      c < o &&
      c < bar.poc;

   // C. Liquidity sweep and failed breakout.
   models.sweepLong =
      rvol >= 1.2 &&
      l < swingLow &&
      c > swingLow &&
      c > bar.poc &&
      c - l >= range * 0.50;

   models.sweepShort =
      rvol >= 1.2 &&
      h > swingHigh &&
      c < swingHigh &&
      c < bar.poc &&
      h - c >= range * 0.50;

   switch(InpStratMode)
   {
      case GF_IMBALANCE:
         models.rawLong  = models.imbalanceLong;
         models.rawShort = models.imbalanceShort;
         break;

      case GF_ABSORPTION:
         models.rawLong  = models.absorptionLong;
         models.rawShort = models.absorptionShort;
         break;

      case GF_SWEEP:
         models.rawLong  = models.sweepLong;
         models.rawShort = models.sweepShort;
         break;

      case GF_COMBINED:
         models.rawLong =
            models.imbalanceLong || models.absorptionLong || models.sweepLong;

         models.rawShort =
            models.imbalanceShort || models.absorptionShort || models.sweepShort;
         break;
   }

   int utcHour = GFUtcHour(bar.tape.start);

   // Source uses hour(time, "UTC") <= 18. This includes the four
   // M15 signal bars whose opening hour is 18.
   models.inSession =
      !InpUseSess || (utcHour >= 7 && utcHour <= 18);

   models.bullRegime = !InpUseHtfReg || c > g_gfSeries.ema;
   models.bearRegime = !InpUseHtfReg || c < g_gfSeries.ema;

   // Pine's daily threshold is evaluated afresh at each close.
   // It blocks new positions and does not liquidate an existing one.
   models.dayLocked =
      InpUseDailyGuard && g_gfDailyPnl <= -InpDailyLossLim;

   if(models.inSession && !models.dayLocked)
   {
      if(models.rawLong && models.bullRegime)
         models.direction = 1;
      else if(models.rawShort && models.bearRegime)
         models.direction = -1;
   }

   // Preserve Pine's event label precedence across all three models.
   if(models.imbalanceLong || models.imbalanceShort)
      models.tag = 1;
   else if(models.absorptionLong || models.absorptionShort)
      models.tag = 2;
   else if(models.sweepLong || models.sweepShort)
      models.tag = 3;
}

//+------------------------------------------------------------------+
//| Closed-bar ingestion                                             |
//+------------------------------------------------------------------+
void GFRejectRunBar(const string reason, const bool integrityFailure)
{
   g_gfRejectedBars++;
   g_gfLastDataIssue = reason;
   g_gfBarNote = reason;
   g_gfBarValid = false;
   g_gfReady = false;

   // Once a usable run has begun, a verified stream contradiction
   // makes its results unsuitable for publication.
   if(integrityFailure && g_gfReadyBars > 0)
      g_gfIntegrityLost = true;

   if(g_gfRejectedBars == 1 || g_gfSeries.count > 0)
   {
      PrintFormat("[TX %s] rejected M15 interval %s: %s",
                  TX_STRATEGY_ID,
                  TimeToString(g_gfSignalBar, TIME_DATE | TIME_MINUTES),
                  reason);
   }

   GFResetSeries();
}

void GFClosedBar(const GFTape &observed, const double closingEquity,
                 const bool heldAtClose)
{
   g_gfSignalBar = observed.start;
   g_gfHeldAtClose = heldAtClose;

   g_gfObservedBars++;
   g_gfBarValid = false;
   g_gfReady = false;
   g_gfBarNote = "";

   ZeroMemory(g_gfBar);
   ZeroMemory(g_gfModels);

   // The equity mark is captured before TxCore processes the opening
   // tick of the next interval, avoiding next-bar PnL in the signal.
   int equityDay = GFSessionKey(observed.start);

   if(g_gfEquityDay != equityDay)
   {
      g_gfEquityDay = equityDay;
      g_gfDayStartEquity = closingEquity;
   }

   g_gfDailyPnl = closingEquity - g_gfDayStartEquity;

   if(observed.invalid > 0)
   {
      g_gfAmbiguousTrades += observed.invalid;

      GFRejectRunBar("unclassified, malformed or ambiguous trade event", true);
      return;
   }

   if(!GFTapeValid(observed))
   {
      // The common generated-tick and spot-CFD case is rejected
      // without downloading days of unusable historical data.
      GFRejectRunBar("no observed side-classified Last trades", false);
      return;
   }

   datetime endExclusive =
      (datetime)((long)observed.start + GF_BAR_SECONDS);

   int copied = GFCopyTrades(observed.start, endExclusive, g_gfTicks);

   if(copied <= 0)
   {
      GFRejectRunBar(
         StringFormat("COPY_TICKS_TRADE unavailable, count=%d error=%d",
                      copied, g_gfLastCopyError),
         true);
      return;
   }

   if(!GFBuildBar(g_gfTicks, 0, copied, observed.start, g_gfBar))
   {
      g_gfAmbiguousTrades += g_gfBar.tape.invalid;

      GFRejectRunBar("copied trade interval is incomplete or unclassified", true);
      return;
   }

   if(!GFSameTape(observed, g_gfBar.tape))
   {
      g_gfStreamMismatches++;

      // This also excludes a partial first interval when a test starts
      // in the middle of a bar. No archival bar can qualify the run.
      GFRejectRunBar(
         StringFormat("tester/history trade stream mismatch, observed=%d copied=%d",
                      observed.count, g_gfBar.tape.count),
         true);
      return;
   }

   // Expensive history is loaded once, after actual in-run evidence.
   // Subsequent bars copy their own half-open M15 interval only.
   if(!g_gfSeedAttempted)
      GFSeedHistory(observed.start);

   if(IsStopped())
      return;

   if(!GFAdvanceSeries(g_gfBar))
   {
      GFRejectRunBar("invalid or non-monotonic footprint state", true);
      return;
   }

   g_gfQualifiedBars++;
   g_gfQualifiedTrades += g_gfBar.tape.count;
   g_gfBarValid = true;
   g_gfReady = GFSeriesReady();

   if(!g_gfReady)
   {
      g_gfBarNote =
         StringFormat("warming classified history %d/%d, prior session=%d",
                      g_gfSeries.count, g_gfWarmRequired,
                      g_gfSeries.previous.complete ? 1 : 0);
      return;
   }

   g_gfReadyBars++;

   GFEvaluateModels(g_gfBar, g_gfModels);

   if(InpLogFootprints)
   {
      PrintFormat("[TX %s] %s trades=%d volume=%.8f buy=%.8f sell=%.8f "
                  "delta=%.8f delta_pct=%.5f rows=%d B=%d S=%d "
                  "POC=%.8f VAL=%.8f VAH=%.8f VWAP=%.8f prevPOC=%.8f "
                  "CVD=%.8f RVOL=%.5f ATR=%.8f EMA200=%.8f "
                  "swingH=%.8f swingL=%.8f dayPnL=%.2f dir=%d tag=%s",
                  TX_STRATEGY_ID,
                  TimeToString(observed.start, TIME_DATE | TIME_MINUTES),
                  g_gfBar.tape.count,
                  g_gfBar.total, g_gfBar.tape.buy, g_gfBar.tape.sell,
                  g_gfBar.delta, g_gfBar.deltaPct,
                  g_gfBar.rowCount, g_gfBar.maxStackBuy, g_gfBar.maxStackSell,
                  g_gfBar.poc, g_gfBar.val, g_gfBar.vah,
                  g_gfSeries.vwap, g_gfSeries.previous.poc,
                  g_gfSeries.current.cvd, g_gfSeries.rvol,
                  g_gfSeries.atr, g_gfSeries.ema,
                  g_gfSeries.swingHigh, g_gfSeries.swingLow,
                  g_gfDailyPnl, g_gfModels.direction,
                  GFTagName(g_gfModels.tag));
   }
}

//+------------------------------------------------------------------+
//| Base-unit position sizing                                        |
//+------------------------------------------------------------------+
double GFBaseUnitsToLots(const double units,
                         const double contractSize,
                         const double minimum,
                         const double maximum,
                         const double step,
                         const double room)
{
   if(!GFPositive(units) ||
      !GFPositive(contractSize) ||
      !GFPositive(minimum) ||
      !GFPositive(maximum) ||
      !GFPositive(step) ||
      !GFPositive(room) ||
      maximum < minimum)
      return 0.0;

   double raw = units / contractSize;
   double cap = MathMin(maximum, room);

   if(!GFPositive(raw))
      return 0.0;

   double epsilon = step * 1.0e-9;

   // TxNormalizeLots clamps undersized quantities up to the minimum.
   // Reject them here before they can reach that framework behaviour.
   if(raw < minimum - epsilon || cap < minimum - epsilon)
      return 0.0;

   double bounded = MathMin(raw, cap);
   double steps = MathFloor(bounded / step + 1.0e-9);
   double lots = NormalizeDouble(steps * step, 8);

   if(!GFPositive(lots) ||
      lots < minimum - epsilon ||
      lots > bounded + epsilon ||
      lots > maximum + epsilon)
      return 0.0;

   if(MathAbs(lots / step - MathRound(lots / step)) > 1.0e-7)
      return 0.0;

   return lots;
}

double GFEntryLots()
{
   double room = InpMaxLots - TxLots(0);

   double lots = GFBaseUnitsToLots(InpBaseUnits,
                                   g_gfContractSize,
                                   g_gfVolumeMin,
                                   g_gfVolumeMax,
                                   g_gfVolumeStep,
                                   room);

   if(lots <= 0.0)
      return 0.0;

   // Protect against a step whose decimal representation is not
   // preserved by the shared normalizer, e.g. an unusual 0.25 step.
   double normalized = TxNormalizeLots(lots);

   if(!GFPositive(normalized) ||
      MathAbs(normalized - lots) > g_gfVolumeStep * 1.0e-7 ||
      normalized * g_gfContractSize >
         InpBaseUnits + g_gfContractSize * g_gfVolumeStep * 1.0e-8)
      return 0.0;

   return lots;
}

//+------------------------------------------------------------------+
//| OCO and trailing management                                      |
//+------------------------------------------------------------------+
double GFInitialRisk()
{
   return MathMax(InpSlAtrMult * g_gfSeries.atr,
                  (double)InpMinSlTicks * g_gfTickSize);
}

void GFUpdateExitPlan()
{
   if(!g_gfPlan.valid || TxCount(0) != 1)
      return;

   int index = TxNewestIndex(0);
   if(index < 0)
      return;

   int dir = g_gfPlan.direction;

   if(g_txBook[index].dir != dir)
   {
      g_gfPlan.exitKind = 3;
      return;
   }

   if(g_gfSignalBar <= g_gfPlan.signalBar ||
      g_gfSignalBar <= g_gfPlan.lastUpdate)
      return;

   datetime closedAt =
      (datetime)((long)g_gfSignalBar + GF_BAR_SECONDS);

   // Never use an interval that ended before the position was filled.
   if(g_txBook[index].time >= closedAt)
      return;

   g_gfPlan.lastUpdate = g_gfSignalBar;

   // The supplied Pine strategy tests strategy.position_size after
   // submitting an entry. Its first exit order is therefore created
   // at the close of the bar in which that entry actually filled.
   if(!g_gfPlan.armed)
   {
      g_gfPlan.armed = true;
      g_gfPlan.syncRequired = true;
   }

   // Even during a data interruption, the original bracket remains
   // active. A missing footprint cannot manufacture a trailing extreme.
   if(!InpUseTrail || !g_gfBarValid)
      return;

   if(g_gfBar.tape.start != g_gfSignalBar)
      return;

   double average = TxAvgPrice(dir);
   if(!GFPositive(average))
      return;

   double extreme = (dir > 0) ? g_gfBar.tape.high : g_gfBar.tape.low;

   if(g_gfPlan.extreme <= 0.0)
      g_gfPlan.extreme = extreme;
   else if(dir > 0)
      g_gfPlan.extreme = MathMax(g_gfPlan.extreme, extreme);
   else
      g_gfPlan.extreme = MathMin(g_gfPlan.extreme, extreme);

   double movement = (double)dir * (g_gfPlan.extreme - average);

   if(movement >= g_gfPlan.initialRisk * InpTrailTrigR)
      g_gfPlan.trailOn = true;

   if(!g_gfPlan.trailOn ||
      g_gfSeries.count < InpAtrLen ||
      !GFPositive(g_gfSeries.atr))
      return;

   double candidate =
      g_gfPlan.extreme - (double)dir * InpTrailOffAtr * g_gfSeries.atr;

   candidate = TxNormPrice(candidate);

   if(!GFPositive(candidate))
      return;

   if((double)dir * (candidate - g_gfPlan.sl) > g_gfTickSize * 0.1)
   {
      g_gfPlan.sl = candidate;
      g_gfPlan.syncRequired = true;
   }
}

bool GFStopInstallable(const int dir, const double mark,
                       const double requested, const bool isStop)
{
   double sl = isStop ? requested : 0.0;
   double tp = isStop ? 0.0 : requested;

   TxSanitizeStops(dir, mark, sl, tp);

   double sanitized = isStop ? sl : tp;

   // If TxCore would pull an absolute Pine level away from the market,
   // keep the exact level in the tick-level OCO monitor instead.
   return GFPositive(sanitized) &&
          MathAbs(sanitized - requested) <= g_gfTickSize * 0.1;
}

void GFSyncBracket(const int index, const double mark)
{
   if(index < 0 || index >= ArraySize(g_txBook))
      return;

   int dir = g_gfPlan.direction;
   double epsilon = g_gfTickSize * 0.1;

   double existingSl = g_txBook[index].sl;
   double existingTp = g_txBook[index].tp;

   double requestedSl = 0.0;
   double requestedTp = 0.0;

   bool wantsSl =
      existingSl <= 0.0 ||
      (double)dir * (g_gfPlan.sl - existingSl) > epsilon;

   bool wantsTp =
      existingTp <= 0.0 ||
      MathAbs(existingTp - g_gfPlan.tp) > epsilon;

   if(wantsSl && GFStopInstallable(dir, mark, g_gfPlan.sl, true))
      requestedSl = g_gfPlan.sl;

   if(wantsTp && GFStopInstallable(dir, mark, g_gfPlan.tp, false))
      requestedTp = g_gfPlan.tp;

   if(requestedSl <= 0.0 && requestedTp <= 0.0)
   {
      // Exact virtual protection continues on every tick. Reconsider
      // native installation on the next completed bar.
      g_gfPlan.syncRequired = false;
      return;
   }

   if(TxModifyIndex(index, requestedSl, requestedTp))
      g_gfPlan.syncRequired = false;
   else
   {
      // A failed native installation does not disable the local OCO.
      // Avoid submitting the same modification on every intrabar tick.
      g_gfPlan.syncRequired = false;

      PrintFormat("[TX %s] native bracket modification unavailable; "
                  "maintaining exact tester OCO SL=%.8f TP=%.8f",
                  TX_STRATEGY_ID, g_gfPlan.sl, g_gfPlan.tp);
   }
}

bool GFManagePosition()
{
   int held = TxCount(0);

   if(held == 0)
      return false;

   int index = TxNewestIndex(0);

   if(index < 0 ||
      held != 1 ||
      !g_gfPlan.valid ||
      TxNetDirection() != g_gfPlan.direction)
   {
      if(g_gfSignalBar > 0)
         TxBeMarkExit(g_gfSignalBar);

      int closed = TxCloseAll(0, "OF_STATE_GUARD");

      if(closed < held)
         TxNoteMiss();

      return true;
   }

   if(!g_gfPlan.armed && g_gfPlan.exitKind == 0)
      return false;

   int dir = g_gfPlan.direction;
   double mark = (dir > 0) ? TxBid() : TxAsk();

   if(!GFPositive(mark))
   {
      TxNoteMiss();
      return false;
   }

   if(g_gfPlan.exitKind == 0)
   {
      if((double)dir * (mark - g_gfPlan.sl) <= 0.0)
         g_gfPlan.exitKind = 1;
      else if((double)dir * (mark - g_gfPlan.tp) >= 0.0)
         g_gfPlan.exitKind = 2;
   }

   // A crossed protection level is latched until the close is confirmed.
   // This covers opening gaps, newly activated trailing stops and stops
   // too close for native placement.
   if(g_gfPlan.exitKind != 0)
   {
      string reason = "OF_STATE_GUARD";

      if(g_gfPlan.exitKind == 1)
         reason = g_gfPlan.trailOn ? "OF_TRAIL" : "OF_SL";
      else if(g_gfPlan.exitKind == 2)
         reason = "OF_TP";

      if(g_gfSignalBar > 0)
         TxBeMarkExit(g_gfSignalBar);

      int closed = TxCloseAll(0, reason);

      if(closed < held)
         TxNoteMiss();

      return true;
   }

   if(g_gfPlan.syncRequired)
      GFSyncBracket(index, mark);

   return false;
}

//+------------------------------------------------------------------+
//| Entry execution                                                  |
//+------------------------------------------------------------------+
string GFEnter(const int dir)
{
   if(!g_gfReady || !g_gfBarValid || dir == 0)
      return "no qualified closed-bar signal";

   if(g_gfIntegrityLost)
      return "trade stream integrity failure";

   if(g_gfSignalBar != g_gfBar.tape.start ||
      g_gfSignalBar != g_gfSeries.lastTime)
      return "footprint state is not current";

   if(!TxBeFresh(g_gfSignalBar))
      return "stale or non-adjacent signal";

   if(TxBeExitedOn(g_gfSignalBar) || g_gfHeldAtClose)
      return "position open at the signal close";

   if(TxBeLastEntryBar() >= g_gfSignalBar)
      return "entry already attempted";

   if(!TxCanEnter())
      return "TxCore entry guard";

   int exposure = TxBeExposure();

   if(exposure != 0)
      return exposure < 0 ? "unknown exposure" : "existing exposure";

   double ask = TxAsk();
   double bid = TxBid();

   if(!GFPositive(ask) || !GFPositive(bid) || ask < bid)
   {
      TxNoteMiss();
      return "waiting for executable quote";
   }

   double lots = GFEntryLots();

   if(lots <= 0.0)
   {
      g_gfSizingSkips++;

      TxLogBlockOnce("base-unit quantity below tradable minimum, "
                     "above available cap, or incompatible volume step");

      return "base-unit lot conversion skipped";
   }

   double risk = GFInitialRisk();
   double signalClose = g_gfBar.tape.close;

   if(!GFPositive(risk))
      return "invalid initial risk";

   double sl = TxNormPrice(signalClose - (double)dir * risk);
   double tp = TxNormPrice(signalClose + (double)dir * risk * InpTpRMult);

   if(!GFPositive(sl) || !GFPositive(tp) ||
      (double)dir * (signalClose - sl) <= 0.0 ||
      (double)dir * (tp - signalClose) <= 0.0)
      return "invalid OCO levels";

   if(!TxBeReserveEntry(g_gfSignalBar))
      return "entry reservation unavailable";

   GFPlan plan;
   ZeroMemory(plan);

   plan.valid       = true;
   plan.direction   = dir;
   plan.signalBar   = g_gfSignalBar;
   plan.signalClose = signalClose;
   plan.initialRisk = risk;
   plan.sl          = sl;
   plan.tp          = tp;

   string tag = GFTagName(g_gfModels.tag);

   if(tag == "")
      tag = dir > 0 ? "OF_Long" : "OF_Short";

   // The original does not calculate on order fills. Its exit branch
   // is first reached at the following bar close. Attaching the bracket
   // to this entry would introduce exits absent from the source model.
   // This behaviour is restricted to the Strategy Tester.
   if(!TxOpen(dir, lots, 0.0, 0.0, tag))
      return "entry rejected, signal consumed";

   g_gfPlan = plan;

   if(InpLogFootprints)
   {
      PrintFormat("[TX %s] %s %s units=%.8f lots=%.8f "
                  "signal=%.8f R=%.8f SL=%.8f TP=%.8f",
                  TX_STRATEGY_ID, dir > 0 ? "LONG" : "SHORT",
                  tag, lots * g_gfContractSize, lots,
                  signalClose, risk, sl, tp);
   }

   return "";
}

//+------------------------------------------------------------------+
//| TxCore signal telemetry                                          |
//+------------------------------------------------------------------+
string GFMetrics()
{
   if(!g_gfBarValid)
      return g_gfBarNote;

   return StringFormat("%s D=%.2f (%.1f%%) CVD=%.2f B%d/S%d "
                       "RVOL=%.2f POC=%s VWAP=%s prevPOC=%s",
                       GFModeName(),
                       g_gfBar.delta, g_gfBar.deltaPct * 100.0,
                       g_gfSeries.current.cvd,
                       g_gfBar.maxStackBuy, g_gfBar.maxStackSell,
                       g_gfSeries.rvol,
                       DoubleToString(g_gfBar.poc, TxDigits() + 1),
                       DoubleToString(g_gfSeries.vwap, TxDigits()),
                       DoubleToString(g_gfSeries.previous.poc, TxDigits() + 1));
}

string GFRiskNote()
{
   if(!g_gfReady || AccountInfoString(ACCOUNT_CURRENCY) != "USD")
      return "";

   double riskPerLot = TxMoneyPerLot(GFInitialRisk());

   if(!GFPositive(riskPerLot))
      return "";

   double suggestedLots  = InpRiskPerTrade / riskPerLot;
   double suggestedUnits = suggestedLots * g_gfContractSize;
   double remaining = MathMax(0.0, InpDailyGoalUsd - g_gfDailyPnl);

   return StringFormat(" day=$%.2f goalLeft=$%.2f 1R/lot=$%.2f "
                       "budgetQty=%.3f units",
                       g_gfDailyPnl, remaining,
                       riskPerLot, suggestedUnits);
}

void GFBarPass(const bool exitAttempted)
{
   if(TxCount(0) > 0)
   {
      string holding = GFMetrics();

      if(g_gfPlan.valid && g_gfPlan.initialRisk > 0.0)
      {
         int dir = g_gfPlan.direction;
         double average = TxAvgPrice(dir);
         double mark = (dir > 0) ? TxBid() : TxAsk();

         double liveR = 0.0;

         if(GFPositive(average) && GFPositive(mark))
            liveR = (double)dir * (mark - average) / g_gfPlan.initialRisk;

         holding += StringFormat(" R=%.2f SL=%s TP=%s %s",
                                 liveR,
                                 DoubleToString(g_gfPlan.sl, TxDigits()),
                                 DoubleToString(g_gfPlan.tp, TxDigits()),
                                 !g_gfPlan.armed ? "awaiting entry-bar close" :
                                 (g_gfPlan.trailOn ? "trailing" : "OCO"));
      }

      TxSignalHolding(holding);
      return;
   }

   if(exitAttempted ||
      g_gfHeldAtClose ||
      (g_gfSignalBar > 0 && TxBeExitedOn(g_gfSignalBar)))
   {
      TxSignal(TX_STAGE_COOLDOWN, 0.0, 0, 0.0,
               "exit or existing position on the signal close");
      return;
   }

   if(g_gfIntegrityLost)
   {
      TxSignal(TX_STAGE_HALTED, 0.0, 0, 0.0,
               "classified trade stream integrity lost");
      return;
   }

   if(!g_gfReady)
   {
      string reason = g_gfBarNote;

      if(reason == "")
         reason = "waiting for a complete observed trade interval";

      TxSignal(TX_STAGE_IDLE, 0.0, 0, 0.0, reason);
      return;
   }

   if(g_gfSignalBar <= 0 ||
      g_gfSignalBar != iTime(_Symbol, GF_TIMEFRAME, 1))
   {
      TxSignal(TX_STAGE_IDLE, 0.0, 0, 0.0,
               "latest chart bar and footprint interval do not coincide");
      return;
   }

   if(g_gfModels.dayLocked)
   {
      TxSignal(TX_STAGE_COOLDOWN, 0.0, 0, 0.0,
               StringFormat("Pine daily loss lock $%.2f / -$%.2f",
                            g_gfDailyPnl, InpDailyLossLim));
      return;
   }

   if(!g_gfModels.inSession)
   {
      TxSignal(TX_STAGE_COOLDOWN, 0.0, 0, 0.0,
               "signal outside UTC 07:00-18:59");
      return;
   }

   if(g_gfModels.direction != 0)
   {
      int dir = g_gfModels.direction;
      string note = GFEnter(dir);

      if(note != "")
      {
         TxSignal(TX_STAGE_COOLDOWN, 0.0, dir, g_gfBar.poc, note);
         return;
      }

      if(TxCount(0) > 0)
         TxSignalHolding(GFTagName(g_gfModels.tag) + " " + GFMetrics());
      else
         TxSignal(TX_STAGE_ARMED, 100.0, dir, g_gfBar.poc,
                  "entry request accepted");

      return;
   }

   int bias = g_gfBar.deltaPct > 0.0 ? 1 :
              (g_gfBar.deltaPct < 0.0 ? -1 : 0);

   if(g_gfModels.rawLong || g_gfModels.rawShort)
   {
      TxSignal(TX_STAGE_IDLE, 0.0, 0, g_gfBar.poc,
               "EMA200 regime rejected signal " + GFMetrics());
      return;
   }

   bool partial =
      g_gfBar.maxStackBuy >= InpMinStack ||
      g_gfBar.maxStackSell >= InpMinStack ||
      g_gfSeries.rvol >= InpMinRvol;

   string metrics = GFMetrics();

   if(InpShowHud && MQLInfoInteger(MQL_VISUAL_MODE))
      metrics += GFRiskNote();

   TxSignal(partial ? TX_STAGE_SETUP : TX_STAGE_IDLE,
            partial ? 50.0 : 0.0,
            bias, g_gfBar.poc, metrics);
}

//+------------------------------------------------------------------+
//| Optional isolated tests                                          |
//|                                                                  |
//| Compile with TX_GOLD_FOOTPRINT_SELFTEST defined. Synthetic ticks  |
//| never reach the observed stream, historical state, publication    |
//| counters or execution path.                                      |
//+------------------------------------------------------------------+
#ifdef TX_GOLD_FOOTPRINT_SELFTEST

void GFTestTick(MqlTick &tick, const datetime start,
                const int offsetMs, const long bucket,
                const int side, const double volume)
{
   ZeroMemory(tick);

   tick.time_msc = GFStartMs(start) + (long)offsetMs;
   tick.time = (datetime)(tick.time_msc / 1000L);

   tick.last =
      (double)(bucket * (long)InpTicksPerRow) * g_gfTickSize;

   tick.volume_real = volume;
   tick.volume = 999999;

   tick.flags = (uint)(TICK_FLAG_LAST | TICK_FLAG_VOLUME);

   if(side > 0)
      tick.flags |= TICK_FLAG_BUY;
   else if(side < 0)
      tick.flags |= TICK_FLAG_SELL;
}

bool GFTestRows(const int dir)
{
   datetime start = D'2025.01.06 12:00:00';

   long base = 10000L;
   long first = dir > 0 ? base : base + 4L;

   MqlTick ticks[6];

   GFTestTick(ticks[0], start, 1, first,                       -dir, 0.25);
   GFTestTick(ticks[1], start, 2, first + (long)dir,           dir, 2.00);
   GFTestTick(ticks[2], start, 3, first + (long)dir,          -dir, 0.25);
   GFTestTick(ticks[3], start, 4, first + 2L * (long)dir,      dir, 2.50);
   GFTestTick(ticks[4], start, 5, first + 2L * (long)dir,     -dir, 0.25);
   GFTestTick(ticks[5], start, 6, first + 4L * (long)dir,      dir, 6.25);

   GFBar bar;

   if(!GFBuildBar(ticks, 0, 6, start, bar))
      return false;

   if(bar.rowCount != 5 ||
      !GFAlmostEqual(bar.total, 11.5) ||
      !GFAlmostEqual(bar.delta, (double)dir * 10.0))
      return false;

   int stack = dir > 0 ? bar.maxStackBuy : bar.maxStackSell;

   if(stack != 2)
      return false;

   long pocBucket = first + 4L * (long)dir;
   double expectedPoc = 0.5 * (GFRowLow(pocBucket) + GFRowHigh(pocBucket));

   if(!GFAlmostEqual(bar.poc, expectedPoc))
      return false;

   if(bar.val > bar.poc || bar.vah < bar.poc)
      return false;

   GFTape observed;
   GFStartTape(observed, start);

   for(int i = 0; i < 6; i++)
      GFRecordTick(observed, ticks[i]);

   if(!GFSameTape(observed, bar.tape))
      return false;

   observed.count++;

   if(GFSameTape(observed, bar.tape))
      return false;

   return true;
}

bool GFSelfTest()
{
   datetime start = D'2025.01.06 12:00:00';

   MqlTick tick[1];
   GFBar bar;

   GFTestTick(tick[0], start, 1, 10000L, 1, 1.25);

   if(GFTradeSide(tick[0]) != 1)
      return false;

   tick[0].flags |= TICK_FLAG_SELL;

   if(GFTradeSide(tick[0]) != 0 ||
      GFBuildBar(tick, 0, 1, start, bar))
      return false;

   GFTestTick(tick[0], start, 1, 10000L, 0, 1.25);

   if(GFTradeSide(tick[0]) != 0 ||
      GFBuildBar(tick, 0, 1, start, bar))
      return false;

   GFTestTick(tick[0], start, 1, 10000L, -1, 0.0);

   // Positive integer volume must never replace missing volume_real.
   if(GFTradeSide(tick[0]) != 0 ||
      GFBuildBar(tick, 0, 1, start, bar))
      return false;

   GFTestTick(tick[0], start, 1, 10000L, 1, 5.0);

   // A quote carrying cached Last and volume fields is not a trade.
   tick[0].flags = (uint)(TICK_FLAG_BID | TICK_FLAG_ASK);

   if(GFTradeSide(tick[0]) != 0 ||
      GFBuildBar(tick, 0, 1, start, bar))
      return false;

   // The first millisecond of the following interval is excluded.
   GFTestTick(tick[0], start, GF_BAR_MILLISECONDS, 10000L, 1, 1.0);

   if(GFBuildBar(tick, 0, 1, start, bar))
      return false;

   GFTestTick(tick[0], start, GF_BAR_MILLISECONDS - 1, 10000L, -1, 1.0);

   if(!GFBuildBar(tick, 0, 1, start, bar))
      return false;

   if(!GFTestRows(1) || !GFTestRows(-1))
      return false;

   if(!GFAlmostEqual(
         GFBaseUnitsToLots(1.0, 100.0, 0.01, 100.0, 0.01, 2.0),
         0.01))
      return false;

   if(GFBaseUnitsToLots(0.99, 100.0, 0.01, 100.0, 0.01, 2.0) != 0.0)
      return false;

   if(GFBaseUnitsToLots(1.0, 100.0, 0.10, 100.0, 0.10, 2.0) != 0.0)
      return false;

   if(!GFAlmostEqual(
         GFBaseUnitsToLots(2.99, 100.0, 0.01, 100.0, 0.01, 2.0),
         0.02))
      return false;

   if(!GFAlmostEqual(
         GFBaseUnitsToLots(75.0, 100.0, 0.25, 100.0, 0.25, 2.0),
         0.75))
      return false;

   if(GFBaseUnitsToLots(1.0, 0.0, 0.01, 100.0, 0.01, 2.0) != 0.0)
      return false;

   return true;
}

#endif

//+------------------------------------------------------------------+
//| Validation and lifecycle                                         |
//+------------------------------------------------------------------+
bool GFInputsValid()
{
   if(InpTicksPerRow < 1 || InpTicksPerRow > 100 ||
      InpVaPct < 50 || InpVaPct > 90 ||
      InpImbPct < 150 || InpImbPct > 600 ||
      InpMinStack < 1 || InpMinStack > 6 ||
      !GFWithin(InpMinDeltaPct, 0.05, 0.60) ||
      !GFWithin(InpMinRvol, 0.8, 3.0) ||
      InpSwingLen < 5 || InpSwingLen > GF_MAX_SWING)
      return false;

   if((int)InpStratMode < (int)GF_IMBALANCE ||
      (int)InpStratMode > (int)GF_COMBINED)
      return false;

   if(InpAtrLen < 5 || InpAtrLen > 50 ||
      !GFWithin(InpSlAtrMult, 0.8, 4.0) ||
      InpMinSlTicks < 5 || InpMinSlTicks > 100 ||
      !GFWithin(InpTpRMult, 1.0, 5.0) ||
      !GFWithin(InpTrailTrigR, 0.5, 3.0) ||
      !GFWithin(InpTrailOffAtr, 0.3, 2.5))
      return false;

   if(!GFPositive(InpDailyLossLim) || InpDailyLossLim < 200.0 ||
      !GFPositive(InpDailyGoalUsd) || InpDailyGoalUsd < 500.0 ||
      !GFPositive(InpRiskPerTrade) || InpRiskPerTrade < 100.0 ||
      !GFPositive(InpBaseUnits))
      return false;

   if(!GFPositive(InpAllocatedCapital) ||
      !GFPositive(InpMaxLots) ||
      InpSizingMode != TX_SIZE_FIXED ||
      InpServerGmtWinter < -12 || InpServerGmtWinter > 14 ||
      InpSlippagePoints < 0 ||
      InpMaxSpreadPoints < 0)
      return false;

   return true;
}

bool GFLoadContract()
{
   g_gfTickSize     = SymbolInfoDouble(_Symbol, SYMBOL_TRADE_TICK_SIZE);
   g_gfContractSize = SymbolInfoDouble(_Symbol, SYMBOL_TRADE_CONTRACT_SIZE);
   g_gfVolumeMin    = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_MIN);
   g_gfVolumeMax    = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_MAX);
   g_gfVolumeStep   = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_STEP);

   return GFPositive(g_gfTickSize) &&
          GFPositive(g_gfContractSize) &&
          GFPositive(g_gfVolumeMin) &&
          GFPositive(g_gfVolumeMax) &&
          GFPositive(g_gfVolumeStep) &&
          g_gfVolumeMax >= g_gfVolumeMin &&
          GFPositive(TxPoint());
}

void GFResetRuntime()
{
   ZeroMemory(g_gfObserved);
   ZeroMemory(g_gfBar);
   ZeroMemory(g_gfSeries);
   ZeroMemory(g_gfModels);
   ZeroMemory(g_gfPlan);

   g_gfSeedAttempted    = false;
   g_gfSignalBar        = 0;
   g_gfBarValid         = false;
   g_gfReady            = false;
   g_gfHeldAtClose      = false;

   g_gfEquityDay        = 0;
   g_gfDayStartEquity   = 0.0;
   g_gfDailyPnl         = 0.0;

   g_gfObservedBars     = 0;
   g_gfQualifiedBars    = 0;
   g_gfQualifiedTrades  = 0;
   g_gfReadyBars        = 0;
   g_gfRejectedBars     = 0;
   g_gfHistoryBars      = 0;
   g_gfHistoryRejected  = 0;
   g_gfHistoryErrors    = 0;
   g_gfStreamMismatches = 0;
   g_gfAmbiguousTrades  = 0;
   g_gfSizingSkips      = 0;

   g_gfIntegrityLost    = false;
   g_gfLastCopyError    = 0;
   g_gfLastDataIssue    = "";
   g_gfBarNote          = "";

   g_txBeTesterEntryBar = 0;
   g_txBeTesterExitBar  = 0;

   // EMA200 needs a substantially longer decay window. With the
   // optional regime disabled, retain enough history for ATR, the
   // largest swing window and complete session state.
   g_gfWarmRequired =
      InpUseHtfReg ? 6 * GF_EMA_PERIOD :
      (int)MathMax(300, 10 * InpAtrLen);

   g_gfWarmRequired =
      (int)MathMax(g_gfWarmRequired, InpSwingLen + 1);

   g_gfWarmRequired =
      (int)MathMax(g_gfWarmRequired, GF_RVOL_PERIOD);
}

int OnInit()
{
   // This check deliberately precedes TxInit and every other framework
   // operation capable of establishing a live execution context.
   if(MQLInfoInteger(MQL_TESTER) == 0)
   {
      PrintFormat("[TX %s] REFUSED: Strategy Tester only. "
                  "Live, demo and terminal shadow attachment are disabled.",
                  TX_STRATEGY_ID);
      return INIT_FAILED;
   }

   if(!TxBeChartOk(GF_SYMBOL, GF_TIMEFRAME))
      return INIT_PARAMETERS_INCORRECT;

   if(PeriodSeconds(_Period) != GF_BAR_SECONDS)
      return INIT_PARAMETERS_INCORRECT;

   if(!GFInputsValid())
   {
      PrintFormat("[TX %s] invalid footprint, mode, risk or sizing inputs. "
                  "Use TX_SIZE_FIXED and a positive InpBaseUnits.",
                  TX_STRATEGY_ID);
      return INIT_PARAMETERS_INCORRECT;
   }

   if(InpUseDailyGuard && AccountInfoString(ACCOUNT_CURRENCY) != "USD")
   {
      PrintFormat("[TX %s] the Pine USD daily equity guard requires "
                  "a USD tester deposit currency.",
                  TX_STRATEGY_ID);
      return INIT_PARAMETERS_INCORRECT;
   }

   if(!GFLoadContract())
   {
      PrintFormat("[TX %s] unsuitable symbol specification: "
                  "tick=%.10f contract=%.8f min=%.8f max=%.8f step=%.8f",
                  TX_STRATEGY_ID, g_gfTickSize, g_gfContractSize,
                  g_gfVolumeMin, g_gfVolumeMax, g_gfVolumeStep);
      return INIT_FAILED;
   }

   GFResetRuntime();

#ifdef TX_GOLD_FOOTPRINT_SELFTEST
   if(!GFSelfTest())
   {
      PrintFormat("[TX %s] footprint self-test failed", TX_STRATEGY_ID);
      return INIT_FAILED;
   }

   PrintFormat("[TX %s] isolated footprint self-tests passed", TX_STRATEGY_ID);
   GFResetRuntime();
#endif

   if(!TxInit())
      return INIT_FAILED;

   g_gfStarted = true;

   double lots = GFEntryLots();

   PrintFormat("[TX %s] tester-only mode=%s symbol=%s M15 "
               "source=COPY_TICKS_TRADE tick=%.10f contract=%.8f "
               "base_units=%.8f lots=%.8f min=%.8f step=%.8f "
               "warm_required=%d UTC_filter=%d EMA200=%d",
               TX_STRATEGY_ID, GFModeName(), _Symbol,
               g_gfTickSize, g_gfContractSize,
               InpBaseUnits, lots, g_gfVolumeMin, g_gfVolumeStep,
               g_gfWarmRequired,
               InpUseSess ? 1 : 0,
               InpUseHtfReg ? 1 : 0);

   if(lots <= 0.0)
   {
      PrintFormat("[TX %s] requested %.8f base units cannot be represented "
                  "within the symbol volume rules and lot cap. "
                  "Signals will be evaluated, entries will be skipped.",
                  TX_STRATEGY_ID, InpBaseUnits);
   }

   PrintFormat("[TX %s] real-tick modelling required. "
               "Quote-only and unclassified feeds are rejected. "
               "Historical warm-up does not qualify a run.",
               TX_STRATEGY_ID);

   TxSignal(TX_STAGE_IDLE, 0.0, 0, 0.0,
            "waiting for verified side-classified trade history");

   return INIT_SUCCEEDED;
}

bool GFPublicationDataReady()
{
   return g_gfStarted &&
          g_gfQualifiedBars > 0 &&
          g_gfQualifiedTrades > 0 &&
          g_gfReadyBars > 0 &&
          !g_gfIntegrityLost;
}

double OnTester()
{
   // Print output may be suppressed during optimization. Invalid
   // passes also receive a rejecting custom optimization criterion.
   if(!GFPublicationDataReady())
      return -DBL_MAX;

   if(g_txLive)
      return TesterStatistics(STAT_PROFIT);

   return TxEquity() - InpAllocatedCapital;
}

void OnDeinit(const int reason)
{
   if(MQLInfoInteger(MQL_TESTER) == 0)
      return;

   bool publishable = GFPublicationDataReady();

   if(g_gfStarted)
   {
      PrintFormat("[TX %s] footprint data summary "
                  "observed_bars=%I64d qualified_bars=%I64d "
                  "qualified_trades=%I64d ready_bars=%I64d "
                  "rejected_bars=%I64d historical_bars=%I64d "
                  "historical_rejected=%I64d copy_errors=%I64d "
                  "stream_mismatches=%I64d ambiguous_trades=%I64d "
                  "sizing_skips=%I64d integrity_lost=%d",
                  TX_STRATEGY_ID,
                  g_gfObservedBars, g_gfQualifiedBars,
                  g_gfQualifiedTrades, g_gfReadyBars,
                  g_gfRejectedBars, g_gfHistoryBars,
                  g_gfHistoryRejected, g_gfHistoryErrors,
                  g_gfStreamMismatches, g_gfAmbiguousTrades,
                  g_gfSizingSkips, g_gfIntegrityLost ? 1 : 0);

      TxDeinit(reason);
   }

   if(!publishable)
   {
      string why;

      if(!g_gfStarted)
         why = "tester initialization failed";
      else if(g_gfIntegrityLost)
         why = "classified trade stream integrity failure";
      else if(g_gfQualifiedBars <= 0 || g_gfQualifiedTrades <= 0)
         why = "no verified in-run side-classified Last trades";
      else
         why = "insufficient verified closed bars or complete session history";

      PrintFormat("[TX_DATA_UNAVAILABLE] strategy_id=%s magic=%I64u "
                  "symbol=%s timeframe=M15 source=COPY_TICKS_TRADE "
                  "qualified_bars=%I64d qualified_trades=%I64d "
                  "ready_bars=%I64d reason=%s last_issue=%s",
                  TX_STRATEGY_ID, (ulong)TX_DEFAULT_MAGIC, _Symbol,
                  g_gfQualifiedBars, g_gfQualifiedTrades,
                  g_gfReadyBars, why, g_gfLastDataIssue);
   }

   ArrayFree(g_gfTicks);
   ArrayFree(g_gfRows);

   g_gfStarted = false;
}

void OnTimer()
{
   if(g_gfStarted && MQLInfoInteger(MQL_TESTER) != 0)
      TxOnTimer();
}

void OnTradeTransaction(const MqlTradeTransaction &trans,
                        const MqlTradeRequest &request,
                        const MqlTradeResult &result)
{
   if(g_gfStarted && MQLInfoInteger(MQL_TESTER) != 0)
      TxOnTradeTransaction(trans, request, result);
}

//+------------------------------------------------------------------+
//| Tick processing                                                  |
//+------------------------------------------------------------------+
void OnTick()
{
   if(!g_gfStarted || MQLInfoInteger(MQL_TESTER) == 0)
      return;

   MqlTick current;
   bool haveTick = SymbolInfoTick(_Symbol, current);

   if(!haveTick || current.time <= 0)
   {
      // A missed observation prevents the affected interval from being
      // presented later as a completely reconciled footprint.
      if(g_gfObserved.start > 0)
         g_gfObserved.invalid++;

      if(TxOnTickBegin())
         GFManagePosition();

      return;
   }

   datetime slot = GFSlot(current.time);

   if(slot <= 0)
      return;

   bool firstTick = (g_gfObserved.start == 0);
   bool rollover = (!firstTick && slot > g_gfObserved.start);

   if(!firstTick && slot < g_gfObserved.start)
   {
      g_gfObserved.invalid++;

      if(g_gfReadyBars > 0)
         g_gfIntegrityLost = true;

      if(TxOnTickBegin())
         GFManagePosition();

      return;
   }

   double closingEquity = 0.0;
   bool heldAtClose = false;

   if(rollover)
   {
      // TxCore's book still contains the final mark of the preceding
      // tick. Snapshot it before processing the next bar's first tick.
      closingEquity = TxEquity();
      heldAtClose = (TxCount(0) > 0);
   }

   bool enabled = TxOnTickBegin();

   if(firstTick)
   {
      GFStartTape(g_gfObserved, slot);
   }
   else if(rollover)
   {
      // Process the completed interval exactly once, independently of
      // TxCore's deferred-entry and missing-data retry mechanism.
      GFClosedBar(g_gfObserved, closingEquity, heldAtClose);

      if(TxCount(0) > 0)
      {
         GFUpdateExitPlan();

         if(g_gfPlan.armed)
            g_gfPlan.syncRequired = true;
      }

      GFStartTape(g_gfObserved, slot);
   }

   // The current tick belongs exclusively to the new/current interval.
   // Neither its Last nor its volume can enter the preceding signal.
   GFRecordTick(g_gfObserved, current);

   if(!enabled || IsStopped())
      return;

   bool barPass = TxIsNewBar();

   // OCO enforcement remains intrabar. Indicator updates and trailing
   // decisions are confined to the completed-bar path above.
   bool exitAttempted = GFManagePosition();

   if(!barPass)
      return;

   // Retries and spread/session deferrals reuse the frozen signal.
   // No history is copied and no rolling accumulator advances twice.
   GFBarPass(exitAttempted);

   TxOnBarEnd();
}
//+------------------------------------------------------------------+