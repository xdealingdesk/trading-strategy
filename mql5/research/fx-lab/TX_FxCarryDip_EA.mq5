#property copyright "Trading X"
#property version "1.00"
#property description "H4 pullbacks in the preset FX carry direction with a 100-bar trend filter"

#define TX_STRATEGY_ID "tx-fx-carry-dip"
#define TX_STRATEGY_NAME "FX Carry Dip"
#define TX_FAMILY "TREND_PULLBACK"
#define TX_RISK_CLASS "MEDIUM"
#define TX_DEFAULT_MAGIC 20263520
#define TX_DEFAULT_DAILY_LOSS 1.5
#define TX_DEFAULT_MAX_DD 8.0
#define TX_DEFAULT_FRIDAY_FLAT true

#include <TradingX\TxSingleEntry.mqh>

int trend = INVALID_HANDLE;
int strength = INVALID_HANDLE;
int carrySide = 0;
int observed = 0;

int OnInit()
{
   // Fixed research universe. Do not sample the terminal's current swap as a historical signal.
   string pairs[] = {"USDJPY", "EURJPY", "EURUSD", "USDCAD", "AUDCAD", "EURGBP"};
   int sides[] = {1, 1, -1, 1, 1, -1};
   if(InpMagicNumber < TX_DEFAULT_MAGIC || InpMagicNumber >= (ulong)(TX_DEFAULT_MAGIC + ArraySize(pairs)))
      return INIT_PARAMETERS_INCORRECT;
   int index = (int)InpMagicNumber - TX_DEFAULT_MAGIC;
   carrySide = sides[index];
   if((_Symbol != pairs[index] && StringFind(_Symbol, pairs[index] + ".") != 0) || _Period != PERIOD_H4 ||
      (!TxIsTester() && InpAllowedAccount <= 0) || InpRiskPct <= 0 || InpDailyLossPct <= 0 ||
      InpMaxDrawdownPct <= 0 || InpAllocatedCapital <= 0 || InpSlippagePoints < 0 || InpShadowCommission < 0)
      return INIT_PARAMETERS_INCORRECT;
   trend = iMA(_Symbol, _Period, 100, 0, MODE_SMA, PRICE_CLOSE);
   strength = iRSI(_Symbol, _Period, 2, PRICE_CLOSE);
   if(trend == INVALID_HANDLE || strength == INVALID_HANDLE) return INIT_FAILED;
   return PilotStart();
}

void OnDeinit(const int reason)
{
   if(TxIsTester() && observed == 0) Print("[TX_DATA_UNAVAILABLE] no complete carry pullback bars");
   TxDeinit(reason);
   if(trend != INVALID_HANDLE) IndicatorRelease(trend);
   if(strength != INVALID_HANDLE) IndicatorRelease(strength);
}

void EvaluateCarryDip()
{
   if(!TxBarsReady(310)) return;
   MqlRates last[1];
   if(CopyRates(_Symbol, _Period, 1, 1, last) != 1) { TxNoteMiss(); return; }
   double avg = TxBuf(trend, 0, 1);
   double rsi = TxBuf(strength, 0, 1);
   double atr = TxAtrRma(14, 1);
   if(!TxValid(avg) || !TxValid(rsi) || !TxValid(atr) || avg <= 0 || atr <= 0 || rsi < 0 || rsi > 100) return;
   observed++;
   double aligned = carrySide > 0 ? rsi : 100 - rsi;
   bool inTrend = carrySide * (last[0].close - avg) > 0;
   if(TxNetDirection() != 0)
   {
      if(!inTrend || aligned >= 70)
         TxForceFlat(inTrend ? "H4 RSI recovery" : "H4 carry trend lost");
      else
         TxSignalHolding("waiting for RSI recovery or trend exit");
      return;
   }
   datetime bar = iTime(_Symbol, _Period, 0);
   if(!PilotFresh(bar, last[0].time)) return;
   if(!inTrend || aligned > 20) { TxSignal(TX_STAGE_IDLE, 0, carrySide, avg, "waiting for H4 dip"); return; }
   double entry = carrySide > 0 ? TxAsk() : TxBid();
   if(MathAbs(entry - last[0].close) > 0.25 * atr) return;
   TxSignal(TX_STAGE_ARMED, 90, carrySide, avg, "H4 carry pullback");
   PilotEnter(carrySide, entry - carrySide * 1.5 * atr, 0, atr, 2.0, 0, bar, "H4 carry dip");
}

void OnTick()
{
   if(!PilotReady() || !TxOnTickBegin() || !TxIsNewBar()) return;
   EvaluateCarryDip();
   TxOnBarEnd();
}
