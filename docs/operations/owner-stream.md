# 运营组合的行情、持仓与执行

## 生产入口

[高确信] 2026-12-12，已为 `GoldenRiverHolding-Trade` 的 `GR\Test\STP_TEST` 三个专户启用市价开多、开空与按票全平。[管理平台](https://trading-x-arena.netlify.app/)登录后进入「明细与交易」。[C++20 SDK 与 CLI](../../native/TradingX.Stream/README.md)使用同一私有 WSS。账户在 MT5 以 REAL / LIVE 运行，有效指令会发给券商。

| 账户 | 品种 | Magic | 参考价允许偏移，单位为 MT5 Point |
| --- | --- | --- | ---: |
| [988812497](https://trading-x-arena.netlify.app/?magic=20263230) | XAUUSD. | 20263230 | 10 |
| [988812498](https://trading-x-arena.netlify.app/?magic=20263418) | US30. | 20263418 | 12 |
| [988812499](https://trading-x-arena.netlify.app/?magic=20263423) | NAS100. | 20263423 | 8 |

```text
MT5 Manager → 组别行情、账户、仓位和成交 → IOwnerStreamSource → WSS → 网页 / C++20
网页 / C++20 → WSS → OwnerExecution → 专户本地目录 → 绑定 EA → MT5
MT5 → 柜台成交及持仓对账 → WSS execution 与 snapshot
```

网关运行在 ASP.NET Core，Manager 适配器只读。自动策略继续独立执行。网页仅在推送失效时每 10 秒用 REST 读取组合，不能通过 HTTP 提交交易。运营笔记仍走带版本校验的 HTTP 接口。

## 下单和结果核对

1. 选择专户、方向与手数，填写绝对止损和止盈价。核对账号、品种、方向、手数、实时参考 Ask 或 Bid、SL、TP 后二次确认。确认窗口为 15 秒，发送后请求有效期最多 5 秒。平仓使用原持仓方向和全部手数。只支持单户单仓，不支持挂单、加仓或部分平仓。
2. 主动开仓允许在 EA 安全入场时段内手动选方向，不要求出现自动策略信号。已有持仓、挂单、在途订单、同根 H1 人工交易冷却、过期报价、熔断或日损锁会阻止新开仓。日损或熔断本身不阻止按票减仓。EA 的持仓管理及定时退出对主动单同样生效。
3. EA 核验品种权限、Tick Size、手数步长、波动率、点差、止损距离、扣费后盈亏比和保证金。单笔风险预算按较低的策略权益和账户权益计算，上限 0.25%，并检查 1.5% 日损与 8% 回撤余量。手数超限直接拒绝，保护价不自动移动。市价执行仍有滑点和跳空风险，偏移限制和预算均不能保证最终成交价或实际损失。
4. 主动单共用策略 Magic，损益、回撤和费用计入该专户。用 `TXO-` 加去连字符 UUID 前 20 位的开仓备注与请求日志区分来源。比较自动策略业绩时需剔除主动交易，不能把混合账户曲线直接当成自动信号的收益。

| execution.status | 处置 |
| --- | --- |
| REJECTED | 网关拒绝，或 EA 明确在调用交易函数前拒绝。查明原因后重新核对。 |
| PENDING | 已投递，尚未确认成交。 |
| OPENED | 柜台出现匹配备注、Magic、专户、方向和总量的新开仓成交，唯一在仓票的手数及保护价一致。 |
| CLOSED | 柜台中该票消失，新增反向平仓成交量与原手数相符。只能确认已平，不能排除止损同时触发。 |
| UNKNOWN | 约 10 秒无完整证据，或连接丢失。禁止自动重发，先查柜台。IOC 部分成交、备注被改写或成交后立即止损均可能进入此状态。 |

EA 优先使用 FOK，在支持 IOC 的适用场景可发生部分成交。交易函数返回成功后仍需核对柜台成交，见 [MQL5 OrderSend](https://www.mql5.com/en/docs/trading/ordersend)。出现未知结果时按请求 ID 和票号核对全户仓位、挂单、逐笔成交、EA 日志和审计文件。任何残余持仓仍由 EA 管理。未决 `open.reserved` 会暂停该户自动和手动新开仓，保护性退出仍可工作。禁止通过删除标记绕过未决状态。

## WSS 协议

- 连接 `wss://13-135-237-107.sslip.io/api/operator/stream`，禁止 URL 参数。浏览器 Origin 必须在允许列表。原生客户端可省略 Origin，双方都必须在 6 秒内发送首条文本消息 `{"type":"auth","token":"<Supabase access token>"}`，最多 8192 字节。禁止记录 token。关闭码 4401 需重新认证，4403 表示缺少运营权限。
- `snapshot` 含当前连接递增的 `seq`、发送时间 `asOfUtc`、完整 `portfolio`、`quotes` 和配置标志 `openEnabled`、`closeEnabled`。重新连接后重置序号，整批替换持仓。未对账时仓位未知。事件约按 100 ms 合并，空闲约每 2 秒更新，不能用于逐 Tick 回放。
- 两种消息的共同字段为 `type`、小写标准 UUID `requestId`、`magic`、`bindingId`（当前 `review.bindingId`）、`lots`、`side`（LONG 或 SHORT）和 UTC 时间 `issuedUtc`。数值字段用 JSON 数字，不接收多余字段、重复字段、外部登录号或任意品种。每连接一次仅允许一条在途请求，最小提交间隔 2 秒。
- `type=open` 另传 `price`（多头 Ask、空头 Bid）、`stopLoss`、`takeProfit`。必须空仓且 ACTIVE。 `type=close` 另传十进制字符串 `positionTicket`，避免 64 位票号精度损失。
- 网关按绑定核验组别、账户、策略、资金及持仓，柜台快照在 10 秒内、EA 心跳在 30 秒内、同组报价在 5 秒内、EA 就绪文件在 12 秒内。使用柜台报价时间，禁止以推送发送时间替代。断线后先标为不可交易，重连后等待新快照。

## 发布、审计与回退

[高确信] 网关版本 `api-dc2e3a0e5bb8`，Netlify 版本 `6b1d1724c06140fcd60dc965`。三个执行终端分户重启，报价终端保持运行。三户均 VERIFIED，Windows 事件 4143 分别报告 `open=True close=True`。保留 127 份网站回测。新旧 EX5 同参数同窗口测试数据见[回归记录](../review/evidence/2026-12-12-owner-execution.csv)。原始成交策略与主动交易链路分开验收，Tester 不接收生产远程指令。

- [账户清单](../../mql5/deploy/accounts.json)固定批准 EX5、Tester 参数和 `owner_binding_id`。独立安装程序在 LIVE 另行注入账户锁、服务器锁、`InpEnableOwnerClose`、`InpEnableOwnerOpen` 与 `InpOwnerBindingId`。每户 `MQL5\Files\TradingX.Close` 为受限私有目录，仅 SYSTEM 与本机 Administrators 可访问。验收时核对 `ready` 和 `open.ready` 中的指纹。
- [网关配置](../../monitor/backend/deploy/appsettings.Operator.json)的 `Monitor.OwnerDesk.CloseInboxes` 兼容原配置名，按指纹映射三个独立终端。仅关闭手动开仓可设 `EnableMarketOpen=false` 并重启 API。清空映射后重启 API 禁用全部新远程交易。已经投递的指令不会因此撤销，必须对账。
- Windows 事件 4140–4143 记录对账、组合回撤、行情与交易通道状态，4144–4147 记录拒单、投递、终态和审计异常。按请求 ID 对照请求 JSON、`.reserved`、`pending`、`.claimed`、`.consumed` 或 `.open-consumed`、`.refused` 与 `.result`。持久防重在重启后保留。只有确认开仓或明确未发单才允许释放对应开仓锁。
- 旧网关为 `api-5c4973710111`，旧站点为 `6b1ce98c69ba5c5feef1516b`。终端回退资料在 `C:\MT5-Quant\TradingX\releases\wss-trade-20261212-01\baseline`。先关闭新远程指令，核对未决请求、持仓、挂单与风控状态，再通过[专户安装流程](owner-cash.md)逐户恢复旧清单和 EX5。不能用旧账本覆盖现有成交或回撤。

从仓库根目录使用 PowerShell 7、.NET 10 和 VS 2022 运行。线上脚本仅验证公开数据和鉴权拒绝路径。

```powershell
dotnet test ./monitor/backend/QuantMonitor.sln
npm --prefix ./monitor/frontend test
npm --prefix ./monitor/frontend run build
./native/TradingX.Stream/build.ps1
./mql5/tests/Test-TxOwnerOrders.ps1
$api = 'https://13-135-237-107.sslip.io'
./monitor/backend/deploy/Test-OwnerDesk.ps1 -Api $api
./monitor/backend/deploy/Test-OwnerStream.ps1 -Api $api -Origin 'https://trading-x-arena.netlify.app'
```

[低确信/需验证] 休市发布没有使用生产运营者凭据发交易请求，没有发送测试单。开市后需用真实会话核对成交、费用与滑点。Windows 本地测试使用签名 JWT、真实网关处理逻辑、临时目录和模拟柜台，不代表生产成交或时延。
