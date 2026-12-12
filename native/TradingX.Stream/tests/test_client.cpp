// Deliberately limited to a loopback endpoint, fictitious credentials and test tickets.
#include "tradingx/stream.hpp"

#include <iostream>
#include <stdexcept>
#include <vector>

namespace {
void check(bool ok) {
    if (!ok) throw std::runtime_error("unexpected close order state");
}
}
int wmain(int argc, wchar_t** argv) {
    if (argc != 2) return 1;
    const std::wstring port = argv[1];
    if (port.find_first_not_of(L"0123456789") != std::wstring::npos) return 1;
    using namespace tradingx;
    std::vector<Outcome> states;
    int count = 0, lost = 0;
    subscribe(L"ws://127.0.0.1:" + port + L"/api/operator/stream", {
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
