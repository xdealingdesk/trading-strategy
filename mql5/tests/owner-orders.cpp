// Run via Test-TxOwnerOrders.ps1. Only the SDK, clock, files and surrounding
// strategy are fakes. The command parser and both handlers come from the EA.
#include <algorithm>
#include <cmath>
#include <iostream>
#include <iomanip>
#include <map>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>
using std::string;
using datetime = long long;
using ulong = unsigned long long;
using uchar = unsigned char;
using uint = unsigned int;
using ENUM_ORDER_TYPE = int;
#include "binding.hpp"

constexpr int _Period=1, PERIOD_H1=1, TX_RUN_LIVE=2, InpRunMode=2;
constexpr int ACCOUNT_CURRENCY=1, ACCOUNT_EQUITY=2, ACCOUNT_MARGIN_FREE=3,
    ACCOUNT_TRADE_ALLOWED=4, ACCOUNT_TRADE_EXPERT=5, ACCOUNT_TRADE_MODE=6, ACCOUNT_MARGIN_MODE=7,
    ACCOUNT_TRADE_MODE_REAL=1, ACCOUNT_MARGIN_MODE_RETAIL_HEDGING=1,
    TERMINAL_CONNECTED=1, TERMINAL_TRADE_ALLOWED=2, MQL_TRADE_ALLOWED=3;
constexpr int SYMBOL_TRADE_STOPS_LEVEL=1, SYMBOL_TRADE_MODE=2, SYMBOL_ORDER_MODE=3,
    SYMBOL_TRADE_MODE_FULL=4, SYMBOL_TRADE_MODE_LONGONLY=5, SYMBOL_TRADE_MODE_SHORTONLY=6,
    SYMBOL_TRADE_MODE_DISABLED=0, SYMBOL_ORDER_MARKET=1, SYMBOL_ORDER_SL=2, SYMBOL_ORDER_TP=4,
    SYMBOL_TRADE_TICK_SIZE=7, SYMBOL_VOLUME_STEP=8, SYMBOL_VOLUME_MIN=9, SYMBOL_VOLUME_MAX=10,
    SYMBOL_FILLING_MODE=11, SYMBOL_TRADE_EXEMODE=12, SYMBOL_FILLING_FOK=1, SYMBOL_FILLING_IOC=2,
    SYMBOL_TRADE_EXECUTION_INSTANT=13, SYMBOL_TRADE_EXECUTION_REQUEST=14;
constexpr int ORDER_TYPE_BUY=1, ORDER_TYPE_SELL=-1, TRADE_ACTION_DEAL=1,
    ORDER_FILLING_FOK=1, ORDER_FILLING_IOC=2, TRADE_RETCODE_DONE=10009,
    TRADE_RETCODE_PLACED=10008, TRADE_RETCODE_DONE_PARTIAL=10010,
    POSITION_TICKET=1, POSITION_MAGIC=2, POSITION_SYMBOL=3, POSITION_VOLUME=4, POSITION_TYPE=5,
    POSITION_TYPE_BUY=1, POSITION_TYPE_SELL=-1;
constexpr int INVALID_HANDLE=-1, FILE_READ=1, FILE_BIN=2, FILE_WRITE=4, FILE_REWRITE=8, CP_UTF8=1;
constexpr int TX_SIZE_FIXED=0, InpSizingMode=1, g_txNextCloseTry=0, g_txNextFlattenTry=0;
constexpr double InpFixedLots=.1, InpShadowCommission=7, InpRiskPct=.25, InpDailyLossPct=1.5,
    InpMaxDrawdownPct=8, g_txDayStartEquity=10000, g_txPeakEquity=10000;
constexpr bool g_txLive=true, g_txInitDone=true, InpAllowLiveTrading=true;
constexpr ulong InpMagicNumber=TX_DEFAULT_MAGIC, ticket=9007199254740993ULL;
constexpr long now=1797065400;
const string inbox="TradingX.Close\\", id="12345678-1234-4abc-9def-123456789abc", binding(64,'A');

struct MqlTradeRequest {
    int action, type, type_filling;
    string symbol, comment;
    double volume, price, sl, tp;
    ulong magic, deviation;
};
struct MqlTradeResult { int retcode, order, deal; };
struct MqlTradeCheckResult { int retcode; double margin_free; };
struct MqlTick { double bid=3000, ask=3000.10; long time=now+7200; datetime time_msc=1000LL*time; };
struct Position { ulong ticket; };
struct Fixture {
    MqlTick quote{};
    MqlTradeRequest sent{};
    int opens=0, closes=0, positions=0, orders=0, flags=7, fill=1;
    bool authorized=true, session=true, halted=false, checked=true, drift=false,
        expired=false, holiday=false, result=true, tester=false, foreignMagic=false;
    double equity=10000, margin=10000, lastBar=0;
    std::map<string,string> files;
    string file;
} sim;
bool g_txStatsDirty=false;
int g_txBarActions=0, g_txBarOpens=0;
std::vector<int> g_txPending;
std::vector<Position> g_txBook;
struct { int ResultRetcode() { return 0; } } g_txTrade;

// In-memory terminal files. Exclusive moves must preserve original claims.
bool FileIsExist(string path) { return sim.files.contains(path); }
int FileOpen(string path,int flags) {
    if ((flags & FILE_READ) && !FileIsExist(path)) return INVALID_HANDLE;
    sim.file=path;
    return 1;
}
ulong FileSize(int) { return sim.files.at(sim.file).size(); }
int FileReadArray(int,std::vector<uchar>& bytes,int,int count) {
    const auto& src=sim.files.at(sim.file);
    bytes.assign(src.begin(),src.end());
    return count;
}
uint FileWriteArray(int,const std::vector<uchar>& bytes,int,int count) {
    sim.files[sim.file].assign(bytes.begin(),bytes.end());
    return count;
}
void FileClose(int) {}
void FileFlush(int) {}
bool FileMove(string from,int,string to,int flags) {
    if (!FileIsExist(from) || (FileIsExist(to) && flags!=FILE_REWRITE)) return false;
    sim.files[to]=sim.files.at(from);
    sim.files.erase(from);
    return true;
}
int StringToCharArray(string s,std::vector<uchar>& bytes,int,int count,int) {
    bytes.assign(s.begin(),s.end());
    return count;
}
string CharArrayToString(const std::vector<uchar>& b,int,int,int) { return {b.begin(),b.end()}; }
int StringSplit(const string& raw,char separator,std::vector<string>& out) {
    std::istringstream stream(raw);
    string value;
    while(std::getline(stream,value,separator)) out.push_back(value);
    return int(out.size());
}
int StringLen(string s) { return int(s.size()); }
int StringFind(string s,string sub) { return int(s.find(sub)); }
string StringFormat(string,ulong n) { return std::to_string(n); }
string StringSubstr(string s,int i,int n) { return s.substr(i,n); }
void StringReplace(string& s,string,string) { std::erase(s,'-'); }
double StringToDouble(string s) { return std::strtod(s.c_str(),nullptr); }
long StringToInteger(string s) { return std::strtol(s.c_str(),nullptr,10); }
string IntegerToString(long long n) { return std::to_string(n); }
string DoubleToString(double d,int p) {
    std::ostringstream stream;
    stream << std::fixed << std::setprecision(p) << d;
    return stream.str();
}
template<class T> int ArraySize(const T& v) { return int(v.size()); }
template<class... T> void PrintFormat(const T&...) {}
void Print(string) {}
int GetLastError() { return 0; }
void ResetLastError() {}
bool MathIsValidNumber(double d) { return std::isfinite(d); }
bool TxValid(double d) { return std::isfinite(d); }
template<class T> auto MathAbs(T x) { return std::abs(x); }
double MathMin(double x,double y) { return std::min(x,y); }
long TimeLocal() { return now; }
long TimeGMT() { return now+(sim.expired?10:0); }
long TimeTradeServer() { return now+7200; }
int TxServerGmtOffsetSec() { return 7200; }
datetime iTime(string,int,int) { return TimeTradeServer()-60; }
ulong GetTickCount64() { return 100; }
bool EventSetMillisecondTimer(int) { return true; }
bool IsStopped() { return false; }
bool TxIsTester() { return sim.tester; }
bool TxProductionAccountMatches() { return sim.authorized; }
bool TerminalInfoInteger(int) { return true; }
bool MQLInfoInteger(int) { return true; }
long AccountInfoInteger(int) { return 1; }
string AccountInfoString(int) { return "USD"; }
double AccountInfoDouble(int a) { return a==ACCOUNT_EQUITY?sim.equity:sim.margin; }
double TxStateGet(string) { return sim.lastBar; }
string TxStateKey(string key) { return key; }
bool GlobalVariableCheck(string) { return true; }
bool GlobalVariableSet(string,double) { return true; }
double GlobalVariableGet(string) { return sim.lastBar; }
bool GlobalVariableSetOnCondition(string,double v,double old) {
    if (old!=sim.lastBar) return false;
    sim.lastBar=v;
    return true;
}
void GlobalVariablesFlush() {}
bool SymbolInfoTick(string,MqlTick& t) { t=sim.quote; return true; }
long SymbolInfoInteger(string,int key) {
    switch(key) {
    case SYMBOL_TRADE_STOPS_LEVEL: return 10;
    case SYMBOL_TRADE_MODE: return SYMBOL_TRADE_MODE_FULL;
    case SYMBOL_ORDER_MODE: return sim.flags;
    case SYMBOL_FILLING_MODE: return sim.fill;
    default: return 0;
    }
}
double SymbolInfoDouble(string,int key) { return key==SYMBOL_VOLUME_MAX?50:.01; }
int PositionsTotal() { return sim.positions; }
int OrdersTotal() { return sim.orders; }
int TxCount() { return sim.positions; }
bool TxAwaitingOrder(ulong) { return false; }
bool PositionSelectByTicket(ulong t) { return t==ticket; }
ulong PositionGetInteger(int key) {
    if (key==POSITION_TICKET) return ticket;
    if (key==POSITION_MAGIC) return InpMagicNumber+sim.foreignMagic;
    return POSITION_TYPE_BUY;
}
string PositionGetString(int) { return _Symbol; }
double PositionGetDouble(int) { return .01; }
void TxRefreshBook() { g_txBook.assign(sim.positions,Position{ticket}); }
bool TxSpreadOk() { return true; }
double TxPoint() { return .01; }
bool TxBarsReady(int) { return true; }
bool NyCashDay(datetime) { return !sim.holiday; }
datetime PilotMidnight(datetime x) { return x; }
bool TxEntryWindowOpen() { return sim.session; }
void TxRollDay() {}
void TxLoadLiveStats() { g_txStatsDirty=false; }
void TxUpdateRisk() {}
bool TxCanEnter() { return !sim.halted; }
double TxAtrRma(int,int) { return 10; }
double PilotTickRound(double v,double step,bool) { return std::floor(v/step+1e-9)*step; }
double TxNormalizeLots(double v) { return std::min(2.,std::floor(v*100+1e-9)*.01); }
double TxEquity() { return sim.equity; }
bool OrderCalcProfit(int dir,string,double lots,double entry,double stop,double& pl) {
    pl=dir*(stop-entry)*lots*100;
    return true;
}
bool OrderCalcMargin(int,string,double lots,double,double& margin) { margin=lots*1000; return true; }
bool OrderCheck(const MqlTradeRequest&,MqlTradeCheckResult&) {
    if (sim.drift) sim.quote.ask+=1;
    return sim.checked;
}
bool OrderSend(const MqlTradeRequest& request,MqlTradeResult& result) {
    ++sim.opens;
    sim.sent=request;
    result.retcode=sim.result?TRADE_RETCODE_DONE:10012;
    return sim.result;
}
bool TxCloseIndex(int,string) { ++sim.closes; return sim.result; }
void TxRememberOrder(int,int) {}
void TxSaveState() {}

#include "close.hpp"

// Submit complete wire messages, including the sidecar records from the API.
int main() try {
    InpOwnerBindingId=binding;
    InpEnableOwnerOpen=InpEnableOwnerClose=true;
    const string expiry=std::to_string(now+5);
    const string number=std::to_string(ticket);
    const std::vector<string> open={"OPEN",id,binding,std::to_string(InpAllowedAccount),
        std::to_string(InpMagicNumber),_Symbol,"LONG","0.01000000","3000.10000000","2990.00000000","3020.00000000",expiry};
    auto close=open;
    close.resize(10);
    close[0]="CLOSE"; close[6]=number; close[7]="LONG"; close[8]=open[7]; close[9]=expiry;
    auto f=open;
    int tests=0;
    auto expect=[&](bool ok) {
        if (!ok) throw std::runtime_error("Failed assertion "+std::to_string(tests+1));
        ++tests;
    };
    auto reset=[&](bool closing=false) {
        f=closing?close:open;
        sim=Fixture{};
        sim.positions=closing?1:0;
        sim.files[inbox+id+".json"]="{}";
        sim.files[inbox+(closing?number:"open")+".reserved"]=id;
    };
    auto submit=[&]() {
        string raw;
        for (auto& field:f) raw+=(raw.empty()?"":"|")+field;
        sim.files[inbox+"pending"]=raw;
        TxOwnerConsume();
    };
    auto refuse=[&](string code,bool nextClose=false) {
        submit();
        const auto receipt=sim.files.find(inbox+id+".refused");
        if (receipt==sim.files.end() || receipt->second!=code)
            throw std::runtime_error("Expected "+code+", received "+(receipt==sim.files.end()?"none":receipt->second));
        expect(sim.opens==0 && sim.closes==0 && FileIsExist(inbox+id+".claimed"));
        reset(nextClose);
    };
    sim.tester=true;
    TxOwnerPoll();
    expect(sim.files.empty());
    sim.tester=false;
    TxOwnerPoll();
    expect(sim.files.at(inbox+"ready")==binding && sim.files.at(inbox+"open.ready")==binding);
    reset();
    submit();
    expect(sim.opens==1 && sim.sent.magic==InpMagicNumber && sim.sent.comment=="TXO-1234567812344abc9def");
    expect(sim.sent.volume==.01 && sim.sent.sl==2990 && sim.sent.tp==3020 &&
           sim.sent.type==ORDER_TYPE_BUY && sim.sent.price==3000.1);
    expect(FileIsExist(inbox+id+".open-consumed") && !FileIsExist(inbox+id+".refused"));
    submit();
    expect(sim.opens==1 && !FileIsExist(inbox+id+".refused"));
    reset();
    f[6]="SHORT"; f[8]="3000.00000000"; f[9]="3010.00000000"; f[10]="2980.00000000";
    submit();
    expect(sim.opens==1 && sim.sent.type==ORDER_TYPE_SELL && sim.sent.sl==3010 && sim.sent.tp==2980);
    reset();
    sim.result=false;
    submit();
    expect(sim.opens==1 && !FileIsExist(inbox+id+".refused"));
    reset();
    sim.positions=1; refuse("ACCOUNT_NOT_FLAT");
    sim.orders=1; refuse("ACCOUNT_NOT_FLAT");
    sim.halted=true; refuse("RISK_OR_SPREAD");
    sim.session=false; refuse("SESSION");
    sim.files[inbox+"open.reserved"]="mismatch"; refuse("INVALID_RESERVATION");
    sim.files.erase(inbox+"open.reserved"); refuse("INVALID_RESERVATION");
    sim.authorized=false; refuse("INVALID_RESERVATION");
    sim.lastBar=TimeTradeServer(); refuse("BAR_COOLDOWN");
    sim.expired=true; refuse("EXPIRED");
    sim.quote.time-=5; sim.quote.time_msc=1000LL*sim.quote.time; refuse("PRICE_OR_STOPS");
    sim.drift=true; refuse("EXPIRED_OR_CHANGED");
    sim.checked=false; refuse("ORDER_CHECK");
    sim.quote.ask=3000.5; refuse("PRICE_OR_STOPS");
    sim.quote.bid=2998; refuse("PRICE_OR_STOPS");
    sim.margin=1; refuse("MARGIN");
    sim.equity=9855; refuse("RISK_BUDGET");
    sim.fill=0; refuse("FILLING_MODE");
    sim.flags=5; refuse("SYMBOL_PERMISSIONS");
    f[2]="wrong"; refuse("BINDING_OR_PAYLOAD");
    f[3]="123"; refuse("BINDING_OR_PAYLOAD");
    f[4]="456"; refuse("BINDING_OR_PAYLOAD");
    f[5]="wrong"; refuse("BINDING_OR_PAYLOAD");
    f[6]="BOTH"; refuse("INVALID_INPUT");
    f[7]="0.1"; refuse("INVALID_INPUT");
    f[7]="0.10000000"; refuse("RISK_BUDGET");
    f[7]="0.01500000"; refuse("VOLUME");
    f[8]="3e3"; refuse("INVALID_INPUT");
    f[9]="0.00000000"; refuse("INVALID_INPUT");
    f[9]="2990.00500000"; refuse("TICK_SIZE");
    f[9]="2965.00000000"; refuse("STOP_ATR");
    f[10]="3010.00000000"; refuse("REWARD_RISK");
    f[10]="2990.00000000"; refuse("INVALID_INPUT");
#ifdef TX_OWNER_INDEX
    sim.holiday=true; refuse("SESSION");
    f[9]="2974.00000000"; refuse("STOP_ATR");
#endif
    reset(true);
    sim.halted=true; // entries blocked, reducing exposure must remain possible
    sim.files[inbox+"open.reserved"]="unknown";
    submit();
    expect(sim.opens==0 && sim.closes==1 && FileIsExist(inbox+number+".consumed"));
    submit();
    expect(sim.closes==1 && !FileIsExist(inbox+id+".refused"));
    reset(true);
    sim.result=false; submit();
    expect(sim.closes==1 && !FileIsExist(inbox+id+".refused"));
    reset(true);
    sim.positions=2; refuse("POSITION_CHANGED",true);
    sim.orders=1; refuse("POSITION_OR_QUOTE",true);
    sim.foreignMagic=true; refuse("POSITION_OR_QUOTE",true);
    sim.expired=true; refuse("EXPIRED",true);
    f[6]="9007199254740992"; refuse("POSITION_OR_QUOTE",true);
    f[7]="SHORT"; refuse("POSITION_OR_QUOTE",true);
    f[8]="0.10000000"; refuse("POSITION_OR_QUOTE",true);
    sim.files[inbox+number+".consumed"]="another"; refuse("RESERVED_OR_EXPIRED",true);
    InpEnableOwnerClose=false; refuse("BINDING_OR_PAYLOAD");
    InpEnableOwnerOpen=false; refuse("BINDING_OR_PAYLOAD");
    std::cout << _Symbol << " " << tests << " owner execution assertions passed\n";
} catch(const std::exception& error) {
    std::cerr << _Symbol << " " << error.what() << "\n";
    for (auto& [name,value]:sim.files) std::cerr << "  " << name << " = " << value << "\n";
    return 1;
}
