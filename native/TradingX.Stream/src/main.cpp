#include "tradingx/stream.hpp"

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <iostream>
#include <iomanip>

namespace {
std::stop_source stop;
BOOL WINAPI on_interrupt(DWORD signal) {
    if (signal != CTRL_C_EVENT && signal != CTRL_BREAK_EVENT) return FALSE;
    stop.request_stop();
    return TRUE;
}

void print(const tradingx::Snapshot& snapshot, const tradingx::CloseChannel&) {
    using namespace std::chrono;
    auto now = floor<milliseconds>(system_clock::now());
    std::cout << "snapshot " << snapshot.sequence << " utc-ms=" << snapshot.time.time_since_epoch().count() << '\n';
    for (auto& s : snapshot.strategies) {
        std::cout << s.magic << ' ' << s.symbol;
        if (s.quote) {
            std::cout << " bid=" << std::fixed << std::setprecision(s.quote->digits.value_or(6)) << s.quote->bid
                      << " ask=" << s.quote->ask << (s.quote->usable(now) ? " live" : " stale");
        } else {
            std::cout << " no_quote";
        }
        if (!s.verified) {
            std::cout << " positions=unknown\n";
            continue;
        }
        if (!s.broker_time || now - *s.broker_time > seconds(10) || *s.broker_time > now + seconds(2))
            std::cout << " broker_stale";
        std::cout << " positions=" << s.positions.size() << '\n';
        for (auto& p : s.positions) {
            std::cout << "  " << p.ticket << ' ' << p.side << " lots=" << std::setprecision(8) << p.lots
                      << " pnl=" << std::setprecision(2) << p.floating_profit << " swap=" << p.swap << '\n';
        }
    }
    std::cout.flush();
}
}

int wmain(int argc, wchar_t** argv) {
    DWORD mode{};
    if (argc != 2 || GetConsoleMode(GetStdHandle(STD_INPUT_HANDLE), &mode)) {
        std::cerr << "Usage: pipe one access token to tx-stream.exe wss://host/api/operator/stream\n";
        return 2;
    }
    std::string token;
    if (!std::getline(std::cin, token) || token.empty() || token.size() > 8100) return 2;
    SetConsoleCtrlHandler(on_interrupt, TRUE);
    int result = 0;
    try {
        tradingx::subscribe(argv[1], {
            [&]{ return token; },
            print,
            [&](tradingx::Status state) {
                switch (state) {
                    case tradingx::Status::auth_required: std::cerr << "Refresh the access token.\n"; result = 3; break;
                    case tradingx::Status::access_denied: std::cerr << "Access denied.\n"; result = 4; break;
                    case tradingx::Status::invalid_frame: std::cerr << "Discarded invalid frame. Reconnecting.\n"; break;
                    case tradingx::Status::disconnected: std::cerr << "Disconnected. Reconnecting.\n"; break;
                }
            }
        }, stop.get_token());
    } catch (const std::exception&) {
        std::cerr << "Cannot start subscription. Check URL and input.\n";
        result = 2;
    }
    SecureZeroMemory(token.data(), token.size());
    return result;
}
