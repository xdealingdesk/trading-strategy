// Deliberately limited to a loopback endpoint, fictitious credentials and test tickets.
#include "tradingx/stream.hpp"

#include <iostream>
#include <limits>
#include <stdexcept>
#include <vector>

namespace {
void check(bool ok) {
    if (!ok) throw std::runtime_error("unexpected order state");
}

void opens(const std::wstring& url) {
    using namespace tradingx;
    using namespace std::chrono;
    std::vector<Outcome> states;
    int count = 0, lost = 0;
    const auto first = new_request_id(), second = new_request_id();
    subscribe(url, {
        [] { return "loopback-test-only"; },
        [&](const Snapshot& snap, const TradeChannel& channel) {
            check(snap.strategies.size() == 1);
            ++count;
            const bool buy = count <= 10;
            OpenIntent intent{buy ? first : second, floor<milliseconds>(system_clock::now()),
                              3001, 1101, "owner-test", buy ? Side::buy : Side::sell,
                              0.25, buy ? 11.05 : 11.0, buy ? 10.0 : 12.0, buy ? 13.0 : 9.0};
            const auto reject = [&](auto change) {
                auto bad = intent;
                change(bad);
                check(!channel.open_position(bad));
            };
            reject([](auto& i) { i.magic++; });
            reject([](auto& i) { i.login++; });
            reject([](auto& i) { i.binding = "wrong"; });
            reject([](auto& i) { i.price += 0.01; });
            reject([](auto& i) { i.stop_loss = 11.03; });
            reject([](auto& i) { i.stop_loss += 0.001; });
            reject([](auto& i) { i.take_profit = i.price; });
            reject([](auto& i) { i.take_profit = 2 * i.price - i.stop_loss; });
            reject([](auto& i) { i.lots = 0; });
            reject([](auto& i) { i.lots += 0.000000001; });
            reject([](auto& i) { i.lots = std::numeric_limits<double>::infinity(); });
            reject([](auto& i) { i.issued_at -= std::chrono::seconds(6); });
            reject([](auto& i) { i.issued_at += std::chrono::seconds(1); });
            reject([](auto& i) { i.request_id = "test"; });
            if (count > 10) reject([&](auto& i) { i.request_id = first; });
            const auto request = channel.open_position(intent);
            check(request.has_value() == (count == 10 || count == 13));
            if (request) check(*request == intent.request_id);
            check(!channel.open_position(intent));
            if (count == 11 || count == 14) reject([](auto& i) { i.request_id = new_request_id(); });
        },
        [&](Status state) {
            if (state == Status::disconnected) ++lost;
            else check(state == Status::auth_required);
        },
        [&](const Execution& result) {
            check(result.magic == 3001 && !result.ticket);
            check(result.request_id == (states.size() < 2 ? first : second));
            states.push_back(result.outcome);
        }
    }, {});
    check(lost == 1 && count == 14);
    check(states == std::vector<Outcome>{Outcome::pending, Outcome::opened, Outcome::unknown});
    std::cout << "Open guards, broker confirmation and no replay passed\n";
}
}
int wmain(int argc, wchar_t** argv) {
    if (argc != 2 && argc != 3) return 1;
    const std::wstring port = argv[1];
    if (port.find_first_not_of(L"0123456789") != std::wstring::npos) return 1;
    using namespace tradingx;
    std::vector<Outcome> states;
    int count = 0, lost = 0;
    auto url = L"ws://127.0.0.1:" + port + L"/api/operator/stream";
    if (argc == 3) {
        opens(url);
        return 0;
    }
    subscribe(url, {
        [] { return "loopback-test-only"; },
        [&](const Snapshot& snap, const CloseChannel& channel) {
            const auto ticket = ++count < 7 ? 12345678901234567890ull : 12345678901234567891ull;
            check(!channel.close_position(3001, 1));
            check(!channel.close_position(3002, ticket));
            const auto request = channel.close_position(3001, ticket);
            check(request.has_value() == (count == 5 || count == 7));
            check(!channel.close_position(3001, ticket));
            check(snap.strategies.size() == 1);
        },
        [&](Status state) {
            if (state == Status::disconnected) ++lost;
            else check(state == Status::auth_required);
        },
        [&](const Execution& result) {
            check(result.magic == 3001 && result.request_id.size() == 36);
            states.push_back(result.outcome);
        }
    }, {});
    check(lost == 1 && count == 8);
    check(states == std::vector<Outcome>{Outcome::pending, Outcome::closed, Outcome::unknown});
    std::cout << "Close guards, broker confirmation and no replay passed\n";
}
