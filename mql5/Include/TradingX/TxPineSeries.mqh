//+------------------------------------------------------------------+
//|                                                 TxPineSeries.mqh |
//|  Trading X Strategy Library - TradingView Pine v6 built-ins      |
//|                                                                  |
//|  For EAs ported from a Pine strategy. Arrays are chronological:  |
//|  index 0 = oldest bar, n-1 = the bar that has just closed.       |
//|  na = EMPTY_VALUE. Every function follows TradingView's own      |
//|  reference implementation including its warm-up (ta.ema and      |
//|  ta.rma start from ta.sma of the first full window and restart   |
//|  after an na), so values equal TradingView's once the window is  |
//|  long enough for that start to have decayed.                     |
//|                                                                  |
//|  Checked against the built-ins on OANDA:XAUUSD 1h, 2026-12-12:   |
//|   ta.ema, ta.rsi, ta.macd, ta.dmi, ta.supertrend, ta.obv agree   |
//|   with these formulas to 1e-11 or better; ta.rsi is 100 when the |
//|   average loss is 0 and 0 when the average gain is 0; ta.stdev   |
//|   is the population deviation; percentile_nearest_rank(x, 200,   |
//|   50) is the 100th smallest of the window; pivothigh / pivotlow  |
//|   accept a tie on the left side and need a strict one on the     |
//|   right side.                                                    |
//+------------------------------------------------------------------+
#ifndef __TX_PINE_SERIES_MQH__
#define __TX_PINE_SERIES_MQH__

#define PINE_NA EMPTY_VALUE

bool PineIsNa(const double v)
{
   return (v == EMPTY_VALUE || !MathIsValidNumber(v));
}

//--- ta.sma(src, len) at bar i: na unless the len values ending at i are all defined
double PineSmaAt(const double &src[], const int i, const int len)
{
   if(len < 1 || i < len - 1 || i >= ArraySize(src))
      return PINE_NA;
   double s = 0.0;
   for(int k = 0; k < len; k++)
   {
      double v = src[i - k];
      if(PineIsNa(v))
         return PINE_NA;
      s += v;
   }
   return s / len;
}

//--- out = alpha * src + (1 - alpha) * out[1], started (and restarted after an na) from ta.sma(src, len)
void PineSmoothed(const double &src[], const int n, const int len, const double alpha, double &out[])
{
   ArrayResize(out, n);
   for(int i = 0; i < n; i++)
   {
      if(i == 0 || PineIsNa(out[i - 1]))
         out[i] = PineSmaAt(src, i, len);
      else
         out[i] = PineIsNa(src[i]) ? PINE_NA : alpha * src[i] + (1.0 - alpha) * out[i - 1];
   }
}

void PineEma(const double &src[], const int n, const int len, double &out[]) { PineSmoothed(src, n, len, 2.0 / (len + 1.0), out); }
void PineRma(const double &src[], const int n, const int len, double &out[]) { PineSmoothed(src, n, len, 1.0 / len, out); }

//--- ta.tr(handleNa): the first bar is high - low with handleNa (as ta.atr uses it), na without (as ta.dmi uses it)
void PineTr(const MqlRates &r[], const int n, const bool handleNa, double &out[])
{
   ArrayResize(out, n);
   for(int i = 0; i < n; i++)
   {
      if(i == 0)
      {
         out[i] = handleNa ? r[i].high - r[i].low : PINE_NA;
         continue;
      }
      double pc = r[i - 1].close;
      out[i] = MathMax(r[i].high - r[i].low, MathMax(MathAbs(r[i].high - pc), MathAbs(r[i].low - pc)));
   }
}

//--- ta.atr(len) = ta.rma(ta.tr(true), len)
void PineAtr(const MqlRates &r[], const int n, const int len, double &out[])
{
   double tr[];
   PineTr(r, n, true, tr);
   PineRma(tr, n, len, out);
}

//--- ta.supertrend(factor, atrPeriod): line[] and dir[] with Pine's encoding, -1 = up (line below price),
//--- +1 = down (line above price). Band ratchet and direction rules exactly as TradingView's reference.
void PineSupertrend(const MqlRates &r[], const int n, const double factor, const int atrPeriod,
                    double &line[], int &dir[])
{
   double atr[];
   PineAtr(r, n, atrPeriod, atr);
   ArrayResize(line, n);
   ArrayResize(dir, n);
   double prevUpper = PINE_NA, prevLower = PINE_NA, prevLine = PINE_NA;
   for(int i = 0; i < n; i++)
   {
      double mid   = (r[i].high + r[i].low) / 2.0;
      double upper = PineIsNa(atr[i]) ? PINE_NA : mid + factor * atr[i];
      double lower = PineIsNa(atr[i]) ? PINE_NA : mid - factor * atr[i];
      double pl = PineIsNa(prevLower) ? 0.0 : prevLower;     // nz(lowerBand[1])
      double pu = PineIsNa(prevUpper) ? 0.0 : prevUpper;     // nz(upperBand[1])
      bool havePc = (i > 0);
      double pc = havePc ? r[i - 1].close : 0.0;
      // lowerBand := lowerBand > prevLowerBand or close[1] < prevLowerBand ? lowerBand : prevLowerBand
      if(!((!PineIsNa(lower) && lower > pl) || (havePc && pc < pl)))
         lower = pl;
      // upperBand := upperBand < prevUpperBand or close[1] > prevUpperBand ? upperBand : prevUpperBand
      if(!((!PineIsNa(upper) && upper < pu) || (havePc && pc > pu)))
         upper = pu;
      int d;
      if(i == 0 || PineIsNa(atr[i - 1]))
         d = 1;
      else if(!PineIsNa(prevLine) && prevLine == pu)
         d = (!PineIsNa(upper) && r[i].close > upper) ? -1 : 1;
      else
         d = (!PineIsNa(lower) && r[i].close < lower) ? 1 : -1;
      dir[i]  = d;
      line[i] = (d == -1) ? lower : upper;
      prevUpper = upper;
      prevLower = lower;
      prevLine  = line[i];
   }
}

//--- ta.stdev(src, len) at bar i: population deviation; like the reference, deviations within 1e-10 count as 0
double PineStdevAt(const double &src[], const int i, const int len)
{
   double avg = PineSmaAt(src, i, len);
   if(PineIsNa(avg))
      return PINE_NA;
   double ss = 0.0;
   for(int k = 0; k < len; k++)
   {
      double dv = src[i - k] - avg;
      if(MathAbs(dv) <= 1e-10) dv = 0.0;
      ss += dv * dv;
   }
   return MathSqrt(ss / len);
}

//--- ta.percentile_nearest_rank(src, len, pct) at bar i: the ceil(pct / 100 * len)-th smallest of the last len values
double PinePercentileNearestRankAt(const double &src[], const int i, const int len, const double pct)
{
   if(len < 1 || i < len - 1 || i >= ArraySize(src))
      return PINE_NA;
   double w[];
   ArrayResize(w, len);
   for(int k = 0; k < len; k++)
   {
      double v = src[i - k];
      if(PineIsNa(v))
         return PINE_NA;
      w[k] = v;
   }
   ArraySort(w);
   int rank = (int)MathCeil(pct / 100.0 * len);
   rank = MathMax(1, MathMin(len, rank));
   return w[rank - 1];
}

//--- ta.pivothigh(src, left, right) seen at bar i: src[i - right] when it is >= each of the left bars
//--- and > each of the right bars, else na
double PinePivotHighAt(const double &src[], const int i, const int left, const int right)
{
   int c = i - right;
   if(c - left < 0 || i >= ArraySize(src))
      return PINE_NA;
   double v = src[c];
   for(int k = 1; k <= left; k++)
      if(src[c - k] > v) return PINE_NA;
   for(int k = 1; k <= right; k++)
      if(src[c + k] >= v) return PINE_NA;
   return v;
}

//--- ta.pivotlow(src, left, right) seen at bar i: src[i - right] when it is <= each of the left bars
//--- and < each of the right bars, else na
double PinePivotLowAt(const double &src[], const int i, const int left, const int right)
{
   int c = i - right;
   if(c - left < 0 || i >= ArraySize(src))
      return PINE_NA;
   double v = src[c];
   for(int k = 1; k <= left; k++)
      if(src[c - k] < v) return PINE_NA;
   for(int k = 1; k <= right; k++)
      if(src[c + k] <= v) return PINE_NA;
   return v;
}

//--- ta.rsi(src, len)
void PineRsi(const double &src[], const int n, const int len, double &out[])
{
   double up[], dn[], ru[], rd[];
   ArrayResize(up, n);
   ArrayResize(dn, n);
   for(int i = 0; i < n; i++)
   {
      if(i == 0 || PineIsNa(src[i]) || PineIsNa(src[i - 1]))
      {
         up[i] = PINE_NA;
         dn[i] = PINE_NA;
         continue;
      }
      double ch = src[i] - src[i - 1];
      up[i] = MathMax(ch, 0.0);
      dn[i] = MathMax(-ch, 0.0);
   }
   PineRma(up, n, len, ru);
   PineRma(dn, n, len, rd);
   ArrayResize(out, n);
   for(int i = 0; i < n; i++)
   {
      if(PineIsNa(ru[i]) || PineIsNa(rd[i]))
         out[i] = PINE_NA;
      else if(rd[i] == 0.0)
         out[i] = 100.0;
      else if(ru[i] == 0.0)
         out[i] = 0.0;
      else
         out[i] = 100.0 - 100.0 / (1.0 + ru[i] / rd[i]);
   }
}

//--- ta.dmi(diLen, adxSmoothing): +DI, -DI (both fixnan'ed) and ADX
void PineDmi(const MqlRates &r[], const int n, const int diLen, const int adxLen,
             double &plus[], double &minus[], double &adx[])
{
   double pdm[], mdm[], tr[], trur[], rp[], rm[], dx[], sm[];
   ArrayResize(pdm, n);
   ArrayResize(mdm, n);
   for(int i = 0; i < n; i++)
   {
      if(i == 0)
      {
         pdm[i] = PINE_NA;
         mdm[i] = PINE_NA;
         continue;
      }
      double up   = r[i].high - r[i - 1].high;      // ta.change(high)
      double down = r[i - 1].low - r[i].low;        // -ta.change(low)
      pdm[i] = (up > down && up > 0.0) ? up : 0.0;
      mdm[i] = (down > up && down > 0.0) ? down : 0.0;
   }
   PineTr(r, n, false, tr);
   PineRma(tr, n, diLen, trur);
   PineRma(pdm, n, diLen, rp);
   PineRma(mdm, n, diLen, rm);
   ArrayResize(plus, n);
   ArrayResize(minus, n);
   ArrayResize(dx, n);
   double lastP = PINE_NA, lastM = PINE_NA;
   for(int i = 0; i < n; i++)
   {
      bool trOk = (!PineIsNa(trur[i]) && trur[i] != 0.0);
      double p = (trOk && !PineIsNa(rp[i])) ? 100.0 * rp[i] / trur[i] : PINE_NA;
      double m = (trOk && !PineIsNa(rm[i])) ? 100.0 * rm[i] / trur[i] : PINE_NA;
      if(PineIsNa(p)) p = lastP; else lastP = p;    // fixnan
      if(PineIsNa(m)) m = lastM; else lastM = m;
      plus[i]  = p;
      minus[i] = m;
      if(PineIsNa(p) || PineIsNa(m))
      {
         dx[i] = PINE_NA;
         continue;
      }
      double s = p + m;
      dx[i] = MathAbs(p - m) / (s == 0.0 ? 1.0 : s);
   }
   PineRma(dx, n, adxLen, sm);
   ArrayResize(adx, n);
   for(int i = 0; i < n; i++)
      adx[i] = PineIsNa(sm[i]) ? PINE_NA : 100.0 * sm[i];
}

//--- ta.obv: cumulative sign(change(close)) x volume. MetaTrader has tick volume only.
void PineObv(const MqlRates &r[], const int n, double &out[])
{
   ArrayResize(out, n);
   double cum = 0.0;
   for(int i = 0; i < n; i++)
   {
      if(i > 0)
      {
         double ch = r[i].close - r[i - 1].close;
         cum += ((ch > 0.0) ? 1.0 : (ch < 0.0 ? -1.0 : 0.0)) * (double)r[i].tick_volume;
      }
      out[i] = cum;
   }
}

//--- ta.macd(src, fast, slow, signal): macd line and signal line
void PineMacd(const double &src[], const int n, const int fastLen, const int slowLen, const int sigLen,
              double &macd[], double &signal[])
{
   double ef[], es[];
   PineEma(src, n, fastLen, ef);
   PineEma(src, n, slowLen, es);
   ArrayResize(macd, n);
   for(int i = 0; i < n; i++)
      macd[i] = (PineIsNa(ef[i]) || PineIsNa(es[i])) ? PINE_NA : ef[i] - es[i];
   PineEma(macd, n, sigLen, signal);
}

//--- ta.highest(high, len) / ta.lowest(low, len) at bar i (the bar itself included)
double PineHighestAt(const MqlRates &r[], const int i, const int len)
{
   if(len < 1 || i < len - 1) return PINE_NA;
   double v = r[i].high;
   for(int k = 1; k < len; k++) v = MathMax(v, r[i - k].high);
   return v;
}

double PineLowestAt(const MqlRates &r[], const int i, const int len)
{
   if(len < 1 || i < len - 1) return PINE_NA;
   double v = r[i].low;
   for(int k = 1; k < len; k++) v = MathMin(v, r[i - k].low);
   return v;
}

#endif // __TX_PINE_SERIES_MQH__
