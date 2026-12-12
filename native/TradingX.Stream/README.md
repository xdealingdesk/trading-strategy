# TradingX.Stream

Windows x64 的 C++20 客户端直接连接运营者 WSS 会话，订阅完整行情及持仓快照，发送市价开仓和指定持仓全平请求。调用方提供已有运营者会话的 Supabase access token。客户程序无需持有交易账户密码。服务端按专户绑定核验权限，最终风控和交易执行由各自的 EA 负责。手动开仓的盈亏也会计入该策略账户。

## 构建和验收

在仓库根目录用 PowerShell 7 执行。依赖 VS 2022 Desktop development with C++、Windows SDK、CMake ≥ 3.22，回环测试还需 Python ≥ 3.10 的标准库。

```powershell
./native/TradingX.Stream/build.ps1
```

首次配置时 CMake 下载 nlohmann/json 3.12.0 单头文件并核对固定的 SHA-256。离线可传 `-JsonHeader D:\deps\json.hpp`，校验相同。生成物位于 `native/TradingX.Stream/bin/Release`，只需分发 `tx-stream.exe` 或链接 `tradingx_stream` 库。回环程序单独编译，只接受本机测试凭证。正式程序只接受 `wss://host[:port]/api/operator/stream`，拒绝重定向、URL 参数和明文连接，使用 Windows 的 TLS 证书验证。

```powershell
# $accessToken 来自当前运营者的会话，$apiHost 为受信的 API 主机名。
$accessToken | & ./native/TradingX.Stream/bin/Release/tx-stream.exe "wss://$apiHost/api/operator/stream"
```

命令行默认只订阅。token 通过标准输入管道交付，禁止把 token 写入命令参数、URL、脚本、日志或配置。首帧为 auth，服务端关闭码 4401 时工具以 3 退出，需用刷新后的 token 重新连接。无访问权限以 4 退出。Ctrl+C 停止。终端输出包括账号、绑定指纹、票号和损益，按私有数据管理。

## 单次命令

只有显式传入 `--trade-once` 才读取交易指令。**若生产权限和 EA 检查通过，将实际发单。** 受信执行程序将 token 和一条已核准指令分两行写入标准输入管道，字段之间用空格分隔。命令行参数中只放地址和开关。格式如下。

```text
OPEN <批准时刻Unix毫秒> <login> <magic> <bindingId> <LONG或SHORT> <手数> <参考价> <止损价> <止盈价> <小写UUID>
CLOSE <批准时刻Unix毫秒> <login> <magic> <bindingId> <LONG或SHORT> <持仓全部手数> <十进制持仓票号>
```

指令只使用鉴权后的首个快照核对。开仓参考价必须与该快照的 Ask（LONG）或 Bid（SHORT）相同。平仓的方向填写原持仓方向。客户端保留批准时刻发送给服务端，5 秒过期。过期、价格变化、绑定不符、缺失权限或不可交易时拒绝提交。指令不会留待之后的快照或重连后执行。

单次模式退出码 0 表示收到匹配的 OPENED 或 CLOSED，2 表示输入或启动错误，3/4 表示需要登录或无权限，5 表示未提交，6 表示服务端拒绝，7 表示结果未知。SUBMITTED 和 PENDING 仅表示请求在途。进程中断或未取得确定回报时，按 UNKNOWN 查账，禁止脚本自动重试。

## 集成

CMake 使用 `add_subdirectory(native/TradingX.Stream)`，再将目标链接到 `tradingx_stream`。公开头文件仅依赖标准库。订阅在调用线程上阻塞，建议使用独立 I/O 线程。回调中只做快速处理，不保留指向本次快照或通道的引用。

```cpp
#include <tradingx/stream.hpp>
#include <thread>

std::jthread worker([&](std::stop_token stop) {
    tradingx::subscribe(endpoint, {
        [&] { return currentOwnerToken(); },
        [&](const tradingx::Snapshot& state, const tradingx::TradeChannel& channel) {
            replaceBook(state);
            // 从持久化指令簿一次性领取，领取前已核对账户、绑定及持仓。
            if (auto entry = takeApprovedOpen(state)) {
                auto id = channel.open_position(*entry); // tradingx::OpenIntent
                if (id) rememberRequest(*id);
                else recordLocalRefusal(*entry);
            } else if (auto intent = takeApprovedClose(state)) {
                auto id = channel.close_position(intent->magic, intent->ticket, intent->issued_at);
                if (id) rememberRequest(*id);
                else recordLocalRefusal(*intent);
            }
        },
        [&](tradingx::Status status) { invalidateBook(status); },
        [&](const tradingx::Execution& event) { recordExecution(event); }
    }, stop);
});
```

示例中的 token 来源、账本、审批和记录函数由调用系统提供。调用系统在批准时一次性生成 `tradingx::OpenIntent` 并持久化。以下字段全部必填。

```cpp
tradingx::OpenIntent intent{
    .request_id = tradingx::new_request_id(),
    .issued_at = approvalTimeUtc, // tradingx::Timestamp，UTC 毫秒
    .magic = row.magic, .login = row.login, .binding = row.binding,
    .side = approvedSide,        // tradingx::Side::buy 或 tradingx::Side::sell
    .lots = approvedLots, .price = approvedReferencePrice,
    .stop_loss = approvedStopPrice, .take_profit = approvedTargetPrice
};
```

无执行回调时库保持只读。快照的 `open_enabled` 与 `close_enabled` 缺省为 false。`open_ready` 和 `close_ready` 是基于账户状态的初筛。提交前仍检查权限、专户在线且对账成功、报价和指令不超过 5 秒、柜台快照不超过 10 秒、EA 心跳不超过 30 秒。未核对持仓显示 unknown，不能解释为空仓。

- 开仓要求专户空仓，状态 ACTIVE，EA 报价有效，未熔断且未触发日亏限制。多单止损低于 Bid，空单止损高于 Ask。止损和止盈是绝对价，预期盈利距离须大于风险距离。客户端不自动调整手数和保护价。EA 还会复核成本、滑点、保证金、风险预算和交易时段。市价单的实际成交价以柜台为准。
- 平仓要求账户仅有一个与策略完全匹配的持仓。手数、方向和绑定指纹直接来自快照。票号使用 uint64_t，指令以十进制字符串传输。旧的 `CloseChannel` 名称和双参数 `close_position(magic, ticket)` 仍可使用，双参数版本将调用时刻视为批准时刻。

单连接只允许一条在途指令，最短提交间隔 2.1 秒。返回 UUID 表示已提交。按 request_id 关联执行回调。开仓回调的 ticket 为 0，实际票号从后续已对账持仓读取。收到 OPENED 后须观察到柜台持仓再解除本地开仓保护。若该持仓瞬间平掉，没有收到持仓快照，先查账再重建订阅。

单次订阅包含自动重连期间，已提交的请求 ID 不可复用。若缺少确定回报，库报告 UNKNOWN，锁定该 Magic 的新开仓。UNKNOWN 或 CLOSED 对应的平仓票号也会锁定。调用方应在进程重启或重新订阅前向柜台对账。不要刷新时间或生成新 UUID 重试原指令。

断线、协议错误、过期快照或重复序号都会触发状态回调。重连退避从 0.5 秒递增至 16 秒，每次重新读取 token。新会话重新计序，只接收完整状态。使用 `quote.usable(now)` 复查当前时间，静态的 `fresh` 仅代表服务端采样时的状态。

## 测试范围

CTest 启动本地 RFC 6455 服务，覆盖首帧鉴权、分片、跨账户或 Magic 不一致、64 位票号、时效、权限关闭、多空开仓、已有持仓、熔断、保护价、开平仓回执、单次命令、丢失回报和重连后禁止重发。测试不访问交易账户，不向券商发单，无法测量生产成交时延或滑点。
