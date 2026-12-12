#include "tradingx/stream.hpp"

#include <windows.h>
#include <bcrypt.h>
#include <winhttp.h>
#include <json.hpp>

#include <algorithm>
#include <array>
#include <format>
#include <cmath>
#include <memory>
#include <set>
#include <stdexcept>
#include <string_view>
#include <thread>

namespace tradingx {
namespace {
using namespace std::chrono;
using Json = nlohmann::json;

struct Interrupted {};
struct Fault { Status status; };
void require(bool ok) {
    if (!ok) throw Fault{Status::invalid_frame};
}
void transport(bool ok) {
    if (!ok) throw Fault{Status::disconnected};
}

Timestamp utc_now() { return floor<milliseconds>(system_clock::now()); }

// DateTimeOffset from System.Text.Json. Accept UTC only, including fractional seconds.
Timestamp instant(const Json& value) {
    const auto& s = value.get_ref<const std::string&>();
    require(s.size() >= 20 && s[4]=='-' && s[7]=='-' && s[10]=='T' && s[13]==':' && s[16]==':');
    auto digits = [&](size_t start, size_t length) {
        unsigned n = 0;
        for (char c : std::string_view(s).substr(start, length)) {
            require(c >= '0' && c <= '9');
            n = 10 * n + (c - '0');
        }
        return n;
    };
    const year_month_day day{year{static_cast<int>(digits(0,4))}, month{digits(5,2)}, std::chrono::day{digits(8,2)}};
    const auto h = digits(11,2), m = digits(14,2), sec = digits(17,2);
    require(day.ok() && h < 24 && m < 60 && sec < 60);
    size_t end = 19;
    unsigned ms = 0;
    if (s[end] == '.') {
        ++end;
        for (; end < s.size() && s[end] >= '0' && s[end] <= '9'; ++end)
            if (end < 23) ms += (s[end] - '0') * (end == 20 ? 100 : end == 21 ? 10 : 1);
        require(end > 20 && end <= 29);
    }
    require(s.substr(end) == "Z" || s.substr(end) == "+00:00");
    return sys_days{day} + hours{h} + minutes{m} + seconds{sec} + milliseconds{ms};
}

uint64_t id(const Json& value) {
    require(value.is_number_unsigned() && value.get<uint64_t>() != 0);
    return value.get<uint64_t>();
}

double number(const Json& value) {
    require(value.is_number() && std::isfinite(value.get<double>()));
    return value.get<double>();
}

Snapshot decode(const Json& message, uint64_t previous) {
    require(message.at("type") == "snapshot");
    Snapshot snapshot{id(message.at("seq")), instant(message.at("asOfUtc")), {},
                      message.value("closeEnabled", false), message.value("openEnabled", false)};
    auto now = utc_now();
    require(snapshot.sequence > previous && snapshot.time >= now - 10s && snapshot.time <= now + 2s);
    const auto& strategies = message.at("portfolio").at("strategies");
    const auto& quotes = message.at("quotes");
    require(strategies.is_array() && quotes.is_array());
    std::set<uint64_t> magics, logins;
    for (const auto& row : strategies) {
        Strategy strategy{id(row.at("magic")), id(row.at("login")), row.at("symbol").get<std::string>(),
                          row.at("review").at("bindingId").get<std::string>(), row.at("brokerVerified").get<bool>(),
                          {}, {}, false, {}, {}};
        require(magics.emplace(strategy.magic).second && logins.emplace(strategy.login).second);
        if (!row.at("brokerAsOfUtc").is_null()) strategy.broker_time = instant(row.at("brokerAsOfUtc"));
        if (row.contains("heartbeatUtc") && !row.at("heartbeatUtc").is_null()) strategy.heartbeat = instant(row.at("heartbeatUtc"));
        const auto& positions = row.at("positions");
        require(positions.is_array());
        const bool eligible = (snapshot.open_enabled || snapshot.close_enabled)
            && strategy.verified && row.value("accountVerified", false)
            && row.contains("online") && row.at("online") == true && row.at("state") == "VERIFIED"
            && row.at("executionStatus").is_string() && row.contains("accountPositions") && positions == row.at("accountPositions");
        strategy.close_ready = snapshot.close_enabled && eligible && positions.size() == 1
            && row.at("executionStatus") != "ALGO_DISABLED" && row.at("executionStatus") != "UNKNOWN";
        strategy.open_ready = snapshot.open_enabled && eligible && positions.empty()
            && row.at("executionStatus") == "ACTIVE" && row.contains("halted") && row.at("halted") == false
            && row.contains("dayBlocked") && row.at("dayBlocked") == false
            && row.contains("quotesFresh") && row.at("quotesFresh") == true;
        std::set<uint64_t> tickets;
        for (const auto& p : positions) {
            Position position{id(p.at("positionId")), id(p.at("login")), id(p.at("magicNumber")),
                              p.at("symbol").get<std::string>(), p.at("side").get<std::string>(), number(p.at("lots")),
                              number(p.at("priceOpen")), number(p.at("priceCurrent")), number(p.at("stopLoss")),
                              number(p.at("takeProfit")), number(p.at("floatingProfit")), number(p.at("swap"))};
            require(position.login == strategy.login && position.magic == strategy.magic && position.symbol == strategy.symbol);
            if (p.contains("positionTicket")) require(p.at("positionTicket") == std::to_string(position.ticket));
            require(tickets.emplace(position.ticket).second && position.lots > 0 &&
                    (position.side == "LONG" || position.side == "SHORT"));
            if (strategy.verified) strategy.positions.push_back(std::move(position));
        }
        snapshot.strategies.push_back(std::move(strategy));
    }
    for (const auto& q : quotes) {
        Quote quote{id(q.at("magic")), q.at("symbol").get<std::string>(), number(q.at("bid")), number(q.at("ask")),
                    instant(q.at("timeUtc")), q.at("fresh").get<bool>(), {}};
        require(quote.bid > 0 && quote.ask >= quote.bid);
        if (q.contains("digits") && !q.at("digits").is_null()) {
            auto& d = q.at("digits");
            require(d.is_number_unsigned() && d <= 12);
            quote.digits = d.get<int>();
        }
        auto it = std::find_if(snapshot.strategies.begin(), snapshot.strategies.end(),
                               [&](const Strategy& s) { return s.magic == quote.magic; });
        require(it != snapshot.strategies.end() && it->symbol == quote.symbol && !it->quote);
        it->quote = std::move(quote);
    }
    return snapshot;
}

struct Endpoint {
    bool secure;
    std::wstring host;
    INTERNET_PORT port;
};

constexpr wchar_t path[] = L"/api/operator/stream";

Endpoint parse_url(const std::wstring& url) {
    const bool secure = url.starts_with(L"wss://");
    bool allowed = secure;
#ifdef TX_TEST_LOOPBACK
    allowed = url.starts_with(L"ws://127.0.0.1:");
#endif
    if (!allowed || !url.ends_with(path))
        throw std::invalid_argument("Expected wss://host[:port]/api/operator/stream");
    size_t start = secure ? 6 : 5;
    std::wstring host = url.substr(start, url.size() - start - std::size(path) + 1);
    unsigned port = INTERNET_DEFAULT_HTTPS_PORT;
    auto colon = host.find(L':');
    if (colon != std::wstring::npos) {
        auto digits = host.substr(colon + 1);
        if (digits.empty() || digits.size() > 5 || digits.find_first_not_of(L"0123456789") != std::wstring::npos)
            throw std::invalid_argument("Invalid port");
        port = std::stoul(digits);
        host.resize(colon);
    }
    if (!port || port > 65535 || host.empty() ||
        host.find_first_not_of(L"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.-") != std::wstring::npos)
        throw std::invalid_argument("Invalid host");
    return {secure, std::move(host), static_cast<INTERNET_PORT>(port)};
}

using Internet = std::unique_ptr<void, decltype(&WinHttpCloseHandle)>;
using Event = std::unique_ptr<void, decltype(&CloseHandle)>;

// Exactly one pending operation, so an event and one fixed buffer suffice. On cancellation,
// the handle-closing notification is the lifetime barrier for callback state and I/O buffers.
class Exchange {
    Event completed_{CreateEventW(nullptr, FALSE, FALSE, nullptr), CloseHandle};
    Event closed_{CreateEventW(nullptr, TRUE, FALSE, nullptr), CloseHandle};
    DWORD last_{};
    WINHTTP_WEB_SOCKET_STATUS incoming_{};
    HINTERNET handle_{};
    std::stop_token stop_;

    void await(DWORD expected, steady_clock::time_point deadline) {
        while (!stop_.stop_requested()) {
            if (steady_clock::now() >= deadline) throw Fault{Status::disconnected};
            DWORD result = WaitForSingleObject(completed_.get(), 100);
            if (result == WAIT_TIMEOUT) continue;
            transport(result == WAIT_OBJECT_0 && last_ == expected);
            return;
        }
        throw Interrupted{};
    }

public:
    explicit Exchange(std::stop_token stop) : stop_(stop) {
        transport(completed_ && closed_);
    }
    ~Exchange() {
        if (handle_ && WinHttpCloseHandle(handle_))
            WaitForSingleObject(closed_.get(), INFINITE);
        SecureZeroMemory(buffer.data(), buffer.size());
    }
    std::array<char, 32768> buffer{};
    static void CALLBACK notify(HINTERNET, DWORD_PTR context, DWORD status, void* info, DWORD length) noexcept {
        if (!context) return;
        auto& self = *reinterpret_cast<Exchange*>(context);
        if (status == WINHTTP_CALLBACK_STATUS_HANDLE_CLOSING) {
            SetEvent(self.closed_.get());
            return;
        }
        if (status == WINHTTP_CALLBACK_STATUS_READ_COMPLETE) {
            if (!info || length < sizeof(self.incoming_)) status = WINHTTP_CALLBACK_STATUS_REQUEST_ERROR;
            else self.incoming_ = *static_cast<WINHTTP_WEB_SOCKET_STATUS*>(info);
        }
        self.last_ = status;
        SetEvent(self.completed_.get());
    }

    void handshake(HINTERNET connection, bool secure, Exchange& ws) {
        Internet req{WinHttpOpenRequest(connection, L"GET", path, nullptr, WINHTTP_NO_REFERER,
                                        WINHTTP_DEFAULT_ACCEPT_TYPES, secure ? WINHTTP_FLAG_SECURE : 0), WinHttpCloseHandle};
        DWORD disabled = WINHTTP_DISABLE_REDIRECTS | WINHTTP_DISABLE_AUTHENTICATION | WINHTTP_DISABLE_COOKIES;
        DWORD_PTR context = reinterpret_cast<DWORD_PTR>(this);
        transport(req && WinHttpSetOption(req.get(), WINHTTP_OPTION_DISABLE_FEATURE, &disabled, sizeof(disabled)) &&
                  WinHttpSetOption(req.get(), WINHTTP_OPTION_UPGRADE_TO_WEB_SOCKET, nullptr, 0) &&
                  WinHttpSetOption(req.get(), WINHTTP_OPTION_CONTEXT_VALUE, &context, sizeof(context)));
        handle_ = req.release();
        const auto deadline = steady_clock::now() + 12s;
        transport(WinHttpSendRequest(handle_, nullptr, 0, nullptr, 0, 0, context) != FALSE);
        await(WINHTTP_CALLBACK_STATUS_SENDREQUEST_COMPLETE, deadline);
        transport(WinHttpReceiveResponse(handle_, nullptr) != FALSE);
        await(WINHTTP_CALLBACK_STATUS_HEADERS_AVAILABLE, deadline);
        DWORD code = 0, size = sizeof(code);
        transport(WinHttpQueryHeaders(handle_, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, nullptr,
                                      &code, &size, nullptr) != FALSE);
        if (code == 401) throw Fault{Status::auth_required};
        if (code == 403) throw Fault{Status::access_denied};
        transport(code == 101);
        ws.handle_ = WinHttpWebSocketCompleteUpgrade(handle_, reinterpret_cast<DWORD_PTR>(&ws));
        transport(ws.handle_ != nullptr);
    }

    void send(std::string_view message) {
        require(!message.empty() && message.size() <= buffer.size());
        std::copy(message.begin(), message.end(), buffer.begin());
        transport(WinHttpWebSocketSend(handle_, WINHTTP_WEB_SOCKET_UTF8_MESSAGE_BUFFER_TYPE,
                                       buffer.data(), static_cast<DWORD>(message.size())) == NO_ERROR);
        await(WINHTTP_CALLBACK_STATUS_WRITE_COMPLETE, steady_clock::now() + 5s);
        SecureZeroMemory(buffer.data(), message.size());
    }

    std::string receive() {
        const auto deadline = steady_clock::now() + 10s;
        std::string message;
        while (true) {
            transport(WinHttpWebSocketReceive(handle_, buffer.data(), static_cast<DWORD>(buffer.size()),
                                               nullptr, nullptr) == NO_ERROR);
            await(WINHTTP_CALLBACK_STATUS_READ_COMPLETE, deadline);
            auto [length, type] = incoming_;
            if (type == WINHTTP_WEB_SOCKET_CLOSE_BUFFER_TYPE) {
                USHORT code{};
                DWORD used{};
                char reason[WINHTTP_WEB_SOCKET_MAX_CLOSE_REASON_LENGTH]{};
                if (!WinHttpWebSocketQueryCloseStatus(handle_, &code, reason, sizeof(reason), &used)) {
                    if (code == 4401) throw Fault{Status::auth_required};
                    if (code == 4403 || code == 1008) throw Fault{Status::access_denied};
                }
                throw Fault{Status::disconnected};
            }
            require(type == WINHTTP_WEB_SOCKET_UTF8_MESSAGE_BUFFER_TYPE || type == WINHTTP_WEB_SOCKET_UTF8_FRAGMENT_BUFFER_TYPE);
            require(length <= buffer.size() && message.size() + length <= 2 * 1024 * 1024);
            message.append(buffer.data(), length);
            if (type == WINHTTP_WEB_SOCKET_UTF8_MESSAGE_BUFFER_TYPE) return message;
        }
    }
};

std::string new_id() {
    std::array<UCHAR,16> bytes{};
    if (BCryptGenRandom(nullptr, bytes.data(), static_cast<ULONG>(bytes.size()), BCRYPT_USE_SYSTEM_PREFERRED_RNG) != 0)
        throw std::runtime_error("Cannot generate a request ID");
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    std::string id;
    for (size_t i = 0; i < bytes.size(); ++i) {
        if (i == 4 || i == 6 || i == 8 || i == 10) id += '-';
        constexpr char hex[] = "0123456789abcdef";
        id += hex[bytes[i] >> 4];
        id += hex[bytes[i] & 15];
    }
    return id;
}

bool valid_id(std::string_view id) {
    if (id.size() != 36 || id == "00000000-0000-0000-0000-000000000000") return false;
    for (size_t i = 0; i < id.size(); ++i) {
        if (i == 8 || i == 13 || i == 18 || i == 23) {
            if (id[i] != '-') return false;
        } else if (!(id[i] >= '0' && id[i] <= '9') && !(id[i] >= 'a' && id[i] <= 'f')) return false;
    }
    return true;
}

bool valid_entry(const OpenIntent& intent, const Quote& quote) {
    const bool buy = intent.side == Side::buy;
    if (!buy && intent.side != Side::sell) return false;
    const double stop = intent.stop_loss, target = intent.take_profit;
    const auto exact = [](double n, double scale) {
        return n > 0 && n < 1e12 && std::round(n * scale) / scale == n;
    };
    if (!quote.digits || *quote.digits > 8) return false;
    const auto scale = std::pow(10.0, *quote.digits);
    if (!exact(intent.lots, 1e8) || !exact(intent.price, scale) || !exact(stop, scale) || !exact(target, scale)
        || intent.price != (buy ? quote.ask : quote.bid)
        || (buy ? stop >= quote.bid : stop <= quote.ask)) return false;
    const double risk = std::abs(intent.price - stop);
    const double reward = buy ? target - intent.price : intent.price - target;
    return reward > risk + 1e-12 * intent.price;
}

// One explicit request at a time. Pending state survives only to report ambiguity.
// A timed-out or disconnected ticket remains locked throughout this subscription.
struct Orders {
    const Callbacks& callbacks;
    std::optional<Execution> pending{};
    steady_clock::time_point sent{};
    std::set<std::pair<uint64_t, uint64_t>> locked{};
    std::set<std::string> submitted{};
    std::set<uint64_t> unresolved{}, awaiting_position{};

    void observe(const Snapshot& snap) {
        // Don't accept an older flat book in the gap between OPENED and the position update.
        for (const auto& s : snap.strategies)
            if (s.verified && !s.positions.empty()) awaiting_position.erase(s.magic);
    }

    const Strategy* eligible(const Snapshot& snap, uint64_t magic, Timestamp now) const {
        if (!callbacks.execution || pending
            || now - snap.time > 5s || now < snap.time - 500ms
            || (sent != steady_clock::time_point{} && steady_clock::now() - sent < 2100ms)) return nullptr;
        for (const auto& s : snap.strategies) {
            if (s.magic != magic || !s.quote || !s.quote->usable(now) || s.binding.empty()
                || !s.broker_time || *s.broker_time > now + 500ms || now - *s.broker_time > 10s
                || !s.heartbeat || *s.heartbeat > now + 500ms || now - *s.heartbeat > 30s) continue;
            return &s;
        }
        return nullptr;
    }

    std::optional<std::string> submit(Exchange& ws, Json command, uint64_t magic, uint64_t ticket,
                                      const std::string& id, Timestamp issued_at) {
        command["requestId"] = id;
        command["magic"] = magic;
        command["issuedUtc"] = std::format("{:%FT%TZ}", issued_at);
        const auto wire = command.dump();
        if (!submitted.emplace(id).second) return {};
        pending = Execution{id, magic, ticket, Outcome::pending, {}};
        sent = steady_clock::now();
        ws.send(wire);
        return id;
    }

    std::optional<std::string> open(Exchange& ws, const Snapshot& snap, const OpenIntent& intent) {
        const auto now = utc_now();
        const auto* s = eligible(snap, intent.magic, now);
        if (!s || !s->open_ready || intent.login != s->login || intent.binding != s->binding
            || unresolved.contains(s->magic) || awaiting_position.contains(s->magic)
            || !valid_id(intent.request_id) || intent.issued_at < now - 5s || intent.issued_at > now + 500ms
            || !valid_entry(intent, *s->quote)) return {};
        return submit(ws, {{"type","open"}, {"bindingId",s->binding}, {"lots",intent.lots},
                           {"side",intent.side == Side::buy ? "LONG" : "SHORT"}, {"price",intent.price},
                           {"stopLoss",intent.stop_loss}, {"takeProfit",intent.take_profit}},
                      s->magic, 0, intent.request_id, intent.issued_at);
    }

    std::optional<std::string> close(Exchange& ws, const Snapshot& snap, uint64_t magic, uint64_t ticket, Timestamp issued_at) {
        const auto now = utc_now();
        const auto* s = eligible(snap, magic, now);
        if (!s || !s->close_ready || s->positions.front().ticket != ticket || locked.contains({magic,ticket})
            || issued_at < now - 5s || issued_at > now + 500ms) return {};
        const auto& p = s->positions.front();
        return submit(ws, {{"type","close"}, {"bindingId",s->binding}, {"positionTicket",std::to_string(ticket)},
                           {"lots",p.lots}, {"side",p.side}}, magic, ticket, new_id(), issued_at);
    }

    void notify(Outcome state, std::string reason) {
        if (!pending) return;
        Execution result{pending->request_id, pending->magic, pending->ticket, state, std::move(reason)};
        if (state == Outcome::unknown) unresolved.emplace(result.magic);
        if (state == Outcome::opened) awaiting_position.emplace(result.magic);
        if (result.ticket && (state == Outcome::unknown || state == Outcome::closed))
            locked.emplace(result.magic, result.ticket);
        if (state != Outcome::pending) pending.reset();
        callbacks.execution(result);
    }

    void receipt(const Json& message) {
        require(pending && message.at("requestId") == pending->request_id);
        auto reason = message.at("reason").get<std::string>();
        auto& status = message.at("status");
        if (status == "PENDING") notify(Outcome::pending, reason);
        else if (status == "REJECTED") notify(Outcome::rejected, reason);
        else if (status == "CLOSED" && pending->ticket) notify(Outcome::closed, reason);
        else if (status == "OPENED" && !pending->ticket) notify(Outcome::opened, reason);
        else if (status == "UNKNOWN") notify(Outcome::unknown, reason);
        else require(false);
    }
};

void session(const Endpoint& endpoint, const Callbacks& callbacks, std::stop_token stop, bool& active, Orders& orders) {
    Internet agent{WinHttpOpen(L"TradingXStream/1", endpoint.secure ? WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY : WINHTTP_ACCESS_TYPE_NO_PROXY,
                               WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, WINHTTP_FLAG_ASYNC), WinHttpCloseHandle};
    constexpr DWORD events = WINHTTP_CALLBACK_STATUS_HANDLE_CLOSING | WINHTTP_CALLBACK_STATUS_REQUEST_ERROR |
                             WINHTTP_CALLBACK_STATUS_SENDREQUEST_COMPLETE | WINHTTP_CALLBACK_STATUS_HEADERS_AVAILABLE |
                             WINHTTP_CALLBACK_STATUS_READ_COMPLETE | WINHTTP_CALLBACK_STATUS_WRITE_COMPLETE;
    transport(agent && WinHttpSetTimeouts(agent.get(), 5000, 5000, 5000, 10000) &&
              WinHttpSetStatusCallback(agent.get(), Exchange::notify, events, 0) != WINHTTP_INVALID_STATUS_CALLBACK);
    Internet connection{WinHttpConnect(agent.get(), endpoint.host.c_str(), endpoint.port, 0), WinHttpCloseHandle};
    transport(connection != nullptr);
    Exchange request(stop), ws(stop);
    request.handshake(connection.get(), endpoint.secure, ws);
    auto token = callbacks.access_token();
    if (token.empty()) throw Interrupted{};
    if (!endpoint.secure && token != "loopback-test-only") throw Fault{Status::access_denied};
    auto auth = Json{{"type","auth"}, {"token",token}}.dump();
    SecureZeroMemory(token.data(), token.size());
    require(auth.size() <= 8192);
    ws.send(auth);
    SecureZeroMemory(auth.data(), auth.size());

    uint64_t sequence = 0;
    while (!stop.stop_requested()) {
        auto wire = ws.receive();
        if (orders.pending && steady_clock::now() - orders.sent > 15s) throw Fault{Status::disconnected};
        Snapshot snapshot;
        try {
            auto message = Json::parse(wire);
            if (message.at("type") == "execution") {
                orders.receipt(message);
                continue;
            }
            snapshot = decode(message, sequence);
        } catch (const Json::exception&) {
            throw Fault{Status::invalid_frame};
        }
        sequence = snapshot.sequence;
        active = true;
        orders.observe(snapshot);
        TradeChannel channel([&](uint64_t magic, uint64_t ticket, Timestamp issued_at) -> std::optional<std::string> {
            if (stop.stop_requested()) return {};
            return orders.close(ws, snapshot, magic, ticket, issued_at);
        }, [&](const OpenIntent& intent) -> std::optional<std::string> {
            if (stop.stop_requested()) return {};
            return orders.open(ws, snapshot, intent);
        });
        callbacks.snapshot(snapshot, channel);
    }
}
} // namespace

std::string new_request_id() { return new_id(); }

bool Quote::usable(Timestamp now) const noexcept {
    return fresh && time <= now + milliseconds{500} && now - time <= seconds{5};
}

void subscribe(const std::wstring& url, const Callbacks& callbacks, std::stop_token stop) {
    const Endpoint endpoint = parse_url(url);
    Orders orders{callbacks};
    unsigned failures = 0;
    while (!stop.stop_requested()) {
        bool active = false;
        try {
            session(endpoint, callbacks, stop, active, orders);
            orders.notify(Outcome::unknown, "subscription stopped");
            return;
        } catch (const Interrupted&) {
            orders.notify(Outcome::unknown, "subscription stopped");
            return;
        } catch (const Fault& failure) {
            orders.notify(Outcome::unknown, "lost execution confirmation");
            callbacks.status(failure.status);
            if (failure.status == Status::auth_required || failure.status == Status::access_denied) return;
        } catch (...) {
            orders.notify(Outcome::unknown, "callback interrupted");
            throw;
        }
        if (active) failures = 0;
        const unsigned delay = 5u << std::min(5u, failures++);
        for (unsigned i = 0; i < delay && !stop.stop_requested(); ++i) std::this_thread::sleep_for(milliseconds{100});
    }
}
} // namespace tradingx
