//+------------------------------------------------------------------+
//|                                             TX_SuperTrend_EA.mq5 |
//|  Trading X Strategy Library                                      |
//|                                                                  |
//|  SuperTrend Flip                                                 |
//|  Stop-and-reverse on the SuperTrend line, same maths as          |
//|  TradingView ta.supertrend (hl2 +/- multiplier x Wilder ATR).    |
//|   Entry : the SuperTrend direction flips on a closed bar,        |
//|           optionally only on the trend-EMA side of price         |
//|   Stop  : a hard stop InpStopBufferAtr ATR beyond the SuperTrend |
//|           line, trailed with it. The line itself only acts on a  |
//|           close, as in the original: a stop on the line would be |
//|           taken out by wicks while the trend is still intact     |
//|   Exit  : the line turns against the position (always, even      |
//|           when the filter blocks the reverse entry), or the stop |
//+------------------------------------------------------------------+
#property copyright "Trading X"
#property version   "1.00"
#property description "Trading X Strategy Library - SuperTrend Flip"

#define TX_STRATEGY_ID   "tx-supertrend"
#define TX_STRATEGY_NAME "SuperTrend Flip"
#define TX_FAMILY        "TREND"
#define TX_RISK_CLASS    "MEDIUM"
#define TX_DEFAULT_MAGIC 20263020

input group "=== Strategy: SuperTrend ==="
input int    InpAtrPeriod  = 10;    // ATR period
input double InpMultiplier = 3.0;   // ATR multiplier of the bands
input double InpStopBufferAtr = 1.0; // Hard stop this many ATR beyond the line (0 = on the line)
input int    InpTrendEma   = 0;     // Trend filter EMA (0 = off)
input bool   InpAllowShort = true;  // Trade short signals

#include <TradingX\TxCore.mqh>

int g_hTrend = INVALID_HANDLE;

int OnInit()
{
   if(InpAtrPeriod < 1 || InpAtrPeriod > 500 || InpMultiplier <= 0.0 || InpMultiplier > 20.0 || InpTrendEma < 0
      || InpStopBufferAtr < 0.0)
   {
      Print("TX_SuperTrend: InpAtrPeriod must be 1..500, InpMultiplier above 0 up to 20, InpTrendEma >= 0 and InpStopBufferAtr >= 0");
      return INIT_PARAMETERS_INCORRECT;
   }
   if(InpTrendEma > 0)
   {
      g_hTrend = iMA(_Symbol, _Period, InpTrendEma, 0, MODE_EMA, PRICE_CLOSE);
      if(g_hTrend == INVALID_HANDLE)
         return INIT_FAILED;
   }
   return TxInit() ? INIT_SUCCEEDED : INIT_FAILED;
}

void OnDeinit(const int reason)
{
   TxDeinit(reason);
   if(g_hTrend != INVALID_HANDLE) IndicatorRelease(g_hTrend);
}

void OnTimer() { TxOnTimer(); }

void OnTradeTransaction(const MqlTradeTransaction &trans, const MqlTradeRequest &request, const MqlTradeResult &result)
{
   TxOnTradeTransaction(trans, request, result);
}

//--- One pass over the closed bars: Wilder ATR and the SuperTrend recursion in the same loop.
//--- line / dir / atr / close1 describe the last closed bar, dirPrev the bar before it (+1 up, -1 down).
bool SuperTrendCalc(double &line, int &dir, int &dirPrev, double &atr, double &close1)
{
   MqlRates r[];
   ArraySetAsSeries(r, false);
   // bars the recursion needs before its direction stops depending on where the window starts:
   // wide bands flip rarely, so the need grows with the square of the multiplier
   int minBars = (int)MathMax(MathMax(200.0, 10.0 * InpAtrPeriod), MathCeil(10.0 * InpMultiplier * InpMultiplier));
   int got = CopyRates(_Symbol, _Period, 1, MathMax(400, minBars), r);   // r[got-1] = last closed bar
   if(got < minBars)
   {
      TxNoteMiss();   // history too short or still loading: the framework runs this bar again on the next tick
      return false;
   }
   double upper = 0.0, lower = 0.0;
   atr = 0.0; dir = -1; dirPrev = -1;
   for(int i = 0; i < got; i++)
   {
      double tr = r[i].high - r[i].low;
      if(i > 0)
         tr = MathMax(tr, MathMax(MathAbs(r[i].high - r[i - 1].close), MathAbs(r[i].low - r[i - 1].close)));
      if(i < InpAtrPeriod)
      {
         atr += tr;
         if(i < InpAtrPeriod - 1) continue;
         atr /= InpAtrPeriod;
      }
      else
         atr = (atr * (InpAtrPeriod - 1) + tr) / InpAtrPeriod;

      double mid = (r[i].high + r[i].low) / 2.0;
      double upperBasic = mid + InpMultiplier * atr, lowerBasic = mid - InpMultiplier * atr;
      dirPrev = dir;
      if(i == InpAtrPeriod - 1)
      {
         // first bar that has an ATR: TradingView starts on the upper band (down)
         upper = upperBasic; lower = lowerBasic; dir = -1;
         continue;
      }
      double prevClose = r[i - 1].close;
      if(lowerBasic > lower || prevClose < lower) lower = lowerBasic;
      if(upperBasic < upper || prevClose > upper) upper = upperBasic;
      if(dirPrev < 0) dir = (r[i].close > upper) ? 1 : -1;   // the previous line was the upper band
      else            dir = (r[i].close < lower) ? -1 : 1;   // the previous line was the lower band
   }
   line = (dir > 0) ? lower : upper;
   close1 = r[got - 1].close;
   return (atr > 0.0);
}

void OnTick()
{
   if(!TxOnTickBegin())
      return;
   if(!TxIsNewBar())
      return;

   double line = 0.0, atr = 0.0, close1 = 0.0;
   int dir = 0, dirPrev = 0;
   if(!SuperTrendCalc(line, dir, dirPrev, atr, close1))
      return;
   double ema1 = (InpTrendEma > 0) ? TxBuf(g_hTrend, 0, 1) : 0.0;
   if(!TxValid(ema1))
      return;

   // exits: a line that points against the position always closes it. What is left is counted here
   // because right after a live close the terminal can still list the position for a moment.
   int held = TxCount(0);
   held -= TxCloseAll(-dir, dir > 0 ? "SuperTrend flip up" : "SuperTrend flip down");

   // a position that stays with the trend gets its hard stop trailed behind the line
   double hardStop = line - dir * InpStopBufferAtr * atr;
   TxTrailStops(dir, hardStop);

   // entries: only on the bar where the direction flipped
   if(held == 0 && dir != dirPrev && (dir > 0 || InpAllowShort)
      && (InpTrendEma <= 0 || (dir > 0 ? close1 > ema1 : close1 < ema1)))
   {
      double price = (dir > 0) ? TxAsk() : TxBid();
      double stopDist = MathMax(dir * (price - hardStop), 0.5 * atr);
      TxOpen(dir, TxLotsForRisk(stopDist), price - dir * stopDist, 0.0, dir > 0 ? "SuperTrend long" : "SuperTrend short");
   }

   // signal stage for the radar
   double dist = MathAbs(close1 - line) / atr;   // last close to the line it must cross, in ATR
   if(TxCount(0) > 0)
      TxSignalHolding(StringFormat("holding, SuperTrend line %.2f ATR away", dist));
   else
   {
      int want = -dir;                           // the flip that can happen next
      // a close beyond the line also passes the EMA filter when the line itself is beyond the EMA
      bool filterOk = (InpTrendEma <= 0 || (want > 0 ? line > ema1 : line < ema1));
      if(want < 0 && !InpAllowShort)
         TxSignal(TX_STAGE_IDLE, 0.0, 0, 0.0, "uptrend, shorts disabled");
      else if(dist < 0.25 && filterOk)
         TxSignal(TX_STAGE_ARMED, 100.0 - dist * 80.0, want, line,
                  StringFormat("close %.2f ATR from the SuperTrend line", dist));
      else if(dist < 1.0)
         TxSignal(TX_STAGE_SETUP, 80.0 - dist * 60.0, want, line,
                  StringFormat("close %.2f ATR from the SuperTrend line%s", dist, filterOk ? "" : ", EMA filter against"));
      else
         TxSignal(TX_STAGE_IDLE, MathMax(0.0, 30.0 - dist * 10.0), 0, 0.0,
                  StringFormat("close %.2f ATR from the SuperTrend line", dist));
   }
   TxOnBarEnd();
}
//+------------------------------------------------------------------+
