#property copyright "Trading X"
#property version "1.00"
#property description "H4 currency range re-entry after a close outside its two-sigma envelope"

#define TX_STRATEGY_ID "tx-fx-band-return"
#define TX_STRATEGY_NAME "FX H4 Band Return"
#define TX_FAMILY "MEAN_REVERSION"
#define TX_RISK_CLASS "MEDIUM"
#define TX_DEFAULT_MAGIC 20263510
#define TX_DEFAULT_DAILY_LOSS 1.5
#define TX_DEFAULT_MAX_DD 8.0
#define TX_DEFAULT_FRIDAY_FLAT true

#include <TradingX\TxSingleEntry.mqh>

int bands = INVALID_HANDLE;
int observed = 0;

int OnInit()
{
   string pairs[] = {"USDJPY", "EURJPY", "EURUSD", "GBPUSD", "USDCAD", "AUDCAD", "EURGBP"};
   if(InpMagicNumber < TX_DEFAULT_MAGIC || InpMagicNumber >= (ulong)(TX_DEFAULT_MAGIC + ArraySize(pairs)))
      return INIT_PARAMETERS_INCORRECT;
   string pair = pairs[(int)InpMagicNumber - TX_DEFAULT_MAGIC];
   if((_Symbol != pair && StringFind(_Symbol, pair + ".") != 0) || _Period != PERIOD_H4 ||
      InpRiskPct <= 0 || InpDailyLossPct <= 0 || InpMaxDrawdownPct <= 0 ||
      InpAllocatedCapital <= 0 || InpSlippagePoints < 0 || InpShadowCommission < 0)
      return INIT_PARAMETERS_INCORRECT;
   bands = iBands(_Symbol, _Period, 20, 0, 2.0, PRICE_CLOSE);
   if(bands == INVALID_HANDLE) return INIT_FAILED;
   return PilotStart();
}

void OnDeinit(const int reason)
{
   if(TxIsTester() && observed == 0) Print("[TX_DATA_UNAVAILABLE] no complete FX envelope");
   TxDeinit(reason);
   if(bands != INVALID_HANDLE) IndicatorRelease(bands);
}

void EvaluateBandReturn()
{
   if(!TxBarsReady(310)) return;
   MqlRates closes[];
   if(CopyRates(_Symbol, _Period, 1, 2, closes) != 2) { TxNoteMiss(); return; }
   double midpoint = TxBuf(bands, 0, 1);
   double atr = TxAtrRma(14, 1);
   if(!TxValid(midpoint) || !TxValid(atr) || midpoint <= 0 || atr <= 0) return;
   observed++;
   int direction = TxNetDirection();
   if(direction != 0)
   {
      if(direction * (closes[1].close - midpoint) >= 0)
         TxForceFlat("H4 mean recovered");
      else
         TxSignalHolding("waiting for closed-bar mean recovery");
      return;
   }
   datetime bar = iTime(_Symbol, _Period, 0);
   if(!PilotFresh(bar, closes[1].time) || closes[1].time - closes[0].time != PeriodSeconds(_Period)) return;
   double upper0 = TxBuf(bands, 1, 2), upper1 = TxBuf(bands, 1, 1);
   double lower0 = TxBuf(bands, 2, 2), lower1 = TxBuf(bands, 2, 1);
   if(!TxValid(upper0) || !TxValid(upper1) || !TxValid(lower0) || !TxValid(lower1)) return;
   if(closes[0].close < lower0 && closes[1].close > lower1 && closes[1].close > closes[0].close)
      direction = 1;
   if(closes[0].close > upper0 && closes[1].close < upper1 && closes[1].close < closes[0].close)
      direction = -1;
   if(direction == 0) { TxSignal(TX_STAGE_IDLE, 0, 0, midpoint, "waiting for a return inside the envelope"); return; }
   double entry = direction > 0 ? TxAsk() : TxBid();
   if(direction * (midpoint - entry) < atr || MathAbs(entry - closes[1].close) > 0.25 * atr) return;
   TxSignal(TX_STAGE_ARMED, 90, direction, midpoint, "H4 envelope re-entry");
   PilotEnter(direction, entry - direction * 1.5 * atr, 0, atr, 2.0, 0, bar, "H4 band return");
}

void OnTick()
{
   if(!PilotReady() || !TxOnTickBegin() || !TxIsNewBar()) return;
   EvaluateBandReturn();
   TxOnBarEnd();
}
