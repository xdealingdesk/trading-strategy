//+------------------------------------------------------------------+
//|                              Gold_S2_XHS_AI_IntradayCFD_EA.mq5   |
//|  Strategy 2 (XHS AI Quant Lab): 4-Engine Synthesis — Native MQL5 |
//|  CFD Intraday No-Overnight Edition (H1, Zero Swap, JSON Stats)   |
//+------------------------------------------------------------------+
#property copyright "tradingview-mcp"
#property version   "2.00"
#property description "S2 XHS AI Quant Lab 4-Engine H1 Intraday No-Overnight CFD EA."
#property description "Engine1 TimesFM Vol Sizing + Engine2 SMC/D1 HTF + Engine3 QuantKa + Engine4 AI Committee."

#include <Trade\Trade.mqh>

//--- Strategy 2 Parameters (100% Parity with TradingView XHS AI 4-Engine Script)
input group "=== 1. Engine 2 & 4 · SMC, HTF & AI Committee ==="
input int             InpSwingLen          = 5;          // SMC Pivot Length (Left/Right)
input int             InpMinConfPct        = 60;         // AI Committee Min Confidence (%)
input double          InpMinAdx            = 18.0;       // Min ADX(14) Trend Strength
input bool            InpExitOnReversal    = true;       // Close on Opposite Committee >= MinConf
input int             InpLookbackBars      = 500;        // Closed H1 Bars for Exact Warmup

input group "=== 2. Engine 1 · TimesFM Vol Sizing & Multi-R Ladder ($100k) ==="
input int             InpVolWindow         = 20;         // Current Log-Ret Vol Window
input int             InpMedVolWindow      = 200;        // Median Vol Baseline Window
input double          InpBaseLots          = 0.50;       // Base Lots (scaled 0.4x-1.5x by TimesFM Vol)
input double          InpMaxLots           = 1.00;       // Hard Max Lot Cap
input bool            InpUseVolMult        = true;       // Enable TimesFM Dynamic Lot Multiplier
input double          InpAtrStopMult       = 1.5;        // 1R Stop-Loss Distance (x Wilder ATR14)
input double          InpTpRMult           = 2.0;        // Take-Profit Multiple (R)
input double          InpDailyLossLimitUSD = 3000.0;     // Daily Loss Circuit Breaker (USD, 0=off)
input double          InpInitialCapitalUSD = 100000.0;   // Reference Initial Deposit for Return %

input group "=== 3. CFD No-Overnight Guard (Strict UTC, Zero Swap) ==="
input bool            InpNoOvernight       = true;       // Enforce Daily No-Overnight Flatten
input int             InpOpenUtcHour       = 1;          // Entry Window Start Hour (UTC)
input int             InpCutoffUtcHour     = 19;         // Stop New Entries Hour (UTC, H1=19)
input int             InpFlatUtcHour       = 21;         // Force Flatten Hour Mon-Thu (UTC)
input int             InpFlatUtcMin        = 0;          // Force Flatten Minute Mon-Thu (UTC)
input int             InpFriFlatUtcHour    = 20;         // Force Flatten Hour Friday (UTC)
input int             InpFriFlatUtcMin     = 30;         // Force Flatten Minute Friday (UTC)

input group "=== 4. Isolation, Safety & Telemetry ==="
input long            InpAllowedAccount    = 0;          // Account Lock (0 = any Demo)
input ENUM_TIMEFRAMES InpAllowedTimeframe  = PERIOD_H1;  // Timeframe Lock (H1 Recommended)
input ulong           InpMagicNumber       = 20262102;   // Unique Magic Number (S2)
input int             InpMaxSpreadPoints   = 80;         // Max Entry Spread in Points (0=off)
input int             InpSlippagePoints    = 30;         // Order Slippage Deviation (Points)
input bool            InpAllowLiveTrading  = false;      // SAFETY: Real-Account Lock (False = Demo/Tester Only)
input string          InpTelemetryFile     = "quant_telemetry_S2.json"; // Common\\Files Telemetry JSON
input bool            InpShowHud           = true;       // Show Live Chart HUD

CTrade   g_trade;
datetime g_lastBarTime       = 0;
datetime g_lastTelemetryTime = 0;

struct XhsBarEval
{
   bool   valid;
   double closePrice;
   double atr14;
   double adx14;
   double rsi14;
   double volMult;
   int    structDir;
   bool   htfBull;
   bool   stBull;
   int    bullPts;
   int    bearPts;
   bool   bullVeto;
   bool   bearVeto;
   bool   enterLong;
   bool   enterShort;
   bool   prevEnterLong;
   bool   prevEnterShort;
};

//+------------------------------------------------------------------+
//| Helper: UTC session & No-Overnight checks                        |
//+------------------------------------------------------------------+
bool IsInForceFlatWindow()
{
   if(!InpNoOvernight)
      return false;
   MqlDateTime gmt;
   TimeToStruct(TimeGMT(), gmt);
   int mins = gmt.hour * 60 + gmt.min;
   if(gmt.day_of_week == 6)
      return true;
   int flatMins = (gmt.day_of_week == 5)
                  ? (InpFriFlatUtcHour * 60 + InpFriFlatUtcMin)
                  : (InpFlatUtcHour * 60 + InpFlatUtcMin);
   if(mins >= flatMins)
      return true;
   if(mins < 30)
      return true;
   return false;
}

bool IsEntryWindowOpen()
{
   if(!InpNoOvernight)
      return true;
   if(IsInForceFlatWindow())
      return false;
   MqlDateTime gmt;
   TimeToStruct(TimeGMT(), gmt);
   if(gmt.day_of_week == 0 || gmt.day_of_week == 6)
      return false;
   int mins       = gmt.hour * 60 + gmt.min;
   int openMins   = InpOpenUtcHour * 60;
   int cutoffMins = InpCutoffUtcHour * 60;
   if(gmt.day_of_week == 5)
      cutoffMins = MathMin(cutoffMins, InpFriFlatUtcHour * 60 - 60);
   return (mins >= openMins && mins < cutoffMins);
}

bool IsOrderExecutionAllowed()
{
   if(MQLInfoInteger(MQL_TESTER) || MQLInfoInteger(MQL_OPTIMIZATION))
      return true;
   if(InpAllowedTimeframe != PERIOD_CURRENT && _Period != InpAllowedTimeframe)
      return false;
   if(InpAllowedAccount > 0 && AccountInfoInteger(ACCOUNT_LOGIN) != InpAllowedAccount)
      return false;
   ENUM_ACCOUNT_TRADE_MODE mode = (ENUM_ACCOUNT_TRADE_MODE)AccountInfoInteger(ACCOUNT_TRADE_MODE);
   if(mode == ACCOUNT_TRADE_MODE_DEMO)
      return true;
   return InpAllowLiveTrading;
}

//+------------------------------------------------------------------+
//| Helper math matching TradingView Pine Script v6                  |
//+------------------------------------------------------------------+
void ComputeEMA(const double &src[], int count, int period, double &out[])
{
   ArrayResize(out, count);
   ArrayInitialize(out, EMPTY_VALUE);
   if(count < period) return;
   double alpha = 2.0 / (period + 1.0);
   double sum = 0.0;
   for(int i = 0; i < period; i++) sum += src[i];
   out[period - 1] = sum / period;
   for(int i = period; i < count; i++)
      out[i] = alpha * src[i] + (1.0 - alpha) * out[i - 1];
}

void ComputeRMA(const double &src[], int count, int period, double &out[])
{
   ArrayResize(out, count);
   ArrayInitialize(out, EMPTY_VALUE);
   if(count < period) return;
   double sum = 0.0;
   for(int i = 0; i < period; i++) sum += src[i];
   out[period - 1] = sum / period;
   for(int i = period; i < count; i++)
      out[i] = (out[i - 1] * (period - 1) + src[i]) / period;
}

double ComputeSMA(const double &src[], int idx, int period)
{
   if(idx < period - 1) return EMPTY_VALUE;
   double s = 0.0;
   for(int k = 0; k < period; k++) s += src[idx - k];
   return s / period;
}

bool ComputeD1HtfBull()
{
   MqlRates d1[];
   ArraySetAsSeries(d1, false);
   int copied = CopyRates(_Symbol, PERIOD_D1, 1, 150, d1); // Strictly closed D1 bars (shift 1+)
   if(copied < 60) return true;
   double c[];
   ArrayResize(c, copied);
   for(int i = 0; i < copied; i++) c[i] = d1[i].close;
   double ema50[];
   ComputeEMA(c, copied, 50, ema50);
   int last = copied - 1;
   if(ema50[last] == EMPTY_VALUE) return true;
   return (c[last] > ema50[last]);
}

//+------------------------------------------------------------------+
//| Full 4-Engine XHS AI Synthesis on strictly closed bars           |
//+------------------------------------------------------------------+
bool EvaluateXhs4Engine(XhsBarEval &ev)
{
   ev.valid = false;
   MqlRates rates[];
   ArraySetAsSeries(rates, false);
   int n = CopyRates(_Symbol, _Period, 1, InpLookbackBars, rates);
   if(n < MathMax(InpMedVolWindow + InpVolWindow + 20, 260))
      return false;

   double closeArr[], tr[], upDm[], dnDm[], gain[], loss[], obvArr[], logRet[];
   ArrayResize(closeArr, n);
   ArrayResize(tr, n);
   ArrayResize(upDm, n);
   ArrayResize(dnDm, n);
   ArrayResize(gain, n);
   ArrayResize(loss, n);
   ArrayResize(obvArr, n);
   ArrayResize(logRet, n);

   for(int i = 0; i < n; i++)
   {
      closeArr[i] = rates[i].close;
      if(i == 0)
      {
         tr[i] = rates[i].high - rates[i].low;
         upDm[i] = 0.0; dnDm[i] = 0.0;
         gain[i] = 0.0; loss[i] = 0.0;
         obvArr[i] = 0.0;
         logRet[i] = 0.0;
      }
      else
      {
         double pc = rates[i - 1].close;
         tr[i] = MathMax(rates[i].high - rates[i].low,
                 MathMax(MathAbs(rates[i].high - pc), MathAbs(rates[i].low - pc)));
         double uMove = rates[i].high - rates[i - 1].high;
         double dMove = rates[i - 1].low - rates[i].low;
         upDm[i] = (uMove > dMove && uMove > 0.0) ? uMove : 0.0;
         dnDm[i] = (dMove > uMove && dMove > 0.0) ? dMove : 0.0;
         double chg = rates[i].close - pc;
         gain[i] = (chg > 0.0) ? chg : 0.0;
         loss[i] = (chg < 0.0) ? -chg : 0.0;
         double vol = (double)rates[i].tick_volume;
         if(rates[i].close > pc)      obvArr[i] = obvArr[i - 1] + vol;
         else if(rates[i].close < pc) obvArr[i] = obvArr[i - 1] - vol;
         else                         obvArr[i] = obvArr[i - 1];
         logRet[i] = (pc > 0.0 && rates[i].close > 0.0) ? MathLog(rates[i].close / pc) : 0.0;
      }
   }

   // ATR(14), DMI/ADX(14), RSI(14), OBV EMA(20), MACD(12,26,9)
   double atr14[], smUp[], smDn[], avgGain[], avgLoss[], obvEma[], ema12[], ema26[];
   ComputeRMA(tr, n, 14, atr14);
   ComputeRMA(upDm, n, 14, smUp);
   ComputeRMA(dnDm, n, 14, smDn);
   ComputeRMA(gain, n, 14, avgGain);
   ComputeRMA(loss, n, 14, avgLoss);
   ComputeEMA(obvArr, n, 20, obvEma);
   ComputeEMA(closeArr, n, 12, ema12);
   ComputeEMA(closeArr, n, 26, ema26);

   double dx[], adx14[], macdLine[], macdSig[];
   ArrayResize(dx, n);
   ArrayInitialize(dx, 0.0);
   for(int i = 13; i < n; i++)
   {
      if(atr14[i] > 0.0 && atr14[i] != EMPTY_VALUE)
      {
         double dip = 100.0 * smUp[i] / atr14[i];
         double dim = 100.0 * smDn[i] / atr14[i];
         double s   = dip + dim;
         dx[i] = (s > 0.0) ? (100.0 * MathAbs(dip - dim) / s) : 0.0;
      }
   }
   ComputeRMA(dx, n, 14, adx14);

   ArrayResize(macdLine, n);
   ArrayInitialize(macdLine, 0.0);
   for(int i = 25; i < n; i++)
      macdLine[i] = ema12[i] - ema26[i];
   ComputeEMA(macdLine, n, 9, macdSig);

   // SuperTrend(14, 3.0) direction array
   int stDir[];
   ArrayResize(stDir, n);
   ArrayInitialize(stDir, 1);
   double prevU = EMPTY_VALUE, prevL = EMPTY_VALUE, prevSt = EMPTY_VALUE;
   for(int i = 13; i < n; i++)
   {
      double src = (rates[i].high + rates[i].low) * 0.5;
      double u = src + 3.0 * atr14[i];
      double l = src - 3.0 * atr14[i];
      if(prevU != EMPTY_VALUE && prevL != EMPTY_VALUE)
      {
         double pc = rates[i - 1].close;
         if(!(l > prevL || pc < prevL)) l = prevL;
         if(!(u < prevU || pc > prevU)) u = prevU;
      }
      int d = 1;
      if(prevSt == EMPTY_VALUE || prevU == EMPTY_VALUE) d = 1;
      else if(prevSt == prevU) d = (rates[i].close > u) ? -1 : 1;
      else                     d = (rates[i].close < l) ? 1 : -1;
      stDir[i] = d;
      prevSt = (d == -1) ? l : u;
      prevU = u;
      prevL = l;
   }

   // Engine 1: TimesFM Vol Multiplier (20-bar stdev vs 200-bar 50th percentile)
   double curVolArr[];
   ArrayResize(curVolArr, n);
   ArrayInitialize(curVolArr, 0.0);
   for(int i = InpVolWindow - 1; i < n; i++)
   {
      double mean = 0.0;
      for(int k = 0; k < InpVolWindow; k++) mean += logRet[i - k];
      mean /= InpVolWindow;
      double varSum = 0.0;
      for(int k = 0; k < InpVolWindow; k++)
      {
         double df = logRet[i - k] - mean;
         varSum += df * df;
      }
      curVolArr[i] = MathSqrt(varSum / InpVolWindow);
   }
   double medWin[];
   ArrayResize(medWin, InpMedVolWindow);
   for(int k = 0; k < InpMedVolWindow; k++)
      medWin[k] = curVolArr[n - 1 - k];
   ArraySort(medWin);
   double medVol = medWin[InpMedVolWindow / 2];
   double curVol = curVolArr[n - 1];
   double volMult = (curVol > 0.0 && medVol > 0.0) ? MathMin(1.50, MathMax(0.40, medVol / curVol)) : 1.00;

   // Engine 2: SMC PivotHigh/Low BOS/CHoCH state evolution (non-repainting right-bar confirmation)
   int structDirArr[];
   ArrayResize(structDirArr, n);
   ArrayInitialize(structDirArr, 0);
   double lastSwHi = EMPTY_VALUE, lastSwLo = EMPTY_VALUE;
   bool hiBroken = false, loBroken = false;
   int curStruct = 0;

   for(int i = 0; i < n; i++)
   {
      int pIdx = i - InpSwingLen;
      if(pIdx >= InpSwingLen && i < n)
      {
         bool isPh = true, isPl = true;
         double cHi = rates[pIdx].high;
         double cLo = rates[pIdx].low;
         for(int k = pIdx - InpSwingLen; k <= pIdx + InpSwingLen; k++)
         {
            if(k == pIdx) continue;
            if(rates[k].high >= cHi) isPh = false;
            if(rates[k].low  <= cLo) isPl = false;
         }
         if(isPh) { lastSwHi = cHi; hiBroken = false; }
         if(isPl) { lastSwLo = cLo; loBroken = false; }
      }
      if(lastSwHi != EMPTY_VALUE && !hiBroken && rates[i].close > lastSwHi)
      {
         hiBroken = true;
         curStruct = 1;
      }
      if(lastSwLo != EMPTY_VALUE && !loBroken && rates[i].close < lastSwLo)
      {
         loBroken = true;
         curStruct = -1;
      }
      structDirArr[i] = curStruct;
   }

   // Nine-Turn (9, 4)
   int upTurnArr[], dnTurnArr[];
   ArrayResize(upTurnArr, n);
   ArrayResize(dnTurnArr, n);
   int uT = 0, dT = 0;
   for(int i = 0; i < n; i++)
   {
      if(i >= 4)
      {
         if(rates[i].close > rates[i - 4].close)      { uT = (uT >= 9) ? 1 : uT + 1; dT = 0; }
         else if(rates[i].close < rates[i - 4].close) { dT = (dT >= 9) ? 1 : dT + 1; uT = 0; }
         else                                         { uT = 0; dT = 0; }
      }
      upTurnArr[i] = uT;
      dnTurnArr[i] = dT;
   }

   bool htfBull = ComputeD1HtfBull();

   // Evaluate BOTH bar n-2 (prev) and bar n-1 (latest closed) for exact transition detection
   bool enterL[2], enterS[2];
   int bPtsLast = 0, sPtsLast = 0;
   bool bVetoLast = false, sVetoLast = false;
   double rsiLast = 50.0;

   for(int slot = 0; slot < 2; slot++)
   {
      int idx = (slot == 0) ? (n - 2) : (n - 1);
      double ma5  = ComputeSMA(closeArr, idx, 5);
      double ma10 = ComputeSMA(closeArr, idx, 10);
      double ma20 = ComputeSMA(closeArr, idx, 20);
      bool maBull   = (ma5 > ma10 && ma10 > ma20);
      bool maBear   = (ma5 < ma10 && ma10 < ma20);
      bool macdBull = (macdLine[idx] > macdSig[idx]);
      bool stBull   = (stDir[idx] < 0);
      bool hasVol   = (rates[idx].tick_volume > 0);
      bool obvBull  = (hasVol && obvEma[idx] != EMPTY_VALUE && obvArr[idx] > obvEma[idx]);
      bool obvBear  = (hasVol && obvEma[idx] != EMPTY_VALUE && obvArr[idx] < obvEma[idx]);

      double maxPts  = hasVol ? 100.0 : 90.0;
      double rawBull = (maBull ? 20.0 : 0.0) + (macdBull ? 15.0 : 0.0) + (stBull ? 20.0 : 0.0)
                     + (obvBull ? 10.0 : 0.0) + (structDirArr[idx] > 0 ? 15.0 : 0.0) + (htfBull ? 20.0 : 0.0);
      double rawBear = (maBear ? 20.0 : 0.0) + (!macdBull ? 15.0 : 0.0) + (!stBull ? 20.0 : 0.0)
                     + (obvBear ? 10.0 : 0.0) + (structDirArr[idx] < 0 ? 15.0 : 0.0) + (!htfBull ? 20.0 : 0.0);
      int bPts = (int)MathRound(rawBull * 100.0 / maxPts);
      int sPts = (int)MathRound(rawBear * 100.0 / maxPts);

      double rsi = 50.0;
      if(avgLoss[idx] == 0.0) rsi = (avgGain[idx] > 0.0) ? 100.0 : 50.0;
      else                    rsi = 100.0 - (100.0 / (1.0 + avgGain[idx] / avgLoss[idx]));

      double hi20 = rates[idx].high, lo20 = rates[idx].low;
      for(int k = 1; k < 20; k++)
      {
         hi20 = MathMax(hi20, rates[idx - k].high);
         lo20 = MathMin(lo20, rates[idx - k].low);
      }
      double a14    = atr14[idx];
      double extAtr = (a14 > 0.0) ? (MathAbs(rates[idx].close - ma20) / a14) : 0.0;
      double upRoom = (a14 > 0.0) ? ((hi20 - rates[idx].close) / a14) : 1.0;
      double dnRoom = (a14 > 0.0) ? ((rates[idx].close - lo20) / a14) : 1.0;

      bool bVeto = (upTurnArr[idx] >= 8 || rsi >= 72.0 || extAtr >= 2.2 || (upRoom < 0.25 && extAtr > 1.2));
      bool sVeto = (dnTurnArr[idx] >= 8 || rsi <= 28.0 || extAtr >= 2.2 || (dnRoom < 0.25 && extAtr > 1.2));

      enterL[slot] = (bPts >= InpMinConfPct && !bVeto && adx14[idx] >= InpMinAdx);
      enterS[slot] = (sPts >= InpMinConfPct && !sVeto && adx14[idx] >= InpMinAdx);

      if(slot == 1)
      {
         bPtsLast  = bPts;
         sPtsLast  = sPts;
         bVetoLast = bVeto;
         sVetoLast = sVeto;
         rsiLast   = rsi;
      }
   }

   ev.valid          = true;
   ev.closePrice     = rates[n - 1].close;
   ev.atr14          = atr14[n - 1];
   ev.adx14          = adx14[n - 1];
   ev.rsi14          = rsiLast;
   ev.volMult        = volMult;
   ev.structDir      = structDirArr[n - 1];
   ev.htfBull        = htfBull;
   ev.stBull         = (stDir[n - 1] < 0);
   ev.bullPts        = bPtsLast;
   ev.bearPts        = sPtsLast;
   ev.bullVeto       = bVetoLast;
   ev.bearVeto       = sVetoLast;
   ev.prevEnterLong  = enterL[0];
   ev.prevEnterShort = enterS[0];
   ev.enterLong      = enterL[1];
   ev.enterShort     = enterS[1];
   return true;
}

//+------------------------------------------------------------------+
//| Lots, Positions & Daily JSON Telemetry                           |
//+------------------------------------------------------------------+
double NormalizeLots(double rawLots)
{
   double minVol  = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_MIN);
   double maxVol  = MathMin(SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_MAX), InpMaxLots);
   double stepVol = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_STEP);
   if(stepVol <= 0.0) stepVol = 0.01;
   double clamped = MathMax(minVol, MathMin(maxVol, rawLots));
   double lots    = MathFloor(clamped / stepVol + 1e-9) * stepVol;
   if(lots < minVol) lots = minVol;
   return NormalizeDouble(lots, 2);
}

int GetOwnedPositionDirection(ulong &ticketOut, double &openProfitOut, double &openLotsOut)
{
   ticketOut     = 0;
   openProfitOut = 0.0;
   openLotsOut   = 0.0;
   for(int i = PositionsTotal() - 1; i >= 0; i--)
   {
      ulong ticket = PositionGetTicket(i);
      if(ticket == 0) continue;
      if(PositionGetString(POSITION_SYMBOL) != _Symbol) continue;
      if((ulong)PositionGetInteger(POSITION_MAGIC) != InpMagicNumber) continue;
      ticketOut     = ticket;
      openProfitOut = PositionGetDouble(POSITION_PROFIT) + PositionGetDouble(POSITION_SWAP);
      openLotsOut   = PositionGetDouble(POSITION_VOLUME);
      long pType    = PositionGetInteger(POSITION_TYPE);
      return (pType == POSITION_TYPE_BUY) ? 1 : -1;
   }
   return 0;
}

bool CloseOwnedPositions(int dirFilter, string reason)
{
   bool ok = true;
   for(int i = PositionsTotal() - 1; i >= 0; i--)
   {
      ulong ticket = PositionGetTicket(i);
      if(ticket == 0) continue;
      if(PositionGetString(POSITION_SYMBOL) != _Symbol) continue;
      if((ulong)PositionGetInteger(POSITION_MAGIC) != InpMagicNumber) continue;
      long pType = PositionGetInteger(POSITION_TYPE);
      if(dirFilter == 1  && pType != POSITION_TYPE_BUY)  continue;
      if(dirFilter == -1 && pType != POSITION_TYPE_SELL) continue;
      if(!g_trade.PositionClose(ticket))
      {
         PrintFormat("[S2 XHS] Close failed ticket=%I64u reason=%s retcode=%u", ticket, reason, g_trade.ResultRetcode());
         ok = false;
      }
      else
      {
         PrintFormat("[S2 XHS] Closed ticket=%I64u reason=%s", ticket, reason);
      }
   }
   return ok;
}

double GetTodayRealizedPnL()
{
   MqlDateTime srv;
   TimeToStruct(TimeCurrent(), srv);
   srv.hour = 0; srv.min = 0; srv.sec = 0;
   datetime dayStart = StructToTime(srv);
   if(!HistorySelect(dayStart, TimeCurrent() + 3600))
      return 0.0;
   double pnl = 0.0;
   int total = HistoryDealsTotal();
   for(int i = 0; i < total; i++)
   {
      ulong tk = HistoryDealGetTicket(i);
      if(tk == 0) continue;
      if((ulong)HistoryDealGetInteger(tk, DEAL_MAGIC) != InpMagicNumber) continue;
      long entry = HistoryDealGetInteger(tk, DEAL_ENTRY);
      if(entry != DEAL_ENTRY_OUT && entry != DEAL_ENTRY_INOUT) continue;
      pnl += HistoryDealGetDouble(tk, DEAL_PROFIT)
           + HistoryDealGetDouble(tk, DEAL_SWAP)
           + HistoryDealGetDouble(tk, DEAL_COMMISSION);
   }
   return pnl;
}

void WriteTelemetryJson()
{
   if(MQLInfoInteger(MQL_TESTER) || MQLInfoInteger(MQL_OPTIMIZATION))
      return;

   MqlDateTime srv;
   TimeToStruct(TimeCurrent(), srv);
   srv.hour = 0; srv.min = 0; srv.sec = 0;
   datetime dayStart = StructToTime(srv);

   double todayPnl = 0.0, todaySwap = 0.0, todayComm = 0.0;
   int todayTrades = 0, todayWins = 0;
   double totalPnl = 0.0, totalSwap = 0.0, totalComm = 0.0;
   int totalTrades = 0, totalWins = 0;

   if(HistorySelect(0, TimeCurrent() + 3600))
   {
      int n = HistoryDealsTotal();
      for(int i = 0; i < n; i++)
      {
         ulong tk = HistoryDealGetTicket(i);
         if(tk == 0) continue;
         if((ulong)HistoryDealGetInteger(tk, DEAL_MAGIC) != InpMagicNumber) continue;
         long entry = HistoryDealGetInteger(tk, DEAL_ENTRY);
         if(entry != DEAL_ENTRY_OUT && entry != DEAL_ENTRY_INOUT) continue;
         double p = HistoryDealGetDouble(tk, DEAL_PROFIT);
         double s = HistoryDealGetDouble(tk, DEAL_SWAP);
         double c = HistoryDealGetDouble(tk, DEAL_COMMISSION);
         double net = p + s + c;
         datetime dt = (datetime)HistoryDealGetInteger(tk, DEAL_TIME);

         totalTrades++;
         if(net > 0.0) totalWins++;
         totalPnl  += net;
         totalSwap += s;
         totalComm += c;

         if(dt >= dayStart)
         {
            todayTrades++;
            if(net > 0.0) todayWins++;
            todayPnl  += net;
            todaySwap += s;
            todayComm += c;
         }
      }
   }

   ulong openTk = 0;
   double openPnl = 0.0, openLots = 0.0;
   int posDir = GetOwnedPositionDirection(openTk, openPnl, openLots);

   double balance     = AccountInfoDouble(ACCOUNT_BALANCE);
   double equity      = AccountInfoDouble(ACCOUNT_EQUITY);
   double baseCap     = (InpInitialCapitalUSD > 0.0) ? InpInitialCapitalUSD : MathMax(balance, 1.0);
   double dayStartBal = MathMax(balance - todayPnl, 1.0);
   double todayRetPct = ((todayPnl + openPnl) / dayStartBal) * 100.0;
   double totalRetPct = ((equity - baseCap) / baseCap) * 100.0;
   double todayWR     = (todayTrades > 0) ? (100.0 * todayWins / todayTrades) : 0.0;
   double totalWR     = (totalTrades > 0) ? (100.0 * totalWins / totalTrades) : 0.0;

   string posStr  = (posDir == 1) ? "LONG" : (posDir == -1) ? "SHORT" : "FLAT";
   string gmtStr  = TimeToString(TimeGMT(), TIME_DATE | TIME_SECONDS);
   string srvStr  = TimeToString(TimeCurrent(), TIME_DATE | TIME_SECONDS);
   string modeStr = ((ENUM_ACCOUNT_TRADE_MODE)AccountInfoInteger(ACCOUNT_TRADE_MODE) == ACCOUNT_TRADE_MODE_DEMO) ? "DEMO" : "LIVE";

   string json = StringFormat(
      "{\n"
      "  \"strategy_id\": \"XHS_AI_4ENGINE\",\n"
      "  \"strategy_name\": \"Strategy 2 (XHS AI 4-Engine H1 No-Overnight)\",\n"
      "  \"magic\": %I64u,\n"
      "  \"login\": %I64d,\n"
      "  \"account_name\": \"%s\",\n"
      "  \"server\": \"%s\",\n"
      "  \"account_mode\": \"%s\",\n"
      "  \"symbol\": \"%s\",\n"
      "  \"timeframe\": \"%s\",\n"
      "  \"updated_utc\": \"%s\",\n"
      "  \"server_time\": \"%s\",\n"
      "  \"algo_allowed\": %s,\n"
      "  \"initial_capital\": %.2f,\n"
      "  \"balance\": %.2f,\n"
      "  \"equity\": %.2f,\n"
      "  \"floating_pnl\": %.2f,\n"
      "  \"position\": \"%s\",\n"
      "  \"position_lots\": %.2f,\n"
      "  \"spread_points\": %I64d,\n"
      "  \"today_realized_pnl\": %.2f,\n"
      "  \"today_net_pnl\": %.2f,\n"
      "  \"today_return_pct\": %.4f,\n"
      "  \"today_trades\": %d,\n"
      "  \"today_wins\": %d,\n"
      "  \"today_win_rate_pct\": %.2f,\n"
      "  \"today_swap_usd\": %.2f,\n"
      "  \"today_commission_usd\": %.2f,\n"
      "  \"total_realized_pnl\": %.2f,\n"
      "  \"total_return_pct\": %.4f,\n"
      "  \"total_trades\": %d,\n"
      "  \"total_wins\": %d,\n"
      "  \"total_win_rate_pct\": %.2f,\n"
      "  \"total_swap_usd\": %.2f,\n"
      "  \"no_overnight_window_flat\": %s\n"
      "}\n",
      InpMagicNumber,
      AccountInfoInteger(ACCOUNT_LOGIN),
      AccountInfoString(ACCOUNT_NAME),
      AccountInfoString(ACCOUNT_SERVER),
      modeStr,
      _Symbol,
      EnumToString(_Period),
      gmtStr,
      srvStr,
      (TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) && MQLInfoInteger(MQL_TRADE_ALLOWED)) ? "true" : "false",
      baseCap,
      balance,
      equity,
      openPnl,
      posStr,
      openLots,
      SymbolInfoInteger(_Symbol, SYMBOL_SPREAD),
      todayPnl,
      todayPnl + openPnl,
      todayRetPct,
      todayTrades,
      todayWins,
      todayWR,
      todaySwap,
      todayComm,
      totalPnl,
      totalRetPct,
      totalTrades,
      totalWins,
      totalWR,
      totalSwap,
      IsInForceFlatWindow() ? "true" : "false"
   );

   int fh = FileOpen(InpTelemetryFile, FILE_WRITE | FILE_TXT | FILE_COMMON | FILE_ANSI);
   if(fh != INVALID_HANDLE)
   {
      FileWriteString(fh, json);
      FileClose(fh);
   }
}

//+------------------------------------------------------------------+
//| Lifecycle & Independent 10s No-Overnight Timer                   |
//+------------------------------------------------------------------+
int OnInit()
{
   g_trade.SetExpertMagicNumber(InpMagicNumber);
   g_trade.SetDeviationInPoints(InpSlippagePoints);
   g_trade.SetTypeFillingBySymbol(_Symbol);
   EventSetTimer(10);
   WriteTelemetryJson();
   PrintFormat("[S2 XHS AI CFD] Init %s %s | Magic=%I64u | BaseLots=%.2f | NoOvernight=%s",
               _Symbol, EnumToString(_Period), InpMagicNumber, InpBaseLots, InpNoOvernight ? "ON" : "OFF");
   return(INIT_SUCCEEDED);
}

void OnDeinit(const int reason)
{
   EventKillTimer();
   WriteTelemetryJson();
   if(InpShowHud) Comment("");
}

void OnTimer()
{
   if(IsInForceFlatWindow() && IsOrderExecutionAllowed())
   {
      ulong tk = 0; double op = 0.0, ol = 0.0;
      if(GetOwnedPositionDirection(tk, op, ol) != 0)
      {
         CloseOwnedPositions(0, "UTC_NoOvernight_TimerFlat");
         WriteTelemetryJson();
      }
   }
   if(TimeGMT() - g_lastTelemetryTime >= 60)
   {
      g_lastTelemetryTime = TimeGMT();
      WriteTelemetryJson();
   }
}

//+------------------------------------------------------------------+
//| Main Tick Handler                                                |
//+------------------------------------------------------------------+
void OnTick()
{
   if(IsInForceFlatWindow() && IsOrderExecutionAllowed())
   {
      ulong tk = 0; double op = 0.0, ol = 0.0;
      if(GetOwnedPositionDirection(tk, op, ol) != 0)
      {
         CloseOwnedPositions(0, "UTC_NoOvernight_TickFlat");
         WriteTelemetryJson();
      }
      return;
   }

   datetime barTime = iTime(_Symbol, _Period, 0);
   if(barTime == 0 || barTime == g_lastBarTime)
      return;
   g_lastBarTime = barTime;

   XhsBarEval ev;
   if(!EvaluateXhs4Engine(ev) || !ev.valid)
      return;

   ulong tk = 0; double openPnl = 0.0, openLots = 0.0;
   int posDir = GetOwnedPositionDirection(tk, openPnl, openLots);
   double todayPnl = GetTodayRealizedPnL();

   if(InpShowHud)
   {
      Comment(StringFormat(
         "=== S2 XHS AI 4-Engine [CFD No-Overnight H1] ===\n"
         "Magic: %I64u | Exec: %s | Window: %s\n"
         "AI Committee: Bull %d%% / Bear %d%% | ADX: %.1f | RSI: %.1f | HTF D1: %s\n"
         "TimesFM VolMult: x%.2f | SMC: %d | ST: %s | ATR14: %.2f\n"
         "Pos: %s (%.2f lot, Flt: $%.2f) | Today Realized: $%.2f | Spread: %I64d pts",
         InpMagicNumber,
         IsOrderExecutionAllowed() ? "ON" : "LOCKED",
         IsEntryWindowOpen() ? "OPEN" : "CLOSED(No-Overnight)",
         ev.bullPts, ev.bearPts, ev.adx14, ev.rsi14, ev.htfBull ? "BULL" : "BEAR",
         ev.volMult, ev.structDir, ev.stBull ? "BULL" : "BEAR", ev.atr14,
         (posDir == 1 ? "LONG" : posDir == -1 ? "SHORT" : "FLAT"), openLots, openPnl, todayPnl,
         SymbolInfoInteger(_Symbol, SYMBOL_SPREAD)
      ));
   }

   if(!IsOrderExecutionAllowed())
   {
      WriteTelemetryJson();
      return;
   }

   // Committee reversal exits first
   if(InpExitOnReversal)
   {
      if(posDir == 1 && ev.bearPts >= InpMinConfPct)
      {
         if(CloseOwnedPositions(1, "XHS_Committee_RevS")) posDir = 0;
      }
      else if(posDir == -1 && ev.bullPts >= InpMinConfPct)
      {
         if(CloseOwnedPositions(-1, "XHS_Committee_RevL")) posDir = 0;
      }
   }

   if(!IsEntryWindowOpen())
   {
      WriteTelemetryJson();
      return;
   }
   if(InpDailyLossLimitUSD > 0.0 && (todayPnl + openPnl) <= -InpDailyLossLimitUSD)
   {
      PrintFormat("[S2 XHS] Daily loss limit hit (%.2f <= -%.2f), skipping entry.", todayPnl + openPnl, InpDailyLossLimitUSD);
      WriteTelemetryJson();
      return;
   }
   long spreadPts = SymbolInfoInteger(_Symbol, SYMBOL_SPREAD);
   if(InpMaxSpreadPoints > 0 && spreadPts > InpMaxSpreadPoints)
   {
      WriteTelemetryJson();
      return;
   }

   int digits  = (int)SymbolInfoInteger(_Symbol, SYMBOL_DIGITS);
   double lots = NormalizeLots(InpBaseLots * (InpUseVolMult ? ev.volMult : 1.0));
   double rDist = InpAtrStopMult * ev.atr14;

   if(posDir == 0 && ev.enterLong && !ev.prevEnterLong)
   {
      double ask = SymbolInfoDouble(_Symbol, SYMBOL_ASK);
      double sl  = NormalizeDouble(ask - rDist, digits);
      double tp  = NormalizeDouble(ask + InpTpRMult * rDist, digits);
      g_trade.Buy(lots, _Symbol, ask, sl, tp, StringFormat("S2_XHS_L_%d", ev.bullPts));
   }
   else if(posDir == 0 && ev.enterShort && !ev.prevEnterShort)
   {
      double bid = SymbolInfoDouble(_Symbol, SYMBOL_BID);
      double sl  = NormalizeDouble(bid + rDist, digits);
      double tp  = NormalizeDouble(bid - InpTpRMult * rDist, digits);
      g_trade.Sell(lots, _Symbol, bid, sl, tp, StringFormat("S2_XHS_S_%d", ev.bearPts));
   }

   WriteTelemetryJson();
}
//+------------------------------------------------------------------+
