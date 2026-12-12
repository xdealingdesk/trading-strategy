#property copyright "Trading X"
#property version "1.00"
#property description "Research: gold H4 SuperTrend flips under an EMA regime"
#define TX_STRATEGY_ID "tx-gold-regime"
#define TX_STRATEGY_NAME "Gold H4 SuperTrend Regime"
#define TX_FAMILY "TREND"
#define TX_RISK_CLASS "RESEARCH"
#define TX_DEFAULT_MAGIC 20263310
#include <TradingX\TxCore.mqh>
#include <TradingX\TxPineSeries.mqh>
#include <TradingX\TxBarEntry.mqh>

input int    InpAtrLength = 14;
input double InpMultiplier = 3.0;
input int    InpFastLength = 50;
input int    InpSlowLength = 200;
input double InpNotionalUsd = 50000.0;
input bool   InpAllowLong = true;
input bool   InpAllowShort = true;
int evaluatedBars = 0;

int OnInit()
{
   if(!TxIsTester() || !TxBeChartOk("XAUUSD", PERIOD_H4) ||
      SymbolInfoString(_Symbol, SYMBOL_CURRENCY_PROFIT) != "USD" ||
      InpAtrLength < 2 || InpAtrLength > 500 || InpMultiplier <= 0 ||
      InpFastLength < 2 || InpSlowLength <= InpFastLength || InpSlowLength > 1000 ||
      InpNotionalUsd <= 0) return INIT_PARAMETERS_INCORRECT;
   return TxInit() ? INIT_SUCCEEDED : INIT_FAILED;
}

void Evaluate()
{
   MqlRates bars[];
   int needed = 6 * MathMax(InpAtrLength, InpSlowLength);
   int n = CopyRates(_Symbol, _Period, 1, needed, bars);
   if(n != needed) { TxNoteMiss(); return; }
   double closes[], fast[], slow[], line[];
   int direction[];
   ArrayResize(closes, n);
   for(int i = 0; i < n; i++) closes[i] = bars[i].close;
   PineSupertrend(bars, n, InpMultiplier, InpAtrLength, line, direction);
   PineEma(closes, n, InpFastLength, fast);
   PineEma(closes, n, InpSlowLength, slow);
   int i = n - 1;
   if(PineIsNa(line[i-1]) || PineIsNa(slow[i])) return;
   evaluatedBars++;
   if(direction[i] == direction[i-1]) return;
   int side = -direction[i];
   if(TxCount(-side) > 0)
   {
      TxCloseAll(-side, "SuperTrend flip");
      TxRefreshBook();
   }
   bool aligned = side > 0 ? InpAllowLong && closes[i] > slow[i] && fast[i] > slow[i]
                           : InpAllowShort && closes[i] < slow[i] && fast[i] < slow[i];
   if(!aligned || TxBeExposure() != 0 || !TxCanEnter()) return;
   double price = side > 0 ? TxAsk() : TxBid();
   double contract = SymbolInfoDouble(_Symbol, SYMBOL_TRADE_CONTRACT_SIZE);
   double step = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_STEP);
   if(price <= 0 || contract <= 0 || step <= 0) return;
   double lots = MathFloor(InpNotionalUsd / (contract * price * step) + 1e-9) * step;
   if(lots < SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_MIN) || !TxBeReserveEntry(bars[i].time)) return;
   TxOpen(side, lots, 0, 0, "H4 regime flip");
}

void OnTick()
{
   if(!TxOnTickBegin() || !TxIsNewBar()) return;
   Evaluate();
   TxOnBarEnd();
}

void OnTradeTransaction(const MqlTradeTransaction &t, const MqlTradeRequest &q, const MqlTradeResult &r)
{
   TxOnTradeTransaction(t, q, r);
}

void OnDeinit(const int reason)
{
   if(evaluatedBars == 0) Print("[TX_DATA_UNAVAILABLE] no warmed H4 bars");
   TxDeinit(reason);
}
