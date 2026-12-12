#ifndef TX_OWNER_OPEN_MQH
#define TX_OWNER_OPEN_MQH

// The adapter writes invariant F8. No exponents, suffixes, invalid numbers or
// silently rounded stop prices and lot sizes are accepted by the terminal.
bool TxOwnerDecimal(const string text, double &value)
{
   value = StringToDouble(text);
   return TxValid(value) && value > 0 && DoubleToString(value, 8) == text;
}

bool TxOwnerEmpty()
{
   return PositionsTotal() == 0 && OrdersTotal() == 0 && TxCount() == 0 &&
          !TxAwaitingOrder(0) && ArraySize(g_txPending) == 0 &&
          TimeLocal() >= g_txNextCloseTry && TimeLocal() >= g_txNextFlattenTry;
}

bool TxOwnerQuoteOk(const int dir, const double reference, const double sl, const double tp, const double atr)
{
   MqlTick tick;
   if(!TxOwnerFresh(tick) || !TxSpreadOk()) return false;
   double point = TxPoint(), spread = tick.ask - tick.bid;
   double entry = dir > 0 ? tick.ask : tick.bid;
   if(point <= 0 || spread > 0.10 * atr ||
      MathAbs(entry - reference) > (InpSlippagePoints + 1e-7) * point) return false;
   double minimum = (1 + SymbolInfoInteger(_Symbol, SYMBOL_TRADE_STOPS_LEVEL)) * point + spread;
   return dir * (entry - sl) >= minimum && dir * (tp - entry) >= minimum;
}

// Returns a refusal only before OrderSend. The operator receives OPENED solely
// from the matching broker deal and position, never from this local return value.
string TxOwnerOpen(const string &f[])
{
   string id = f[1], reservation;
   if(!InpEnableOwnerOpen || !TxOwnerAuthorized() || !TxOwnerRead("open.reserved", reservation) ||
      reservation != id || AccountInfoString(ACCOUNT_CURRENCY) != "USD") return "INVALID_RESERVATION";
   int dir = f[6] == "LONG" ? 1 : (f[6] == "SHORT" ? -1 : 0);
   double lots, price, sl, tp;
   if(!dir || !TxOwnerDecimal(f[7], lots) || !TxOwnerDecimal(f[8], price) ||
      !TxOwnerDecimal(f[9], sl) || !TxOwnerDecimal(f[10], tp) ||
      dir * (price - sl) <= 0 || dir * (tp - price) <= 0) return "INVALID_INPUT";
   if(!TxOwnerEmpty()) return "ACCOUNT_NOT_FLAT";
   datetime bar = iTime(_Symbol, _Period, 0);
   if(TxOwnerBarBlocked(bar)) return "BAR_COOLDOWN";
   if(TimeTradeServer() < bar || TimeTradeServer() >= bar + 3600 || !TxBarsReady(320)) return "BAR_UNAVAILABLE";
   double maxAtr = 3.0;
#ifdef TX_OWNER_INDEX
   if(!NyCashDay(PilotMidnight(bar))) return "SESSION";
   maxAtr = 2.5;
#endif
   if(!TxEntryWindowOpen()) return "SESSION";
   // A timer may receive a command between ticks, before TxOnTickBegin has
   // rolled the trading day, accrued fees or applied the latest loss breakers.
   TxRollDay();
   g_txStatsDirty = true;
   TxLoadLiveStats();
   if(g_txStatsDirty) return "HISTORY_UNAVAILABLE";
   TxUpdateRisk();
   if(!TxCanEnter()) return "RISK_OR_SPREAD";
   double atr = TxAtrRma(14, 1);
   if(!TxValid(atr) || atr <= 0) return "ATR_UNAVAILABLE";
   if(!TxOwnerQuoteOk(dir, price, sl, tp, atr)) return "PRICE_OR_STOPS";
   long mode = SymbolInfoInteger(_Symbol, SYMBOL_TRADE_MODE);
   long flags = SymbolInfoInteger(_Symbol, SYMBOL_ORDER_MODE);
   if((mode != SYMBOL_TRADE_MODE_FULL && mode != (dir > 0 ? SYMBOL_TRADE_MODE_LONGONLY : SYMBOL_TRADE_MODE_SHORTONLY)) ||
      (flags & SYMBOL_ORDER_MARKET) == 0 || (flags & SYMBOL_ORDER_SL) == 0 || (flags & SYMBOL_ORDER_TP) == 0)
      return "SYMBOL_PERMISSIONS";
   double step = SymbolInfoDouble(_Symbol, SYMBOL_TRADE_TICK_SIZE);
   if(step <= 0 || MathAbs(sl - PilotTickRound(sl, step, false)) > 1e-9 ||
      MathAbs(tp - PilotTickRound(tp, step, false)) > 1e-9) return "TICK_SIZE";
   if(SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_STEP) <= 0 || lots < SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_MIN) ||
      lots > SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_MAX) || MathAbs(lots - TxNormalizeLots(lots)) > 1e-9 ||
      (InpSizingMode == TX_SIZE_FIXED && lots > InpFixedLots)) return "VOLUME";

   ENUM_ORDER_TYPE side = dir > 0 ? ORDER_TYPE_BUY : ORDER_TYPE_SELL;
   double slip = InpSlippagePoints * TxPoint();
   double entry = price + dir * slip, stop = sl - dir * slip;
   if(stop <= 0 || dir * (entry - stop) > maxAtr * atr) return "STOP_ATR";
   double loss = 0.0, gain = 0.0, margin = 0.0;
   if(!OrderCalcProfit(side, _Symbol, lots, entry, stop, loss) || !TxValid(loss) || loss >= 0 ||
      !OrderCalcProfit(side, _Symbol, lots, entry, tp - dir * slip, gain) || !TxValid(gain)) return "CONTRACT";
   double fees = InpShadowCommission * lots;
   double cost = fees - loss;
   if(gain - fees < cost) return "REWARD_RISK";
   double equity = MathMin(TxEquity(), AccountInfoDouble(ACCOUNT_EQUITY));
   if(!TxValid(equity) || equity <= 0 || cost > equity * MathMin(0.25, InpRiskPct) / 100 ||
      equity - cost <= g_txDayStartEquity * (1 - InpDailyLossPct / 100) ||
      equity - cost <= g_txPeakEquity * (1 - InpMaxDrawdownPct / 100)) return "RISK_BUDGET";
   if(!OrderCalcMargin(side, _Symbol, lots, entry, margin) || !TxValid(margin) || margin <= 0 ||
      margin > AccountInfoDouble(ACCOUNT_MARGIN_FREE)) return "MARGIN";

   // Use the exact checked request. TxOpen's normal strategy path can resize
   // lots or move stops and therefore cannot execute a confirmed owner intent.
   MqlTradeRequest request = {};
   request.action = TRADE_ACTION_DEAL;
   request.symbol = _Symbol;
   request.magic = InpMagicNumber;
   request.type = side;
   request.volume = lots;
   request.price = price;
   request.deviation = (ulong)InpSlippagePoints;
   request.sl = sl;
   request.tp = tp;
   long filling = SymbolInfoInteger(_Symbol, SYMBOL_FILLING_MODE);
   long execution = SymbolInfoInteger(_Symbol, SYMBOL_TRADE_EXEMODE);
   if((filling & SYMBOL_FILLING_FOK) != 0 || execution == SYMBOL_TRADE_EXECUTION_INSTANT ||
      execution == SYMBOL_TRADE_EXECUTION_REQUEST) request.type_filling = ORDER_FILLING_FOK;
   else if((filling & SYMBOL_FILLING_IOC) != 0) request.type_filling = ORDER_FILLING_IOC;
   else return "FILLING_MODE";
   string compact = id;
   StringReplace(compact, "-", "");
   request.comment = "TXO-" + StringSubstr(compact, 0, 20);
   MqlTradeCheckResult check = {};
   if(!OrderCheck(request, check) || (check.retcode != 0 && check.retcode != TRADE_RETCODE_DONE) ||
      check.margin_free < 0)
   {
      PrintFormat("[TX open] id=%s OrderCheck=%u", id, check.retcode);
      return "ORDER_CHECK";
   }
   if(!TxOwnerWrite(id + ".open-consumed", id) || !TxOwnerReserveBar(bar)) return "RESERVATION_FAILED";
   if(!TxOwnerExpiry(f[11]) || !TxOwnerAuthorized() || !TxOwnerRead("open.reserved", reservation) ||
      reservation != id || !TxOwnerEmpty() || !TxCanEnter() || TimeTradeServer() >= bar + 3600 ||
      !TxOwnerQuoteOk(dir, price, sl, tp, atr)) return "EXPIRED_OR_CHANGED";

   MqlTradeResult result = {};
   bool sent = OrderSend(request, result);
   PrintFormat("[TX open] id=%s sent=%d retcode=%u order=%I64u deal=%I64u; verify with broker",
               id, sent, result.retcode, result.order, result.deal);
   if(result.retcode == TRADE_RETCODE_PLACED || result.retcode == TRADE_RETCODE_DONE_PARTIAL)
      TxRememberOrder(result.order, 0);
   g_txBarActions++;
   g_txBarOpens++;
   g_txStatsDirty = true;
   TxRefreshBook();
   TxSaveState();
   return "";
}

#endif
