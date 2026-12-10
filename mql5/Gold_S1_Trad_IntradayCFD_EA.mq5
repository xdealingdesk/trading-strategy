//+------------------------------------------------------------------+
//|                                Gold_S1_Trad_IntradayCFD_EA.mq5   |
//|  Strategy 1 (Traditional): SuperTrend(14,3) + EMA50/200 Regime   |
//|  CFD Intraday No-Overnight Edition (M30, Zero Swap, JSON Stats)  |
//+------------------------------------------------------------------+
#property copyright "tradingview-mcp"
#property version   "2.00"
#property description "S1 Traditional SuperTrend(14,3)+EMA50/200 M30 Intraday No-Overnight CFD EA."
#property description "Exact TradingView Wilder RMA math, UTC Pre-Rollover Auto-Flatten, Daily JSON Telemetry."

#include <Trade\Trade.mqh>

enum ENUM_SIZING_MODE
{
   SIZING_FIXED_LOTS      = 0, // Fixed Lots (e.g. 0.50 on $100k)
   SIZING_RISK_PCT_EQUITY = 1  // Risk % of Equity by ATR Stop Distance
};

//--- Core Strategy Parameters (100% Parity with TradingView S1 CFD Script)
input group "=== 1. Strategy 1 Core (SuperTrend + EMA50/200) ==="
input int              InpAtrPeriod         = 14;         // SuperTrend ATR Period (Wilder RMA)
input double           InpStMultiplier      = 3.0;        // SuperTrend Multiplier
input int              InpEmaFastPeriod     = 50;         // Fast EMA Period
input int              InpEmaSlowPeriod     = 200;        // Slow EMA Period
input int              InpLookbackBars      = 600;        // Closed Bars for Exact Warmup
input bool             InpAllowLong         = true;       // Allow Long Entries
input bool             InpAllowShort        = true;       // Allow Short Entries

input group "=== 2. Position Sizing & Risk Guard ($100k Demo Default) ==="
input ENUM_SIZING_MODE InpSizingMode        = SIZING_FIXED_LOTS; // Position Sizing Mode
input double           InpFixedLots         = 0.50;       // Fixed Lots (0.50 lot on $100k = conservative)
input double           InpMaxLots           = 1.00;       // Hard Max Lot Cap
input double           InpRiskPctEquity     = 1.0;        // Risk % per Trade (Risk % mode)
input double           InpSlAtrMult         = 3.0;        // Protective Catastrophe SL (x ATR14)
input bool             InpUseCatastropheSL  = true;       // Attach Broker-Side Protective SL
input double           InpDailyLossLimitUSD = 3000.0;     // Daily Loss Circuit Breaker (USD, 0=off)
input double           InpInitialCapitalUSD = 100000.0;   // Reference Initial Deposit for Return %

input group "=== 3. CFD No-Overnight Guard (Strict UTC, Zero Swap) ==="
input bool             InpNoOvernight       = true;       // Enforce Daily No-Overnight Flatten
input int              InpOpenUtcHour       = 1;          // Entry Window Start Hour (UTC)
input int              InpCutoffUtcHour     = 20;         // Stop New Entries Hour (UTC)
input int              InpFlatUtcHour       = 21;         // Force Flatten Hour Mon-Thu (UTC)
input int              InpFlatUtcMin        = 30;         // Force Flatten Minute Mon-Thu (UTC)
input int              InpFriFlatUtcHour    = 20;         // Force Flatten Hour Friday (UTC)
input int              InpFriFlatUtcMin     = 45;         // Force Flatten Minute Friday (UTC)

input group "=== 4. Isolation, Safety & Telemetry ==="
input long             InpAllowedAccount    = 0;          // Account Lock (0 = any Demo)
input ENUM_TIMEFRAMES  InpAllowedTimeframe  = PERIOD_M30; // Timeframe Lock (M30 Recommended)
input ulong            InpMagicNumber       = 20262101;   // Unique Magic Number (S1)
input int              InpMaxSpreadPoints   = 80;         // Max Entry Spread in Points (0=off)
input int              InpSlippagePoints    = 30;         // Order Slippage Deviation (Points)
input bool             InpAllowLiveTrading  = false;      // SAFETY: Real-Account Lock (False = Demo/Tester Only)
input string           InpTelemetryFile     = "quant_telemetry_S1.json"; // Common\\Files Telemetry JSON
input bool             InpShowHud           = true;       // Show Live Chart HUD

CTrade   g_trade;
datetime g_lastBarTime       = 0;
datetime g_lastTelemetryTime = 0;

struct S1State
{
   bool   valid;
   double closePrice;
   double atr;
   double supertrend;
   int    direction; // -1 = BULL, +1 = BEAR
   double emaFast;
   double emaSlow;
   bool   bullRegime;
   bool   bearRegime;
   bool   flipLong;
   bool   flipShort;
};

//+------------------------------------------------------------------+
//| Helper: UTC session & No-Overnight checks                        |
//+------------------------------------------------------------------+
bool IsInForceFlatWindow()
{
   if(!InpNoOvernight)
      return false;
   MqlDateTime gmt;
   TimeToStruct(TimeGMT(), gmt);
   int mins = gmt.hour * 60 + gmt.min;
   if(gmt.day_of_week == 6) // Saturday
      return true;
   int flatMins = (gmt.day_of_week == 5)
                  ? (InpFriFlatUtcHour * 60 + InpFriFlatUtcMin)
                  : (InpFlatUtcHour * 60 + InpFlatUtcMin);
   if(mins >= flatMins)
      return true;
   if(mins < 30)
      return true;
   return false;
}

bool IsEntryWindowOpen()
{
   if(!InpNoOvernight)
      return true;
   if(IsInForceFlatWindow())
      return false;
   MqlDateTime gmt;
   TimeToStruct(TimeGMT(), gmt);
   if(gmt.day_of_week == 0 || gmt.day_of_week == 6)
      return false;
   int mins       = gmt.hour * 60 + gmt.min;
   int openMins   = InpOpenUtcHour * 60;
   int cutoffMins = InpCutoffUtcHour * 60;
   if(gmt.day_of_week == 5)
      cutoffMins = MathMin(cutoffMins, InpFriFlatUtcHour * 60 - 60);
   return (mins >= openMins && mins < cutoffMins);
}

//+------------------------------------------------------------------+
//| Check execution safety locks                                     |
//+------------------------------------------------------------------+
bool IsOrderExecutionAllowed()
{
   if(MQLInfoInteger(MQL_TESTER) || MQLInfoInteger(MQL_OPTIMIZATION))
      return true;
   if(InpAllowedTimeframe != PERIOD_CURRENT && _Period != InpAllowedTimeframe)
      return false;
   if(InpAllowedAccount > 0 && AccountInfoInteger(ACCOUNT_LOGIN) != InpAllowedAccount)
      return false;
   ENUM_ACCOUNT_TRADE_MODE mode = (ENUM_ACCOUNT_TRADE_MODE)AccountInfoInteger(ACCOUNT_TRADE_MODE);
   if(mode == ACCOUNT_TRADE_MODE_DEMO)
      return true;
   return InpAllowLiveTrading;
}

//+------------------------------------------------------------------+
//| Exact TradingView Wilder RMA SuperTrend(14,3) + EMA50/EMA200     |
//+------------------------------------------------------------------+
bool ComputeClosedBarState(S1State &st)
{
   st.valid = false;
   MqlRates rates[];
   ArraySetAsSeries(rates, false);
   int copied = CopyRates(_Symbol, _Period, 1, InpLookbackBars, rates);
   if(copied < InpEmaSlowPeriod + 50)
      return false;

   double tr[], atr[], emaFast[], emaSlow[];
   ArrayResize(tr, copied);
   ArrayResize(atr, copied);
   ArrayResize(emaFast, copied);
   ArrayResize(emaSlow, copied);
   ArrayInitialize(atr, EMPTY_VALUE);
   ArrayInitialize(emaFast, EMPTY_VALUE);
   ArrayInitialize(emaSlow, EMPTY_VALUE);

   for(int i = 0; i < copied; i++)
   {
      if(i == 0)
         tr[i] = rates[i].high - rates[i].low;
      else
      {
         double pc = rates[i - 1].close;
         double hl = rates[i].high - rates[i].low;
         double hc = MathAbs(rates[i].high - pc);
         double lc = MathAbs(rates[i].low - pc);
         tr[i] = MathMax(hl, MathMax(hc, lc));
      }
   }

   double atrSum = 0.0;
   for(int i = 0; i < InpAtrPeriod; i++)
      atrSum += tr[i];
   atr[InpAtrPeriod - 1] = atrSum / InpAtrPeriod;
   for(int i = InpAtrPeriod; i < copied; i++)
      atr[i] = (atr[i - 1] * (InpAtrPeriod - 1) + tr[i]) / InpAtrPeriod;

   double alphaFast = 2.0 / (InpEmaFastPeriod + 1.0);
   double fastSum = 0.0;
   for(int i = 0; i < InpEmaFastPeriod; i++)
      fastSum += rates[i].close;
   emaFast[InpEmaFastPeriod - 1] = fastSum / InpEmaFastPeriod;
   for(int i = InpEmaFastPeriod; i < copied; i++)
      emaFast[i] = alphaFast * rates[i].close + (1.0 - alphaFast) * emaFast[i - 1];

   double alphaSlow = 2.0 / (InpEmaSlowPeriod + 1.0);
   double slowSum = 0.0;
   for(int i = 0; i < InpEmaSlowPeriod; i++)
      slowSum += rates[i].close;
   emaSlow[InpEmaSlowPeriod - 1] = slowSum / InpEmaSlowPeriod;
   for(int i = InpEmaSlowPeriod; i < copied; i++)
      emaSlow[i] = alphaSlow * rates[i].close + (1.0 - alphaSlow) * emaSlow[i - 1];

   double prevUpper = EMPTY_VALUE, prevLower = EMPTY_VALUE, prevSt = EMPTY_VALUE;
   int prevDir = 0, curDir = 0;
   double curSt = EMPTY_VALUE;

   for(int i = InpAtrPeriod - 1; i < copied; i++)
   {
      double src   = (rates[i].high + rates[i].low) * 0.5;
      double upper = src + InpStMultiplier * atr[i];
      double lower = src - InpStMultiplier * atr[i];

      if(prevUpper != EMPTY_VALUE && prevLower != EMPTY_VALUE)
      {
         double prevClose = rates[i - 1].close;
         if(!(lower > prevLower || prevClose < prevLower))
            lower = prevLower;
         if(!(upper < prevUpper || prevClose > prevUpper))
            upper = prevUpper;
      }

      prevDir = curDir;
      if(prevSt == EMPTY_VALUE || prevUpper == EMPTY_VALUE)
         curDir = 1;
      else if(prevSt == prevUpper)
         curDir = (rates[i].close > upper) ? -1 : 1;
      else
         curDir = (rates[i].close < lower) ? 1 : -1;

      curSt     = (curDir == -1) ? lower : upper;
      prevUpper = upper;
      prevLower = lower;
      prevSt    = curSt;
   }

   int last = copied - 1;
   if(emaSlow[last] == EMPTY_VALUE || curSt == EMPTY_VALUE)
      return false;

   st.valid      = true;
   st.closePrice = rates[last].close;
   st.atr        = atr[last];
   st.supertrend = curSt;
   st.direction  = curDir;
   st.emaFast    = emaFast[last];
   st.emaSlow    = emaSlow[last];
   st.bullRegime = (rates[last].close > emaSlow[last] && emaFast[last] > emaSlow[last]);
   st.bearRegime = (rates[last].close < emaSlow[last] && emaFast[last] < emaSlow[last]);
   st.flipLong   = (curDir == -1 && prevDir == 1);
   st.flipShort  = (curDir == 1  && prevDir == -1);
   return true;
}

//+------------------------------------------------------------------+
//| Position sizing & Magic-isolated position management             |
//+------------------------------------------------------------------+
double NormalizeLots(double rawLots)
{
   double minVol  = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_MIN);
   double maxVol  = MathMin(SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_MAX), InpMaxLots);
   double stepVol = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_STEP);
   if(stepVol <= 0.0) stepVol = 0.01;
   double clamped = MathMax(minVol, MathMin(maxVol, rawLots));
   double lots    = MathFloor(clamped / stepVol + 1e-9) * stepVol;
   if(lots < minVol) lots = minVol;
   return NormalizeDouble(lots, 2);
}

double CalculateOrderLots(double atrVal)
{
   if(InpSizingMode == SIZING_FIXED_LOTS)
      return NormalizeLots(InpFixedLots);

   double equity    = AccountInfoDouble(ACCOUNT_EQUITY);
   double riskMoney = equity * (InpRiskPctEquity / 100.0);
   double stopDist  = atrVal * InpSlAtrMult;
   double tickSize  = SymbolInfoDouble(_Symbol, SYMBOL_TRADE_TICK_SIZE);
   double tickValue = SymbolInfoDouble(_Symbol, SYMBOL_TRADE_TICK_VALUE);
   if(stopDist <= 0.0 || tickSize <= 0.0 || tickValue <= 0.0)
      return NormalizeLots(InpFixedLots);
   double lossPerLot = (stopDist / tickSize) * tickValue;
   if(lossPerLot <= 0.0)
      return NormalizeLots(InpFixedLots);
   return NormalizeLots(riskMoney / lossPerLot);
}

int GetOwnedPositionDirection(ulong &ticketOut, double &openProfitOut, double &openLotsOut)
{
   ticketOut     = 0;
   openProfitOut = 0.0;
   openLotsOut   = 0.0;
   for(int i = PositionsTotal() - 1; i >= 0; i--)
   {
      ulong ticket = PositionGetTicket(i);
      if(ticket == 0) continue;
      if(PositionGetString(POSITION_SYMBOL) != _Symbol) continue;
      if((ulong)PositionGetInteger(POSITION_MAGIC) != InpMagicNumber) continue;
      ticketOut     = ticket;
      openProfitOut = PositionGetDouble(POSITION_PROFIT) + PositionGetDouble(POSITION_SWAP);
      openLotsOut   = PositionGetDouble(POSITION_VOLUME);
      long pType    = PositionGetInteger(POSITION_TYPE);
      return (pType == POSITION_TYPE_BUY) ? 1 : -1;
   }
   return 0;
}

bool CloseOwnedPositions(int dirFilter, string reason)
{
   bool ok = true;
   for(int i = PositionsTotal() - 1; i >= 0; i--)
   {
      ulong ticket = PositionGetTicket(i);
      if(ticket == 0) continue;
      if(PositionGetString(POSITION_SYMBOL) != _Symbol) continue;
      if((ulong)PositionGetInteger(POSITION_MAGIC) != InpMagicNumber) continue;
      long pType = PositionGetInteger(POSITION_TYPE);
      if(dirFilter == 1  && pType != POSITION_TYPE_BUY)  continue;
      if(dirFilter == -1 && pType != POSITION_TYPE_SELL) continue;
      if(!g_trade.PositionClose(ticket))
      {
         PrintFormat("[S1] Close failed ticket=%I64u reason=%s retcode=%u", ticket, reason, g_trade.ResultRetcode());
         ok = false;
      }
      else
      {
         PrintFormat("[S1] Closed ticket=%I64u reason=%s", ticket, reason);
      }
   }
   return ok;
}

//+------------------------------------------------------------------+
//| Compute daily & cumulative deal metrics + write Common JSON      |
//+------------------------------------------------------------------+
double GetTodayRealizedPnL()
{
   MqlDateTime srv;
   TimeToStruct(TimeCurrent(), srv);
   srv.hour = 0; srv.min = 0; srv.sec = 0;
   datetime dayStart = StructToTime(srv);
   if(!HistorySelect(dayStart, TimeCurrent() + 3600))
      return 0.0;
   double pnl = 0.0;
   int total = HistoryDealsTotal();
   for(int i = 0; i < total; i++)
   {
      ulong tk = HistoryDealGetTicket(i);
      if(tk == 0) continue;
      if((ulong)HistoryDealGetInteger(tk, DEAL_MAGIC) != InpMagicNumber) continue;
      long entry = HistoryDealGetInteger(tk, DEAL_ENTRY);
      if(entry != DEAL_ENTRY_OUT && entry != DEAL_ENTRY_INOUT) continue;
      pnl += HistoryDealGetDouble(tk, DEAL_PROFIT)
           + HistoryDealGetDouble(tk, DEAL_SWAP)
           + HistoryDealGetDouble(tk, DEAL_COMMISSION);
   }
   return pnl;
}

void WriteTelemetryJson()
{
   if(MQLInfoInteger(MQL_TESTER) || MQLInfoInteger(MQL_OPTIMIZATION))
      return;

   MqlDateTime srv;
   TimeToStruct(TimeCurrent(), srv);
   srv.hour = 0; srv.min = 0; srv.sec = 0;
   datetime dayStart = StructToTime(srv);

   double todayPnl = 0.0, todaySwap = 0.0, todayComm = 0.0;
   int todayTrades = 0, todayWins = 0;
   double totalPnl = 0.0, totalSwap = 0.0, totalComm = 0.0;
   int totalTrades = 0, totalWins = 0;

   if(HistorySelect(0, TimeCurrent() + 3600))
   {
      int n = HistoryDealsTotal();
      for(int i = 0; i < n; i++)
      {
         ulong tk = HistoryDealGetTicket(i);
         if(tk == 0) continue;
         if((ulong)HistoryDealGetInteger(tk, DEAL_MAGIC) != InpMagicNumber) continue;
         long entry = HistoryDealGetInteger(tk, DEAL_ENTRY);
         if(entry != DEAL_ENTRY_OUT && entry != DEAL_ENTRY_INOUT) continue;
         double p = HistoryDealGetDouble(tk, DEAL_PROFIT);
         double s = HistoryDealGetDouble(tk, DEAL_SWAP);
         double c = HistoryDealGetDouble(tk, DEAL_COMMISSION);
         double net = p + s + c;
         datetime dt = (datetime)HistoryDealGetInteger(tk, DEAL_TIME);

         totalTrades++;
         if(net > 0.0) totalWins++;
         totalPnl  += net;
         totalSwap += s;
         totalComm += c;

         if(dt >= dayStart)
         {
            todayTrades++;
            if(net > 0.0) todayWins++;
            todayPnl  += net;
            todaySwap += s;
            todayComm += c;
         }
      }
   }

   ulong openTk = 0;
   double openPnl = 0.0, openLots = 0.0;
   int posDir = GetOwnedPositionDirection(openTk, openPnl, openLots);

   double balance  = AccountInfoDouble(ACCOUNT_BALANCE);
   double equity   = AccountInfoDouble(ACCOUNT_EQUITY);
   double baseCap  = (InpInitialCapitalUSD > 0.0) ? InpInitialCapitalUSD : MathMax(balance, 1.0);
   double dayStartBal = MathMax(balance - todayPnl, 1.0);
   double todayRetPct = ((todayPnl + openPnl) / dayStartBal) * 100.0;
   double totalRetPct = ((equity - baseCap) / baseCap) * 100.0;
   double todayWR     = (todayTrades > 0) ? (100.0 * todayWins / todayTrades) : 0.0;
   double totalWR     = (totalTrades > 0) ? (100.0 * totalWins / totalTrades) : 0.0;

   string posStr = (posDir == 1) ? "LONG" : (posDir == -1) ? "SHORT" : "FLAT";
   string gmtStr = TimeToString(TimeGMT(), TIME_DATE | TIME_SECONDS);
   string srvStr = TimeToString(TimeCurrent(), TIME_DATE | TIME_SECONDS);
   string modeStr = ((ENUM_ACCOUNT_TRADE_MODE)AccountInfoInteger(ACCOUNT_TRADE_MODE) == ACCOUNT_TRADE_MODE_DEMO) ? "DEMO" : "LIVE";

   string json = StringFormat(
      "{\n"
      "  \"strategy_id\": \"TRAD_ST_EMA\",\n"
      "  \"strategy_name\": \"Strategy 1 (SuperTrend+EMA50/200 M30 No-Overnight)\",\n"
      "  \"magic\": %I64u,\n"
      "  \"login\": %I64d,\n"
      "  \"account_name\": \"%s\",\n"
      "  \"server\": \"%s\",\n"
      "  \"account_mode\": \"%s\",\n"
      "  \"symbol\": \"%s\",\n"
      "  \"timeframe\": \"%s\",\n"
      "  \"updated_utc\": \"%s\",\n"
      "  \"server_time\": \"%s\",\n"
      "  \"algo_allowed\": %s,\n"
      "  \"initial_capital\": %.2f,\n"
      "  \"balance\": %.2f,\n"
      "  \"equity\": %.2f,\n"
      "  \"floating_pnl\": %.2f,\n"
      "  \"position\": \"%s\",\n"
      "  \"position_lots\": %.2f,\n"
      "  \"spread_points\": %I64d,\n"
      "  \"today_realized_pnl\": %.2f,\n"
      "  \"today_net_pnl\": %.2f,\n"
      "  \"today_return_pct\": %.4f,\n"
      "  \"today_trades\": %d,\n"
      "  \"today_wins\": %d,\n"
      "  \"today_win_rate_pct\": %.2f,\n"
      "  \"today_swap_usd\": %.2f,\n"
      "  \"today_commission_usd\": %.2f,\n"
      "  \"total_realized_pnl\": %.2f,\n"
      "  \"total_return_pct\": %.4f,\n"
      "  \"total_trades\": %d,\n"
      "  \"total_wins\": %d,\n"
      "  \"total_win_rate_pct\": %.2f,\n"
      "  \"total_swap_usd\": %.2f,\n"
      "  \"no_overnight_window_flat\": %s\n"
      "}\n",
      InpMagicNumber,
      AccountInfoInteger(ACCOUNT_LOGIN),
      AccountInfoString(ACCOUNT_NAME),
      AccountInfoString(ACCOUNT_SERVER),
      modeStr,
      _Symbol,
      EnumToString(_Period),
      gmtStr,
      srvStr,
      (TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) && MQLInfoInteger(MQL_TRADE_ALLOWED)) ? "true" : "false",
      baseCap,
      balance,
      equity,
      openPnl,
      posStr,
      openLots,
      SymbolInfoInteger(_Symbol, SYMBOL_SPREAD),
      todayPnl,
      todayPnl + openPnl,
      todayRetPct,
      todayTrades,
      todayWins,
      todayWR,
      todaySwap,
      todayComm,
      totalPnl,
      totalRetPct,
      totalTrades,
      totalWins,
      totalWR,
      totalSwap,
      IsInForceFlatWindow() ? "true" : "false"
   );

   int fh = FileOpen(InpTelemetryFile, FILE_WRITE | FILE_TXT | FILE_COMMON | FILE_ANSI);
   if(fh != INVALID_HANDLE)
   {
      FileWriteString(fh, json);
      FileClose(fh);
   }
}

//+------------------------------------------------------------------+
//| Lifecycle & Timer (Independent 10s No-Overnight Guardian)        |
//+------------------------------------------------------------------+
int OnInit()
{
   g_trade.SetExpertMagicNumber(InpMagicNumber);
   g_trade.SetDeviationInPoints(InpSlippagePoints);
   g_trade.SetTypeFillingBySymbol(_Symbol);
   EventSetTimer(10);
   WriteTelemetryJson();
   PrintFormat("[S1 Trad CFD] Init %s %s | Magic=%I64u | Lots=%.2f | NoOvernight=%s",
               _Symbol, EnumToString(_Period), InpMagicNumber, InpFixedLots, InpNoOvernight ? "ON" : "OFF");
   return(INIT_SUCCEEDED);
}

void OnDeinit(const int reason)
{
   EventKillTimer();
   WriteTelemetryJson();
   if(InpShowHud) Comment("");
}

void OnTimer()
{
   if(IsInForceFlatWindow() && IsOrderExecutionAllowed())
   {
      ulong tk = 0; double op = 0.0, ol = 0.0;
      if(GetOwnedPositionDirection(tk, op, ol) != 0)
      {
         CloseOwnedPositions(0, "UTC_NoOvernight_TimerFlat");
         WriteTelemetryJson();
      }
   }
   if(TimeGMT() - g_lastTelemetryTime >= 60)
   {
      g_lastTelemetryTime = TimeGMT();
      WriteTelemetryJson();
   }
}

//+------------------------------------------------------------------+
//| Main Tick Handler (New Closed Bar Signal + EOD Guard)            |
//+------------------------------------------------------------------+
void OnTick()
{
   if(IsInForceFlatWindow() && IsOrderExecutionAllowed())
   {
      ulong tk = 0; double op = 0.0, ol = 0.0;
      if(GetOwnedPositionDirection(tk, op, ol) != 0)
      {
         CloseOwnedPositions(0, "UTC_NoOvernight_TickFlat");
         WriteTelemetryJson();
      }
      return;
   }

   datetime barTime = iTime(_Symbol, _Period, 0);
   if(barTime == 0 || barTime == g_lastBarTime)
      return;
   g_lastBarTime = barTime;

   S1State st;
   if(!ComputeClosedBarState(st) || !st.valid)
      return;

   ulong tk = 0; double openPnl = 0.0, openLots = 0.0;
   int posDir = GetOwnedPositionDirection(tk, openPnl, openLots);
   double todayPnl = GetTodayRealizedPnL();

   if(InpShowHud)
   {
      Comment(StringFormat(
         "=== S1 Traditional ST(14,3)+EMA50/200 [CFD No-Overnight M30] ===\n"
         "Magic: %I64u | Exec: %s | EntryWindow: %s\n"
         "ST: %.2f (%s) | EMA50: %.2f | EMA200: %.2f | ATR: %.2f\n"
         "Pos: %s (%.2f lot, Flt: $%.2f) | Today Realized: $%.2f | Spread: %I64d pts",
         InpMagicNumber,
         IsOrderExecutionAllowed() ? "ON" : "LOCKED",
         IsEntryWindowOpen() ? "OPEN" : "CLOSED(No-Overnight)",
         st.supertrend, (st.direction == -1 ? "BULL" : "BEAR"), st.emaFast, st.emaSlow, st.atr,
         (posDir == 1 ? "LONG" : posDir == -1 ? "SHORT" : "FLAT"), openLots, openPnl, todayPnl,
         SymbolInfoInteger(_Symbol, SYMBOL_SPREAD)
      ));
   }

   if(!IsOrderExecutionAllowed())
   {
      WriteTelemetryJson();
      return;
   }

   // Always process SuperTrend reversal exits first
   if(st.flipLong && posDir == -1)
   {
      if(CloseOwnedPositions(-1, "ST_Flip_Long")) posDir = 0;
   }
   else if(st.flipShort && posDir == 1)
   {
      if(CloseOwnedPositions(1, "ST_Flip_Short")) posDir = 0;
   }

   // Entry gates: No-Overnight window, Daily Loss Guard, Spread Guard
   if(!IsEntryWindowOpen())
   {
      WriteTelemetryJson();
      return;
   }
   if(InpDailyLossLimitUSD > 0.0 && (todayPnl + openPnl) <= -InpDailyLossLimitUSD)
   {
      PrintFormat("[S1] Daily loss limit hit (%.2f <= -%.2f), skipping entry.", todayPnl + openPnl, InpDailyLossLimitUSD);
      WriteTelemetryJson();
      return;
   }
   long spreadPts = SymbolInfoInteger(_Symbol, SYMBOL_SPREAD);
   if(InpMaxSpreadPoints > 0 && spreadPts > InpMaxSpreadPoints)
   {
      WriteTelemetryJson();
      return;
   }

   int digits = (int)SymbolInfoInteger(_Symbol, SYMBOL_DIGITS);
   if(st.flipLong && posDir == 0 && InpAllowLong && st.bullRegime)
   {
      double ask  = SymbolInfoDouble(_Symbol, SYMBOL_ASK);
      double lots = CalculateOrderLots(st.atr);
      double sl   = InpUseCatastropheSL ? NormalizeDouble(MathMin(st.supertrend, ask - st.atr * InpSlAtrMult), digits) : 0.0;
      g_trade.Buy(lots, _Symbol, ask, sl, 0.0, "S1_Trad_Long");
   }
   else if(st.flipShort && posDir == 0 && InpAllowShort && st.bearRegime)
   {
      double bid  = SymbolInfoDouble(_Symbol, SYMBOL_BID);
      double lots = CalculateOrderLots(st.atr);
      double sl   = InpUseCatastropheSL ? NormalizeDouble(MathMax(st.supertrend, bid + st.atr * InpSlAtrMult), digits) : 0.0;
      g_trade.Sell(lots, _Symbol, bid, sl, 0.0, "S1_Trad_Short");
   }

   WriteTelemetryJson();
}
//+------------------------------------------------------------------+
