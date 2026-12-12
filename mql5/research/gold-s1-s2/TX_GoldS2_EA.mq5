//+------------------------------------------------------------------+
//|                                                 TX_GoldS2_EA.mq5 |
//|  Trading X - Gold S2: XHS AI 4-engine direction score            |
//|  XAUUSD H1. Broker session guard overrides the original hours.   |
//|                                                                  |
//|  Port of pine/gold_xhs_ai_quant_intraday_cfd.pine. Like the Pine |
//|  strategy (process_orders_on_close = false) it decides on the    |
//|  bar that has just closed and fills at the next bar's open.      |
//|   Score : MA 5/10/20 stack 20, MACD(12,26,9) 15, SuperTrend(14,3)|
//|           20, OBV vs EMA20 10, SMC structure (BOS / CHoCH on     |
//|           pivots) 15, HTF (D1 close[1] vs EMA50[1]) 20; scaled   |
//|           to 0..100 (90 points when the bar has no volume)       |
//|   Entry : the long (short) condition - score >= 60, no veto      |
//|           (nine-turn >= 8, RSI >= 72 / <= 28, stretch from MA20, |
//|           no room to the 20-bar extreme), ADX(14) >= 18 - turns  |
//|           true on that bar, inside the entry window, while flat  |
//|   Size  : base lots (InpFixedLots) x volatility multiplier       |
//|           (median / current 20-bar log-return deviation, 0.4 to  |
//|           1.5), capped by InpMaxLots                             |
//|   Stop  : broker-side, 1.5 x ATR14 from the signal close; target |
//|           2 R                                                    |
//|   Exit  : the opposite score reaches 60, the stop / target, or   |
//|           the session flatten                                    |
//|   Same bar: a bar that closes a position never opens the         |
//|           opposite one; Pine's position is still open while that |
//|           bar is evaluated                                       |
//|  Session clock = UTC in US winter = New York time + 5 h          |
//|  (one hour earlier in UTC during US daylight saving):            |
//|   entries from 01:00 (20:00 NY the evening before) until 120 min |
//|   before the flatten; flatten Mon-Thu 21:00 (16:00 NY), Friday   |
//|   20:00 (15:00 NY). A signal bar must close before 19:00 Mon-Thu |
//|   (14:00 NY) / 18:00 Friday (13:00 NY).                          |
//|  Restart safety: TxBarEntry.mqh (fresh adjacent signal bar,      |
//|  one reserved attempt per signal, unknown exposure = no entry).  |
//+------------------------------------------------------------------+
#property copyright "Trading X"
#property version   "1.20"
#property description "Trading X - Gold S2 XHS AI 4-engine score, XAUUSD H1, intraday (TxCore)"

#define TX_STRATEGY_ID   "gold-s2-xhs-ai"
#define TX_STRATEGY_NAME "Gold S2 XHS AI 4-Engine"
#define TX_FAMILY        "TREND"
#define TX_RISK_CLASS    "MEDIUM"
#define TX_DEFAULT_MAGIC 20262102
#define TX_DEFAULT_NO_OVERNIGHT       true
#define TX_DEFAULT_FRIDAY_FLAT        true
#define TX_DEFAULT_FLAT_HOUR          21
#define TX_DEFAULT_FLAT_MIN           0
#define TX_DEFAULT_FRIDAY_FLAT_HOUR   20
#define TX_DEFAULT_FRIDAY_FLAT_MIN    0
#define TX_DEFAULT_ENTRY_STOP_MINUTES 120
#define TX_DEFAULT_SIZING             TX_SIZE_RISK_PCT
#define TX_DEFAULT_FIXED_LOTS         0.10
#define TX_DEFAULT_MAX_LOTS           0.25
#define TX_DEFAULT_DAILY_LOSS         1.5
#define TX_DEFAULT_MAX_DD             8.0

#define S2_SYMBOL    "XAUUSD"
#define S2_TIMEFRAME PERIOD_H1
#define S2_HTF_BARS_WANTED 600
#define S2_HTF_BARS_NEEDED 200   // EMA50 started 150+ bars back: its SMA start has decayed

input group "=== Strategy: Gold S2 XHS AI 4-Engine ==="
input ENUM_TIMEFRAMES InpHtfTf    = PERIOD_D1; // HTF confirmation timeframe (close[1] vs EMA50[1])
input int    InpSwingLen       = 5;      // SMC pivot length (left = right)
input int    InpMinConfPct     = 60;     // Minimum direction score (%)
input double InpMinAdx         = 18.0;   // Minimum ADX(14)
input int    InpVolLookback    = 20;     // Current volatility window (bars)
input int    InpMedLookback    = 200;    // Median volatility window (bars)
input double InpAtrStopMult    = 1.5;    // 1R stop distance (x ATR14)
input double InpTpRMult        = 2.0;    // Take profit (R)
input bool   InpExitOnRev      = true;   // Close when the opposite score reaches the minimum
input int    InpEntryStartHour = 1;      // Entries from this hour (session clock, New York + 5 h)
input int    InpS2Filter       = 0;      // 0 legacy, 1 stop risk, 2 stop risk + D1, 3 stop risk + rising ADX and DI

#include <TradingX\TxCore.mqh>
#include "TxPineSeries.mqh"
#include "TxBarEntry.mqh"

struct S2Eval
{
   int      diDir;
   bool     adxRising;
   datetime sigBar;        // open time of the bar that has just closed
   double   close;
   double   atr;
   double   adx;
   double   rsi;
   double   volMult;
   int      structDir;
   int      htf;           // 1 bull, 0 bear
   bool     stBull;
   int      bullPts;
   int      bearPts;
   bool     bullVeto;
   bool     bearVeto;
   bool     enterLong;     // conditions on the bar that has just closed
   bool     enterShort;
   bool     prevLong;      // and on the bar before it
   bool     prevShort;
};

int S2BarsNeeded() { return MathMax(800, InpMedLookback + InpVolLookback + 300); }
int S2BarsWanted() { return MathMax(2000, 2 * S2BarsNeeded()); }

int OnInit()
{
   if(InpS2Filter < 0 || InpS2Filter > 3 || (InpS2Filter != 0 &&
      (InpSizingMode != TX_SIZE_RISK_PCT || !InpGoldSessionGuard || InpRiskPct > 0.75)))
      return INIT_PARAMETERS_INCORRECT;
   if(InpSwingLen < 2 || InpSwingLen > 15 || InpMinConfPct < 50 || InpMinConfPct > 90 || InpMinAdx <= 0.0
      || InpVolLookback < 2 || InpVolLookback > 500 || InpMedLookback < 10 || InpMedLookback > 1000
      || InpAtrStopMult <= 0.0 || InpTpRMult <= 0.0 || InpEntryStartHour < 0 || InpEntryStartHour > 12
      || PeriodSeconds(InpHtfTf) <= PeriodSeconds(S2_TIMEFRAME) || InpFixedLots <= 0.0 || InpMaxLots <= 0.0
      || InpAllocatedCapital <= 0.0)
   {
      PrintFormat("[TX %s] check inputs: pivot 2..15, score 50..90, ADX above 0, windows 2..500 / 10..1000, "
                  "stop and target above 0, start hour 0..12, HTF above H1, lots / capital above 0", TX_STRATEGY_ID);
      return INIT_PARAMETERS_INCORRECT;
   }
   if(!TxBeChartOk(S2_SYMBOL, S2_TIMEFRAME))
      return INIT_PARAMETERS_INCORRECT;
   return TxBeStart();
}

void OnDeinit(const int reason)
{
   if(TxIsTester()) PrintFormat("[Gold S2] below_minimum=%d", g_beMinLotSkips);
   TxDeinit(reason);
}


//--- Pine htfBull = request.security(htf, close[1] > ta.ema(close, 50)[1], lookahead_on) for a chart bar opening
//--- at t: the HTF bar holding t, then the HTF bar before it. 1 bull, 0 bear, -1 unknown (history not there).
int S2HtfState(const MqlRates &d[], const double &ema[], const int nd, const datetime t)
{
   int k = -1;
   for(int j = nd - 1; j >= 0; --j)
      if(d[j].time <= t) { k = j; break; }
   if(k < 1)
      return -1;
   if(InpHtfTf != PERIOD_MN1 && (long)t - (long)d[k].time >= PeriodSeconds(InpHtfTf))
      return -1;                                  // the HTF bar holding t is missing from the history
   if(PineIsNa(ema[k - 1]))
      return -1;
   return (d[k - 1].close > ema[k - 1]) ? 1 : 0;
}

//--- All four engines on closed bars, evaluated on the last closed bar and the one before it
bool S2Evaluate(S2Eval &ev)
{
   MqlRates r[];
   ArraySetAsSeries(r, false);
   int n = CopyRates(_Symbol, _Period, 1, S2BarsWanted(), r);    // r[n-1] = the bar that has just closed
   if(n < S2BarsNeeded())
   {
      TxNoteMiss();
      TxSignal(TX_STAGE_IDLE, 0.0, 0, 0.0, StringFormat("loading history (%d of %d bars)", MathMax(n, 0), S2BarsNeeded()));
      return false;
   }
   MqlRates d[];
   ArraySetAsSeries(d, false);
   int nd = CopyRates(_Symbol, InpHtfTf, 0, S2_HTF_BARS_WANTED, d);   // d[nd-1] = the HTF bar now forming
   if(nd < S2_HTF_BARS_NEEDED || d[nd - 1].time != iTime(_Symbol, InpHtfTf, 0))
   {
      TxNoteMiss();   // never assume a direction for missing HTF history: wait for it
      TxSignal(TX_STAGE_IDLE, 0.0, 0, 0.0, StringFormat("loading %s history (%d of %d bars)",
               EnumToString(InpHtfTf), MathMax(nd, 0), S2_HTF_BARS_NEEDED));
      return false;
   }

   double closes[], highs[], lows[];
   ArrayResize(closes, n);
   ArrayResize(highs, n);
   ArrayResize(lows, n);
   for(int i = 0; i < n; i++) { closes[i] = r[i].close; highs[i] = r[i].high; lows[i] = r[i].low; }

   double atr[];
   PineAtr(r, n, 14, atr);

   // Engine 1: volatility multiplier, median / current deviation of log returns
   double logRet[], curVol[];
   ArrayResize(logRet, n);
   ArrayResize(curVol, n);
   for(int i = 0; i < n; i++)
      logRet[i] = (i > 0 && closes[i - 1] > 0.0) ? MathLog(closes[i] / closes[i - 1]) : 0.0;
   for(int i = 0; i < n; i++)
      curVol[i] = PineStdevAt(logRet, i, InpVolLookback);
   double cv = curVol[n - 1];
   double medVol = PinePercentileNearestRankAt(curVol, n - 1, InpMedLookback, 50.0);
   double volMult = (!PineIsNa(cv) && !PineIsNa(medVol) && cv > 0.0 && medVol > 0.0)
                    ? MathMin(1.50, MathMax(0.40, medVol / cv)) : 1.00;

   // Engine 2: pivots, BOS / CHoCH structure direction (pivots are confirmed swingLen bars later: no repaint)
   int structArr[];
   ArrayResize(structArr, n);
   double lastSwHigh = PINE_NA, lastSwLow = PINE_NA;
   bool highBroken = false, lowBroken = false;
   int structDir = 0;
   for(int i = 0; i < n; i++)
   {
      double ph = PinePivotHighAt(highs, i, InpSwingLen, InpSwingLen);
      double pl = PinePivotLowAt(lows, i, InpSwingLen, InpSwingLen);
      if(!PineIsNa(ph)) { lastSwHigh = ph; highBroken = false; }
      if(!PineIsNa(pl)) { lastSwLow = pl; lowBroken = false; }
      bool bullBreak = (!PineIsNa(lastSwHigh) && !highBroken && closes[i] > lastSwHigh);
      bool bearBreak = (!PineIsNa(lastSwLow) && !lowBroken && closes[i] < lastSwLow);
      if(bullBreak) { highBroken = true; structDir = 1; }
      if(bearBreak) { lowBroken = true; structDir = -1; }
      structArr[i] = structDir;
   }

   // Engine 2: HTF trend for each of the two bars (the bar before the signal can belong to the previous day)
   double dCloses[], dEma[];
   ArrayResize(dCloses, nd);
   for(int j = 0; j < nd; j++) dCloses[j] = d[j].close;
   PineEma(dCloses, nd, 50, dEma);
   int htf1 = S2HtfState(d, dEma, nd, r[n - 1].time);
   int htf2 = S2HtfState(d, dEma, nd, r[n - 2].time);
   if(htf1 < 0 || htf2 < 0)
   {
      TxNoteMiss();
      TxSignal(TX_STAGE_IDLE, 0.0, 0, 0.0, "HTF bar of the signal not in the history yet");
      return false;
   }

   // Engine 3: RSI, SuperTrend, ADX, OBV, nine-turn counters
   double rsi[], stLine[], diPlus[], diMinus[], adx[], obv[], obvEma[];
   int stDir[];
   PineRsi(closes, n, 14, rsi);
   PineSupertrend(r, n, 3.0, 14, stLine, stDir);
   PineDmi(r, n, 14, 14, diPlus, diMinus, adx);
   PineObv(r, n, obv);
   PineEma(obv, n, 20, obvEma);
   int upTurn[], dnTurn[];
   ArrayResize(upTurn, n);
   ArrayResize(dnTurn, n);
   int ut = 0, dt = 0;
   for(int i = 0; i < n; i++)
   {
      if(i >= 4 && closes[i] > closes[i - 4])      { ut = (ut >= 9) ? 1 : ut + 1; dt = 0; }
      else if(i >= 4 && closes[i] < closes[i - 4]) { dt = (dt >= 9) ? 1 : dt + 1; ut = 0; }
      else                                         { ut = 0; dt = 0; }
      upTurn[i] = ut;
      dnTurn[i] = dt;
   }

   // Engine 4: MA stack and MACD
   double macd[], macdSig[];
   PineMacd(closes, n, 12, 26, 9, macd, macdSig);

   bool condL[2] = {false, false}, condS[2] = {false, false};
   for(int s = 0; s < 2; s++)
   {
      int i = (s == 0) ? n - 2 : n - 1;
      int htf = (s == 0) ? htf2 : htf1;
      double ma5 = PineSmaAt(closes, i, 5), ma10 = PineSmaAt(closes, i, 10), ma20 = PineSmaAt(closes, i, 20);
      if(PineIsNa(ma20) || PineIsNa(atr[i]) || PineIsNa(macd[i]) || PineIsNa(macdSig[i]) || PineIsNa(rsi[i]))
      {
         TxNoteMiss();
         return false;
      }
      bool maBull   = (ma5 > ma10 && ma10 > ma20);
      bool maBear   = (ma5 < ma10 && ma10 < ma20);
      bool macdBull = (macd[i] > macdSig[i]);
      bool stBull   = (stDir[i] < 0);
      bool hasVol   = (r[i].tick_volume > 0);
      bool obvBull  = (hasVol && !PineIsNa(obvEma[i]) && obv[i] > obvEma[i]);
      bool obvBear  = (hasVol && !PineIsNa(obvEma[i]) && obv[i] < obvEma[i]);
      double maxPts  = hasVol ? 100.0 : 90.0;
      double rawBull = (maBull ? 20.0 : 0.0) + (macdBull ? 15.0 : 0.0) + (stBull ? 20.0 : 0.0)
                     + (obvBull ? 10.0 : 0.0) + (structArr[i] > 0 ? 15.0 : 0.0) + (htf == 1 ? 20.0 : 0.0);
      double rawBear = (maBear ? 20.0 : 0.0) + (!macdBull ? 15.0 : 0.0) + (!stBull ? 20.0 : 0.0)
                     + (obvBear ? 10.0 : 0.0) + (structArr[i] < 0 ? 15.0 : 0.0) + (htf == 0 ? 20.0 : 0.0);
      int bullPts = (int)MathRound(rawBull * 100.0 / maxPts);
      int bearPts = (int)MathRound(rawBear * 100.0 / maxPts);

      double a      = atr[i];
      double hi20   = PineHighestAt(r, i, 20), lo20 = PineLowestAt(r, i, 20);
      double extAtr = (a > 0.0) ? MathAbs(closes[i] - ma20) / a : 0.0;
      double upRoom = (a > 0.0) ? (hi20 - closes[i]) / a : 1.0;
      double dnRoom = (a > 0.0) ? (closes[i] - lo20) / a : 1.0;
      bool bullVeto = (upTurn[i] >= 8 || rsi[i] >= 72.0 || extAtr >= 2.2 || (upRoom < 0.25 && extAtr > 1.2));
      bool bearVeto = (dnTurn[i] >= 8 || rsi[i] <= 28.0 || extAtr >= 2.2 || (dnRoom < 0.25 && extAtr > 1.2));
      bool adxOk    = (!PineIsNa(adx[i]) && adx[i] >= InpMinAdx);
      condL[s] = (bullPts >= InpMinConfPct && !bullVeto && adxOk);
      condS[s] = (bearPts >= InpMinConfPct && !bearVeto && adxOk);

      if(s == 1)
      {
         ev.sigBar    = r[i].time;
         ev.close     = closes[i];
         ev.atr       = a;
         ev.adx       = PineIsNa(adx[i]) ? 0.0 : adx[i];
         ev.diDir     = (PineIsNa(diPlus[i]) || PineIsNa(diMinus[i])) ? 0 :
                        (diPlus[i] > diMinus[i] ? 1 : (diPlus[i] < diMinus[i] ? -1 : 0));
         ev.adxRising = !PineIsNa(adx[i]) && !PineIsNa(adx[i-1]) && adx[i] > adx[i-1];
         ev.rsi       = rsi[i];
         ev.volMult   = volMult;
         ev.structDir = structArr[i];
         ev.htf       = htf;
         ev.stBull    = stBull;
         ev.bullPts   = bullPts;
         ev.bearPts   = bearPts;
         ev.bullVeto  = bullVeto;
         ev.bearVeto  = bearVeto;
      }
   }
   ev.prevLong   = condL[0];
   ev.prevShort  = condS[0];
   ev.enterLong  = condL[1];
   ev.enterShort = condS[1];
   return (ev.atr > 0.0);
}

// Only qualify an original entry edge. A later change of the filter cannot
// generate a delayed entry or prevent the original opposite-score exit.
bool S2FilterPass(const int dir, const S2Eval &ev)
{
   if(dir != 1 && dir != -1) return false;
   if(InpS2Filter == 2) return ev.htf == (dir > 0 ? 1 : 0);
   if(InpS2Filter == 3) return ev.diDir == dir && ev.adxRising;
   return InpS2Filter == 0 || InpS2Filter == 1;
}

//--- Entry on the bar where a condition turned true. Returns the note for the radar when it does not enter.
string S2Enter(const int dir, const S2Eval &ev)
{
   if(!S2FilterPass(dir, ev))
      return "entry rejected by S2 trend confirmation";
   datetime closeTime = ev.sigBar + PeriodSeconds(_Period);
   if(!TxBeAfterSessionStart(closeTime, InpEntryStartHour))
      return "signal before the entry window opens";
   if(!TxBeFresh(ev.sigBar))
      return "signal bar is not the bar that has just closed (restart / late tick): no entry";
   if(TxBeLastEntryBar() >= ev.sigBar)
      return "entry already attempted for this signal";
   if(!TxBeEntryWindow() || !TxCanEnter())
      return "entry blocked by the risk / session guard";
   int exposure = TxBeExposure();
   if(exposure != 0)
      return (exposure < 0) ? "position state unknown (offline / query failed): no entry" : "an order or position is already open";
   double rDist = InpAtrStopMult * ev.atr;
   double sl = ev.close - dir * rDist;
   double tp = ev.close + dir * InpTpRMult * rDist;
   double price = (dir > 0) ? TxAsk() : TxBid();
   if(price <= 0.0)
   {
      TxNoteMiss();
      return "waiting for a quote";
   }
   // Pine fills at the open with this bracket: an open beyond either side closes the trade at once, so no trade
   if(dir * (price - sl) <= 0.0 || dir * (tp - price) <= 0.0)
      return "price already beyond the stop or the target: no entry";
   double lots = 0;
   if(InpSizingMode == TX_SIZE_FIXED)
   {
      // Legacy nearest-step scaling is available in the tester only.
      double step = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_STEP);
      if(step <= 0) return "unknown volume step";
      lots = MathRound(InpFixedLots * ev.volMult / step) * step;
   }
   else if(InpS2Filter == 0) lots = TxBeRiskLots(dir, price, sl, tp, ev.volMult);
   else lots = TxBeRiskLots(dir, price, sl, tp, 1.0, 0.75);
   if(lots <= 0.0)
      return "no lot size (cap / risk budget)";
   if(!TxBeReserveEntry(ev.sigBar))
      return "entry reservation unavailable";
   if(TxIsTester())
      PrintFormat("[S2 entry] dir=%d score=%d htf=%d DI=%d ADX=%.2f rising=%d ATR=%.4f mult=%.4f lots=%.2f",
                  dir, dir > 0 ? ev.bullPts : ev.bearPts, ev.htf, ev.diDir, ev.adx,
                  (int)ev.adxRising, ev.atr, ev.volMult, lots);
   string comment = StringFormat("XHS_%s_%d", dir > 0 ? "L" : "S", dir > 0 ? ev.bullPts : ev.bearPts);
   if(!TxOpen(dir, lots, sl, tp, comment))
      return "order rejected; this signal stays used";
   return "";
}

void S2OnBar()
{
   S2Eval ev;
   ZeroMemory(ev);
   if(!S2Evaluate(ev))
      return;

   // exits: the opposite score reaches the minimum. The bar is recorded first, so it never also opens the other side.
   int heldAtStart = TxCount(0);
   if(InpExitOnRev)
   {
      int longs = TxCount(1), shorts = TxCount(-1);
      if(longs > 0 && ev.bearPts >= InpMinConfPct)
      {
         if(TxIsTester()) PrintFormat("[S2 exit] REV_S score=%d", ev.bearPts);
         TxBeExit(ev.sigBar, "REV_S");
      }
      if(shorts > 0 && ev.bullPts >= InpMinConfPct)
      {
         if(TxIsTester()) PrintFormat("[S2 exit] REV_L score=%d", ev.bullPts);
         TxBeExit(ev.sigBar, "REV_L");
      }
   }

   // entries: the condition must turn true on this bar (Pine: cond and not cond[1]), flat at the bar's close
   int want = 0;
   if(ev.enterLong && !ev.prevLong)
      want = 1;
   else if(ev.enterShort && !ev.prevShort)
      want = -1;
   string note = "";
   if(want != 0)
   {
      if(TxBeExitedOn(ev.sigBar))
         note = "this bar closed the open position: no reversal on the same bar";
      else if(heldAtStart > 0)
         note = "a position was open when the bar closed";
      else
         note = S2Enter(want, ev);
   }

   // signal stage for the radar
   string score = StringFormat("bull %d / bear %d, ADX %.1f, HTF %s, vol x%.2f", ev.bullPts, ev.bearPts, ev.adx,
                               ev.htf == 1 ? "bull" : "bear", ev.volMult);
   if(TxCount(0) > 0)
   {
      int side = TxNetDirection();
      TxSignalHolding(StringFormat("%s; exit when the %s score reaches %d", score, side > 0 ? "bear" : "bull", InpMinConfPct));
   }
   else if(want != 0 && note != "")
      TxSignal(TX_STAGE_COOLDOWN, (double)MathMax(ev.bullPts, ev.bearPts), want, 0.0, note);
   else
   {
      int bias = (ev.bullPts > ev.bearPts) ? 1 : (ev.bearPts > ev.bullPts ? -1 : 0);
      int pts  = MathMax(ev.bullPts, ev.bearPts);
      bool cond = (bias > 0) ? ev.enterLong : (bias < 0 ? ev.enterShort : false);
      bool veto = (bias > 0) ? ev.bullVeto : (bias < 0 ? ev.bearVeto : false);
      if(bias == 0 || pts < InpMinConfPct - 15)
         TxSignal(TX_STAGE_IDLE, (double)pts, 0, 0.0, score);
      else if(cond)
         TxSignal(TX_STAGE_SETUP, (double)pts, bias, 0.0, score + ": conditions already met, needs a fresh turn");
      else if(pts >= InpMinConfPct)
         TxSignal(TX_STAGE_ARMED, (double)pts, bias, 0.0, score + (veto ? ": score met, vetoed" : ": score met, ADX too low"));
      else
         TxSignal(TX_STAGE_SETUP, (double)pts, bias, 0.0, score + ": score building");
   }
}

void OnTick()
{
   if(!TxBeReady() || !TxOnTickBegin() || !TxBeRecover())
      return;
   if(!TxIsNewBar())
      return;
   S2OnBar();
   TxOnBarEnd();
}
//+------------------------------------------------------------------+
