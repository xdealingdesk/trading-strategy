#ifndef TX_SINGLE_ENTRY_MQH
#define TX_SINGLE_ENTRY_MQH

#include <TradingX\TxCore.mqh>
#ifdef TX_OWNER_CLOSE
   #include <TradingX\TxOwnerClose.mqh>
#endif

datetime g_pilotTesterAttempt = 0;

bool PilotAccountOk()
{
   if(TxIsTester()) return true;
   if(!TerminalInfoInteger(TERMINAL_CONNECTED)) return false;
   long login = AccountInfoInteger(ACCOUNT_LOGIN);
   if(login <= 0 || (InpAllowedAccount > 0 && login != InpAllowedAccount)) return false;
   if(InpRunMode == TX_RUN_LIVE && AccountInfoInteger(ACCOUNT_TRADE_MODE) == ACCOUNT_TRADE_MODE_REAL &&
      !InpAllowLiveTrading) return false;
   return InpAllowedAccount > 0 || InpRunMode == TX_RUN_SHADOW;
}

bool PilotReady()
{
   if(!PilotAccountOk()) return false;
#ifdef TX_OWNER_CLOSE
   if(!g_txInitDone && !TxInit()) return false;
   TxOwnerPoll();
   return true;
#else
   return g_txInitDone || TxInit();
#endif
}

int PilotStart()
{
   if(TxIsTester()) g_pilotTesterAttempt = 0;
   if(PilotAccountOk()) return TxInit() ? INIT_SUCCEEDED : INIT_FAILED;
   // A portable terminal can attach the EA before broker authorization has completed.
   // Keep the EA attached; defer *all* trading, persisted state and telemetry until its identity matches.
   PrintFormat("[%s] waiting for connected, authorized account matching the configured lock", TX_STRATEGY_ID);
   return EventSetTimer(5) ? INIT_SUCCEEDED : INIT_FAILED;
}

bool PilotChartOk(const string base, const ENUM_TIMEFRAMES period)
{
   // GR uses the bare name or suffixes such as ".a".
   bool symbolOk = _Symbol == base || StringFind(_Symbol, base + ".") == 0;
   if(!symbolOk || _Period != period || (!TxIsTester() && InpRunMode != TX_RUN_SHADOW && InpAllowedAccount <= 0) || InpRiskPct <= 0 ||
      InpDailyLossPct <= 0 || InpMaxDrawdownPct <= 0 || InpAllocatedCapital <= 0 ||
      InpMagicNumber != TX_DEFAULT_MAGIC || InpSlippagePoints < 0 || InpShadowCommission < 0)
   {
      PrintFormat("[%s] check chart (%s %s), account lock, magic and risk settings",
                  TX_STRATEGY_ID, base, EnumToString(period));
      return false;
   }
   return true;
}

// A restart may still manage exposure immediately. Entry requires a recent, adjacent signal bar.
bool PilotFresh(const datetime bar, const datetime closedBar)
{
   long age = (long)TimeCurrent() - (long)bar;
   return bar > 0 && closedBar + PeriodSeconds(_Period) == bar && age >= 0 && age <= 120;
}

datetime PilotMidnight(const datetime utc)
{
   return (datetime)((long)utc - (long)utc % 86400);
}

// bars[] is chronological, range [start, end), exact timestamps. A missing interval voids the setup.
bool PilotRates(const datetime start, const datetime end, MqlRates &bars[])
{
   int step = PeriodSeconds(_Period);
   if(end <= start || (end - start) % step != 0) return false;
   int count = (int)((end - start) / step);
   ArraySetAsSeries(bars, false);
   if(CopyRates(_Symbol, _Period, start, end - 1, bars) != count)
   {
      TxNoteMiss();
      return false;
   }
   for(int i = 0; i < count; ++i)
      if(bars[i].time != start + i * step || bars[i].low <= 0 || bars[i].high < bars[i].low)
         return false;
   return true;
}

double PilotTickRound(const double price, const double tickSize, const bool roundUp)
{
   double ticks = price / tickSize;
   return TxNormPrice((roundUp ? MathCeil(ticks - 1e-9) : MathFloor(ticks + 1e-9)) * tickSize);
}

bool PilotBrokerExposure()
{
   if(!g_txLive) return false;
   if(PositionSelect(_Symbol)) return true;
   for(int i = OrdersTotal() - 1; i >= 0; --i)
      if(OrderGetTicket(i) && OrderGetString(ORDER_SYMBOL) == _Symbol) return true;
   return false;
}

// The reservation survives restarts and uncertain broker acknowledgements. Never double-submit a signal.
datetime PilotLastAttempt()
{
   return TxIsTester() ? g_pilotTesterAttempt : (datetime)TxStateGet("lastAttempt");
}

bool PilotReserve(const datetime key)
{
   if(TxIsTester())
   {
      if(g_pilotTesterAttempt >= key) return false;
      g_pilotTesterAttempt = key;
      return true;
   }
   string name = TxStateKey("lastAttempt");
   if(!GlobalVariableCheck(name) && !GlobalVariableSet(name, 0.0)) return false;
   double previous = GlobalVariableGet(name);
   if(previous >= (double)key || !GlobalVariableSetOnCondition(name, (double)key, previous)) return false;
   GlobalVariablesFlush();
   return true;
}

void PilotBlocked(const string why)
{
   TxSignal(TX_STAGE_COOLDOWN, 0, g_txBias, g_txTriggerPrice, why);
}

// A positive target is accepted only if it is executable and offers minRR after cost reserves.
// The pilot's hard per-entry budget is 25 bp of the smaller of allocation equity and account equity.
void PilotEnter(const int dir, double stop, double target, const double atr,
                const double maxStopAtr, const double minRR, const datetime key, const string comment)
{
   if(!PilotAccountOk() || TxCount()) return;
#ifdef TX_OWNER_CLOSE
   if(!TxIsTester() && (InpEnableOwnerOpen || InpEnableOwnerClose) &&
      (TxOwnerBarBlocked(iTime(_Symbol, _Period, 0)) ||
       (InpEnableOwnerOpen && FileIsExist(TX_OWNER_FOLDER + "open.reserved"))))
      { PilotBlocked("owner reservation or entry cooldown"); return; }
#endif
   if(!TxCanEnter()) { PilotBlocked("risk, spread or session gate"); return; }
   if(PilotBrokerExposure()) { PilotBlocked("existing broker position or order"); return; }
   if(PilotLastAttempt() >= key) { PilotBlocked("entry already attempted for this signal/session"); return; }
   MqlTick quote;
   if(!SymbolInfoTick(_Symbol, quote) || quote.ask < quote.bid || quote.bid <= 0 || !TxValid(atr) || atr <= 0)
      { TxNoteMiss(); PilotBlocked("waiting for executable quote and ATR"); return; }
   if(quote.ask - quote.bid > 0.10 * atr)
      { TxDeferBarEntry(); PilotBlocked("spread exceeds 10% of ATR"); return; }
   double entry = dir > 0 ? quote.ask : quote.bid;
   double tickSize = SymbolInfoDouble(_Symbol, SYMBOL_TRADE_TICK_SIZE);
   if(tickSize <= 0 || stop <= 0 || dir * (entry - stop) <= 0) { PilotBlocked("protective stop unavailable"); return; }
   if(target > 0) target = PilotTickRound(target, tickSize, dir < 0);
   double originalTarget = target;
   TxSanitizeStops(dir, entry, stop, target);
   stop = PilotTickRound(stop, tickSize, dir < 0);
   if(target > 0)
   {
      // Keep the researched take-profit, never manufacture reward by moving it further away.
      if(MathAbs(originalTarget - target) > TxPoint() * 0.51) { PilotBlocked("target inside broker stop level"); return; }
      target = PilotTickRound(target, tickSize, dir < 0);
      double minDist = SymbolInfoInteger(_Symbol, SYMBOL_TRADE_STOPS_LEVEL) * TxPoint()
                       + quote.ask - quote.bid + TxPoint();
      if(dir * (target - entry) < minDist) { PilotBlocked("target inside broker stop level"); return; }
   }
   double slip = InpSlippagePoints * TxPoint();
   double riskEntry = entry + dir * slip;
   double riskStop = stop - dir * slip;
   if(dir * (riskEntry - riskStop) > maxStopAtr * atr) { PilotBlocked("stop exceeds ATR limit"); return; }
   ENUM_ORDER_TYPE side = dir > 0 ? ORDER_TYPE_BUY : ORDER_TYPE_SELL;
   double unitLoss = 0.0;
   if(!OrderCalcProfit(side, _Symbol, 1.0, riskEntry, riskStop, unitLoss) || unitLoss >= 0)
      { PilotBlocked("contract valuation unavailable"); return; }
   double costedLoss = -unitLoss + InpShadowCommission;
   if(target > 0 && minRR > 0)
   {
      double gain = 0.0;
      if(!OrderCalcProfit(side, _Symbol, 1.0, riskEntry, target - dir * slip, gain) ||
         gain - InpShadowCommission < minRR * costedLoss) { PilotBlocked("reward/risk below cost-adjusted minimum"); return; }
   }
   double equity = TxEquity();
   if(g_txLive) equity = MathMin(equity, AccountInfoDouble(ACCOUNT_EQUITY));
   double budget = equity * MathMin(0.25, InpRiskPct) / 100.0;
   double raw = budget / costedLoss;
   if(InpSizingMode == TX_SIZE_FIXED) raw = MathMin(raw, InpFixedLots);
   if(raw < SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_MIN) || raw <= 0) { PilotBlocked("minimum lot exceeds risk budget"); return; }
   double lots = TxNormalizeLots(raw);
   if(lots <= 0 || lots > raw + 1e-9 || lots * costedLoss > budget + 1e-8)
      { PilotBlocked("volume limit or risk budget"); return; }
   double margin = 0.0;
   if(g_txLive && (!OrderCalcMargin(side, _Symbol, lots, riskEntry, margin) ||
      margin > AccountInfoDouble(ACCOUNT_MARGIN_FREE))) { PilotBlocked("insufficient free margin or unavailable margin quote"); return; }
   if(!PilotReserve(key)) { PilotBlocked("entry reservation unavailable"); return; }
#ifdef TX_OWNER_CLOSE
   if(!TxIsTester() && InpEnableOwnerOpen && (FileIsExist(TX_OWNER_FOLDER + "open.reserved") ||
      !TxOwnerReserveBar(iTime(_Symbol, _Period, 0))))
      { PilotBlocked("owner reservation or entry cooldown"); return; }
#endif
   if(!TxOpen(dir, lots, stop, target, comment)) PilotBlocked("order rejected; signal/session reserved");
}

#ifdef TX_OWNER_CLOSE
void OnTimer()
{
   if(!PilotReady()) return;
   if(g_txOwnerTimer)
   {
      ulong ms = GetTickCount64();
      if(ms < g_txOwnerCoreAt) return;
      g_txOwnerCoreAt = ms + 5000;
   }
   TxOnTimer();
}
#else
void OnTimer() { if(PilotReady()) TxOnTimer(); }
#endif

void OnTradeTransaction(const MqlTradeTransaction &trans, const MqlTradeRequest &request,
                        const MqlTradeResult &result)
{
   if(g_txInitDone && PilotAccountOk()) TxOnTradeTransaction(trans, request, result);
}

#endif
