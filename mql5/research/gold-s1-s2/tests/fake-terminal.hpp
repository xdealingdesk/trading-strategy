#pragma once
#include <chrono>
#include <cstdio>
// In-memory inputs and MT5 calls. Each executable includes one complete EA.
// Transactions and signal telemetry are deliberately local to the process.
constexpr int INIT_SUCCEEDED=0, INIT_PARAMETERS_INCORRECT=1, INIT_FAILED=2;
constexpr int TX_SIZE_FIXED=0, TX_SIZE_RISK_PCT=1, TX_RUN_SHADOW=1, TX_RUN_LIVE=2;
constexpr int ACCOUNT_LOGIN=0, ACCOUNT_EQUITY=1, ACCOUNT_MARGIN_FREE=2, TERMINAL_CONNECTED=3;
constexpr int SYMBOL_TRADE_TICK_SIZE=1, SYMBOL_VOLUME_MIN=2, SYMBOL_VOLUME_MAX=3,
    SYMBOL_VOLUME_STEP=4, SYMBOL_TRADE_STOPS_LEVEL=5;
constexpr int ORDER_TYPE_BUY=1, ORDER_TYPE_SELL=-1;
constexpr double EMPTY_VALUE=std::numeric_limits<double>::max();
enum ENUM_TX_STAGE { TX_STAGE_IDLE, TX_STAGE_SETUP, TX_STAGE_ARMED, TX_STAGE_COOLDOWN };
using ENUM_ORDER_TYPE=int;
using ENUM_DAY_OF_WEEK=int;
constexpr int TIME_DATE=1, InpEntryStopMinutes=TX_DEFAULT_ENTRY_STOP_MINUTES;
struct MqlDateTime { int year,mon,day,hour,min,sec,day_of_week; };
struct MqlTradeTransaction {};
struct MqlTradeRequest {};
struct MqlTradeResult {};
struct MqlRates { datetime time; double high,low,close; long long tick_volume; };
struct Position { datetime time; int dir; double lots; };

constexpr datetime day=20000LL*86400;
const string _Symbol="XAUUSD.", InpAllowedServer="offline";
#ifdef S1_TIMEFRAME
constexpr int _Period=S1_TIMEFRAME;
#else
constexpr int _Period=S2_TIMEFRAME;
#endif
constexpr ulong InpMagicNumber=TX_DEFAULT_MAGIC;
constexpr int InpRunMode=TX_RUN_LIVE, InpSlippagePoints=10, InpMaxSpreadPoints=65;
constexpr int InpAllowedAccount=42;
constexpr bool InpAllowLiveTrading=true, InpNoOvernight=TX_DEFAULT_NO_OVERNIGHT, InpFridayFlat=TX_DEFAULT_FRIDAY_FLAT;
constexpr double InpAllocatedCapital=10000, InpFixedLots=TX_DEFAULT_FIXED_LOTS,
    InpMaxLots=TX_DEFAULT_MAX_LOTS, InpDailyLossPct=TX_DEFAULT_DAILY_LOSS,
    InpMaxDrawdownPct=TX_DEFAULT_MAX_DD, InpShadowCommission=7;
double InpRiskPct=.25;
int InpSizingMode=TX_DEFAULT_SIZING;
bool g_txLive=true, g_txInitDone=false;
datetime g_txNextFlattenTry=0;
double g_txPeakEquity=10000, g_txDayStartEquity=10000;
std::vector<Position> g_txBook;
std::vector<int> g_txPending;

struct Broker {
    bool tester=false, connected=true, bound=true, fresh=true, timer=false, profitAvailable=true,
        marginAvailable=true, working=false, fillOpen=true;
    int foreign=0, orders=0, opens=0, closes=0, barChecks=0;
    datetime bar=day+12*3600, now=bar;
    bool hasSession=true;
    datetime start=3600, end=23*3600+45*60;
    double capital=10000, equity=10000, freeMargin=10000, minLot=.01, step=.01, maxLot=100;
    double price=3000, spread=.10, tick=.01, openLots=0, sl=0, tp=0;
    enum Outcome { Reject, Partial, Filled } outcome=Filled;
    std::map<string,double> state;
    std::vector<MqlRates> chart, daily;
} sim;

template<typename T> int ArraySize(const std::vector<T>& v) { return int(v.size()); }
template<typename T> void ArrayResize(std::vector<T>& v,int n) { v.resize(n); }
template<typename T> void ArraySort(std::vector<T>& v) { std::sort(v.begin(),v.end()); }
template<typename T> void ArraySetAsSeries(T&,bool series) {
    if (series) throw std::logic_error("Unexpected array orientation");
}
template<typename T> void ZeroMemory(T& item) { item={}; }
template<typename T> auto MathAbs(T x) { return std::abs(x); }
template<typename T> auto MathMin(T a,T b) { return std::min(a,b); }
template<typename T> auto MathMax(T a,T b) { return std::max(a,b); }
double MathLog(double x) { return std::log(x); }
double MathLog10(double x) { return std::log10(x); }
double MathSqrt(double x) { return std::sqrt(x); }
double MathRound(double x) { return std::round(x); }
double MathFloor(double x) { return std::floor(x); }
double MathCeil(double x) { return std::ceil(x); }
bool MathIsValidNumber(double x) { return std::isfinite(x); }
double NormalizeDouble(double x,int n) { auto scale=std::pow(10.,n); return std::round(x*scale)/scale; }
int StringFind(const string& s,const string& part) { return int(s.find(part)); }
string EnumToString(int value) { return std::to_string(value); }
template<typename... T> void PrintFormat(const T&...) {}
template<typename... T> string StringFormat(const T&...) { return {}; }
template<typename... T> void TxSignal(const T&...) {}
void TxSignalHolding(const string&) {}
void TxNoteMiss() {}
void TxOnBarEnd() {}
void TxOnTimer() {}
void TxOnTradeTransaction(const MqlTradeTransaction&,const MqlTradeRequest&,const MqlTradeResult&) {}
bool TxIsNewBar() { ++sim.barChecks; return false; }
bool TxOnTickBegin() { return true; }
bool TxCanEnter() { return true; }
bool TxIsTester() { return sim.tester; }
bool TxProductionAccountMatches() { return sim.bound; }
bool EventSetTimer(int) { return sim.timer=true; }
bool TerminalInfoInteger(int) { return sim.connected; }
int AccountInfoInteger(int) { return sim.connected ? InpAllowedAccount : 0; }
double AccountInfoDouble(int field) { return field==ACCOUNT_EQUITY ? sim.equity : sim.freeMargin; }
double SymbolInfoDouble(string,int field) {
    switch(field) {
    case SYMBOL_TRADE_TICK_SIZE: return sim.tick;
    case SYMBOL_VOLUME_MIN: return sim.minLot;
    case SYMBOL_VOLUME_MAX: return sim.maxLot;
    case SYMBOL_VOLUME_STEP: return sim.step;
    default: throw std::logic_error("Missing symbol property");
    }
}
int SymbolInfoInteger(string,int) { return 10; }
double TxEquity() { return sim.capital; }
double TxPoint() { return .01; }
int TxDigits() { return 2; }
double TxAsk() { return sim.price; }
double TxBid() { return sim.price-sim.spread; }
bool TxQuotesFresh() { return sim.fresh; }
int PeriodSeconds(int period) { return period; }
datetime TimeCurrent() { return sim.now; }
datetime TimeLocal() { return sim.now; }
datetime TxServerDayStart() { return sim.now-sim.now%86400; }
bool TimeToStruct(datetime t,MqlDateTime& d) {
    using namespace std::chrono;
    const sys_days date{days{int(t/86400)}};
    const year_month_day ymd{date};
    d={int(ymd.year()),int(unsigned(ymd.month())),int(unsigned(ymd.day())),int(t/3600%24),
       int(t/60%60),int(t%60),int(weekday{date}.c_encoding())};
    return true;
}
string TimeToString(datetime t,int) {
    MqlDateTime d{};
    TimeToStruct(t,d);
    char buffer[32];
    std::snprintf(buffer,sizeof(buffer),"%04d.%02d.%02d",d.year,d.mon,d.day);
    return buffer;
}
bool SymbolInfoSessionTrade(string,int,int index,datetime& start,datetime& end) {
    if (!sim.hasSession || index!=0) return false;
    start=sim.start;
    end=sim.end;
    return true;
}
int TxSessionMinutesOf(datetime t) { return int(t%86400/60); }
datetime iTime(string,int period,int shift) {
    return (period==PERIOD_D1 ? TxServerDayStart() : sim.bar)-period*shift;
}
int CopyRates(string,int period,int shift,int count,std::vector<MqlRates>& result) {
    const auto& src=period==PERIOD_D1 ? sim.daily : sim.chart;
    if (shift!=(period==PERIOD_D1 ? 0 : 1)) throw std::logic_error("Unexpected forming chart bar or shifted HTF");
    int n=std::min(count,int(src.size())-shift);
    if (n<=0) return 0;
    result.assign(src.end()-shift-n,src.end()-shift);
    return n;
}
string TxStateKey(string key) { return key; }
double TxStateGet(string key) { return sim.state[key]; }
void TxStateSet(string key,double value) { sim.state[key]=value; }
bool GlobalVariableCheck(string key) { return sim.state.contains(key); }
int GlobalVariableSet(string key,double value) { sim.state[key]=value; return 1; }
double GlobalVariableGet(string key) { return sim.state.at(key); }
bool GlobalVariableSetOnCondition(string key,double value,double expected) {
    if (sim.state.at(key)!=expected) return false;
    sim.state[key]=value;
    return true;
}
void GlobalVariablesFlush() {}
bool TxInit() { return g_txInitDone=true; }
void TxDeinit(int) { g_txInitDone=false; }
int PositionsTotal() { return ArraySize(g_txBook)+sim.foreign; }
int OrdersTotal() { return sim.orders; }
int TxNetDirection() { return g_txBook.empty()?0:g_txBook[0].dir; }
bool TxAwaitingOrder(int) { return sim.working; }
bool OrderCalcProfit(int side,string,double volume,double entry,double exit,double& pnl) {
    pnl=side*volume*(exit-entry)*100.;
    return sim.profitAvailable;
}
bool OrderCalcMargin(int,string,double volume,double,double& cost) {
    cost=volume*1000;
    return sim.marginAvailable;
}
bool TxOpen(int,double lots,double sl,double tp,string) {
    ++sim.opens;
    sim.openLots=lots;
    sim.sl=sl;
    sim.tp=tp;
    return sim.fillOpen;
}
int TxCloseAll(int,string) {
    ++sim.closes;
    if (sim.outcome==Broker::Partial) g_txBook.at(0).lots/=2;
    if (sim.outcome!=Broker::Filled) return 0;
    int count=ArraySize(g_txBook);
    g_txBook.clear();
    return count;
}
