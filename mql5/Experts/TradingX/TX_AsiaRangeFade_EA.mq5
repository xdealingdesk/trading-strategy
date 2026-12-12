#property copyright "Trading X"
#property version "1.00"
#property description "EURUSD M15 failed Asia range breakout back to the midpoint"

#define TX_STRATEGY_ID "tx-asia-range-fade"
#define TX_STRATEGY_NAME "Asia Range Fade"
#define TX_FAMILY "MEAN_REVERSION"
#define TX_RISK_CLASS "MEDIUM"
#define TX_DEFAULT_MAGIC 20263240
#define TX_DEFAULT_DAILY_LOSS 1.5
#define TX_DEFAULT_MAX_DD 8.0
#define TX_DEFAULT_NO_OVERNIGHT true
#define TX_DEFAULT_FRIDAY_FLAT true

#include <TradingX\TxSingleEntry.mqh>

int OnInit()
{
   if(!PilotChartOk("EURUSD", PERIOD_M15)) return INIT_PARAMETERS_INCORRECT;
   return PilotStart();
}
void OnDeinit(const int reason) { TxDeinit(reason); }

void FadeBar(const datetime utcDay, const datetime bar)
{
   if(TxCount()) { TxSignalHolding("range midpoint or noon UTC exit"); return; }
   datetime serverDay = utcDay + TxServerGmtOffsetSec();
   if(bar < serverDay + 6 * 3600 + 900 || bar >= serverDay + 10 * 3600)
   {
      TxSignal(TX_STAGE_IDLE, 0, 0, 0, "awaiting 06:00-10:00 UTC sweep");
      return;
   }
   if(!PilotFresh(bar, iTime(_Symbol, _Period, 1)) || !TxBarsReady(310)) return;
   MqlRates bars[];
   if(!PilotRates(serverDay, bar, bars)) return;
   double high = bars[0].high, low = bars[0].low;
   for(int i = 1; i < 24; ++i)
   {
      high = MathMax(high, bars[i].high);
      low = MathMin(low, bars[i].low);
   }
   MqlRates signal = bars[ArraySize(bars) - 1];
   double atr = TxAtrRma(14, 2); // volatility known before the sweep
   if(!TxValid(atr) || atr <= 0 || high <= low) return;
   bool sweptLow = signal.low < low - 0.10 * atr;
   bool sweptHigh = signal.high > high + 0.10 * atr;
   if(sweptLow == sweptHigh || (signal.low < low && signal.high > high) ||
      signal.close <= low || signal.close >= high)
   {
      TxSignal(TX_STAGE_SETUP, 35, 0, 0, "Asian range set; waiting for a one-sided rejection");
      return;
   }
   int dir = sweptLow ? 1 : -1;
   double entry = dir > 0 ? TxAsk() : TxBid();
   double spread = TxAsk() - TxBid();
   double target = (high + low) / 2;
   if(entry <= low || entry >= high || dir * (target - entry) <= 0 ||
      MathAbs(entry - signal.close) > 0.30 * atr) return;
   double stop = dir > 0 ? signal.low - 0.15 * atr : signal.high + spread + 0.15 * atr;
   TxSignal(TX_STAGE_ARMED, 90, dir, target, "closed back inside Asia range");
   PilotEnter(dir, stop, target, atr, 3.0, 1.2, utcDay, "Asia sweep fade");
}

void OnTick()
{
   if(!PilotReady() || !TxOnTickBegin()) return;
   datetime utc = TxToUtc(TimeCurrent()), day = PilotMidnight(utc);
   if(TxCount() && (utc - day >= 12 * 3600 || PilotMidnight(TxToUtc(g_txBook[0].time)) != day))
   {
      TxForceFlat("Asia fade noon UTC");
      return;
   }
   if(!TxIsNewBar()) return;
   FadeBar(day, iTime(_Symbol, _Period, 0));
   TxOnBarEnd();
}
