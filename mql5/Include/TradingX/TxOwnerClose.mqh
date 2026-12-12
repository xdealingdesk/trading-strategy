#ifndef TX_OWNER_CLOSE_MQH
#define TX_OWNER_CLOSE_MQH

// Opt-in only. The operator service authenticates the caller and checks the exact GR
// group, funding and binding. The terminal rechecks its own live identity and book.
// All files are private to this terminal's MQL5\Files folder, never Common\Files.
input group "=== TX Owner market execution ==="
input bool   InpEnableOwnerClose = false;
input bool   InpEnableOwnerOpen = false;
input string InpOwnerBindingId = "";

#define TX_OWNER_FOLDER "TradingX.Close\\"

bool g_txOwnerTimer = false;
ulong g_txOwnerCoreAt = 0;

// Persist same-bar protection across restarts. The indexes' automatic signal key
// is midnight, not the hour of execution, so this uses a distinct reservation.
bool TxOwnerBarBlocked(const datetime bar)
{
   return bar <= 0 || TxStateGet("ownerBar") >= (double)bar;
}

bool TxOwnerReserveBar(const datetime bar)
{
   if(TxOwnerBarBlocked(bar)) return false;
   string key = TxStateKey("ownerBar");
   if(!GlobalVariableCheck(key) && !GlobalVariableSet(key, 0.0)) return false;
   double old = GlobalVariableGet(key);
   if(old >= (double)bar || !GlobalVariableSetOnCondition(key, (double)bar, old)) return false;
   GlobalVariablesFlush();
   return true;
}

bool TxOwnerHex(const string value)
{
   if(StringLen(value) != 64) return false;
   for(int i = 0; i < 64; ++i)
      if(StringFind("0123456789ABCDEF", StringSubstr(value, i, 1)) < 0) return false;
   return true;
}

bool TxOwnerRequestId(const string value)
{
   if(StringLen(value) != 36 || value == "00000000-0000-0000-0000-000000000000") return false;
   for(int i = 0; i < 36; ++i)
   {
      string ch = StringSubstr(value, i, 1);
      if(i == 8 || i == 13 || i == 18 || i == 23)
      {
         if(ch != "-") return false;
      }
      else if(StringFind("0123456789abcdef", ch) < 0) return false;
   }
   return true;
}

bool TxOwnerAuthorized()
{
   if((!InpEnableOwnerClose && !InpEnableOwnerOpen) || TxIsTester() || !g_txInitDone || !g_txLive || IsStopped() ||
      InpRunMode != TX_RUN_LIVE || !InpAllowLiveTrading || !TxProductionAccountMatches() ||
      InpAllowedServer != "GoldenRiverHolding-Trade" || _Period != PERIOD_H1 ||
      InpMagicNumber != TX_DEFAULT_MAGIC || !TerminalInfoInteger(TERMINAL_CONNECTED) ||
      !TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) || !MQLInfoInteger(MQL_TRADE_ALLOWED) ||
      !AccountInfoInteger(ACCOUNT_TRADE_ALLOWED) || !AccountInfoInteger(ACCOUNT_TRADE_EXPERT) ||
      AccountInfoInteger(ACCOUNT_TRADE_MODE) != ACCOUNT_TRADE_MODE_REAL ||
      AccountInfoInteger(ACCOUNT_MARGIN_MODE) != ACCOUNT_MARGIN_MODE_RETAIL_HEDGING ||
      !TxOwnerHex(InpOwnerBindingId)) return false;
   return (InpAllowedAccount == 988812497 && _Symbol == "XAUUSD." && InpMagicNumber == 20263230 && TX_STRATEGY_ID == "tx-trend-pullback") ||
          (InpAllowedAccount == 988812498 && _Symbol == "US30." && InpMagicNumber == 20263418 && TX_STRATEGY_ID == "tx-dow-morning") ||
          (InpAllowedAccount == 988812499 && _Symbol == "NAS100." && InpMagicNumber == 20263423 && TX_STRATEGY_ID == "tx-monday-nas");
}

bool TxOwnerRead(const string path, string &text)
{
   int file = FileOpen(TX_OWNER_FOLDER + path, FILE_READ | FILE_BIN);
   if(file == INVALID_HANDLE) return false;
   ulong size = FileSize(file);
   uchar bytes[];
   bool ok = size > 0 && size <= 512 && FileReadArray(file, bytes, 0, (int)size) == size;
   FileClose(file);
   if(!ok) return false;
   for(int i = 0; i < ArraySize(bytes); ++i)
      if(bytes[i] < 33 || bytes[i] > 126) return false;
   text = CharArrayToString(bytes, 0, (int)size, CP_UTF8);
   return StringLen(text) == (int)size;
}

// No overwrite for request / ticket reservations. A write failure must fail closed.
bool TxOwnerWrite(const string name, const string text, const bool replace = false)
{
   string dest = TX_OWNER_FOLDER + name;
   string temp = dest + ".part";
   int file = FileOpen(temp, FILE_WRITE | FILE_BIN);
   if(file == INVALID_HANDLE) return false;
   uchar bytes[];
   int len = StringLen(text);
   ResetLastError();
   bool ok = StringToCharArray(text, bytes, 0, len, CP_UTF8) == len && FileWriteArray(file, bytes, 0, len) == (uint)len;
   FileFlush(file);
   ok = ok && GetLastError() == 0 && FileSize(file) == (ulong)len;
   FileClose(file);
   if(!ok || !FileMove(temp, 0, dest, replace ? FILE_REWRITE : 0)) return false;
   return true;
}

bool TxOwnerExpiry(const string value)
{
   if(StringLen(value) != 10) return false;
   long expiry = StringToInteger(value);
   long now = (long)TimeGMT();
   return now > 0 && expiry > now && expiry <= now + 5 && IntegerToString(expiry) == value;
}

bool TxOwnerFresh(MqlTick &quote)
{
   if(!SymbolInfoTick(_Symbol, quote) || quote.time <= 0 || quote.time_msc / 1000 != (long)quote.time ||
      !MathIsValidNumber(quote.bid) || !MathIsValidNumber(quote.ask) || quote.bid <= 0 || quote.ask < quote.bid ||
      SymbolInfoInteger(_Symbol, SYMBOL_TRADE_MODE) == SYMBOL_TRADE_MODE_DISABLED) return false;
   long now = (long)TimeGMT();
   long server = (long)TimeTradeServer();
   int offset = TxServerGmtOffsetSec();
   if((offset != 7200 && offset != 10800) || MathAbs(server - now - offset) > 2) return false;
   long age = server - (long)quote.time;
   return age >= 0 && age < 5;
}

bool TxOwnerMatches(const string &fields[], const ulong ticket)
{
   MqlTick quote;
   if(!InpEnableOwnerClose || !TxOwnerAuthorized() || !TxOwnerExpiry(fields[9]) || !TxOwnerFresh(quote) ||
      ticket == 0 || PositionsTotal() != 1 || OrdersTotal() != 0 ||
      !PositionSelectByTicket(ticket) || (ulong)PositionGetInteger(POSITION_TICKET) != ticket ||
      (ulong)PositionGetInteger(POSITION_MAGIC) != InpMagicNumber || PositionGetString(POSITION_SYMBOL) != _Symbol)
      return false;
   double lots = PositionGetDouble(POSITION_VOLUME);
   long side = PositionGetInteger(POSITION_TYPE);
   return lots > 0 && DoubleToString(lots, 8) == fields[8] &&
          ((side == POSITION_TYPE_BUY && fields[7] == "LONG") ||
           (side == POSITION_TYPE_SELL && fields[7] == "SHORT"));
}

// This receipt is definitive only BEFORE the first execution call. A timeout or
// rejection from a broker still requires independent reconciliation by the desk.
void TxOwnerRefuse(const string id, const string code)
{
   bool written = TxOwnerWrite(id + ".refused", code);
   PrintFormat("[TX owner] id=%s refused=%s receipt=%d", id, code, written);
}

#include <TradingX\TxOwnerOpen.mqh>

void TxOwnerConsume()
{
   const string pending = TX_OWNER_FOLDER + "pending";
   if(!FileIsExist(pending)) return;

   string raw, fields[];
   if(!TxOwnerRead("pending", raw)) return;
   int count = StringSplit(raw, '|', fields);
   if(count < 2 || !TxOwnerRequestId(fields[1]))
   {
      // Never derive a path from an unvalidated ID. Quarantine malformed bytes.
      string bad = TX_OWNER_FOLDER + StringFormat("invalid-%I64u", GetTickCount64());
      if(FileMove(pending, 0, bad, 0)) Print("[TX owner] malformed command quarantined");
      return;
   }
   string id = fields[1];
   string claimed = id + ".claimed";
   if(!FileMove(pending, 0, TX_OWNER_FOLDER + claimed, 0)) return;
   string check;
   bool opening = fields[0] == "OPEN";
   if(!TxOwnerRead(claimed, check) || check != raw ||
      !(opening ? count == 12 && InpEnableOwnerOpen : count == 10 && fields[0] == "CLOSE" && InpEnableOwnerClose) ||
      fields[2] != InpOwnerBindingId || fields[3] != IntegerToString(InpAllowedAccount) ||
      fields[4] != StringFormat("%I64u", InpMagicNumber) || fields[5] != _Symbol ||
      !FileIsExist(TX_OWNER_FOLDER + id + ".json"))
   {
      TxOwnerRefuse(id, "BINDING_OR_PAYLOAD");
      return;
   }
   if(!TxOwnerExpiry(fields[count - 1])) { TxOwnerRefuse(id, "EXPIRED"); return; }

   TxRefreshBook();
   if(opening)
   {
      string reason = TxOwnerOpen(fields);
      if(reason != "") TxOwnerRefuse(id, reason);
      return;
   }
   if(ArraySize(g_txBook) != 1 || PositionsTotal() != 1)
   {
      TxOwnerRefuse(id, "POSITION_CHANGED");
      return;
   }
   ulong ticket = g_txBook[0].ticket;
   string number = StringFormat("%I64u", ticket);
   if(fields[6] != number || !TxOwnerRead(number + ".reserved", check) || check != id ||
      TimeLocal() < g_txNextCloseTry || TimeLocal() < g_txNextFlattenTry ||
      TxAwaitingOrder(0) || TxAwaitingOrder(ticket) || ArraySize(g_txPending) != 0 ||
      !TxOwnerMatches(fields, ticket))
   {
      TxOwnerRefuse(id, "POSITION_OR_QUOTE");
      return;
   }

   // Even a new request ID cannot replay this ticket after a crash or an ambiguous fill.
   if(!TxOwnerWrite(number + ".consumed", id) || !TxOwnerMatches(fields, ticket))
   {
      TxOwnerRefuse(id, "RESERVED_OR_EXPIRED");
      return;
   }
   datetime bar = iTime(_Symbol, _Period, 0);
   if(bar > 0 && !TxOwnerBarBlocked(bar)) TxOwnerReserveBar(bar);
   bool done = TxCloseIndex(0, "owner ticket close");
   PrintFormat("[TX close] id=%s ticket=%s local=%s retcode=%u; verify with broker", id, number,
               done ? "reported-full" : "not-confirmed", g_txTrade.ResultRetcode());
}

// Called from PilotReady after initialization only. Core risk/telemetry still uses its
// original 5-second timer cadence. The opt-in inbox can respond between sparse ticks.
void TxOwnerPoll()
{
   if((!InpEnableOwnerClose && !InpEnableOwnerOpen) || TxIsTester()) return;
   static ulong nextPoll = 0, nextReady = 0;
   ulong ms = GetTickCount64();
   if(ms < nextPoll) return;
   nextPoll = ms + 100;
   if(!TxOwnerAuthorized()) return;
   if(!g_txOwnerTimer)
   {
      if(!EventSetMillisecondTimer(250)) return;
      g_txOwnerTimer = true;
   }
   if(ms >= nextReady)
   {
      nextReady = ms + 5000;
      if(InpEnableOwnerClose && !TxOwnerWrite("ready", InpOwnerBindingId, true))
         PrintFormat("[TX close] readiness write failed, error=%d", GetLastError());
      if(InpEnableOwnerOpen && !TxOwnerWrite("open.ready", InpOwnerBindingId, true))
         PrintFormat("[TX open] readiness write failed, error=%d", GetLastError());
   }
   TxOwnerConsume();
}

#endif
