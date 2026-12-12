# 自营现金策略生产手册

## 当前绑定

三个专户已开放 [WSS 市价开仓及按票全平](owner-stream.md)。账户切换或重装前须检查未决交易。

[高确信] 2026-12-12，London 实例运行三个独立 **LIVE** 账户。Manager API 已核对账户和 `GR\Test\STP_TEST` 组。券商端返回 REAL，USD 账户杠杆为 1:500。策略通过 MT5 正常提交 broker 订单，账户本金与盈亏取券商账本。资金在 LP 一侧的处理属于券商运营配置。

| 账户 | 交易品种 | EA | Magic | 原入金 deal | 启用验收 UTC |
| --- | --- | --- | --- | --- | --- |
| 988812497 | XAUUSD. H1 | `TX_TrendPullback_EA` | 20263230 | 6416746 | 03:52:43 |
| 988812498 | US30. H1 | `TX_DivDowMorning_EA` | 20263418 | 6416750 | 05:24:50 |
| 988812499 | NAS100. H1 | `TX_DivMondayNas_EA` | 20263423 | 6416751 | 05:25:36 |

| 用途 | 配置 |
| --- | --- |
| 执行 | `GoldenRiverHolding-Trade`，每个账户配置本金 10,000 USD。单笔风险 0.25%，日损 1.5%，累计回撤阈值 8%。两级 Algo 权限开启。风险阈值按各户独立计算，不能保证跳空时的最大损失 |
| 行情 | `C:\MT5-Quant\TX-Host` 使用已有 500091 连接，仅装载 MarketFeed，交易权限关闭。发布 42 个品种的合约信息及报价 |
| 离线基准 | `TX_EmaCross_EA`，Magic 20263010，XAUUSD. H1。由 `mql5/deploy/benchmark.json` 描述，仅在原生 Strategy Tester 运行 |

[高确信] [黄金首次验收](../review/evidence/2026-12-12-owner-cash-runtime.json)和[两个股指账户上线验收](../review/evidence/2026-12-12-diversified-runtime.json)记录各户初始余额、净值、成交和心跳。股指账户沿用原有入金，未新增资金或强制下单。休市时仅可验证进程、账户和授权，首笔真实成交后才能核对执行价差、滑点及费用。

## 构建与回测

[高确信] 两个股指策略各追加 2024、2025、2026 年 1–11 月及 12 月 1–10 日四个窗口，共保留 127 份报告。两个 2026 年 1–11 月窗口的 History Quality 均为 97%。12 月短窗口的 100% real ticks 是该窗口内的 tick 覆盖口径，US30. 有 6 笔、NAS100. 无成交。见[股指报告及哈希](../review/evidence/2026-12-12-diversified-tester.csv)。

安装程序核对 EX5 和 `tester_inputs_sha256`。后者按 Tester 输入包含 Magic、交易模式、资金及策略参数，不包含安装时注入的交易许可、账户与服务器锁。新图表与 Tester 均显式关闭 `InpShowHud`。WSS 版本还会在专户安装时注入执行权限与绑定指纹，策略交易参数不变。

[高确信] 生产 TxCore 为 1.5.0。WSS 上线前的三份 TrendPullback 回测使用旧版 EX5。旧版 SHA-256 为 `0E2010BDD40B3AB25ABE6F95BB55C419066414403D46E53300AFA0A2223F35DF`。不可变的批准构建位于 `C:\MT5-Quant\TradingX\approved\<SHA256>\TX_TrendPullback_EA.ex5`。回测与前向代码共用该批准构建，前向另行注入精确 login、server 与 LIVE 解锁输入。两套 EA 各复核 2025 全年、2026 年 1–11 月和 12 月 1–10 日，最后一窗的 MT5 报告均确认为 100% real ticks。网站已保留历史 113 份报告并追加 6 份。[回测、参数与原始 HTML 哈希](../review/evidence/2026-12-12-owner-cash-tester.csv)

[高确信] 本次三个执行终端均已换用支持主动交易的 EX5。新旧版本在 2026-10-01 至 2026-12-11 的自动交易回归测试中，交易数、净收益和回撤相同。[本次 EX5 哈希及回归记录](../review/evidence/2026-12-12-owner-execution.csv)

## 发布与停用

1. 以 `mql5/deploy/accounts.json` 确定唯一允许执行的账户。先在隔离 Tester 复跑 EX5，并核对交易逻辑、风险输入与 SHA-256。将批准文件存入绑定记录列出的不可变路径。生产工具根目录为 `C:\MT5-Quant\TradingX\mql5\tools`。
2. 在 London 以 SYSTEM 运行下方命令。首次接入须已有使用目标账户登录的独立终端，以便只读验证券商身份、全户持仓和挂单。维护既有绑定时须确认心跳、账户和服务器、日损与熔断锁，并在停机后再验 EA 的持久状态。模式转换时原有模拟账本移到独立归档。
3. 核查 `tx_binding.json`、生产 EX5 SHA-256、图表 `InpAllowedServer` 与 `InpAllowedAccount`、两级 Algo、两个时间递增的心跳、broker 持仓/挂单/成交，以及计划任务状态。账户运行时依赖服务器 API、终端连接和新报价；休市期间定时心跳可以正常推进。
4. 停止 EA 请使用 `Stop-TxHost.ps1 -TerminalDir <绑定目录> -Hold`，并按运维窗口核查 broker 敞口。已存在的券商持仓、订单和 SL/TP 须继续跟踪。需要长期退役时禁用对应注册任务并将图表、交易日志及绑定移入限制访问的审计归档。恢复应安装已回测、已批准的构建，并按第三步验收。

```powershell
$tool = 'C:\MT5-Quant\TradingX\mql5\tools\Install-TxStrategyAccount.ps1'
$release = @{
    Login = 988812497
    ExpertName = 'TX_TrendPullback_EA'
    ExpectedHash = '108A46399DCD9E8A04BE7ACCC0D2D1BF9E6E9D1A812282C3A89C6FDAA048E266'
    Live = $true
    AllowLiveTrading = $true
    ConfirmTestGroup = 'GR\Test\STP_TEST'
    ApprovedBy = '<实际审批人>'
    Reason = '<变更单>'
}
& $tool @release -WhatIf
if ($LASTEXITCODE -ne 0) { throw 'Installer checks failed' }
& $tool @release
```

## 退役审计

[高确信] 首轮退役的 26 个模拟实例及其 13 笔模拟持仓归档在 London 的 `C:\MT5-Quant\Archive\owner-phase1-cash-150`。988812498、988812499 的旧任务已由新策略的独立 watchdog 替换。500090 和 500091 的旧策略任务保持禁用。生产运行三个 `TradingX-Forward-<login>` 任务及行情任务 `TradingX-EA-Host`。

已归档且只有一笔初始资金流水的闲置账户，先用 Manager 核对组别、权限和入金 deal，再以 SYSTEM 调用 `Initialize-TxRetiredAccount.ps1`。传入 `-Login`、`-InitialFundingDeal`、`-ExpectedHash`、`-ExpectedInputsHash`、`-RetirementDir`、`-ConfirmTestGroup` 和 `-ApprovedBy`。先用 `-WhatIf` 验证旧 marker、归档账本和新构建，再运行空白图表预检。预检显式设置 `Enabled=0` 和 `AllowLiveTrading=0`，验证终端已禁止交易、资金流水、全户零敞口与合约权限。通过后仍需执行正式安装。失败时保留 hold、审计记录和原始归档。已有 LIVE 绑定禁止走此路径。
