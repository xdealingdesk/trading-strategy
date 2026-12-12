//+------------------------------------------------------------------+
//|                                     TradingX_RealMt5Bridge.mqh   |
//|  Exports 100% authoritative MT5 account balance, equity, deals,  |
//|  open positions, broker OHLCV bars & live Bid/Ask quotes to      |
//|  MetaQuotes Common\Files\tradingx_account_<LOGIN>.json           |
//+------------------------------------------------------------------+
#ifndef __TRADINGX_REAL_MT5_BRIDGE_MQH__
#define __TRADINGX_REAL_MT5_BRIDGE_MQH__

string TX_JsonEscape(string s)
{
   StringReplace(s, "\\", "\\\\");
   StringReplace(s, "\"", "\\\"");
   StringReplace(s, "\r", " ");
   StringReplace(s, "\n", " ");
   return s;
}

string TX_ResolveBrokerSymbol(string baseSym)
{
   if(SymbolSelect(baseSym, true)) return baseSym;
   int total = SymbolsTotal(false);
   for(int i = 0; i < total; i++)
   {
      string cand = SymbolName(i, false);
      string upper = cand;
      StringToUpper(upper);
      if(StringFind(upper, baseSym) == 0)
      {
         if(SymbolSelect(cand, true)) return cand;
      }
   }
   return "";
}

string TX_DealActionStr(long act)
{
   if(act == DEAL_TYPE_BUY)     return "BUY";
   if(act == DEAL_TYPE_SELL)    return "SELL";
   if(act == DEAL_TYPE_BALANCE) return "BALANCE";
   if(act == DEAL_TYPE_CREDIT)  return "CREDIT";
   return "OTHER";
}

string TX_DealEntryStr(long entry)
{
   if(entry == DEAL_ENTRY_IN)     return "IN";
   if(entry == DEAL_ENTRY_OUT)    return "OUT";
   if(entry == DEAL_ENTRY_INOUT)  return "INOUT";
   if(entry == DEAL_ENTRY_OUT_BY) return "OUT_BY";
   return "IN";
}

string TX_DealReasonStr(long reason)
{
   if(reason == DEAL_REASON_EXPERT) return "EXPERT";
   if(reason == DEAL_REASON_SL)     return "SL";
   if(reason == DEAL_REASON_TP)     return "TP";
   if(reason == DEAL_REASON_SO)     return "STOP_OUT";
   if(reason == DEAL_REASON_CLIENT) return "CLIENT";
   if(reason == DEAL_REASON_MOBILE) return "MOBILE";
   if(reason == DEAL_REASON_WEB)    return "WEB";
   return "BROKER";
}

bool TX_PublishSnapshot(const string name, const string body)
{
   string tmp = StringFormat("%s.%I64d.%I64u.tmp", name, ChartID(), GetMicrosecondCount());
   int h = FileOpen(tmp, FILE_WRITE|FILE_TXT|FILE_COMMON|FILE_ANSI, '\t', CP_UTF8);
   if(h == INVALID_HANDLE) return false;
   ResetLastError();
   bool written = FileWriteString(h, body) > 0;
   FileFlush(h);
   FileClose(h);
   if(written && GetLastError() == 0 && FileMove(tmp, FILE_COMMON, name, FILE_COMMON|FILE_REWRITE)) return true;
   FileDelete(tmp, FILE_COMMON);
   return false;
}

void TX_ExportAccountAndMarketSnapshot(string strategyName, string strategyTag, string timeframeLabel, ulong magicFilter, bool exportGlobalQuotes)
{
   long login = AccountInfoInteger(ACCOUNT_LOGIN);
   if(login <= 0 || !TerminalInfoInteger(TERMINAL_CONNECTED) || MQLInfoInteger(MQL_TESTER)) return;
   long serverOffset = 900 * (long)MathRound(((long)TimeTradeServer() - (long)TimeGMT()) / 900.0);

   string name     = TX_JsonEscape(AccountInfoString(ACCOUNT_NAME));
   string company  = TX_JsonEscape(AccountInfoString(ACCOUNT_COMPANY));
   string server   = TX_JsonEscape(AccountInfoString(ACCOUNT_SERVER));
   string currency = TX_JsonEscape(AccountInfoString(ACCOUNT_CURRENCY));
   long   leverage = AccountInfoInteger(ACCOUNT_LEVERAGE);
   long   tMode    = AccountInfoInteger(ACCOUNT_TRADE_MODE);
   string modeStr  = (tMode == ACCOUNT_TRADE_MODE_DEMO) ? "DEMO" : ((tMode == ACCOUNT_TRADE_MODE_CONTEST) ? "CONTEST" : "REAL");

   double balance    = AccountInfoDouble(ACCOUNT_BALANCE);
   double equity     = AccountInfoDouble(ACCOUNT_EQUITY);
   double profit     = AccountInfoDouble(ACCOUNT_PROFIT);
   double margin     = AccountInfoDouble(ACCOUNT_MARGIN);
   double marginFree = AccountInfoDouble(ACCOUNT_MARGIN_FREE);
   double marginLvl  = AccountInfoDouble(ACCOUNT_MARGIN_LEVEL);
   string chartSym   = _Symbol;
   if(StringLen(chartSym) == 0)
   {
      chartSym = TX_ResolveBrokerSymbol("XAUUSD");
      if(StringLen(chartSym) == 0) chartSym = "XAUUSD";
   }

   string json = "{";
   json += "\"updatedUtc\":" + IntegerToString((long)TimeGMT()) + ",";
   json += "\"serverGmtOffsetSec\":" + IntegerToString(serverOffset) + ",";
   json += "\"login\":" + IntegerToString(login) + ",";
   json += "\"accountName\":\"" + name + "\",";
   json += "\"company\":\"" + company + "\",";
   json += "\"server\":\"" + server + "\",";
   json += "\"currency\":\"" + currency + "\",";
   json += "\"tradeMode\":\"" + modeStr + "\",";
   json += "\"leverage\":" + IntegerToString(leverage) + ",";
   json += "\"strategyName\":\"" + TX_JsonEscape(strategyName) + "\",";
   json += "\"strategyTag\":\"" + TX_JsonEscape(strategyTag) + "\",";
   json += "\"timeframe\":\"" + TX_JsonEscape(timeframeLabel) + "\",";
   json += "\"magic\":" + IntegerToString((long)magicFilter) + ",";
   json += "\"primarySymbol\":\"" + TX_JsonEscape(chartSym) + "\",";
   json += "\"balance\":" + DoubleToString(balance, 2) + ",";
   json += "\"equity\":" + DoubleToString(equity, 2) + ",";
   json += "\"floatingPnl\":" + DoubleToString(profit, 2) + ",";
   json += "\"margin\":" + DoubleToString(margin, 2) + ",";
   json += "\"marginFree\":" + DoubleToString(marginFree, 2) + ",";
   json += "\"marginLevel\":" + DoubleToString(marginLvl, 2) + ",";

   // Open Positions (authoritative broker state)
   json += "\"positions\":[";
   int pTotal = PositionsTotal();
   bool firstP = true;
   for(int i = 0; i < pTotal; i++)
   {
      ulong ticket = PositionGetTicket(i);
      if(ticket == 0) continue;
      if(!firstP) json += ",";
      firstP = false;
      string pSym = PositionGetString(POSITION_SYMBOL);
      int pDigits = (int)SymbolInfoInteger(pSym, SYMBOL_DIGITS);
      if(pDigits <= 0) pDigits = 2;
      string pSide = (PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY) ? "LONG" : "SHORT";
      json += "{";
      json += "\"positionId\":" + IntegerToString((long)PositionGetInteger(POSITION_IDENTIFIER)) + ",";
      json += "\"magic\":" + IntegerToString((long)PositionGetInteger(POSITION_MAGIC)) + ",";
      json += "\"symbol\":\"" + TX_JsonEscape(pSym) + "\",";
      json += "\"side\":\"" + pSide + "\",";
      json += "\"lots\":" + DoubleToString(PositionGetDouble(POSITION_VOLUME), 2) + ",";
      json += "\"priceOpen\":" + DoubleToString(PositionGetDouble(POSITION_PRICE_OPEN), pDigits) + ",";
      json += "\"priceCurrent\":" + DoubleToString(PositionGetDouble(POSITION_PRICE_CURRENT), pDigits) + ",";
      json += "\"stopLoss\":" + DoubleToString(PositionGetDouble(POSITION_SL), pDigits) + ",";
      json += "\"takeProfit\":" + DoubleToString(PositionGetDouble(POSITION_TP), pDigits) + ",";
      json += "\"profit\":" + DoubleToString(PositionGetDouble(POSITION_PROFIT), 2) + ",";
      json += "\"swap\":" + DoubleToString(PositionGetDouble(POSITION_SWAP), 2) + ",";
      json += "\"openTime\":" + IntegerToString((long)PositionGetInteger(POSITION_TIME)) + ",";
      json += "\"comment\":\"" + TX_JsonEscape(PositionGetString(POSITION_COMMENT)) + "\"";
      json += "}";
   }
   json += "],";

   // Historical Deals (authoritative broker Profit/Commission/Swap/Fee)
   json += "\"deals\":[";
   if(HistorySelect(0, TimeCurrent() + 86400))
   {
      int dTotal = HistoryDealsTotal();
      int startIdx = MathMax(0, dTotal - 1000);
      bool firstD = true;
      for(int i = startIdx; i < dTotal; i++)
      {
         ulong dTicket = HistoryDealGetTicket(i);
         if(dTicket == 0) continue;
         long dAct = HistoryDealGetInteger(dTicket, DEAL_TYPE);
         string sideStr = TX_DealActionStr(dAct);
         if(sideStr == "OTHER") continue;

         if(!firstD) json += ",";
         firstD = false;

         string dSym = HistoryDealGetString(dTicket, DEAL_SYMBOL);
         int dDigits = (StringLen(dSym) > 0) ? (int)SymbolInfoInteger(dSym, SYMBOL_DIGITS) : 2;
         if(dDigits <= 0) dDigits = 2;

         json += "{";
         json += "\"ticket\":" + IntegerToString((long)dTicket) + ",";
         json += "\"order\":" + IntegerToString((long)HistoryDealGetInteger(dTicket, DEAL_ORDER)) + ",";
         json += "\"positionId\":" + IntegerToString((long)HistoryDealGetInteger(dTicket, DEAL_POSITION_ID)) + ",";
         json += "\"magic\":" + IntegerToString((long)HistoryDealGetInteger(dTicket, DEAL_MAGIC)) + ",";
         json += "\"symbol\":\"" + TX_JsonEscape(dSym) + "\",";
         json += "\"side\":\"" + sideStr + "\",";
         json += "\"entry\":\"" + TX_DealEntryStr(HistoryDealGetInteger(dTicket, DEAL_ENTRY)) + "\",";
         json += "\"lots\":" + DoubleToString(HistoryDealGetDouble(dTicket, DEAL_VOLUME), 2) + ",";
         json += "\"price\":" + DoubleToString(HistoryDealGetDouble(dTicket, DEAL_PRICE), dDigits) + ",";
         json += "\"sl\":" + DoubleToString(HistoryDealGetDouble(dTicket, DEAL_SL), dDigits) + ",";
         json += "\"tp\":" + DoubleToString(HistoryDealGetDouble(dTicket, DEAL_TP), dDigits) + ",";
         json += "\"profit\":" + DoubleToString(HistoryDealGetDouble(dTicket, DEAL_PROFIT), 2) + ",";
         json += "\"commission\":" + DoubleToString(HistoryDealGetDouble(dTicket, DEAL_COMMISSION), 2) + ",";
         json += "\"swap\":" + DoubleToString(HistoryDealGetDouble(dTicket, DEAL_SWAP), 2) + ",";
         json += "\"fee\":" + DoubleToString(HistoryDealGetDouble(dTicket, DEAL_FEE), 2) + ",";
         json += "\"time\":" + IntegerToString((long)HistoryDealGetInteger(dTicket, DEAL_TIME)) + ",";
         json += "\"reason\":\"" + TX_DealReasonStr(HistoryDealGetInteger(dTicket, DEAL_REASON)) + "\",";
         json += "\"comment\":\"" + TX_JsonEscape(HistoryDealGetString(dTicket, DEAL_COMMENT)) + "\"";
         json += "}";
      }
   }
   json += "],";

   // Real Broker M15 OHLCV Bars for primary chart symbol (up to 350 bars)
   json += "\"barsM15\":[";
   MqlRates rates[];
   ArraySetAsSeries(rates, false);
   int copied = CopyRates(chartSym, PERIOD_M15, 0, 350, rates);
   int cDigits = (int)SymbolInfoInteger(chartSym, SYMBOL_DIGITS);
   if(cDigits <= 0) cDigits = 2;
   for(int i = 0; i < copied; i++)
   {
      if(i > 0) json += ",";
      json += "{\"t\":" + IntegerToString((long)rates[i].time)
            + ",\"o\":" + DoubleToString(rates[i].open, cDigits)
            + ",\"h\":" + DoubleToString(rates[i].high, cDigits)
            + ",\"l\":" + DoubleToString(rates[i].low, cDigits)
            + ",\"c\":" + DoubleToString(rates[i].close, cDigits)
            + ",\"v\":" + IntegerToString((long)rates[i].tick_volume) + "}";
   }
   json += "]}";

   string outName = "tradingx_account_" + IntegerToString(login) + ".json";
   TX_PublishSnapshot(outName, json);

   // Optionally export live Golden River Bid/Ask quotes for all 9 CFD markets
   if(exportGlobalQuotes)
   {
      string baseSyms[9] = {"XAUUSD","XAGUSD","NAS100","US30","GER40","EURUSD","GBPUSD","USDJPY","WTI"};
      string qJson = "{\"updatedUtc\":" + IntegerToString((long)TimeGMT()) + ",\"server\":\"" + server + "\",\"quotes\":{";
      bool firstQ = true;
      for(int i = 0; i < 9; i++)
      {
         string brokerSym = TX_ResolveBrokerSymbol(baseSyms[i]);
         if(StringLen(brokerSym) == 0 && baseSyms[i] == "WTI") brokerSym = TX_ResolveBrokerSymbol("USOIL");
         if(StringLen(brokerSym) == 0 && baseSyms[i] == "WTI") brokerSym = TX_ResolveBrokerSymbol("XTIUSD");
         if(StringLen(brokerSym) == 0 && baseSyms[i] == "NAS100") brokerSym = TX_ResolveBrokerSymbol("USTEC");
         if(StringLen(brokerSym) == 0 && baseSyms[i] == "GER40") brokerSym = TX_ResolveBrokerSymbol("DE40");
         if(StringLen(brokerSym) == 0) continue;

         MqlTick tick;
         if(!SymbolInfoTick(brokerSym, tick) || tick.time <= 0 || tick.bid <= 0 || tick.ask < tick.bid) continue;
         int qd = (int)SymbolInfoInteger(brokerSym, SYMBOL_DIGITS);
         if(qd <= 0) qd = 2;
         if(!firstQ) qJson += ",";
         firstQ = false;
         qJson += "\"" + baseSyms[i] + "\":{\"brokerSymbol\":\"" + TX_JsonEscape(brokerSym)
                + "\",\"bid\":" + DoubleToString(tick.bid, qd)
                + ",\"ask\":" + DoubleToString(tick.ask, qd)
                + ",\"t\":" + IntegerToString((long)tick.time - serverOffset) + "}";
      }
      qJson += "}}";

      TX_PublishSnapshot("tx_export_quotes_" + IntegerToString(login) + ".json", qJson);
   }
}

#endif
