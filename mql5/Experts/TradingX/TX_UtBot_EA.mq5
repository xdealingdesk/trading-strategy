//+------------------------------------------------------------------+
//|                                                  TX_UtBot_EA.mq5 |
//|  Trading X Strategy Library                                      |
//|                                                                  |
//|  UT Bot ATR Trail                                                |
//|  Stop-and-reverse on the ATR trailing line of the "UT Bot        |
//|  Alerts" script (QuantNomad): the line follows the close at      |
//|  key value x Wilder ATR and only ratchets with the trend.        |
//|   Entry : the close crosses the trailing line on a closed bar,   |
//|           optionally only on the trend-EMA side of price         |
//|   Stop  : a hard stop InpStopBufferAtr ATR beyond the trailing   |
//|           line, trailed with it. The line itself only acts on a  |
//|           close, as in the original script                       |
//|   Exit  : a close on the other side of the line (always, even    |
//|           when the filter blocks the reverse entry), or the stop |
//+------------------------------------------------------------------+
#property copyright "Trading X"
#property version   "1.00"
#property description "Trading X Strategy Library - UT Bot ATR Trail"

#define TX_STRATEGY_ID   "tx-ut-bot"
#define TX_STRATEGY_NAME "UT Bot ATR Trail"
#define TX_FAMILY        "TREND"
#define TX_RISK_CLASS    "MEDIUM"
#define TX_DEFAULT_MAGIC 20263060

input group "=== Strategy: UT Bot ==="
input double InpKeyValue   = 2.0;   // Key value (trail distance, ATR multiples)
input int    InpAtrPeriod  = 10;    // ATR period
input double InpStopBufferAtr = 1.0; // Hard stop this many ATR beyond the line (0 = on the line)
input int    InpTrendEma   = 0;     // Trend filter EMA (0 = off)
input bool   InpAllowShort = true;  // Trade short signals

#include <TradingX\TxCore.mqh>

int g_hTrend = INVALID_HANDLE;

int OnInit()
{
   if(InpKeyValue <= 0.0 || InpKeyValue > 20.0 || InpAtrPeriod < 1 || InpAtrPeriod > 500 || InpTrendEma < 0
      || InpStopBufferAtr < 0.0)
   {
      Print("TX_UtBot: InpKeyValue must be above 0 up to 20, InpAtrPeriod 1..500, InpTrendEma >= 0 and InpStopBufferAtr >= 0");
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

//--- One pass over the closed bars: Wilder ATR and the UT Bot trailing line in the same loop.
//--- trail / atr / close1 describe the last closed bar; buy / sell are the cross events of that bar.
bool UtBotCalc(double &trail, double &atr, double &close1, bool &buy, bool &sell)
{
   MqlRates r[];
   ArraySetAsSeries(r, false);
   // bars the recursion needs before the side of the line stops depending on where the window starts:
   // a wide trail is crossed rarely, so the need grows with the square of the key value
   int minBars = (int)MathMax(MathMax(200.0, 10.0 * InpAtrPeriod), MathCeil(10.0 * InpKeyValue * InpKeyValue));
   int got = CopyRates(_Symbol, _Period, 1, MathMax(400, minBars), r);   // r[got-1] = last closed bar
   if(got < minBars)
   {
      TxNoteMiss();   // history too short or still loading: the framework runs this bar again on the next tick
      return false;
   }
   atr = 0.0; trail = 0.0; buy = false; sell = false;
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

      double nLoss = InpKeyValue * atr;
      double c = r[i].close;
      if(i == InpAtrPeriod - 1)
      {
         trail = c - nLoss;   // first bar that has an ATR: the line starts below the close
         continue;
      }
      double prevClose = r[i - 1].close, prevTrail = trail;
      if(c > prevTrail && prevClose > prevTrail)      trail = MathMax(prevTrail, c - nLoss);
      else if(c < prevTrail && prevClose < prevTrail) trail = MathMin(prevTrail, c + nLoss);
      else if(c > prevTrail)                          trail = c - nLoss;
      else                                            trail = c + nLoss;
      if(i == got - 1)
      {
         buy  = (prevClose <= prevTrail && c > trail);   // close crossed above the line
         sell = (prevClose >= prevTrail && c < trail);   // close crossed below the line
      }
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

   double trail = 0.0, atr = 0.0, close1 = 0.0;
   bool buy = false, sell = false;
   if(!UtBotCalc(trail, atr, close1, buy, sell))
      return;
   double ema1 = (InpTrendEma > 0) ? TxBuf(g_hTrend, 0, 1) : 0.0;
   if(!TxValid(ema1))
      return;
   int side = (close1 > trail) ? 1 : -1;   // side of the line the last close is on

   // exits (stop and reverse): a close on the other side of the line always closes the position.
   // What is left is counted here because right after a live close the terminal can still list it.
   int held = TxCount(0);
   held -= TxCloseAll(-side, side > 0 ? "UT Bot buy" : "UT Bot sell");

   // a position that stays on its side gets its hard stop trailed behind the line
   TxTrailStops(side, trail - side * InpStopBufferAtr * atr);

   // entries: only on the bar where the close crossed the line
   int dir = buy ? 1 : ((sell && InpAllowShort) ? -1 : 0);
   if(held == 0 && dir != 0 && (InpTrendEma <= 0 || (dir > 0 ? close1 > ema1 : close1 < ema1)))
   {
      double price = (dir > 0) ? TxAsk() : TxBid();
      double stopDist = MathMax(dir * (price - trail) + InpStopBufferAtr * atr, 0.5 * atr);
      TxOpen(dir, TxLotsForRisk(stopDist), price - dir * stopDist, 0.0, dir > 0 ? "UT Bot long" : "UT Bot short");
   }

   // signal stage for the radar
   double dist = MathAbs(close1 - trail) / atr;   // last close to the line it must cross, in ATR
   if(TxCount(0) > 0)
      TxSignalHolding(StringFormat("holding, UT Bot trail %.2f ATR away", dist));
   else
   {
      int want = -side;                           // the cross that can happen next
      // a close beyond the line also passes the EMA filter when the line itself is beyond the EMA
      bool filterOk = (InpTrendEma <= 0 || (want > 0 ? trail > ema1 : trail < ema1));
      if(want < 0 && !InpAllowShort)
         TxSignal(TX_STAGE_IDLE, 0.0, 0, 0.0, "close above the trail, shorts disabled");
      else if(dist < 0.25 && filterOk)
         TxSignal(TX_STAGE_ARMED, 100.0 - dist * 80.0, want, trail,
                  StringFormat("close %.2f ATR from the UT Bot trail", dist));
      else if(dist < 1.0)
         TxSignal(TX_STAGE_SETUP, 80.0 - dist * 60.0, want, trail,
                  StringFormat("close %.2f ATR from the UT Bot trail%s", dist, filterOk ? "" : ", EMA filter against"));
      else
         TxSignal(TX_STAGE_IDLE, MathMax(0.0, 30.0 - dist * 10.0), 0, 0.0,
                  StringFormat("close %.2f ATR from the UT Bot trail", dist));
   }
   TxOnBarEnd();
}
//+------------------------------------------------------------------+
