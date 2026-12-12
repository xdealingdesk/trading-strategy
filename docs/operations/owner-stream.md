# 运营组合的行情、持仓与执行

## 生产边界

[高确信] 2026-12-12 发布的网页和 [C++20 库](../../native/TradingX.Stream/README.md)使用同一个私有 WSS 入口。服务端沿用 ASP.NET Core，柜台适配器只读。三个专户的策略继续由各自 MT5 EA 直接下单。生产未启用远程平仓，协议没有手动开仓、加仓、改止损或批量平仓指令。

```text
MT5 Manager → 组别行情、账户、仓位和成交 → IOwnerStreamSource → WSS → 网页 / C++20
专户 EA → MT5 交易服务器 → 柜台回报 → 组合对账
可选平仓路径（默认关闭）
网页 / C++20 → WSS → OwnerExecution → 专户本地目录 → 原 EA → MT5
```

策略风控与下单不依赖网站在线。网页仅在推送失效时每 10 秒用 REST 读取组合，不能借此提交交易。运营笔记仍走带版本校验的 HTTP 接口。C++ 客户端不依赖 REST 读取交易状态。

## 订阅与恢复

- 连接 `wss://13-135-237-107.sslip.io/api/operator/stream`，禁止 URL 参数。浏览器 Origin 必须在允许列表。原生客户端可省略 Origin，双方都必须在 6 秒内发送首条文本消息 `{"type":"auth","token":"<Supabase access token>"}`，最多 8192 字节。禁止记录 token。关闭码 4401 需重新认证，4403 表示缺少运营权限。
- 每条 `snapshot` 包含当前连接递增的 `seq`、发送时间 `asOfUtc`、完整 `portfolio`、`quotes` 和能力标志 `closeEnabled`。每条行情包含 Magic、精确品种、Bid、Ask、精度、柜台时间和新鲜度。按连接重置序号，整批替换持仓。未通过对账时仓位未知，不能据此认定空仓。票号使用十进制字符串 `positionTicket`，避免 JavaScript 整数精度损失。
- Manager 回调触发刷新。按账户组 `GR\Test\STP_TEST` 和实际带后缀品种读取报价。用柜台时间换算 UTC，价格超过 5 秒标为过期。断线撤销本次 Manager 会话缓存。不能使用快照的发送时间替代报价时间。
- 推送约按 100 ms 合并变化，空闲约每 2 秒更新。这是最新状态流，无法用于逐 Tick 回放或证明端到端时延。断线后先将缓存标为不可交易，再用新会话全量恢复。

## 可选的按票全平

只有明确授权扩大交易权限后才启用以下配置。当前 EX5 和服务配置保持原状。

1. 核对现有仓位、挂单和绑定。每个终端单独预建本地绝对路径 `<数据目录>\MQL5\Files\TradingX.Close`，限制 NTFS 写权限为对应终端和 API 服务身份及系统管理员。不要使用共享 Files、公共可写目录或跨账户复用目录。
2. 在引入 `TxSingleEntry.mqh` 前定义 `TX_OWNER_CLOSE`。为每户设置 `InpEnableOwnerClose=true` 和对应 64 位大写十六进制 `InpOwnerBindingId`，值取当前 `review.bindingId`。重新编译、测试并核验 EX5 与参数哈希。EA 仅适用于代码内登记的三个 REAL hedging 专户及指定 H1 品种。确认各目录 `ready` 内容与绑定相符且更新时间在 12 秒内。
3. 在 API 的 `Monitor.OwnerDesk.CloseInboxes` 中按全部绑定指纹映射至各自目录，最后启用服务端。检查权限与目录映射后才可接收指令。清空映射并重启 API 可禁用新指令。已投递的请求仍须查账。

消息 `type=close` 必须带小写标准 UUID `requestId`、`magic`、`bindingId`、`positionTicket`、`lots`、`side`（LONG 或 SHORT）和 UTC 时间 `issuedUtc`。同一连接只允许一条在途请求。服务端要求专户已对账、策略在线、全户仅一个匹配持仓、请求与报价均在 5 秒内、柜台快照在 10 秒内、EA 心跳在 30 秒内。EA 再独立核对权限、持仓和报价。

| execution.status | 处理 |
| --- | --- |
| REJECTED | 拒绝请求。查明原因并重读专户状态。 |
| PENDING | 已投递至专户目录，等待柜台回报。 |
| CLOSED | 更新的柜台账本中该票消失，新增反向平仓成交量与原手数相符。只能证明持仓已平，无法排除止损等同时触发。 |
| UNKNOWN | 约 10 秒内无完整证据。断线或缺失回报同样按未知处理。先查柜台，不自动重发。 |

按请求 ID、票号和 Magic 关联服务事件 4144–4146、请求 JSON、`.reserved`、`.claimed`、`.consumed`、`.result`、EA 日志及柜台成交。不要删除防重文件来重试。即便本地交易函数返回成功，也应等待柜台证据，见 [MQL5 OrderSend 说明](https://www.mql5.com/en/docs/trading/ordersend)。

## 验收与回退

从仓库根目录使用 PowerShell 7、.NET 10 和 VS 2022 运行。线上脚本只读，使用无效测试凭据验证拒绝路径。

```powershell
dotnet test ./monitor/backend/QuantMonitor.sln
npm --prefix ./monitor/frontend test
npm --prefix ./monitor/frontend run build
./native/TradingX.Stream/build.ps1
$api = 'https://13-135-237-107.sslip.io'
./monitor/backend/deploy/Test-OwnerDesk.ps1 -Api $api
./monitor/backend/deploy/Test-OwnerStream.ps1 -Api $api -Origin 'https://trading-x-arena.netlify.app'
```

[高确信] 本次 API 版本 `api-5c4973710111`，Netlify 版本 `6b1ce98c69ba5c5feef1516b`。发布后四个终端进程未重启，三个专户对账通过，黄金、道指和纳指的周五末笔报价均标为过期。原生和网页 Origin 两类无效凭据均被拒绝。回退时可恢复 Netlify 版本 `6b1cdb19518b6dc97c5e695a` 和 API 版本 `api-f63adaa78da2`，保留原数据库、终端和审计文件，复核三户及 REST 权限。旧 API 不提供此 WSS 路由。

[低确信/需验证] 本轮没有使用生产运营者凭据做端到端订阅，没有发送测试单。开市后需使用有效会话比对同组 Bid/Ask、事件时间与持仓变化，观察正常策略成交前后的票号、手数和账户净值。C++ 回环测试及本地签名 JWT 测试不能证明生产成交时延。
