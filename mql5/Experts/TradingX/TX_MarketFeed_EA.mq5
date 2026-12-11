//+------------------------------------------------------------------+
//|                                             TX_MarketFeed_EA.mq5 |
//|  Trading X - market data gateway                                 |
//|                                                                  |
//|  Never trades. Attach to one chart of the EA host terminal.      |
//|  Publishes to MetaQuotes Common\Files for the web backend:       |
//|   - tradingx_live_quotes.json : bid / ask of every symbol, each  |
//|     second, keyed by canonical name (broker suffix removed)      |
//|   - tx_market_symbols.json    : contract specifications of every |
//|     symbol (sizes, tick value, margin, swaps, session state)     |
//+------------------------------------------------------------------+
#property copyright "Trading X"
#property version   "1.00"
#property description "Trading X - exports broker quotes and contract specifications. Never trades."

input int    InpQuoteSeconds = 1;                            // Quote file refresh, seconds
input int    InpSpecSeconds  = 300;                          // Contract specification refresh, seconds
input bool   InpAllSymbols   = true;                         // Every symbol of the account (false = Market Watch only)
input string InpQuoteFile    = "tradingx_live_quotes.json";  // Quote file name (Common\Files)
input string InpSpecFile     = "tx_market_symbols.json";     // Specification file name (Common\Files)

string   g_syms[];
datetime g_lastQuote = 0, g_lastSpec = 0, g_initTime = 0;
bool     g_specWarm = false;   // the first export runs before freshly selected symbols have ticks: repeat it once

string JsonEsc(string s)
{
   StringReplace(s, "\\", "\\\\");
   StringReplace(s, "\"", "\\\"");
   StringReplace(s, "\r", " ");
   StringReplace(s, "\n", " ");
   StringReplace(s, "\t", " ");
   return s;
}

string Iso(const datetime t)
{
   MqlDateTime d;
   TimeToStruct(t, d);
   return StringFormat("%04d-%02d-%02dT%02d:%02d:%02dZ", d.year, d.mon, d.day, d.hour, d.min, d.sec);
}

//--- Broker names carry suffixes ("XAUUSD.", "EURUSD.a"): the canonical name is the part before the first dot
string Canonical(const string sym)
{
   int dot = StringFind(sym, ".");
   if(dot > 0)
      return StringSubstr(sym, 0, dot);
   return sym;
}

string EnumTail(const string label, const string prefix)
{
   string s = label;
   StringReplace(s, prefix, "");
   return s;
}

//--- Server time minus UTC, rounded to the quarter hour
int ServerGmtOffsetSec()
{
   long diff = (long)TimeTradeServer() - (long)TimeGMT();
   return (int)(MathRound((double)diff / 900.0) * 900.0);
}

bool WriteAtomic(const string fileName, const string text)
{
   string tmp = fileName + ".tmp";
   int h = FileOpen(tmp, FILE_WRITE | FILE_BIN | FILE_ANSI | FILE_COMMON, '\t', CP_UTF8);
   if(h == INVALID_HANDLE)
      return false;
   FileWriteString(h, text);
   FileClose(h);
   return FileMove(tmp, FILE_COMMON, fileName, FILE_COMMON | FILE_REWRITE);
}

//--- Is the symbol inside one of its trade sessions right now?
bool SessionOpen(const string sym)
{
   if((ENUM_SYMBOL_TRADE_MODE)SymbolInfoInteger(sym, SYMBOL_TRADE_MODE) == SYMBOL_TRADE_MODE_DISABLED)
      return false;
   MqlDateTime d;
   datetime now = TimeTradeServer();
   TimeToStruct(now, d);
   int sec = d.hour * 3600 + d.min * 60 + d.sec;
   datetime from, to;
   for(uint i = 0; i < 12; i++)
   {
      if(!SymbolInfoSessionTrade(sym, (ENUM_DAY_OF_WEEK)d.day_of_week, i, from, to))
         break;
      if(sec >= (int)from && sec < (int)to)
         return true;
   }
   return false;
}

void LoadSymbols()
{
   int total = SymbolsTotal(!InpAllSymbols);
   ArrayResize(g_syms, 0, total);
   for(int i = 0; i < total; i++)
   {
      string s = SymbolName(i, !InpAllSymbols);
      if(s == "" || SymbolInfoInteger(s, SYMBOL_CUSTOM) != 0)
         continue;
      if(InpAllSymbols)
         SymbolSelect(s, true);
      int n = ArraySize(g_syms);
      ArrayResize(g_syms, n + 1, 64);
      g_syms[n] = s;
   }
}

void WriteQuotes()
{
   int off = ServerGmtOffsetSec();
   datetime serverNow = TimeTradeServer();
   string seen = "|";
   string j = "{\"updatedUtc\":" + IntegerToString((long)TimeGMT()) + ",\"quotes\":{";
   bool first = true;
   for(int i = 0; i < ArraySize(g_syms); i++)
   {
      string s = g_syms[i];
      MqlTick tick;
      if(!SymbolInfoTick(s, tick) || tick.bid <= 0.0 || tick.ask <= 0.0)
         continue;
      string key = Canonical(s);
      if(StringFind(seen, "|" + key + "|") >= 0)
         continue;                                   // two broker variants of one instrument: the first wins
      seen += key + "|";
      int digits = (int)SymbolInfoInteger(s, SYMBOL_DIGITS);
      if(!first) j += ",";
      first = false;
      j += "\"" + JsonEsc(key) + "\":{\"bid\":" + DoubleToString(tick.bid, digits)
           + ",\"ask\":" + DoubleToString(tick.ask, digits)
           + ",\"t\":" + IntegerToString((long)tick.time - off)
           + ",\"age\":" + IntegerToString((long)MathMax(0, (long)serverNow - (long)tick.time))
           + ",\"open\":" + (SessionOpen(s) ? "true" : "false")
           + ",\"symbol\":\"" + JsonEsc(s) + "\"}";
   }
   j += "}}";
   WriteAtomic(InpQuoteFile, j);
}

void WriteSpecs()
{
   string j = "{\n";
   j += StringFormat("  \"schema\": 1,\n  \"updated_utc\": \"%s\",\n", Iso(TimeGMT()));
   j += StringFormat("  \"server\": \"%s\",\n  \"login\": %I64d,\n", JsonEsc(AccountInfoString(ACCOUNT_SERVER)), AccountInfoInteger(ACCOUNT_LOGIN));
   j += StringFormat("  \"account_currency\": \"%s\",\n  \"leverage\": %I64d,\n", JsonEsc(AccountInfoString(ACCOUNT_CURRENCY)), AccountInfoInteger(ACCOUNT_LEVERAGE));
   j += StringFormat("  \"server_gmt_offset_sec\": %d,\n  \"symbols\": [\n", ServerGmtOffsetSec());
   int n = ArraySize(g_syms);
   for(int i = 0; i < n; i++)
   {
      string s = g_syms[i];
      int digits = (int)SymbolInfoInteger(s, SYMBOL_DIGITS);
      double ask = SymbolInfoDouble(s, SYMBOL_ASK), bid = SymbolInfoDouble(s, SYMBOL_BID);
      double margin = 0.0;
      if(ask <= 0.0 || !OrderCalcMargin(ORDER_TYPE_BUY, s, 1.0, ask, margin))
         margin = 0.0;
      // account-currency P/L of one lot per 1.0 of price, from the broker's contract math (measured over
      // a 1% move). Prefer it to tick_value: some CFDs report a tick value that contradicts contract_size.
      double unitValue = 0.0;
      if(bid > 0.0)
      {
         double span = MathMax(bid * 0.01, 100.0 * SymbolInfoDouble(s, SYMBOL_POINT));
         double pr = 0.0;
         if(OrderCalcProfit(ORDER_TYPE_BUY, s, 1.0, bid, bid + span, pr) && pr > 0.0)
            unitValue = pr / span;
      }
      j += "    {";
      j += StringFormat("\"name\": \"%s\", \"canonical\": \"%s\", ", JsonEsc(s), JsonEsc(Canonical(s)));
      j += StringFormat("\"description\": \"%s\", \"path\": \"%s\", ", JsonEsc(SymbolInfoString(s, SYMBOL_DESCRIPTION)), JsonEsc(SymbolInfoString(s, SYMBOL_PATH)));
      j += StringFormat("\"digits\": %d, \"point\": %s, ", digits, DoubleToString(SymbolInfoDouble(s, SYMBOL_POINT), 8));
      j += StringFormat("\"tick_size\": %s, \"tick_value\": %s, ", DoubleToString(SymbolInfoDouble(s, SYMBOL_TRADE_TICK_SIZE), 8),
                        DoubleToString(SymbolInfoDouble(s, SYMBOL_TRADE_TICK_VALUE), 6));
      j += StringFormat("\"contract_size\": %s, ", DoubleToString(SymbolInfoDouble(s, SYMBOL_TRADE_CONTRACT_SIZE), 4));
      j += StringFormat("\"currency_base\": \"%s\", \"currency_profit\": \"%s\", \"currency_margin\": \"%s\", ",
                        JsonEsc(SymbolInfoString(s, SYMBOL_CURRENCY_BASE)), JsonEsc(SymbolInfoString(s, SYMBOL_CURRENCY_PROFIT)),
                        JsonEsc(SymbolInfoString(s, SYMBOL_CURRENCY_MARGIN)));
      j += StringFormat("\"volume_min\": %s, \"volume_step\": %s, \"volume_max\": %s, ",
                        DoubleToString(SymbolInfoDouble(s, SYMBOL_VOLUME_MIN), 4), DoubleToString(SymbolInfoDouble(s, SYMBOL_VOLUME_STEP), 4),
                        DoubleToString(SymbolInfoDouble(s, SYMBOL_VOLUME_MAX), 2));
      j += StringFormat("\"stops_level\": %I64d, \"spread_points\": %I64d, ", SymbolInfoInteger(s, SYMBOL_TRADE_STOPS_LEVEL), SymbolInfoInteger(s, SYMBOL_SPREAD));
      j += StringFormat("\"swap_mode\": \"%s\", \"swap_long\": %s, \"swap_short\": %s, \"swap_3day\": %I64d, ",
                        EnumTail(EnumToString((ENUM_SYMBOL_SWAP_MODE)SymbolInfoInteger(s, SYMBOL_SWAP_MODE)), "SYMBOL_SWAP_MODE_"),
                        DoubleToString(SymbolInfoDouble(s, SYMBOL_SWAP_LONG), 4), DoubleToString(SymbolInfoDouble(s, SYMBOL_SWAP_SHORT), 4),
                        SymbolInfoInteger(s, SYMBOL_SWAP_ROLLOVER3DAYS));
      j += StringFormat("\"calc_mode\": \"%s\", \"trade_mode\": \"%s\", ",
                        EnumTail(EnumToString((ENUM_SYMBOL_CALC_MODE)SymbolInfoInteger(s, SYMBOL_TRADE_CALC_MODE)), "SYMBOL_CALC_MODE_"),
                        EnumTail(EnumToString((ENUM_SYMBOL_TRADE_MODE)SymbolInfoInteger(s, SYMBOL_TRADE_MODE)), "SYMBOL_TRADE_MODE_"));
      j += StringFormat("\"margin_per_lot\": %.2f, \"value_per_unit\": %s, \"bid\": %s, \"ask\": %s, \"session_open\": %s",
                        margin, DoubleToString(unitValue, 6), DoubleToString(bid, digits), DoubleToString(ask, digits),
                        SessionOpen(s) ? "true" : "false");
      j += (i < n - 1) ? "},\n" : "}\n";
   }
   j += "  ]\n}\n";
   WriteAtomic(InpSpecFile, j);
}

int OnInit()
{
   LoadSymbols();
   EventSetTimer(1);
   WriteSpecs();
   WriteQuotes();
   g_lastSpec = TimeLocal();
   g_lastQuote = TimeLocal();
   g_initTime = TimeLocal();
   g_specWarm = false;
   PrintFormat("[TX market-feed] publishing %d symbols (quotes every %ds, specifications every %ds)",
               ArraySize(g_syms), MathMax(1, InpQuoteSeconds), MathMax(30, InpSpecSeconds));
   return INIT_SUCCEEDED;
}

void OnDeinit(const int reason)
{
   EventKillTimer();
}

void OnTimer()
{
   datetime now = TimeLocal();
   if(now - g_lastQuote >= MathMax(1, InpQuoteSeconds))
   {
      g_lastQuote = now;
      WriteQuotes();
   }
   if((!g_specWarm && now - g_initTime >= 20) || now - g_lastSpec >= MathMax(30, InpSpecSeconds))
   {
      g_specWarm = true;
      g_lastSpec = now;
      LoadSymbols();
      WriteSpecs();
   }
}

void OnTick()
{
}
