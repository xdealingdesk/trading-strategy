//+------------------------------------------------------------------+
//|                                             TX_Martingale_EA.mq5 |
//|  Trading X Strategy Library                                      |
//|                                                                  |
//|  Martingale Averaging  (risk class EXTREME)                      |
//|   Entry : first layer by signal - RSI reversal, EMA trend or the |
//|           direction of the last candle                           |
//|   Add   : each time price moves one step against the basket, add |
//|           a layer with lots x multiplier (up to InpMaxLayers)    |
//|   Exit  : whole basket when price returns to the average entry   |
//|           plus the target                                        |
//|   Stops : basket stop at a % of allocated capital, a server-side |
//|           disaster stop two steps beyond the last possible layer,|
//|           and the framework kill switch on strategy drawdown     |
//|                                                                  |
//|  A martingale wins small and often and loses rarely and large.   |
//|  The stops above bound the loss; they do not remove it.          |
//+------------------------------------------------------------------+
#property copyright "Trading X"
#property version   "1.00"
#property description "Trading X Strategy Library - Martingale Averaging (EXTREME risk)"

#define TX_STRATEGY_ID         "tx-martingale"
#define TX_STRATEGY_NAME       "Martingale Averaging"
#define TX_FAMILY              "MARTINGALE"
#define TX_RISK_CLASS          "EXTREME"
#define TX_DEFAULT_MAGIC       20263200
#define TX_DEFAULT_SIZING      TX_SIZE_FIXED
#define TX_DEFAULT_FIXED_LOTS  0.01
#define TX_DEFAULT_MAX_LOTS    1.0
#define TX_DEFAULT_MAX_DD      35.0
#define TX_DEFAULT_DAILY_LOSS  6.0
#define TX_DEFAULT_FRIDAY_FLAT false

enum ENUM_MG_ENTRY
{
   MG_ENTRY_RSI    = 0, // RSI leaves an extreme zone
   MG_ENTRY_TREND  = 1, // With the EMA trend (always in the market)
   MG_ENTRY_CANDLE = 2  // Direction of the last closed candle (always in the market)
};

input group "=== Strategy: Martingale ==="
input ENUM_MG_ENTRY InpEntryMode     = MG_ENTRY_RSI; // First-layer signal
input int           InpRsiPeriod     = 14;    // RSI period
input double        InpRsiOversold   = 30.0;  // RSI oversold level
input double        InpRsiOverbought = 70.0;  // RSI overbought level
input int           InpTrendEma      = 200;   // EMA period for the trend mode
input int           InpAtrPeriod     = 14;    // ATR period
input double        InpStepAtr       = 1.0;   // Layer spacing in ATR (frozen when the basket opens)
input double        InpStepGrowth    = 1.0;   // Spacing multiplier per layer (1 = even spacing)
input double        InpLotMultiplier = 2.0;   // Lot multiplier per layer
input int           InpMaxLayers     = 6;     // Maximum layers in a basket
input double        InpTargetAtr     = 1.0;   // Basket target beyond the average entry, in ATR
input double        InpBasketStopPct = 12.0;  // Close the basket at this loss, % of allocated capital (0 = off)
input int           InpCooldownBars  = 12;    // Bars to stand aside after a basket stop
input bool          InpAllowShort    = true;  // Trade short baskets

#include <TradingX\TxCore.mqh>

int      g_hRsi = INVALID_HANDLE, g_hEma = INVALID_HANDLE;
datetime g_nextAddTry = 0;

int OnInit()
{
   if(InpMaxLayers < 1 || InpLotMultiplier < 1.0 || InpStepAtr <= 0.0 || InpStepGrowth <= 0.0 || InpTargetAtr <= 0.0)
   {
      Print("TX_Martingale: check InpMaxLayers / InpLotMultiplier / InpStepAtr / InpStepGrowth / InpTargetAtr");
      return INIT_PARAMETERS_INCORRECT;
   }
   if(InpEntryMode == MG_ENTRY_RSI)
      g_hRsi = iRSI(_Symbol, _Period, InpRsiPeriod, PRICE_CLOSE);
   if(InpEntryMode == MG_ENTRY_TREND)
      g_hEma = iMA(_Symbol, _Period, InpTrendEma, 0, MODE_EMA, PRICE_CLOSE);
   if((InpEntryMode == MG_ENTRY_RSI && g_hRsi == INVALID_HANDLE) || (InpEntryMode == MG_ENTRY_TREND && g_hEma == INVALID_HANDLE))
      return INIT_FAILED;
   return TxInit() ? INIT_SUCCEEDED : INIT_FAILED;
}

void OnDeinit(const int reason)
{
   TxDeinit(reason);
   if(g_hRsi != INVALID_HANDLE) IndicatorRelease(g_hRsi);
   if(g_hEma != INVALID_HANDLE) IndicatorRelease(g_hEma);
}

void OnTimer() { TxOnTimer(); }

void OnTradeTransaction(const MqlTradeTransaction &trans, const MqlTradeRequest &request, const MqlTradeResult &result)
{
   TxOnTradeTransaction(trans, request, result);
}

//--- Spacing frozen at basket open; falls back to the current ATR if the saved value is gone
double BasketStep()
{
   double s = TxStateGet("step", 0.0);
   if(s > 0.0)
      return s;
   double atr = TxAtrRma(InpAtrPeriod, 1);
   return (TxValid(atr) && atr > 0.0) ? atr * InpStepAtr : 0.0;
}

//--- Distance from the first entry to the disaster stop: every layer step plus two more
double DisasterDistance(const double step)
{
   double dist = 0.0, s = step;
   for(int k = 1; k < InpMaxLayers; k++)
   {
      dist += s;
      s *= InpStepGrowth;
   }
   return dist + 2.0 * s;
}

double NextAddPrice(const int dir, const double step, const int layers)
{
   double nextStep = step * MathPow(InpStepGrowth, layers - 1);
   return TxExtremeEntry(dir) - dir * nextStep;
}

//--- Runs on every tick: basket stop, basket target, next layer
void ManageBasket()
{
   int layers = TxCount(0);
   if(layers == 0)
      return;
   int dir = TxNetDirection();
   if(dir == 0)
      return;
   double step = BasketStep();
   if(step <= 0.0)
      return;
   double target = TxStateGet("target", step);

   if(InpBasketStopPct > 0.0 && TxFloating(0) <= -InpAllocatedCapital * InpBasketStopPct / 100.0)
   {
      TxCloseAll(0, "MG basket stop");
      if(TxCount(0) == 0)
      {
         TxStateSet("step", 0.0);
         TxStateSet("cooldown_until", (double)(iTime(_Symbol, _Period, 0) + InpCooldownBars * PeriodSeconds()));
      }
      return;
   }

   double avg = TxAvgPrice(dir);
   double exitPx = (dir > 0) ? TxBid() : TxAsk();
   if((dir > 0 && exitPx >= avg + target) || (dir < 0 && exitPx <= avg - target))
   {
      TxCloseAll(0, "MG basket target");
      if(TxCount(0) == 0)
         TxStateSet("step", 0.0);
      return;
   }

   if(layers >= InpMaxLayers || TimeCurrent() < g_nextAddTry)
      return;
   double addPx = NextAddPrice(dir, step, layers);
   double entryPx = (dir > 0) ? TxAsk() : TxBid();
   bool hit = (dir > 0) ? (entryPx <= addPx) : (entryPx >= addPx);
   if(!hit)
      return;
   double lots = InpFixedLots * MathPow(InpLotMultiplier, layers);
   double disaster = TxStateGet("disaster", 0.0);
   if(!TxOpen(dir, lots, disaster, 0.0, StringFormat("MG layer %d", layers + 1)))
      g_nextAddTry = TimeCurrent() + 30;
}

//--- First-layer signal; also publishes the radar state while flat
int EntrySignal()
{
   int dir = 0;
   if(InpEntryMode == MG_ENTRY_RSI)
   {
      double rsi1 = TxBuf(g_hRsi, 0, 1), rsi2 = TxBuf(g_hRsi, 0, 2);
      if(!TxValid(rsi1) || !TxValid(rsi2))
         return 0;
      if(rsi2 < InpRsiOversold && rsi1 >= InpRsiOversold) dir = 1;
      if(rsi2 > InpRsiOverbought && rsi1 <= InpRsiOverbought) dir = -1;
      if(rsi1 < InpRsiOversold)
         TxSignal(rsi1 > rsi2 ? TX_STAGE_ARMED : TX_STAGE_SETUP, 60.0 + MathMin(40.0, (InpRsiOversold - rsi1) * 2.0), 1, 0.0,
                  StringFormat("RSI %.1f oversold, waiting to turn up", rsi1));
      else if(rsi1 > InpRsiOverbought && InpAllowShort)
         TxSignal(rsi1 < rsi2 ? TX_STAGE_ARMED : TX_STAGE_SETUP, 60.0 + MathMin(40.0, (rsi1 - InpRsiOverbought) * 2.0), -1, 0.0,
                  StringFormat("RSI %.1f overbought, waiting to turn down", rsi1));
      else
         TxSignal(TX_STAGE_IDLE, 0.0, 0, 0.0, StringFormat("RSI %.1f neutral", rsi1));
   }
   else if(InpEntryMode == MG_ENTRY_TREND)
   {
      double ema1 = TxBuf(g_hEma, 0, 1);
      if(!TxValid(ema1))
         return 0;
      dir = (TxClose(1) > ema1) ? 1 : -1;
      TxSignal(TX_STAGE_ARMED, 100.0, dir, 0.0, "always in: next basket follows the EMA trend");
   }
   else
   {
      double o = TxOpenPrice(1), c = TxClose(1);
      dir = (c > o) ? 1 : (c < o ? -1 : 0);
      TxSignal(TX_STAGE_ARMED, 100.0, dir, 0.0, "always in: next basket follows the last candle");
   }
   if(dir < 0 && !InpAllowShort)
      dir = 0;
   return dir;
}

void OnBar()
{
   double atr = TxAtrRma(InpAtrPeriod, 1);
   if(!TxValid(atr) || atr <= 0.0)
      return;
   int layers = TxCount(0);
   if(layers > 0)
   {
      int dir = TxNetDirection();
      double step = BasketStep();
      double target = TxStateGet("target", step);
      double avg = TxAvgPrice(dir);
      TxSignal(TX_STAGE_IN_POSITION, 100.0 * layers / InpMaxLayers, dir,
               layers < InpMaxLayers ? NextAddPrice(dir, step, layers) : 0.0,
               StringFormat("layer %d/%d, %.2f lots, avg %s, target %s, floating %.2f", layers, InpMaxLayers, TxLots(0),
                            DoubleToString(avg, TxDigits()), DoubleToString(avg + dir * target, TxDigits()), TxFloating(0)));
      return;
   }
   if(TimeCurrent() < (datetime)TxStateGet("cooldown_until", 0.0))
   {
      TxSignal(TX_STAGE_COOLDOWN, 0.0, 0, 0.0, "standing aside after a basket stop");
      return;
   }
   int dir = EntrySignal();
   if(dir == 0 || !TxCanEnter())
      return;
   double step = atr * InpStepAtr;
   double price = (dir > 0) ? TxAsk() : TxBid();
   double disaster = TxNormPrice(price - dir * DisasterDistance(step));
   TxStateSet("step", step);
   TxStateSet("target", atr * InpTargetAtr);
   TxStateSet("disaster", disaster);
   if(!TxOpen(dir, InpFixedLots, disaster, 0.0, "MG layer 1"))
      TxStateSet("step", 0.0);
}

void OnTick()
{
   if(!TxOnTickBegin())
      return;
   ManageBasket();
   if(!TxIsNewBar())
      return;
   OnBar();
   TxOnBarEnd();
}
//+------------------------------------------------------------------+
