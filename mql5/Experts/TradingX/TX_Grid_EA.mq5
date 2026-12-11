//+------------------------------------------------------------------+
//|                                                   TX_Grid_EA.mq5 |
//|  Trading X Strategy Library                                      |
//|                                                                  |
//|  Hedged Grid  (risk class EXTREME, needs a hedging account)      |
//|   Each side (long / short) runs its own basket:                  |
//|   Open  : one starting layer per side on a new bar               |
//|   Add   : another layer every grid step against that side        |
//|   Exit  : the side closes when price reaches its average entry   |
//|           plus the target, then starts again on the next bar     |
//|   Stops : grid stop at a % of allocated capital (closes both     |
//|           sides), a server-side disaster stop two steps beyond   |
//|           the last possible layer, and the framework kill switch |
//|                                                                  |
//|  A grid harvests ranges and bleeds in one-way markets: the       |
//|  losing side keeps growing while the winning side keeps cashing. |
//+------------------------------------------------------------------+
#property copyright "Trading X"
#property version   "1.00"
#property description "Trading X Strategy Library - Hedged Grid (EXTREME risk)"

#define TX_STRATEGY_ID         "tx-grid"
#define TX_STRATEGY_NAME       "Hedged Grid"
#define TX_FAMILY              "GRID"
#define TX_RISK_CLASS          "EXTREME"
#define TX_DEFAULT_MAGIC       20263210
#define TX_DEFAULT_SIZING      TX_SIZE_FIXED
#define TX_DEFAULT_FIXED_LOTS  0.01
#define TX_DEFAULT_MAX_LOTS    0.60
#define TX_DEFAULT_MAX_DD      30.0
#define TX_DEFAULT_DAILY_LOSS  6.0
#define TX_DEFAULT_FRIDAY_FLAT false

input group "=== Strategy: Hedged Grid ==="
input int    InpAtrPeriod        = 14;    // ATR period
input double InpStepAtr          = 1.0;   // Grid spacing in ATR (frozen when a side opens)
input int    InpStepPoints       = 0;     // Fixed spacing in points (overrides the ATR spacing when > 0)
input double InpLotMultiplier    = 1.0;   // Lot multiplier per layer (1 = classic equal-lot grid)
input int    InpMaxLayersPerSide = 8;     // Maximum layers per side
input double InpTargetSteps      = 1.0;   // Side target beyond its average entry, in grid steps
input bool   InpTradeLong        = true;  // Run the long side
input bool   InpTradeShort       = true;  // Run the short side
input int    InpTrendEma         = 0;     // Start a new side only with this EMA trend (0 = both sides always)
input double InpGridStopPct      = 15.0;  // Close both sides at this floating loss, % of allocated capital (0 = off)
input int    InpCooldownBars     = 24;    // Bars to stand aside after a grid stop

#include <TradingX\TxCore.mqh>

int      g_hEma = INVALID_HANDLE;
datetime g_nextAddTry = 0;

int OnInit()
{
   if(InpMaxLayersPerSide < 1 || InpLotMultiplier < 1.0 || InpTargetSteps <= 0.0 || (InpStepPoints <= 0 && InpStepAtr <= 0.0)
      || (!InpTradeLong && !InpTradeShort))
   {
      Print("TX_Grid: check InpMaxLayersPerSide / InpLotMultiplier / InpTargetSteps / spacing / sides");
      return INIT_PARAMETERS_INCORRECT;
   }
   if(InpTrendEma > 0)
   {
      g_hEma = iMA(_Symbol, _Period, InpTrendEma, 0, MODE_EMA, PRICE_CLOSE);
      if(g_hEma == INVALID_HANDLE)
         return INIT_FAILED;
   }
   return TxInit() ? INIT_SUCCEEDED : INIT_FAILED;
}

void OnDeinit(const int reason)
{
   TxDeinit(reason);
   if(g_hEma != INVALID_HANDLE) IndicatorRelease(g_hEma);
}

void OnTimer() { TxOnTimer(); }

void OnTradeTransaction(const MqlTradeTransaction &trans, const MqlTradeRequest &request, const MqlTradeResult &result)
{
   TxOnTradeTransaction(trans, request, result);
}

string SideKey(const string name, const int dir) { return name + (dir > 0 ? "L" : "S"); }

double FreshStep()
{
   if(InpStepPoints > 0)
      return InpStepPoints * TxPoint();
   double atr = TxAtrRma(InpAtrPeriod, 1);
   return (TxValid(atr) && atr > 0.0) ? atr * InpStepAtr : 0.0;
}

//--- Spacing frozen when the side opened; falls back to a fresh value if the saved one is gone
double SideStep(const int dir)
{
   double s = TxStateGet(SideKey("step", dir), 0.0);
   return (s > 0.0) ? s : FreshStep();
}

//--- Runs on every tick for one side: target, then the next layer
void ManageSide(const int dir)
{
   int layers = TxCount(dir);
   if(layers == 0)
      return;
   double step = SideStep(dir);
   if(step <= 0.0)
      return;
   double avg = TxAvgPrice(dir);
   double exitPx = (dir > 0) ? TxBid() : TxAsk();
   double target = step * InpTargetSteps;
   if((dir > 0 && exitPx >= avg + target) || (dir < 0 && exitPx <= avg - target))
   {
      TxCloseAll(dir, dir > 0 ? "Grid long target" : "Grid short target");
      if(TxCount(dir) == 0)
         TxStateSet(SideKey("step", dir), 0.0);
      return;
   }
   if(layers >= InpMaxLayersPerSide || TimeCurrent() < g_nextAddTry)
      return;
   double addPx = TxExtremeEntry(dir) - dir * step;
   double entryPx = (dir > 0) ? TxAsk() : TxBid();
   bool hit = (dir > 0) ? (entryPx <= addPx) : (entryPx >= addPx);
   if(!hit)
      return;
   double lots = InpFixedLots * MathPow(InpLotMultiplier, layers);
   if(!TxOpen(dir, lots, TxStateGet(SideKey("disaster", dir), 0.0), 0.0,
              StringFormat("Grid %s %d", dir > 0 ? "L" : "S", layers + 1)))
      g_nextAddTry = TimeCurrent() + 30;
}

//--- New bar: start a side that is flat
void StartSide(const int dir, const int trend)
{
   if(TxCount(dir) > 0)
      return;
   if((dir > 0 && !InpTradeLong) || (dir < 0 && !InpTradeShort))
      return;
   if(InpTrendEma > 0 && trend != dir)
      return;
   if(!TxCanEnter())
      return;
   double step = FreshStep();
   if(step <= 0.0)
      return;
   double price = (dir > 0) ? TxAsk() : TxBid();
   double disaster = TxNormPrice(price - dir * step * (InpMaxLayersPerSide + 1));
   TxStateSet(SideKey("step", dir), step);
   TxStateSet(SideKey("disaster", dir), disaster);
   if(!TxOpen(dir, InpFixedLots, disaster, 0.0, StringFormat("Grid %s 1", dir > 0 ? "L" : "S")))
      TxStateSet(SideKey("step", dir), 0.0);
}

void PublishSignal()
{
   int nl = TxCount(1), ns = TxCount(-1);
   if(nl + ns == 0)
   {
      TxSignal(TX_STAGE_ARMED, 100.0, 0, 0.0, "grid idle, sides start on the next bar");
      return;
   }
   double net = TxLots(1) - TxLots(-1);
   int worst = (nl >= ns) ? 1 : -1;                 // the side under more pressure
   double step = SideStep(worst);
   int worstLayers = MathMax(nl, ns);
   double nextAdd = (worstLayers < InpMaxLayersPerSide && step > 0.0) ? TxExtremeEntry(worst) - worst * step : 0.0;
   TxSignal(TX_STAGE_IN_POSITION, 100.0 * worstLayers / InpMaxLayersPerSide, net > 0.0 ? 1 : (net < 0.0 ? -1 : 0), nextAdd,
            StringFormat("long %d/%d short %d/%d, net %+.2f lots, floating %.2f", nl, InpMaxLayersPerSide, ns,
                         InpMaxLayersPerSide, net, TxFloating(0)));
}

void OnTick()
{
   if(!TxOnTickBegin())
      return;

   // grid stop: both sides out, then a pause
   if(InpGridStopPct > 0.0 && TxCount(0) > 0 && TxFloating(0) <= -InpAllocatedCapital * InpGridStopPct / 100.0)
   {
      TxCloseAll(0, "Grid stop");
      if(TxCount(0) == 0)
      {
         TxStateSet("stepL", 0.0);
         TxStateSet("stepS", 0.0);
         TxStateSet("cooldown_until", (double)(iTime(_Symbol, _Period, 0) + InpCooldownBars * PeriodSeconds()));
      }
   }
   ManageSide(1);
   ManageSide(-1);

   if(!TxIsNewBar())
      return;
   if(TimeCurrent() < (datetime)TxStateGet("cooldown_until", 0.0))
   {
      if(TxCount(0) == 0)
         TxSignal(TX_STAGE_COOLDOWN, 0.0, 0, 0.0, "standing aside after a grid stop");
      TxOnBarEnd();
      return;
   }
   int trend = 0;
   if(InpTrendEma > 0)
   {
      double ema1 = TxBuf(g_hEma, 0, 1);
      if(!TxValid(ema1))
         return;
      trend = (TxClose(1) > ema1) ? 1 : -1;
   }
   StartSide(1, trend);
   StartSide(-1, trend);
   PublishSignal();
   TxOnBarEnd();
}
//+------------------------------------------------------------------+
