//+------------------------------------------------------------------+
//|                                    TradingX_RealMt5Service.mq5   |
//|  Chart-less MQL5 Service (#property service): exports 100% real  |
//|  MT5 account balance, equity, deals, open positions, broker bars |
//|  and live quotes even in headless Windows Server sessions!       |
//+------------------------------------------------------------------+
#property service
#property strict
#property version   "1.00"
#include "..\Experts\TradingX_RealMt5Bridge.mqh"

void OnStart()
{
   Print("TradingX_RealMt5Service started.");
   while(!IsStopped())
   {
      long login = AccountInfoInteger(ACCOUNT_LOGIN);
      if(login > 0)
      {
         string sName = (login == 500090) ? "GR Test 1 (S1 SuperTrend)" :
                        ((login == 500091) ? "GR Test 2 (S2 XHS AI)" : ("GR Account " + IntegerToString(login)));
         string tf    = (login == 500091) ? "H1" : "M30";
         ulong  magic = (login == 500090) ? 20262101 : ((login == 500091) ? 20262102 : 0);
         bool   qExp  = (login == 500090);

         // Export using XAUUSD (or broker-resolved gold symbol) for broker M15 bars
         TX_ExportAccountAndMarketSnapshot(sName, "GR\\Test\\STP_TEST", tf, magic, qExp);
      }
      Sleep(2000);
   }
}
