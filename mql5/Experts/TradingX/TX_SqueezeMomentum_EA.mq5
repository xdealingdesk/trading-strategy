//+------------------------------------------------------------------+
//|                                        TX_SqueezeMomentum_EA.mq5 |
//|  Trading X Strategy Library                                      |
//|                                                                  |
//|  Squeeze Momentum                                                |
//|  LazyBear's "Squeeze Momentum Indicator": Bollinger Bands inside |
//|  the Keltner Channel mark a volatility squeeze; the trade is     |
//|  taken when the squeeze releases, in the momentum direction.     |
//|   Entry : squeeze on for at least InpMinSqueezeBars bars and     |
//|           released on the last closed bar; long when momentum    |
//|           is positive and rising, short when negative and        |
//|           falling                                                |
//|   Stop  : ATR multiple from entry                                |
//|   Exit  : momentum fades two bars in a row or changes sign,      |
//|           or the stop                                            |
//+------------------------------------------------------------------+
#property copyright "Trading X"
#property version   "1.00"
#property description "Trading X Strategy Library - Squeeze Momentum"

#define TX_STRATEGY_ID   "tx-squeeze"
#define TX_STRATEGY_NAME "Squeeze Momentum"
#define TX_FAMILY        "MOMENTUM"
#define TX_RISK_CLASS    "MEDIUM"
#define TX_DEFAULT_MAGIC 20263110

input group "=== Strategy: Squeeze Momentum ==="
input int    InpBbLength       = 20;    // Bollinger Bands length
input double InpBbMult         = 2.0;   // Bollinger Bands deviation multiplier
input int    InpKcLength       = 20;    // Keltner Channel length (also the momentum length)
input double InpKcMult         = 1.5;   // Keltner Channel range multiplier
input int    InpMinSqueezeBars = 4;     // Squeeze bars required before a release counts
input int    InpAtrPeriod      = 14;    // ATR period
input double InpAtrStopMult    = 2.0;   // Stop distance, ATR multiples
input bool   InpAllowShort     = true;  // Trade short signals

#include <TradingX\TxCore.mqh>

datetime g_lastSignalBar = 0;      // release bar of the last entry (persisted): a restart cannot trade it twice
bool     g_barPending = false;     // a newly closed bar still has to be processed (kept while data is not ready)
bool     g_seeded = false;         // exits and radar have run at least once since the (re)start

int OnInit()
{
   if(InpBbLength < 2 || InpKcLength < 2 || InpBbMult <= 0.0 || InpKcMult <= 0.0 || InpMinSqueezeBars < 1
      || InpAtrPeriod < 1 || InpAtrStopMult <= 0.0)
   {
      Print("TX_SqueezeMomentum: lengths must be >= 2, multipliers > 0, InpMinSqueezeBars >= 1, InpAtrPeriod >= 1");
      return INIT_PARAMETERS_INCORRECT;
   }
   g_barPending = false; g_seeded = false;
   g_lastSignalBar = (datetime)TxStateGet("signal_bar", 0.0);
   return TxInit() ? INIT_SUCCEEDED : INIT_FAILED;
}

void OnDeinit(const int reason) { TxDeinit(reason); }

void OnTimer() { TxOnTimer(); }

void OnTradeTransaction(const MqlTradeTransaction &trans, const MqlTradeRequest &request, const MqlTradeResult &result)
{
   TxOnTradeTransaction(trans, request, result);
}

//--- Squeeze state of the closed bar at array index k (0 = last closed bar):
//--- Bollinger Bands (SMA +/- mult x population stdev) inside the Keltner Channel (SMA +/- mult x SMA of true range)
bool SqueezeOn(const MqlRates &r[], const int k)
{
   double basis = 0.0, var = 0.0, ma = 0.0, range = 0.0;
   for(int i = k; i < k + InpBbLength; i++)
      basis += r[i].close;
   basis /= InpBbLength;
   for(int i = k; i < k + InpBbLength; i++)
      var += (r[i].close - basis) * (r[i].close - basis);
   double dev = InpBbMult * MathSqrt(var / InpBbLength);
   for(int i = k; i < k + InpKcLength; i++)
   {
      ma += r[i].close;
      range += MathMax(r[i].high - r[i].low, MathMax(MathAbs(r[i].high - r[i + 1].close), MathAbs(r[i].low - r[i + 1].close)));
   }
   ma /= InpKcLength;
   range /= InpKcLength;
   return (basis - dev > ma - range * InpKcMult && basis + dev < ma + range * InpKcMult);
}

//--- Momentum of the closed bar at array index k: linear-regression value at the last bar (offset 0), over the
//--- KC length, of  close - ((highest high + lowest low) / 2 + SMA(close)) / 2
double Momentum(const MqlRates &r[], const int k)
{
   int n = InpKcLength;
   double sx = 0.0, sy = 0.0, sxy = 0.0, sxx = 0.0;
   for(int j = 0; j < n; j++)
   {
      int b = k + j;                              // j bars before bar k
      double hh = r[b].high, ll = r[b].low, sma = 0.0;
      for(int i = b; i < b + n; i++)
      {
         hh = MathMax(hh, r[i].high);
         ll = MathMin(ll, r[i].low);
         sma += r[i].close;
      }
      double d = r[b].close - ((hh + ll) / 2.0 + sma / n) / 2.0;
      double x = n - 1 - j;                       // oldest bar of the window is x = 0, bar k is x = n - 1
      sx += x; sy += d; sxy += x * d; sxx += x * x;
   }
   double slope = (n * sxy - sx * sy) / (n * sxx - sx * sx);
   return (sy - slope * sx) / n + slope * (n - 1);
}

void OnTick()
{
   if(!TxOnTickBegin())
      return;
   if(TxIsNewBar())
      g_barPending = true;
   if(!g_barPending && g_seeded)
      return;                                     // bar-close strategy; the first tick after a (re)start only runs exits and radar

   int span = MathMax(InpBbLength, InpKcLength), cap = InpMinSqueezeBars + 20;
   int need = MathMax(cap + span + 1, 2 * InpKcLength + 1);
   MqlRates r[];
   ArraySetAsSeries(r, true);                     // closed bars only: r[0] = bar 1, r[1] = bar 2, ...
   if(CopyRates(_Symbol, _Period, 1, need, r) != need)
      return;
   double atr = TxAtrRma(InpAtrPeriod, 1);
   double val1 = Momentum(r, 0), val2 = Momentum(r, 1), val3 = Momentum(r, 2);
   if(!TxValid(atr) || atr <= 0.0 || !TxValid(val1) || !TxValid(val2) || !TxValid(val3))
      return;

   bool on1 = SqueezeOn(r, 0);
   int len = 0;                                   // squeeze bars in a row, ending at bar 1 (still on) or at bar 2 (just released)
   for(int k = on1 ? 0 : 1; len < cap && SqueezeOn(r, k); k++)
      len++;
   bool released = (!on1 && len >= InpMinSqueezeBars);

   // exits: momentum fading two bars in a row, or momentum on the wrong side of zero. What is left is
   // counted here because right after a live close the terminal can still list the position for a moment.
   int held = TxCount(0);
   if(TxCount(1) > 0 && ((val1 < val2 && val2 < val3) || val1 < 0.0))
      held -= TxCloseAll(1, val1 < 0.0 ? "Squeeze momentum negative" : "Squeeze momentum fading");
   if(TxCount(-1) > 0 && ((val1 > val2 && val2 > val3) || val1 > 0.0))
      held -= TxCloseAll(-1, val1 > 0.0 ? "Squeeze momentum positive" : "Squeeze momentum fading");

   // entry: the release of a long enough squeeze, taken once, on the bar that follows it
   if(g_barPending && released && held <= 0 && r[0].time != g_lastSignalBar)
   {
      int dir = 0;
      if(val1 > 0.0 && val1 > val2) dir = 1;
      if(val1 < 0.0 && val1 < val2 && InpAllowShort) dir = -1;
      if(dir != 0)
      {
         double stopDist = atr * InpAtrStopMult;
         double price = (dir > 0) ? TxAsk() : TxBid();
         if(TxOpen(dir, TxLotsForRisk(stopDist), price - dir * stopDist, 0.0, dir > 0 ? "Squeeze release long" : "Squeeze release short"))
         {
            g_lastSignalBar = r[0].time;
            TxStateSet("signal_bar", (double)g_lastSignalBar);
         }
      }
   }

   // signal stage for the radar
   if(TxCount(0) > 0)
      TxSignalHolding(StringFormat("holding, momentum %s", (val1 > val2) == (TxNetDirection() > 0) ? "building" : "fading"));
   else if(on1)
   {
      int bias = (val1 > 0.0) ? 1 : (val1 < 0.0 ? -1 : 0);
      string note = StringFormat("squeeze on for %d%s bars", len, len >= cap ? "+" : "");
      if(len >= InpMinSqueezeBars)
         TxSignal(TX_STAGE_ARMED, 80.0 + (len - InpMinSqueezeBars), bias, 0.0, note + ", waiting for the release");
      else
         TxSignal(TX_STAGE_SETUP, 20.0 + 60.0 * len / InpMinSqueezeBars, bias, 0.0,
                  note + StringFormat(", %d needed", InpMinSqueezeBars));
   }
   else
      TxSignal(TX_STAGE_IDLE, 0.0, 0, 0.0, "no squeeze");
   TxOnBarEnd();
   g_barPending = false;
   g_seeded = true;
}
//+------------------------------------------------------------------+
