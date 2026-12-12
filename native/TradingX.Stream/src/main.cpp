#include "tradingx/stream.hpp"

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <charconv>
#include <iostream>
#include <iomanip>
#include <sstream>
#include <string_view>

namespace {
std::stop_source stop;
BOOL WINAPI on_interrupt(DWORD signal) {
    if (signal != CTRL_C_EVENT && signal != CTRL_BREAK_EVENT) return FALSE;
    stop.request_stop();
    return TRUE;
}

// No implicit side, quantity, price or time defaults. The pipe is the approval boundary.
template<typename T>
bool read_number(std::istringstream& stream, T& value) {
    std::string word;
    if (!(stream >> word)) return false;
    auto end = word.data() + word.size();
    auto parsed = std::from_chars(word.data(), end, value);
    return parsed.ec == std::errc{} && parsed.ptr == end && value > 0;
}

struct Approval {
    tradingx::OpenIntent order{};
    uint64_t ticket{};

    bool read() {
        std::string line, action, side, extra;
        if (!std::getline(std::cin, line) || line.size() > 1024) return false;
        std::istringstream input(line);
        int64_t ms{};
        if (!(input >> action) || !read_number(input, ms) || !read_number(input, order.login)
            || !read_number(input, order.magic) || !(input >> order.binding >> side)
            || (side != "LONG" && side != "SHORT") || !read_number(input, order.lots)) return false;
        order.issued_at = tradingx::Timestamp{std::chrono::milliseconds{ms}};
        order.side = side == "LONG" ? tradingx::Side::buy : tradingx::Side::sell;
        if (action == "OPEN") {
            if (!read_number(input, order.price) || !read_number(input, order.stop_loss)
                || !read_number(input, order.take_profit) || !(input >> order.request_id)) return false;
        } else if (action != "CLOSE" || !read_number(input, ticket)) return false;
        return !(input >> extra);
    }

    std::optional<std::string> submit(const tradingx::Snapshot& snap, const tradingx::TradeChannel& channel) const {
        if (!ticket) return channel.open_position(order);
        for (const auto& row : snap.strategies) {
            if (row.login != order.login || row.magic != order.magic || row.binding != order.binding
                || !row.close_ready || row.positions.size() != 1) continue;
            const auto& p = row.positions.front();
            if (p.ticket == ticket && p.lots == order.lots && p.side == (order.side == tradingx::Side::buy ? "LONG" : "SHORT"))
                return channel.close_position(order.magic, ticket, order.issued_at);
        }
        return {};
    }
};

const char* status_text(tradingx::Outcome state) {
    using enum tradingx::Outcome;
    switch (state) {
        case pending: return "PENDING";
        case opened: return "OPENED";
        case closed: return "CLOSED";
        case rejected: return "REJECTED";
        default: return "UNKNOWN";
    }
}

void print(const tradingx::Snapshot& snapshot, const tradingx::CloseChannel&) {
    using namespace std::chrono;
    auto now = floor<milliseconds>(system_clock::now());
    std::cout << "snapshot " << snapshot.sequence << " utc-ms=" << snapshot.time.time_since_epoch().count() << '\n';
    for (auto& s : snapshot.strategies) {
        std::cout << s.magic << ' ' << s.symbol << " login=" << s.login << " binding=" << s.binding
                  << " open_ready=" << s.open_ready << " close_ready=" << s.close_ready;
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
    const bool once = argc == 3 && std::wstring_view(argv[2]) == L"--trade-once";
    if ((argc != 2 && !once) || GetConsoleMode(GetStdHandle(STD_INPUT_HANDLE), &mode)) {
        std::cerr << "Usage: tx-stream.exe wss://host/api/operator/stream [--trade-once]. Pipe token on line 1.\n";
        return 2;
    }
    std::string token;
    if (!std::getline(std::cin, token) || token.empty() || token.size() > 8100) return 2;
    Approval approval;
    if (once && !approval.read()) {
        SecureZeroMemory(token.data(), token.size());
        std::cerr << "Invalid approval on line 2. No request submitted.\n";
        return 2;
    }
    SetConsoleCtrlHandler(on_interrupt, TRUE);
    int result = once ? 5 : 0;
    bool attempted = false;
    try {
        tradingx::Callbacks callbacks{
            [&]{ return token; },
            print,
            [&](tradingx::Status state) {
                if (once) {
                    if (!attempted && state == tradingx::Status::auth_required) result = 3;
                    if (!attempted && state == tradingx::Status::access_denied) result = 4;
                    stop.request_stop();
                    return;
                }
                switch (state) {
                    case tradingx::Status::auth_required: std::cerr << "Refresh the access token.\n"; result = 3; break;
                    case tradingx::Status::access_denied: std::cerr << "Access denied.\n"; result = 4; break;
                    case tradingx::Status::invalid_frame: std::cerr << "Discarded invalid frame. Reconnecting.\n"; break;
                    case tradingx::Status::disconnected: std::cerr << "Disconnected. Reconnecting.\n"; break;
                }
            }
        };
        if (once) {
            callbacks.snapshot = [&](const tradingx::Snapshot& snap, const tradingx::TradeChannel& channel) {
                if (attempted) return;
                attempted = true;
                if (auto id = approval.submit(snap, channel)) {
                    result = 7;
                    std::cout << "SUBMITTED " << *id << std::endl;
                } else {
                    std::cerr << "Local refusal. No request submitted.\n";
                    stop.request_stop();
                }
            };
            callbacks.execution = [&](const tradingx::Execution& event) {
                using enum tradingx::Outcome;
                std::cout << status_text(event.outcome) << ' ' << event.request_id << ' ' << event.reason << std::endl;
                if (event.outcome == pending) return;
                result = event.outcome == unknown ? 7 : event.outcome == rejected ? 6 : 0;
                stop.request_stop();
            };
        }
        tradingx::subscribe(argv[1], callbacks, stop.get_token());
    } catch (const std::exception&) {
        std::cerr << (attempted ? "Unknown result. Check broker records.\n" : "Cannot start subscription. Check URL and input.\n");
        result = attempted ? 7 : 2;
    }
    SecureZeroMemory(token.data(), token.size());
    return result;
}
