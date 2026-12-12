# MT5 执行与研究

策略身份由服务器、账户、Magic、EA、品种和周期共同确定。正式终端的 EA 必须显式指定 LIVE、交易授权、账号和服务器；身份不符时初始化失败。已经启动的策略在 tick、timer 和交易回报入口继续检查账号身份。

| 文件 | 运行职责 |
| --- | --- |
| [TX_TrendPullback_EA](Experts/TradingX/TX_TrendPullback_EA.mq5) | 黄金 H1。EMA 20/100、慢线斜率和回调恢复确认，ATR 止损。通过独立 T 组专户执行。 |
| [TX_EmaCross_EA](Experts/TradingX/TX_EmaCross_EA.mq5) | 同品种 H1 趋势基准。使用独立 Tester 和记录在案的风险假设。 |
| [TX_MarketFeed_EA](Experts/TradingX/TX_MarketFeed_EA.mq5) | 输出报价和合约规格。此图表没有委托入口。 |

## 独立回测

在 Windows 上用投资者只读登录准备一个独立 portable tester。已有账户绑定的终端、正在运行的终端均不可用作回测目录。

```powershell
.\tools\New-TxTesterLab.ps1 -SourceTerminal <broker-terminal> -Destination <new-tester>
.\tools\Build-TxLibrary.ps1 -TerminalDir <new-tester>
.\tools\Invoke-TxBacktest.ps1 -TerminalDir <new-tester> -BaseConfig <investor-ini> `
    -Manifest .\deploy\forward-candidates.json -SymbolSuffix '.' -Leverage 500 `
    -From 2026.12.01 -To 2026.12.11 -Model 4 -RequireFullRealTicks
```

用 `deploy/benchmark.json` 复跑 EMA。核对 EX5 和有效输入的 SHA-256、终端 HTML 的日期、资金、杠杆、品种及期末损益。真实 tick 覆盖以报告实际文字为准。发布工具保留旧报告，并为不同版本建立独立记录。

## 生产与排障

[账户绑定](deploy/accounts.json)指定 profile、终端与计划任务。[生产运行记录](../docs/operations/owner-cash.md)给出安装和恢复流程。交易策略与报价服务各自使用 watchdog。核对心跳是否推进、两级 Algo 权限、券商挂单/持仓和风控锁。休市时最近报价时间可以停止推进。

部署专户前先执行 `Test-TxDeployManifest.ps1`。运营者应以真实账户对账及实际安装的 EX5 哈希验收。旧策略的资金、交易与决策记录见[审查档案](../docs/review/2026-12-12-ea-platform-upgrade.md)。
