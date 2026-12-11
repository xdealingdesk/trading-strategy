//+------------------------------------------------------------------+
//|                                   TradingX_LiveQuoteFeeder.mq5   |
//|        Streams live London Golden River MT5 Bid/Ask quotes       |
//|     to MetaQuotes Common\Files\tradingx_live_quotes.json (1s)    |
//+------------------------------------------------------------------+
#property strict
#property version   "1.00"
#property description "Strictly read-only live quote exporter for Trading X .NET 10 backend"

input int    InpRefreshSeconds = 1;
input string InpSymbolsCsv     = "XAUUSD,XAGUSD,NAS100,US30,GER40,EURUSD,GBPUSD,USDJPY,WTI";

string g_symbols[];

int OnInit()
{
   StringSplit(InpSymbolsCsv, ',', g_symbols);
   for(int i = 0; i < ArraySize(g_symbols); i++)
   {
      StringTrimLeft(g_symbols[i]);
      StringTrimRight(g_symbols[i]);
      SymbolSelect(g_symbols[i], true);
   }
   EventSetTimer(MathMax(1, InpRefreshSeconds));
   ExportQuotes();
   return(INIT_SUCCEEDED);
}

void OnDeinit(const int reason)
{
   EventKillTimer();
}

void OnTimer()
{
   ExportQuotes();
}

void ExportQuotes()
{
   string json = "{\"updatedUtc\":" + IntegerToString((long)TimeGMT()) + ",\"quotes\":{";
   bool first = true;
   for(int i = 0; i < ArraySize(g_symbols); i++)
   {
      string sym = g_symbols[i];
      if(StringLen(sym) == 0) continue;
      MqlTick tick;
      if(!SymbolInfoTick(sym, tick) || tick.bid <= 0 || tick.ask <= 0) continue;

      if(!first) json += ",";
      first = false;
      int digits = (int)SymbolInfoInteger(sym, SYMBOL_DIGITS);
      json += "\"" + sym + "\":{\"bid\":" + DoubleToString(tick.bid, digits)
            + ",\"ask\":" + DoubleToString(tick.ask, digits) + "}";
   }
   json += "}}";

   int handle = FileOpen("tradingx_live_quotes.json", FILE_WRITE|FILE_TXT|FILE_COMMON|FILE_ANSI);
   if(handle != INVALID_HANDLE)
   {
      FileWriteString(handle, json);
      FileClose(handle);
   }
}
