#pragma once

#include <chrono>
#include <cstdint>
#include <functional>
#include <optional>
#include <stop_token>
#include <string>
#include <utility>
#include <vector>

namespace tradingx {

using Timestamp = std::chrono::sys_time<std::chrono::milliseconds>;

struct Quote {
    std::uint64_t magic;
    std::string symbol;
    double bid, ask;
    Timestamp time;
    bool fresh; // server flag at snapshot generation
    std::optional<int> digits;
    [[nodiscard]] bool usable(Timestamp now) const noexcept;
};

struct Position {
    std::uint64_t ticket, login, magic;
    std::string symbol, side;
    double lots, open_price, current_price, stop_loss, take_profit, floating_profit, swap;
};

struct Strategy {
    std::uint64_t magic, login;
    std::string symbol, binding;
    bool verified;
    std::optional<Timestamp> broker_time;
    std::optional<Timestamp> heartbeat;
    bool close_ready;
    std::optional<Quote> quote;
    // Authoritative strategy-owned positions only. Unverified means unknown, even when empty.
    std::vector<Position> positions;
    bool open_ready{}; // account gates only, quote and timestamps checked again at submission
};

struct Snapshot {
    std::uint64_t sequence;
    Timestamp time;
    std::vector<Strategy> strategies;
    bool close_enabled;
    bool open_enabled{};
};

enum class Side { buy, sell };
struct OpenIntent {
    // Allocate once on approval. Never generate another ID to retry an uncertain order.
    std::string request_id;
    Timestamp issued_at;
    std::uint64_t magic, login;
    std::string binding;
    Side side;
    double lots, price, stop_loss, take_profit;
};
[[nodiscard]] std::string new_request_id();

enum class Outcome { pending, rejected, closed, unknown, opened };
struct Execution {
    std::string request_id;
    std::uint64_t magic, ticket; // zero for open requests. Read actual tickets from the broker snapshot.
    Outcome outcome;
    std::string reason;
};

// Borrowed for one snapshot callback only. Kept the original name for source compatibility.
class CloseChannel {
    using Submit = std::function<std::optional<std::string>(std::uint64_t, std::uint64_t)>;
    using TimedSubmit = std::function<std::optional<std::string>(std::uint64_t, std::uint64_t, Timestamp)>;
    using Open = std::function<std::optional<std::string>(const OpenIntent&)>;
    TimedSubmit send_;
    Open open_;
public:
    explicit CloseChannel(Submit send)
        : send_([f = std::move(send)](auto magic, auto ticket, Timestamp) { return f(magic, ticket); }) {}
    CloseChannel(TimedSubmit send, Open open) : send_(std::move(send)), open_(std::move(open)) {}
    CloseChannel(const CloseChannel&) = delete;
    CloseChannel& operator=(const CloseChannel&) = delete;
    // Returns a request ID if submitted. Only the execution callback reports the outcome.
    [[nodiscard]] std::optional<std::string> close_position(std::uint64_t magic, std::uint64_t ticket) const {
        return send_(magic, ticket, std::chrono::floor<std::chrono::milliseconds>(std::chrono::system_clock::now()));
    }
    [[nodiscard]] std::optional<std::string> close_position(std::uint64_t magic, std::uint64_t ticket, Timestamp issued_at) const {
        return send_(magic, ticket, issued_at);
    }
    [[nodiscard]] std::optional<std::string> open_position(const OpenIntent& intent) const {
        return open_ ? open_(intent) : std::nullopt;
    }
};
using TradeChannel = CloseChannel;

enum class Status { disconnected, invalid_frame, auth_required, access_denied };
struct Callbacks {
    // Called before each connection attempt. Return an empty token to stop.
    std::function<std::string()> access_token;
    // Called serially on the running thread. Snapshot references expire on return.
    std::function<void(const Snapshot&, const CloseChannel&)> snapshot;
    // Immediately invalidate cached trading state. A reconnect starts a new sequence.
    std::function<void(Status)> status;
    // Without a receipt handler, the session is always read-only.
    std::function<void(const Execution&)> execution{};
};

// Blocking subscription. The caller owns the thread and cancellation source.
// A callback exception stops the subscription. Commands are never retained for reconnect.
void subscribe(const std::wstring& url, const Callbacks& callbacks, std::stop_token stop);

} // namespace tradingx
