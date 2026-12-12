# TradingX.Stream

Windows x64 的 C++20 客户端直接连接运营者 WSS 会话，按完整快照分发报价和已对账持仓，不用 REST 轮询。库不持有交易账户密码。调用方提供已有运营者会话的 Supabase access token。柜台授权、绑定、执行和回执以服务端及交易端为准。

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

命令行工具只订阅。token 通过标准输入管道交付，禁止把 token 写入命令参数、URL、脚本、日志或配置。首帧为 auth，服务端关闭码 4401 时工具以 3 退出，需用刷新后的 token 重新连接。无访问权限以 4 退出。Ctrl+C 停止。终端输出包括票号、损益，按私有数据管理。

## 集成

CMake 使用 `add_subdirectory(native/TradingX.Stream)`，再将目标链接到 `tradingx_stream`。公开头文件仅依赖标准库。订阅在调用线程上阻塞，建议使用独立 I/O 线程。回调中只做快速处理，不保留指向本次快照或通道的引用。

```cpp
#include <tradingx/stream.hpp>
#include <thread>

std::jthread worker([&](std::stop_token stop) {
    tradingx::subscribe(endpoint, {
        [&] { return currentOwnerToken(); },
        [&](const tradingx::Snapshot& state, const tradingx::CloseChannel& channel) {
            replaceBook(state);
            // 读取一次性、已核准且匹配本批账户、绑定和持仓的指令。取出后即消费。
            if (auto intent = takeApprovedClose(state)) {
                auto id = channel.close_position(intent->magic, intent->ticket);
                if (id) rememberRequest(*id);
                else recordLocalRefusal(*intent);
            }
        },
        [&](tradingx::Status status) { invalidateBook(status); },
        [&](const tradingx::Execution& event) { recordExecution(event); }
    }, stop);
});
```

示例中的 token 来源、账本、审批和记录函数由调用系统提供。无执行回调时，库保持只读。快照的 `close_enabled` 缺省为 false。即使服务端开放按票全平，仍要求当前策略在线且对账成功、账户仅有一个与策略完全匹配的持仓、报价不超过 5 秒、柜台快照不超过 10 秒、EA 心跳不超过 30 秒。手数、方向和绑定指纹直接来自快照。未核对持仓显示 unknown，不能解释为空仓。票号使用 uint64_t，指令以十进制字符串传输。

单连接同时仅允许一条在途指令，最短提交间隔 2.1 秒。调用返回 UUID 表示已经提交，只有 CLOSED 表示收到终态成功。PENDING 继续等待，REJECTED 是拒绝。收不到确定回报、连接断开或停止时标为 UNKNOWN，必须向柜台对账。库不排队、不自动重放，UNKNOWN 和 CLOSED 对应票号在本次订阅期间禁止再次提交。进程重启后调用方须先对账再接受新指令。

断线、协议错误、过期快照或重复序号都会触发状态回调。重连退避从 0.5 秒递增至 16 秒，每次重新读取 token。新会话重新计序，只接收完整状态。使用 `quote.usable(now)` 复查当前时间，静态的 `fresh` 仅代表服务端采样时的状态。

## 测试范围

CTest 启动本地 RFC 6455 服务，覆盖首帧鉴权、分片、跨账户或 Magic 不一致、64 位票号、时效、断线、过期凭证、权限关闭、PENDING→CLOSED、丢失回报和重连后禁止重发。没有访问交易账户，也没有向券商发单。测试不代表实际交易时延或成交质量。
