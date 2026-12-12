#property copyright "Trading X"
#property version "1.00"
#property description "Tuesday and Wednesday FX drift. Fixed sides, flat before rollover."

#define TX_STRATEGY_ID "tx-fx-midweek"
#define TX_STRATEGY_NAME "FX Midweek"
#define TX_FAMILY "INTRADAY"
#define TX_RISK_CLASS "MEDIUM"
#define TX_DEFAULT_MAGIC 20263540
#define TX_DEFAULT_DAILY_LOSS 1.5
#define TX_DEFAULT_MAX_DD 8.0
#define TX_DEFAULT_FRIDAY_FLAT true
#define TX_DEFAULT_NO_OVERNIGHT true

#include <TradingX\TxSingleEntry.mqh>

int atrHandle = INVALID_HANDLE;
int midweekSide = 0;
int observations = 0;

int OnInit()
{
   // Direction is preset; the strategy receives no overnight interest by design.
   string pairs[] = {"USDJPY", "EURJPY", "EURUSD", "USDCAD", "AUDCAD", "EURGBP"};
   int sides[] = {1, 1, -1, 1, 1, -1};
   if(InpMagicNumber < TX_DEFAULT_MAGIC || InpMagicNumber >= (ulong)(TX_DEFAULT_MAGIC + ArraySize(pairs)))
      return INIT_PARAMETERS_INCORRECT;
   int index = (int)InpMagicNumber - TX_DEFAULT_MAGIC;
   midweekSide = sides[index];
   if((_Symbol != pairs[index] && StringFind(_Symbol, pairs[index] + ".") != 0) || _Period != PERIOD_H1 ||
      (!TxIsTester() && InpAllowedAccount <= 0) || !InpNoOvernight || !InpFridayFlat ||
      InpRiskPct <= 0 || InpRiskPct > 0.25 || InpDailyLossPct <= 0 || InpDailyLossPct > 1.5 ||
      InpMaxDrawdownPct <= 0 || InpMaxDrawdownPct > 8 || InpAllocatedCapital <= 0 ||
      InpSlippagePoints < 0 || InpShadowCommission < 0)
      return INIT_PARAMETERS_INCORRECT;
   atrHandle = iATR(_Symbol, PERIOD_D1, 14);
   if(atrHandle == INVALID_HANDLE) return INIT_FAILED;
   return PilotStart();
}

void OnDeinit(const int reason)
{
   if(TxIsTester() && observations == 0) Print("[TX_DATA_UNAVAILABLE] no complete FX midweek observations");
   TxDeinit(reason);
   if(atrHandle != INVALID_HANDLE) IndicatorRelease(atrHandle);
}

void EnterMidweek(const datetime now, const MqlDateTime &clock)
{
   if(TxCount() || (clock.day_of_week != 2 && clock.day_of_week != 3) || clock.hour != 3) return;
   if(!TxBarsReady(310)) return;
   datetime bar = iTime(_Symbol, PERIOD_H1, 0);
   if(!PilotFresh(bar, iTime(_Symbol, PERIOD_H1, 1))) return;
   double atr = TxBuf(atrHandle, 0, 1);
   if(!TxValid(atr) || atr <= 0) return;
   observations++;
   double entry = midweekSide > 0 ? TxAsk() : TxBid();
   TxSignal(TX_STAGE_ARMED, 90, midweekSide, entry, "FX midweek session open");
   PilotEnter(midweekSide, entry - midweekSide * atr, 0, atr, 1.5, 0, PilotMidnight(now), "FX midweek");
}

void OnTick()
{
   if(!PilotReady() || !TxOnTickBegin()) return;
   datetime now = TimeCurrent();
   MqlDateTime clock;
   TimeToStruct(now, clock);
   if(TxCount() && (clock.hour < 3 || clock.hour >= 21 || (clock.day_of_week != 2 && clock.day_of_week != 3)))
   {
      TxForceFlat("midweek session exit");
      return;
   }
   if(!TxIsNewBar()) return;
   EnterMidweek(now, clock);
   TxOnBarEnd();
}
