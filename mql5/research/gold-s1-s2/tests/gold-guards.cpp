// Test-GoldGuards.ps1 supplies one EA, its real indicators, TxBarEntry and
// selected TxCore helpers. The fake broker uses a synthetic 100 oz/lot contract.
#include <algorithm>
#include <cmath>
#include <iostream>
#include <limits>
#include <map>
#include <stdexcept>
#include <string>
#include <vector>
using std::string;
using datetime=long long;
using ulong=unsigned long long;
using ENUM_TIMEFRAMES=int;
constexpr int PERIOD_M30=1800, PERIOD_H1=3600, PERIOD_D1=86400, PERIOD_MN1=2592000;
#include "expert.hpp"

int assertions=0;
void expect(bool condition,string message) {
    if (!condition) throw std::runtime_error(message);
    ++assertions;
}
bool near(double a,double b) { return std::abs(a-b)<1e-8; }
void reset() {
    sim=Broker{};
    g_txInitDone=false;
    g_txLive=true;
    g_beClosing=false;
    g_txNextFlattenTry=0;
    g_txBeTesterExitBar=g_txBeTesterEntryBar=0;
    g_beMinLotSkips=0;
    InpGoldSessionGuard=true;
    InpSkipServerDates="";
    g_txBook.clear();
    g_txPending.clear();
    g_txPeakEquity=g_txDayStartEquity=10000;
    InpRiskPct=.25;
    InpSizingMode=TX_DEFAULT_SIZING;
#ifdef S2_TIMEFRAME
    InpS2Filter=0;
#endif
}
void restart() {
    // Only terminal variables and the broker's remaining position survive.
    OnDeinit(0);
    g_beClosing=false;
    g_txNextFlattenTry=0;
    expect(OnInit()==INIT_SUCCEEDED,"restart failed");
}
double sizeFor(double distance,double mult=1.,int dir=1,double targetDistance=0) {
    double stop=sim.price-dir*distance;
    double tp=targetDistance>0 ? sim.price+dir*targetDistance : 0;
    return TxBeRiskLots(dir,sim.price,stop,tp,mult);
}
void risk() {
    reset();
    // $25 budget. At $5 distance, the modeled cost is $527/lot including
    // 10 points on each leg and a $7 reserve. 0.05 lots would be too large.
    expect(near(sizeFor(5),.04),"risk must include both slippage legs and fee");
    expect(near(sizeFor(5,1,-1),.04),"short sizing differs");
    expect(near(sizeFor(5,.4),.01),"high volatility must scale budget down");
    expect(near(sizeFor(5,1.5),.04),"low volatility exceeded budget");
    expect(sizeFor(5,0)==0 && sizeFor(5,EMPTY_VALUE)==0,"invalid volatility accepted");
    expect(sizeFor(5,1,1,5)==0 && sizeFor(5,1,1,10)>0,"cost-adjusted payoff test");
    expect(sizeFor(5,1,-1,5)==0 && sizeFor(5,1,-1,10)>0,"short payoff test");
    expect(sizeFor(25)==0,"rounded above budget to minimum lot");
    sim.minLot=.05;
    expect(sizeFor(5)==0,"larger broker minimum was ignored");
    expect(g_beMinLotSkips==2,"accounting for two below-minimum entries");
    sim.minLot=.01;
    sim.step=0;
    expect(sizeFor(5)==0 && g_beMinLotSkips==2,"missing step counted as insufficient budget");
    sim.step=.01;
    sim.maxLot=.02;
    expect(near(sizeFor(5),.02),"broker volume cap");
    sim.maxLot=100;
    sim.profitAvailable=false;
    expect(sizeFor(5)==0,"missing contract valuation");
    sim.profitAvailable=true;
    sim.marginAvailable=false;
    expect(sizeFor(5)==0,"missing margin calculation");
    sim.marginAvailable=true;
    sim.freeMargin=39;
    expect(sizeFor(5)==0,"insufficient margin");
    reset();
    InpRiskPct=4;
    expect(near(sizeFor(5),.04),"hard 25 bp limit");
    sim.equity=9854;
    expect(sizeFor(5)==0,"daily headroom below minimum");
    sim.equity=9861;
    expect(near(sizeFor(5),.02),"use remaining daily risk, not nominal budget");
    sim.equity=10000;
    sim.capital=9210;
    g_txDayStartEquity=9210;
    expect(near(sizeFor(5),.01),"remaining drawdown headroom");
    sim.capital=9200;
    expect(sizeFor(5)==0,"drawdown limit reached");
    reset();
    double stop=2999.99, target=0;
    const double size=TxBeRiskLots(1,3000,stop,target,1);
    expect(near(stop,2999.79) && near(size,.25),"sanitized stop and strategy cap");
    for (int dir:{-1,1}) {
        for (double mult:{.4,.75,1.,1.5}) {
            for (double distance:{.11,.65,1.23,3.,5.,10.,22.,25.,50.}) {
                double sl=sim.price-dir*distance, tp=0;
                double lots=TxBeRiskLots(dir,sim.price,sl,tp,mult);
                double unit=100*(std::abs(sl-sim.price)+.20)+7;
                double budget=25*std::min(mult,1.);
                expect(lots>=0 && lots<=.25 && lots*unit<=budget+1e-8 &&
                       near(lots*100,std::round(lots*100)),"invalid size across stop/volume matrix");
                expect(lots>=.25 || (lots+.01)*unit>budget-1e-8,"unexpected undersizing");
            }
        }
    }
}

string enter(double mult=1.) {
    const auto bar=sim.bar-_Period;
#ifdef S1_TIMEFRAME
    (void)mult;
    return S1Enter(1,bar,3000,2995,5./3.);
#else
    S2Eval ev{};
    ev.sigBar=bar;
    ev.close=3000;
    ev.atr=5./1.5;
    ev.volMult=mult;
    return S2Enter(1,ev);
#endif
}
void entries() {
    reset();
    expect(OnInit()==INIT_SUCCEEDED && g_txInitDone,"EA init");
    expect(enter(1.5).empty() && near(sim.openLots,.04) && near(sim.sl,2995),"entry bypassed sizing");
#ifdef S2_TIMEFRAME
    expect(near(sim.tp,3010),"S2 bracket");
#else
    expect(sim.tp==0,"S1 should not add a profit target");
#endif
    restart();
    expect(!enter().empty() && sim.opens==1,"restart replayed an entry");
    reset();
    sim.fillOpen=false;
    expect(!enter().empty() && !enter().empty() && sim.opens==1,"rejected order resubmitted");
    reset();
    sim.now+=121;
    expect(!enter().empty() && sim.opens==0,"late signal");
    sim.now=sim.bar;
    sim.orders=1;
    expect(!enter().empty() && sim.opens==0,"working order");
    sim.orders=0;
    sim.foreign=1;
    expect(!enter().empty() && sim.opens==0,"foreign position");
    sim.foreign=0;
    sim.working=true;
    expect(!enter().empty() && sim.opens==0,"unconfirmed request");
    reset();
    InpSizingMode=TX_SIZE_FIXED;
    expect(OnInit()==INIT_PARAMETERS_INCORRECT,"fixed lot control enabled outside tester");
    sim.tester=true;
    expect(OnInit()==INIT_SUCCEEDED,"fixed lot control refused in tester");
#ifdef S2_TIMEFRAME
    expect(enter(1.5).empty() && near(sim.openLots,.15),"historical control must retain multiplier");
    reset();
    expect(enter(.4).empty() && near(sim.openLots,.01),"S2 entry lost its volatility reduction");
#endif
}

void recovery() {
    reset();
    sim.connected=false;
    expect(OnInit()==INIT_SUCCEEDED && sim.timer && !g_txInitDone,"login race detached the EA");
    OnTick();
    expect(sim.barChecks==0 && TxBeExposure()<0,"offline treated as flat");
    sim.connected=true;
    sim.bound=false;
    OnTimer();
    expect(!g_txInitDone,"initialized before matching account");
    sim.bound=true;
    OnTimer();
    expect(g_txInitDone,"timer failed to finish initialization");
    g_txBook.push_back({day+3600,1,.04});
    sim.outcome=Broker::Partial;
    const auto signal=sim.bar-_Period;
    TxBeExit(signal,"reverse");
    expect(g_beClosing && TxBeExitedOn(signal) && sim.closes==1 &&
           near(TxLots(),.02),"partial close did not persist exit");
    sim.now+=19;
    OnTick();
    expect(sim.closes==1 && sim.barChecks==0,"close retry unthrottled or signal ran");
    sim.now++;
    sim.outcome=Broker::Reject;
    OnTimer();
    expect(sim.closes==2 && g_beClosing,"rejected retry forgot the position");
    restart();
    expect(g_beClosing && TxBeExitedOn(signal),"exit lost on restart");
    sim.fresh=false;
    OnTimer();
    expect(sim.closes==2,"timer traded without a fresh quote");
    sim.fresh=true;
    sim.outcome=Broker::Filled;
    OnTimer();
    expect(sim.closes==3 && TxCount()==0 && sim.barChecks==0,"timer failed to flatten remaining volume");
    g_txPending.push_back(1);
    OnTick();
    expect(g_beClosing && sim.barChecks==0,"exit cleared before order confirmation");
    g_txPending.clear();
    OnTick();
    expect(!g_beClosing && sim.barChecks==1 && TxBeExitedOn(signal),"flat recovery lost no-reversal marker");
    restart();
    expect(!g_beClosing && TxBeExitedOn(signal),"replayed completed exit");
    reset();
    g_txBook.push_back({day-60,-1,.03});
    OnTick();
    expect(sim.closes==1 && TxCount()==0 && sim.barChecks==0 &&
           TxBeExitedOn(sim.bar-_Period),"missed overnight flatten");
    reset();
    g_txBook.push_back({day+60,1,.02});
    OnTick();
    expect(sim.closes==0 && TxCount()==1,"current session position liquidated on restart");
}

void sessions() {
    reset();
    InpGoldSessionGuard=false;
    expect(OnInit()==INIT_PARAMETERS_INCORRECT,"disabled session guard outside tester");
    sim.tester=true;
    sim.now=day+23*3600;
    expect(OnInit()==INIT_SUCCEEDED && TxBeEntryWindow(),"legacy tester control unavailable");
    reset();
    // 2024-10-04 is an ordinary Friday. The first GR session ends after the
    // risk cutoff. These timestamps are all in the simulated server clock.
    const auto cap=day+22*3600+30*60;
    expect(TxBeDeadline(sim.now)==cap,"regular session cap");
    sim.now=cap-InpEntryStopMinutes*60-1;
    expect(TxBeEntryWindow(),"stopped entries one second early");
    sim.now++;
    expect(!TxBeEntryWindow(),"entry at cutoff");
    sim.now=cap-1;
    g_txBook.push_back({day+2*3600,-1,.02});
    OnTick();
    expect(sim.closes==0,"premature session exit");
    sim.now++;
    sim.outcome=Broker::Partial;
    OnTick();
    expect(sim.closes==1 && g_beClosing && near(TxLots(),.01),"did not exit at session boundary");
    sim.outcome=Broker::Filled;
    sim.now+=20;
    OnTimer();
    expect(sim.closes==2 && TxCount()==0,"remaining volume held after the cutoff");
    expect(TxBeDeadline(day+86400+3600)==day+86400,"weekend must block trading");
    reset();
    sim.now=day+3*86400+4*3600;
    sim.hasSession=false;
    expect(!TxBeEntryWindow(),"missing broker session must block trading");
    sim.hasSession=true;
    sim.end=19*3600;
    expect(TxBeDeadline(sim.now)==day+3*86400+18*3600+45*60,"early broker close or metadata retry");
    sim.now+=86400;
    sim.end=0;
    expect(TxBeDeadline(sim.now)==cap+4*86400,"midnight session close");
    sim.now+=86400;
    InpSkipServerDates="2024.10.02,2024.10.09,2024.10.11";
    expect(!TxBeEntryWindow(),"explicit calendar block");
    // 2024-11-28 and the following Friday are both conservative early exits.
    for (int offset:{55,56}) {
        const auto date=day+offset*86400;
        expect(TxBeDeadline(date+12*3600)==date+18*3600+30*60,"holiday week bound");
    }
}

#ifdef S2_TIMEFRAME
void s2RiskLimits() {
    reset();
    double sl=2995, tp=3010;
    InpRiskPct=1;
    expect(near(TxBeRiskLots(1,3000,sl,tp,1,.75),.04),"tester ceiling leaked outside tester");
    sim.tester=true;
    expect(near(TxBeRiskLots(1,3000,sl,tp,1),.04),"default tester sizing exceeded 25 bp");
    expect(near(TxBeRiskLots(1,3000,sl,tp,1,1),.14),"tester ceiling exceeded 75 bp");
    InpRiskPct=.5;
    expect(near(TxBeRiskLots(1,3000,sl,tp,1,.75),.09),"tester cap replaced configured risk");
    InpRiskPct=.75;
    sim.equity=9861;
    expect(near(TxBeRiskLots(1,3000,sl,tp,1,.75),.02),"tester ignored daily headroom");
    sim.equity=g_txDayStartEquity=9210;
    expect(near(TxBeRiskLots(1,3000,sl,tp,1,.75),.01),"tester ignored drawdown headroom");

    for (int mode:{-1,4}) {
        reset();
        sim.tester=true;
        InpS2Filter=mode;
        expect(OnInit()==INIT_PARAMETERS_INCORRECT,"invalid S2 filter accepted");
    }
    for (int mode:{1,2,3}) {
        reset();
        InpS2Filter=mode;
        InpRiskPct=.75;
        expect(OnInit()==INIT_PARAMETERS_INCORRECT,"75 bp permitted outside tester");
        sim.tester=true;
        InpRiskPct=.76;
        expect(OnInit()==INIT_PARAMETERS_INCORRECT,"S2 risk above tester cap accepted");
        InpRiskPct=.75;
        InpSizingMode=TX_SIZE_FIXED;
        expect(OnInit()==INIT_PARAMETERS_INCORRECT,"S2 research mode allowed fixed lots");
        InpSizingMode=TX_SIZE_RISK_PCT;
        InpGoldSessionGuard=false;
        expect(OnInit()==INIT_PARAMETERS_INCORRECT,"S2 research mode bypassed session protection");
    }
}

void s2Entries() {
    // The broker's minimum stop is well inside this $5 bracket. $75 buys
    // 0.14 lots. A second volatility discount of 0.4 would give only 0.05.
    for (int mode:{0,1,2,3}) for (int dir:{-1,1}) {
        reset();
        sim.tester=true;
        InpS2Filter=mode;
        InpRiskPct=mode==0 ? .25 : .75;
        expect(OnInit()==INIT_SUCCEEDED,"valid S2 tester inputs rejected");
        S2Eval ev{};
        ev.sigBar=sim.bar-_Period;
        ev.close=dir>0 ? TxAsk() : TxBid();
        ev.atr=5./1.5;
        ev.volMult=.4;
        ev.htf=dir<0 ? 1 : 0;
        ev.diDir=-dir;
        ev.adxRising=true;
        if (mode==2 || mode==3) {
            expect(!S2Enter(dir,ev).empty() && sim.opens==0 && TxBeLastEntryBar()==0,
                   "rejected trend placed or reserved an order");
        }
        if (mode==2) ev.htf=dir>0 ? 1 : 0;
        if (mode==3) {
            ev.diDir=0;
            expect(!S2FilterPass(dir,ev),"DI tie confirmed direction");
            ev.diDir=dir;
            ev.adxRising=false;
            expect(!S2FilterPass(dir,ev),"DI confirmation without rising ADX");
            ev.adxRising=true;
        }
        expect(S2Enter(dir,ev).empty() && sim.opens==1 && near(sim.openLots,mode==0 ? .01 : .14),
               "S2 mode applied wrong risk or volatility multiplier");
        expect(near(sim.sl,ev.close-dir*5) && near(sim.tp,ev.close+dir*10),
               "S2 filter changed stop or target");
    }
}

void prices(double recentScale) {
    sim.chart.clear();
    sim.daily.clear();
    for (int i=-239;i<=0;++i)
        sim.daily.push_back({day+i*86400,0,0,3000.+i,0});
    for (int i=-1000;i<=0;++i) {
        const double price=3000.+(i>=-25?recentScale:1.)*std::sin(.73*i)+.01*i;
        sim.chart.push_back({sim.bar+i*3600,price+1,price-1,price,100});
    }
}
void s2ShortPrices(int phase) {
    prices(1);
    for (int i=-1000;i<=0;++i) {
        const double x=i+phase;
        const double p=3000.+5.*std::sin(.18*x)+1.2*std::sin(1.2*x);
        sim.chart[i+1000]={sim.bar+i*3600,p+1,p-1,p,100};
    }
    sim.price=sim.chart[sim.chart.size()-2].close+sim.spread;
}
void s2ExitOnReversal() {
    // A fresh 65-point short on a bullish D1 with falling ADX. Use the
    // same confirmed bars for a flat account and one holding a long.
    for (int mode:{1,2,3}) {
        reset();
        sim.tester=true;
        InpS2Filter=mode;
        InpRiskPct=.75;
        expect(OnInit()==INIT_SUCCEEDED,"S2 reversal setup");
        s2ShortPrices(28);
        S2Eval ev{};
        expect(S2Evaluate(ev) && ev.bearPts==65 && ev.enterShort && !ev.prevShort &&
               ev.htf==1 && ev.diDir==-1 && !ev.adxRising,"filter changed original signal");
        S2OnBar();
        expect(sim.opens==(mode==1 ? 1 : 0),"S2 confirmation not applied at entry");
        if (mode==1) continue;
        g_txBook.push_back({day+3600,1,.04});
        S2OnBar();
        expect(sim.closes==1 && TxCount()==0 && TxBeExitedOn(ev.sigBar) && sim.opens==0,
               "entry confirmation blocked reversal exit or allowed same-bar reentry");
    }
    // Rising ADX confirms the short independently of D1. Restarting one
    // bar later with the same condition still active must not create an edge.
    for (int phase:{30,31}) {
        reset();
        sim.tester=true;
        InpS2Filter=3;
        InpRiskPct=.75;
        expect(OnInit()==INIT_SUCCEEDED,"S2 trend entry setup");
        s2ShortPrices(phase);
        S2Eval ev{};
        expect(S2Evaluate(ev) && ev.htf==1 && ev.diDir==-1 && ev.adxRising &&
               ev.enterShort && ev.prevShort==(phase==31),"rising ADX or short edge lost");
        S2OnBar();
        expect(sim.opens==(phase==30 ? 1 : 0),"confirmation created a delayed entry or missed the original edge");
    }
}
void causality() {
    reset();
    prices(.05);
    S2Eval a{},b{},c{};
    expect(S2Evaluate(a) && a.htf==1 && near(a.volMult,1.5),"low volatility or bullish prior day");
    sim.daily.back().close=1;
    sim.chart.back()={sim.bar,100000,1,90000,999999};
    expect(S2Evaluate(b) && a.htf==b.htf && a.sigBar==b.sigBar && a.close==b.close &&
           a.atr==b.atr && a.adx==b.adx && a.diDir==b.diDir && a.adxRising==b.adxRising && a.volMult==b.volMult &&
           a.bullPts==b.bullPts && a.bearPts==b.bearPts && a.prevLong==b.prevLong &&
           a.prevShort==b.prevShort && a.enterLong==b.enterLong && a.enterShort==b.enterShort,
           "forming H1 or D1 changed confirmed signal");
    sim.daily[sim.daily.size()-2].close=2000;
    expect(S2Evaluate(c) && c.htf==0 && c.bullPts==a.bullPts-20 && c.bearPts==a.bearPts+20,
           "last completed D1 failed to move exactly its 20-point weight");
    prices(20);
    expect(S2Evaluate(c) && near(c.volMult,.4),"high volatility floor");
    sim.daily.resize(199);
    expect(!S2Evaluate(c),"incomplete daily history accepted");
    const std::vector<MqlRates> d={{day-172800,0,0,3001,0},{day-86400,0,0,2999,0},{day,0,0,9999,0}};
    std::vector<double> ema(3,3000);
    expect(S2HtfState(d,ema,3,day-3600)==1 && S2HtfState(d,ema,3,day)==0,
           "two adjacent H1 signals used the same D1 across midnight");
    expect(S2HtfState(d,ema,3,day+86400)==-1 && S2HtfState(d,ema,3,day-172800)==-1,
           "unknown HTF window not rejected");
    ema[1]=EMPTY_VALUE;
    expect(S2HtfState(d,ema,3,day)==-1,"unavailable previous EMA treated as trend");
    std::vector<double> h={1,2,4,3,2,99}, l={4,3,1,2,3,0};
    expect(PineIsNa(PinePivotHighAt(h,3,2,2)) && PinePivotHighAt(h,4,2,2)==4 &&
           PineIsNa(PinePivotLowAt(l,3,2,2)) && PinePivotLowAt(l,4,2,2)==1,
           "pivot used an unconfirmed right-side bar");
}
#endif
int main() try {
    risk();
    entries();
    recovery();
    sessions();
#ifdef S2_TIMEFRAME
    s2RiskLimits();
    s2Entries();
    s2ExitOnReversal();
    causality();
#endif
    std::cout<<TX_STRATEGY_ID<<" passed "<<assertions<<" offline assertions\n";
} catch(const std::exception& e) {
    std::cerr<<TX_STRATEGY_ID<<" failed: "<<e.what()<<"\n";
    return 1;
}
