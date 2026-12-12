# 自营现金策略生产手册

## 当前绑定

[高确信] 2026-12-12 14:52:43 AEDT，London 实例的账户 `988812497` 开始以 **LIVE** 运行 `TX_TrendPullback_EA`。Manager API 已核对账户和 `GR\Test\STP_TEST` 组。券商端返回 REAL，USD 账户杠杆为 1:500。策略通过 MT5 正常提交 broker 订单，账户本金与盈亏取券商账本。资金在 LP 一侧的处理属于券商运营配置。

| 用途 | 配置 |
| --- | --- |
| 执行 | `GoldenRiverHolding-Trade`，账户 988812497，XAUUSD. H1，Magic 20263230。单笔风险 0.25%，日损 1.5%，累计回撤阈值 8%。两级 Algo 权限开启 |
| 行情 | `C:\MT5-Quant\TX-Host` 使用已有 500091 连接，仅装载 MarketFeed，交易权限关闭。发布 42 个品种的合约信息及报价 |
| 离线基准 | `TX_EmaCross_EA`，Magic 20263010，XAUUSD. H1。由 `mql5/deploy/benchmark.json` 描述，仅在原生 Strategy Tester 运行 |

[高确信] 上线后两次心跳为 03:54:21 与 03:54:36 UTC。账户余额和净值均为 10,000 USD，唯一资金票据为 6416746，买卖成交、持仓与挂单均为零。两个 watchdog 的最新结果均为 0、状态 OK。这是启用时的快照。生产盈亏在真实成交后按券商记录更新。[上线验收](../review/evidence/2026-12-12-owner-cash-runtime.json)

## 构建与回测

[高确信] 生产 TxCore 为 1.5.0。复核的三份 TrendPullback 回测与服务器上装载的 EX5 字节一致。批准 SHA-256 为 `0E2010BDD40B3AB25ABE6F95BB55C419066414403D46E53300AFA0A2223F35DF`。不可变的批准构建位于 `C:\MT5-Quant\TradingX\approved\<SHA256>\TX_TrendPullback_EA.ex5`。回测与前向代码共用该批准构建，前向另行注入精确 login、server 与 LIVE 解锁输入。两套 EA 各复核 2025 全年、2026 年 1–11 月和 12 月 1–10 日，最后一窗的 MT5 报告均确认为 100% real ticks。网站已保留历史 113 份报告并追加 6 份。[回测、参数与原始 HTML 哈希](../review/evidence/2026-12-12-owner-cash-tester.csv)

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
    ExpectedHash = '0E2010BDD40B3AB25ABE6F95BB55C419066414403D46E53300AFA0A2223F35DF'
    Live = $true
    AllowLiveTrading = $true
    ConfirmTestGroup = 'GR\Test\STP_TEST'
    ApprovedBy = '<实际审批人>'
    Reason = '<变更单>'
}
& $tool @release -WhatIf
& $tool @release
```

## 退役审计

[高确信] 变更前 5 个券商账户各有且仅有一笔 10,000 USD 入金，各户均无买卖成交、持仓或挂单。原 26 个 Shadow 实例均已退出，原 13 笔持仓属于模拟账本。旧账本、图表、配置、任务定义、对账基线和最终验收证据存放在 London 的 `C:\MT5-Quant\Archive\owner-phase1-cash-150`。账户 988812498、988812499、500090、500091 的四份旧策略任务已禁用。旧账户保留余额和历史记录。当前两份运行任务为 `TradingX-Forward-988812497` 和 `TradingX-EA-Host`。
