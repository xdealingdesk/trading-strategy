//+------------------------------------------------------------------+
//|                                   TradingX_RealMt5Exporter.mq5   |
//|  Standalone strictly read-only MT5 account/deal/position/quote   |
//|  exporter for Trading X (.NET 10) on London AWS EC2              |
//+------------------------------------------------------------------+
#property strict
#property version   "1.00"
#include "TradingX_RealMt5Bridge.mqh"

input string InpStrategyName       = "GR Test Account";
input string InpStrategyTag        = "MT5-Live";
input string InpTimeframeLabel     = "M30";
input ulong  InpMagicNumber        = 0;
input int    InpExportIntervalSec  = 2;
input bool   InpExportGlobalQuotes = true;

int OnInit()
{
   EventSetTimer(MathMax(1, InpExportIntervalSec));
   TX_ExportAccountAndMarketSnapshot(InpStrategyName, InpStrategyTag, InpTimeframeLabel, InpMagicNumber, InpExportGlobalQuotes);
   return(INIT_SUCCEEDED);
}

void OnDeinit(const int reason)
{
   EventKillTimer();
}

void OnTimer()
{
   TX_ExportAccountAndMarketSnapshot(InpStrategyName, InpStrategyTag, InpTimeframeLabel, InpMagicNumber, InpExportGlobalQuotes);
}

void OnTradeTransaction(const MqlTradeTransaction& trans, const MqlTradeRequest& request, const MqlTradeResult& result)
{
   TX_ExportAccountAndMarketSnapshot(InpStrategyName, InpStrategyTag, InpTimeframeLabel, InpMagicNumber, InpExportGlobalQuotes);
}
