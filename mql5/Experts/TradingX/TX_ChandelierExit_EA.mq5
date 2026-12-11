//+------------------------------------------------------------------+
//|                                         TX_ChandelierExit_EA.mq5 |
//|  Trading X Strategy Library                                      |
//|                                                                  |
//|  Chandelier Exit                                                 |
//|  Stop-and-reverse on the two chandelier stops of the "Chandelier |
//|  Exit" script (everget): highest high (or close) minus N ATR for |
//|  longs, lowest low (or close) plus N ATR for shorts.             |
//|   Entry : the direction turns on a closed bar: long when the     |
//|           close breaks above the short stop, short when it       |
//|           breaks below the long stop                             |
//|   Stop  : a hard stop InpStopBufferAtr ATR beyond the chandelier |
//|           stop of the trade's side, trailed with it. The         |
//|           chandelier stop itself only acts on a close            |
//|   Exit  : the direction turns against the position, or the stop  |
//+------------------------------------------------------------------+
#property copyright "Trading X"
#property version   "1.00"
#property description "Trading X Strategy Library - Chandelier Exit"

#define TX_STRATEGY_ID   "tx-chandelier"
#define TX_STRATEGY_NAME "Chandelier Exit"
#define TX_FAMILY        "TREND"
#define TX_RISK_CLASS    "MEDIUM"
#define TX_DEFAULT_MAGIC 20263070

input group "=== Strategy: Chandelier Exit ==="
input int    InpLength     = 22;    // ATR period and look-back of the extremes
input double InpMultiplier = 3.0;   // ATR multiplier
input double InpStopBufferAtr = 1.0; // Hard stop this many ATR beyond the chandelier stop (0 = on it)
input bool   InpUseClose   = true;  // Use the close instead of high / low for the extremes
input bool   InpAllowShort = true;  // Trade short signals

#include <TradingX\TxCore.mqh>

int OnInit()
{
   if(InpLength < 1 || InpLength > 500 || InpMultiplier <= 0.0 || InpMultiplier > 20.0 || InpStopBufferAtr < 0.0)
   {
      Print("TX_ChandelierExit: InpLength must be 1..500, InpMultiplier above 0 up to 20 and InpStopBufferAtr >= 0");
      return INIT_PARAMETERS_INCORRECT;
   }
   return TxInit() ? INIT_SUCCEEDED : INIT_FAILED;
}

void OnDeinit(const int reason)
{
   TxDeinit(reason);
}

void OnTimer() { TxOnTimer(); }

void OnTradeTransaction(const MqlTradeTransaction &trans, const MqlTradeRequest &request, const MqlTradeResult &result)
{
   TxOnTradeTransaction(trans, request, result);
}

//--- One pass over the closed bars: Wilder ATR, both chandelier stops and the direction in the same loop.
//--- The outputs describe the last closed bar, dirPrev the bar before it (+1 long, -1 short).
bool ChandelierCalc(double &longStop, double &shortStop, int &dir, int &dirPrev, double &atr, double &close1)
{
   MqlRates r[];
   ArraySetAsSeries(r, false);
   // bars the recursion needs before its direction stops depending on where the window starts:
   // wide stops are crossed rarely, so the need grows with the square of the multiplier
   int minBars = (int)MathMax(MathMax(200.0, 10.0 * InpLength), MathCeil(10.0 * InpMultiplier * InpMultiplier));
   int got = CopyRates(_Symbol, _Period, 1, MathMax(400, minBars), r);   // r[got-1] = last closed bar
   if(got < minBars)
   {
      TxNoteMiss();   // history too short or still loading: the framework runs this bar again on the next tick
      return false;
   }
   atr = 0.0; longStop = 0.0; shortStop = 0.0; dir = 1; dirPrev = 1;
   for(int i = 0; i < got; i++)
   {
      double tr = r[i].high - r[i].low;
      if(i > 0)
         tr = MathMax(tr, MathMax(MathAbs(r[i].high - r[i - 1].close), MathAbs(r[i].low - r[i - 1].close)));
      if(i < InpLength)
      {
         atr += tr;
         if(i < InpLength - 1) continue;
         atr /= InpLength;
      }
      else
         atr = (atr * (InpLength - 1) + tr) / InpLength;

      double hh = InpUseClose ? r[i].close : r[i].high;
      double ll = InpUseClose ? r[i].close : r[i].low;
      for(int k = i - InpLength + 1; k < i; k++)
      {
         hh = MathMax(hh, InpUseClose ? r[k].close : r[k].high);
         ll = MathMin(ll, InpUseClose ? r[k].close : r[k].low);
      }
      double rawLong = hh - InpMultiplier * atr, rawShort = ll + InpMultiplier * atr;
      bool first = (i == InpLength - 1);   // no previous stops yet: they default to the bar's own
      double prevLong = first ? rawLong : longStop, prevShort = first ? rawShort : shortStop;
      double prevClose = (i > 0) ? r[i - 1].close : r[i].close;
      longStop  = (prevClose > prevLong) ? MathMax(rawLong, prevLong) : rawLong;
      shortStop = (prevClose < prevShort) ? MathMin(rawShort, prevShort) : rawShort;
      dirPrev = dir;
      if(r[i].close > prevShort)     dir = 1;
      else if(r[i].close < prevLong) dir = -1;
   }
   close1 = r[got - 1].close;
   return (atr > 0.0);
}

void OnTick()
{
   if(!TxOnTickBegin())
      return;
   if(!TxIsNewBar())
      return;

   double longStop = 0.0, shortStop = 0.0, atr = 0.0, close1 = 0.0;
   int dir = 0, dirPrev = 0;
   if(!ChandelierCalc(longStop, shortStop, dir, dirPrev, atr, close1))
      return;
   double stop = (dir > 0) ? longStop : shortStop;   // protects a trade in the current direction

   // exits (stop and reverse): a direction against the position always closes it. What is left is
   // counted here because right after a live close the terminal can still list the position.
   int held = TxCount(0);
   held -= TxCloseAll(-dir, dir > 0 ? "Chandelier buy" : "Chandelier sell");

   // a position that stays with the direction gets its hard stop trailed behind the chandelier stop
   TxTrailStops(dir, stop - dir * InpStopBufferAtr * atr);

   // entries: only on the bar where the direction turned
   if(held == 0 && dir != dirPrev && (dir > 0 || InpAllowShort))
   {
      double price = (dir > 0) ? TxAsk() : TxBid();
      double stopDist = MathMax(dir * (price - stop) + InpStopBufferAtr * atr, 0.5 * atr);
      TxOpen(dir, TxLotsForRisk(stopDist), price - dir * stopDist, 0.0, dir > 0 ? "Chandelier long" : "Chandelier short");
   }

   // signal stage for the radar
   if(TxCount(0) > 0)
      TxSignalHolding(StringFormat("holding, chandelier stop %.2f ATR away", MathAbs(close1 - stop) / atr));
   else if(dir > 0 && !InpAllowShort)
      TxSignal(TX_STAGE_IDLE, 0.0, 0, 0.0, "direction up, shorts disabled");
   else
   {
      // the next close beyond this level turns the direction: a turn to long needs a close above the
      // short stop, a turn to short a close below the long stop that is not above the short stop
      double level = (dir > 0) ? MathMin(longStop, shortStop) : shortStop;
      double dist = MathMax(0.0, dir * (close1 - level)) / atr;   // last close to that level, in ATR
      string note = StringFormat("close %.2f ATR from the stop that turns it %s", dist, dir > 0 ? "short" : "long");
      if(dist < 0.25)
         TxSignal(TX_STAGE_ARMED, 100.0 - dist * 80.0, -dir, level, note);
      else if(dist < 1.0)
         TxSignal(TX_STAGE_SETUP, 80.0 - dist * 60.0, -dir, level, note);
      else
         TxSignal(TX_STAGE_IDLE, MathMax(0.0, 30.0 - dist * 10.0), 0, 0.0, note);
   }
   TxOnBarEnd();
}
//+------------------------------------------------------------------+
