#property copyright "Trading X"
#property version "1.00"
#property description "Research: XAUUSD H4 Donchian with dollar-index and prior daily Treasury yield filters"
#define TX_STRATEGY_ID "tx-gold-macro"
#define TX_STRATEGY_NAME "Gold Macro Donchian"
#define TX_FAMILY "BREAKOUT"
#define TX_RISK_CLASS "RESEARCH"
#define TX_DEFAULT_MAGIC 20263320
#include <TradingX\TxCore.mqh>
#include <TradingX\TxBarEntry.mqh>
#include <TradingX\TxPineSeries.mqh>

input string InpDollarIndex = "DXY";       // broker index or externally synchronized custom index
input string InpTreasuryYield = "US10Y";   // ten-year yield, expressed in percent
input int InpDollarEma = 50;
input int InpYieldEma = 20;
input int InpEntryLength = 20;
input int InpExitLength = 10;
input int InpAtrLength = 14;
input double InpStopAtr = 3;
input double InpNotionalUsd = 50000;
int usableBars = 0;

int OnInit()
{
   if(!TxIsTester() || !TxBeChartOk("XAUUSD",PERIOD_H4) ||
      SymbolInfoString(_Symbol,SYMBOL_CURRENCY_PROFIT) != "USD" ||
      InpDollarEma < 2 || InpYieldEma < 2 || MathMax(InpDollarEma,InpYieldEma)>500 ||
      InpEntryLength<2 || InpEntryLength>500 || InpExitLength<2 || InpExitLength>500 ||
      InpAtrLength<2 || InpAtrLength>500 || InpStopAtr<=0 || InpNotionalUsd<=0) return INIT_PARAMETERS_INCORRECT;
   if(InpDollarIndex==InpTreasuryYield || InpDollarIndex==_Symbol || InpTreasuryYield==_Symbol ||
      !SymbolSelect(InpDollarIndex,true) || !SymbolSelect(InpTreasuryYield,true))
   {
      Print("[TX_DATA_UNAVAILABLE] distinct dollar-index and 10-year Treasury yield feeds required");
      return INIT_FAILED;
   }
   return TxInit() ? INIT_SUCCEEDED : INIT_FAILED;
}

// Both EMAs in Pine consume observations on the GOLD timeline. On each H4
// bar the daily yield is the previous close of the D1 bar open at bar start.
bool MacroRegime(const MqlRates &gold[], const int n, bool &bull, bool &bear)
{
   MqlRates dollars[], yields[];
   datetime start=gold[0].time-7*86400, end=gold[n-1].time+PeriodSeconds(PERIOD_H4)-1;
   int nd=CopyRates(InpDollarIndex, PERIOD_H4, start, end, dollars);
   int ny=CopyRates(InpTreasuryYield, PERIOD_D1, start, end, yields);
   if(nd<1 || ny<2) return false;
   int d=-1, y=-1, consecutive=0;
   double dollarEma=0, yieldEma=0, dollar=0, yieldValue=0;
   for(int i=0;i<n;i++)
   {
      datetime t=gold[i].time;
      // A dollar bar must have completed by this gold signal's close.
      while(d+1<nd && dollars[d+1].time<=t) d++;
      while(y+1<ny && yields[y+1].time<=t) y++;
      if(d<0 || y<1 || t-dollars[d].time>3*86400 || t-yields[y-1].time>7*86400 ||
         dollars[d].close<=0 || !MathIsValidNumber(yields[y-1].close))
      { consecutive=0; continue; }
      dollar=dollars[d].close;
      yieldValue=yields[y-1].close;
      if(consecutive==0){dollarEma=dollar; yieldEma=yieldValue;}
      else
      {
         dollarEma+=(dollar-dollarEma)*2.0/(InpDollarEma+1);
         yieldEma+=(yieldValue-yieldEma)*2.0/(InpYieldEma+1);
      }
      consecutive++;
   }
   if(consecutive<5*MathMax(InpDollarEma,InpYieldEma)) return false;
   bull=dollar<dollarEma || yieldValue<yieldEma;
   bear=dollar>dollarEma && yieldValue>yieldEma;
   return true;
}

void Evaluate()
{
   MqlRates gold[];
   int n=MathMax(6*MathMax(InpDollarEma,InpYieldEma),MathMax(6*InpAtrLength,MathMax(InpEntryLength,InpExitLength)+1));
   if(CopyRates(_Symbol,_Period,1,n,gold)!=n){TxNoteMiss();return;}
   int i=n-1;
   double c=gold[i].close, atr=TxAtrRma(InpAtrLength,1);
   if(!TxValid(atr) || atr<=0) {TxNoteMiss();return;}
   int held=TxNetDirection();
   if(held!=0)
   {
      double exitLine=held>0 ? PineLowestAt(gold,i-1,InpExitLength) : PineHighestAt(gold,i-1,InpExitLength);
      double stop=TxAvgPrice(held)-held*InpStopAtr*atr;
      double quote=held>0 ? TxBid() : TxAsk();
      if(held*(c-exitLine)<0 || held*(quote-stop)<=0) TxForceFlat("channel / ATR stop");
      else for(int p=0;p<ArraySize(g_txBook);p++) TxModifyIndex(p,stop,0);
      return;
   }
   bool bull=false,bear=false;
   if(!MacroRegime(gold,n,bull,bear)){TxSignal(TX_STAGE_IDLE,0,0,0,"macro history unavailable");return;}
   usableBars++;
   int dir=0;
   if(bull && c>PineHighestAt(gold,i-1,InpEntryLength)) dir=1;
   if(bear && c<PineLowestAt(gold,i-1,InpEntryLength)) dir=-1;
   if(dir==0 || !TxCanEnter() || TxBeExposure()!=0) return;
   double price=dir>0 ? TxAsk() : TxBid();
   double contract=SymbolInfoDouble(_Symbol,SYMBOL_TRADE_CONTRACT_SIZE);
   double step=SymbolInfoDouble(_Symbol,SYMBOL_VOLUME_STEP);
   if(price<=0 || contract<=0 || step<=0) return;
   double lots=MathFloor(InpNotionalUsd/(price*contract*step)+1e-9)*step;
   if(lots>=SymbolInfoDouble(_Symbol,SYMBOL_VOLUME_MIN) && TxBeReserveEntry(gold[i].time))
      TxOpen(dir,lots,price-dir*InpStopAtr*atr,0,"macro breakout");
}
void OnTick(){if(TxOnTickBegin() && TxIsNewBar()){Evaluate();TxOnBarEnd();}}
void OnTradeTransaction(const MqlTradeTransaction &t,const MqlTradeRequest &q,const MqlTradeResult &r){TxOnTradeTransaction(t,q,r);}
void OnDeinit(const int reason)
{
   if(!usableBars) Print("[TX_DATA_UNAVAILABLE] no complete synchronized macro signal bars");
   TxDeinit(reason);
}
