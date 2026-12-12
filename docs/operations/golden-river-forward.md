# 历史记录：Golden River 三户前向实验

2026-12-12 已切换自营现金模式。当前唯一交易账户为 988812497。本文保留早期绑定与维护记录；执行生产运维请使用[现金策略手册](owner-cash.md)。

London 实例 `i-0ff33f8f70e98c4d0`，区域 `eu-west-2`。MT5 server 为 `GoldenRiverHolding-Trade`，组为 `GR\Test\STP_TEST`。MT5 上报账户类型为 REAL。运营方确认该组使用虚拟测试金、无真实 LP 敞口，并授权测试成交。三户均使用 USD、hedging 和 1:500 杠杆。Manager API 在启动终端前逐户核对了账户名称、组、余额、credit 和入金 deal。

| Login | EA | Magic | 图表 | 测试金 / 入金 deal |
| --- | --- | --- | --- | --- |
| 988812497 | TX_TrendPullback_EA | 20263230 | XAUUSD. H1 | USD 10,000 / 6416746 |
| 988812498 | TX_AsiaRangeFade_EA | 20263240 | EURUSD. M15 | USD 10,000 / 6416750 |
| 988812499 | TX_NyOrbRetest_EA | 20263250 | NAS100. M15 | USD 10,000 / 6416751 |

## 当前版本：TxCore 1.4.2，SHADOW（2026-12-12 02:45 UTC 起）

三户改用主库 `C:\MT5-Quant\TradingX\mql5` 编译的 EX5（main `6909c9d`，TxCore 1.4.2，MetaEditor 5.0.0.6388），用 `Install-TxStrategyAccount.ps1` 重装为 SHADOW：`InpRunMode=1`、`InpAllowLiveTrading=false`，EA 和终端两级 Algo 关闭，不发单。是否、何时切回 LIVE 由人工决定，命令见下文。

| EA | EX5 SHA-256 |
| --- | --- |
| TX_TrendPullback_EA | `AD3DEE5A11F16F9CA82BB118B7FA461328000FB524464BCE47A4F1729B90C08B` |
| TX_AsiaRangeFade_EA | `478E342D608A4C016C5C13D0E2F19C05A9B1B27B71E12D20F59AEA2C91F7EAF4` |
| TX_NyOrbRetest_EA | `BFA2A18729021FBDDC7155D850C03F0C2C8CBE07D085BF3C440E8CD74695280B` |

- 重装前：三户为 LIVE（1.4.1），空仓，零成交，净值 10,000，熔断未触发。
- 重装后（02:45–02:46 UTC，事件 4111）：心跳为 SHADOW、core 1.4.2，`real_account_unlocked` 和 `ea_algo_allowed` 为 false。`terminals\<login>\tx_binding.json` 记下了这次安装。
- 计划任务按 login、server、magic、策略 id 重新注册，改用主工具目录的 `Watch-TxHost.ps1`，不带 Algo 权限。02:50 UTC 手动触发一轮，结果均为 0，状态文件均为 OK。
- 02:52 UTC 对三户做了 LIVE 的 `-WhatIf` 预演，全部通过，审计日志没有新增记录。
- 策略库 API 把三户标为影子策略（`SHADOW_STRATEGY`，模拟）。生产配置 `StrategyLibrary.TestAccountLogins` 已列入三户，切 LIVE 后标为测试金。
- 研究目录里的 1.4.1 EX5 保留，但不再使用。

## 首次发布：TxCore 1.4.1，LIVE（2026-12-11）

| EA | EX5 SHA-256 |
| --- | --- |
| TX_TrendPullback_EA | `6D8A7C381F0BC465B3168AFD6D032EBC8AC22591D55F2409EEB2719DD04BF30A` |
| TX_AsiaRangeFade_EA | `3975B6E167AFCE8CEA42F3D1DC8C1EE3FE2560993BC0808ACE546F5EE88F986A` |
| TX_NyOrbRetest_EA | `78732A5D8CD9149407DFF0CBBB07010E37AE632CF41648ED71AA0704A3A408B5` |

悉尼时间 2026-12-12 04:04 左右（12-11 17:04 UTC）完成两次心跳采样。三户的时间戳均推进，每户各有一个进程、一张图表，实际 EX5 与表中哈希相符，运行状态为 LIVE、两级 Algo 均开启。三份独立任务均为 Ready，已核对启动与五分钟触发器。该时间点三户均为空仓、零平仓、已实现盈亏为零。主机可用物理内存为 876 MiB，总量 3,920 MiB。

04:08 再次读取 Windows Task Scheduler，三份 watchdog 首次周期执行的 `LastTaskResult` 均为 0，状态均恢复 Ready。三户启动临时文件已清理，启动凭据与终端 config 目录仅 SYSTEM/Administrators 有 Allow 权限。

## 2026-12-12 起的安全规则

工具和绑定只认主库这一份：`C:\MT5-Quant\TradingX\mql5\tools` 和 `C:\MT5-Quant\TradingX\mql5\deploy\accounts.json`，由 `Publish-TxLibrary.ps1` 发布。研究目录 `$root\mql5\tools` 里有 4 个旧版工具，其中 `Install-TxForwardAccount.ps1` 会无条件装成 LIVE。这 4 个工具（另外 3 个是 `Install-TxHostTask.ps1`、`Start-TxHost.ps1`、`Watch-TxHost.ps1`）已于 12-12 02:57 UTC 移到 `C:\MT5-Quant\Archive\research-tools-20261212_025726`，附 `SHA256SUMS.txt`，原处留有 `README-TOOLS-MOVED.txt`。研究目录里剩下的回测辅助脚本与主库相同。

- 账户绑定以 `mql5\deploy\accounts.json` 为准：login、server、组、终端目录、启动配置、profile、计划任务。EA 的品种、周期、Magic 和参数来自 `forward-candidates.json`。
- 安装默认 SHADOW：`InpRunMode=1`、`InpAllowLiveTrading=false`、`InpAllowedAccount=<login>`，EA 和终端两级 Algo 都关闭，不会发单。
- 只有人工同时给出 `-Live -AllowLiveTrading -ConfirmTestGroup <组> -ApprovedBy <审批人>` 才装成 LIVE。`-ConfirmTestGroup` 必须等于绑定里的组，且该组列在 `accounts.json` 的 `test_groups` 中。组名由操作人在 Manager 中核对后手工输入，脚本不查询 Manager。
- 先 SHADOW 后 LIVE：同一账户、同一 EX5 哈希必须先有一次验证通过的安装记录（`terminals\<login>\tx_binding.json`），否则拒绝 LIVE。
- 从 LIVE 改回 SHADOW 时，若心跳显示 EA 仍有持仓，安装脚本拒绝执行。先平仓，或用 `Stop-TxHost.ps1 -Hold` 停机。
- 安装、watchdog、启动和部署工具只在 SYSTEM（计划任务或 SSM）下运行，其他账户直接报错退出。`Install-TxHostTask.ps1` 也接受已提权的管理员。
- 账户锁同时比对 login 和 server：启动配置、心跳都必须与绑定一致。启动配置必须只有 SYSTEM 和 Administrators 能读，否则安装中止。脚本从不输出密码；`Start-TxHost.ps1` 生成的临时启动文件同样限制权限，终端起来后即删除。
- 每次安装（请求、通过、失败）追加一行到 `%ProgramData%\TradingX\tx_account_audit.jsonl`，含执行账户、时间、审批人和原因。通过或失败另写 Windows 应用程序日志，来源 `TradingX`：4110 LIVE 通过，4111 SHADOW 通过，4112 失败。

## 运行目录和绑定

服务器根目录为 `C:\MT5-Quant\TradingX-Research-20261212`。每户有独立的 `terminals\<login>`、启动配置 `broker-secrets\startup_<login>.ini`、图表 profile `Forward-<login>` 和 SYSTEM 计划任务 `TradingX-Forward-<login>`。服务器凭据目录仅 SYSTEM 和 Administrators 能读。机构操作端将凭据保存在当前 Windows 用户 DPAPI 加密的 `%LOCALAPPDATA%\TradingX\GoldenRiver-Research-20261212` 下。

在服务器 SYSTEM 上执行下列 PowerShell 命令。此示例选取黄金账号。切换账号时，须同时使用表中对应的 EA、Magic 和策略 id（`tx-trend-pullback`、`tx-asia-range-fade`、`tx-ny-orb-retest`）。

```powershell
$root = 'C:\MT5-Quant\TradingX-Research-20261212'
$tools = 'C:\MT5-Quant\TradingX\mql5\tools'
$login = 988812497
$magic = 20263230
$ea = 'TX_TrendPullback_EA'
$id = 'tx-trend-pullback'
$approvedHash = 'AD3DEE5A11F16F9CA82BB118B7FA461328000FB524464BCE47A4F1729B90C08B'   # 当前版本，见上表
$term = Join-Path $root "terminals\$login"
$ini = Join-Path $root "broker-secrets\startup_$login.ini"
$task = "TradingX-Forward-$login"
```

### 只读巡检

```powershell
Get-ScheduledTask -TaskName $task | Select-Object TaskName,State
Get-ScheduledTaskInfo -TaskName $task | Select-Object LastRunTime,LastTaskResult,NextRunTime
Get-CimInstance Win32_Process -Filter "Name='terminal64.exe'" |
    Where-Object ExecutablePath -eq "$term\terminal64.exe" | Select-Object ProcessId,ExecutablePath
$file = Join-Path $env:APPDATA "MetaQuotes\Terminal\Common\Files\tx_strategy_$magic.json"
Get-Item -LiteralPath $file | Select-Object Name,LastWriteTimeUtc
Get-Content -LiteralPath $file -Raw -Encoding UTF8 | ConvertFrom-Json |
    Select-Object strategy_id,magic,login,server,symbol,timeframe,run_mode,ea_algo_allowed,terminal_algo_allowed,updated_utc,quotes_fresh,halted,halt_reason,total_trades,realized_pnl
```

心跳由 EA 的 timer 产生。检查 `LastWriteTimeUtc` 是否持续推进，再检查 `quotes_fresh`、服务器时间、成交记录及券商对账。休市时心跳可以推进，报价可以停留在上个交易时段。单户日志、重启冷却、状态和告警文件都在 `terminals\<login>\Logs-Watchdog`：

```powershell
Get-Content -LiteralPath "$term\Logs-Watchdog\tx_watchdog_status.json" -Raw
Test-Path -LiteralPath "$term\Logs-Watchdog\tx_watchdog.alert.json"
Get-EventLog -LogName Application -Source TradingX -Newest 20 -ErrorAction SilentlyContinue |
    Select-Object TimeGenerated,EntryType,EventID,Message
```

### 停止、恢复与重放

```powershell
& "$tools\Stop-TxHost.ps1" -TerminalDir $term -Hold
& "$tools\Start-TxHost.ps1" -TerminalDir $term -BaseConfig $ini -ProfileName "Forward-$login"
```

停止命令关闭单户终端并阻止 watchdog 拉起。已在券商侧的持仓、挂单和已提交 SL/TP 继续存在。维护前核对持仓和挂单，并明确停机期间由谁管理敞口。恢复命令解除 hold（包括 watchdog 暂停留下的 hold）。上面是 SHADOW 账户的恢复命令；LIVE 账户加 `-AllowAlgoTrading`。恢复后按上节核对新心跳。

需要重装同一版本或换成经批准的版本时，用发布记录中的 SHA-256 替换 `$approvedHash`。`Install-TxForwardAccount.ps1` 默认安装 `accounts.json` 里登记的 EX5（主库编译产物）；要装别处的 EX5，用 `-Binary` 指定。重放不创建账户或入金。先加 `-WhatIf` 看计划：它只做检查并列出步骤，不动终端、文件和任务。

```powershell
& "$tools\Install-TxForwardAccount.ps1" -Login $login -ExpertName $ea -ExpectedHash $approvedHash -WhatIf
& "$tools\Install-TxForwardAccount.ps1" -Login $login -ExpertName $ea -ExpectedHash $approvedHash
```

不带开关装成 SHADOW。脚本核对 manifest、EX5 哈希、启动配置的权限、login/server 和 Magic 归属，通过后暂停 watchdog，停机安装 EX5 和单 EA profile。启动后核对账号、server、Magic、策略 ID、品种、周期、运行模式和 Algo 权限，再注册任务并写 `tx_binding.json`。写入新版本以后安装失败时，本户停机并保留 hold。

SHADOW 验证通过、复核影子记录后，由人工切 LIVE：

```powershell
& "$tools\Install-TxForwardAccount.ps1" -Login $login -ExpertName $ea -ExpectedHash $approvedHash `
    -Live -AllowLiveTrading -ConfirmTestGroup 'GR\Test\STP_TEST' -ApprovedBy '<审批人>' -Reason '<工单或说明>'
```

三户在 12-12 完成 SHADOW 安装。TxCore 1.4.2 按 Magic 共用状态文件，切换模式后重新从零建立该模式的风险记录。运维切换必须走主库的安装器，先用 `-WhatIf` 读取实际检查结果。切换窗口内暂停外部人工下单和其他交易客户端，这些客户端能在 broker 查询结束后独立改变账户敞口。

- 安装器在更改终端前核对绑定、当前模式、Magic、策略 ID、品种、周期，要求心跳文件与 EA 的 `updated_utc` 都在最近 120 秒；休市时由 EA timer 写出的心跳有效。`halted`、`day_blocked`、SHADOW 或 LIVE 持仓、保存账本中的未平仓记录都会阻止切换。
- 安装器经本户正在运行的 portable MT5，用只读 Python API 确认已连接且账户全户无持仓、无挂单，包括其他 Magic 和人工单。查询不完整、身份不符或拒绝时继续沿用原运行态。
- 终端正常退出后，安装器再次核对退出时写入的心跳与状态文件。出现新仓位、触发风控或未确认写盘时，安装器保留原 profile，按原模式请求重启并在 `tx_account_audit.jsonl` 记录结果。此时应核实原 EA 的恢复心跳，再处理敞口或风险事件。

## Watchdog

每户任务每五分钟检查本户的 `tx_strategy_<magic>.json`。login、server、magic 一致才算存活；任务带 `-StrategyId` 时还核对策略 id。SHADOW 任务（没有 `-AllowAlgoTrading`）看到心跳报告 LIVE，也算不一致。

- 心跳超过 10 分钟不更新：重启终端，30 分钟内最多一次（与以前相同）。
- 身份不一致，或启动配置登录的不是绑定账户：不再重启。Watchdog 写 hold 文件暂停本户；绑定为 LIVE 或心跳报告 LIVE 时同时关闭终端。另写 `Logs-Watchdog\tx_watchdog.alert.json` 和事件 4101（错误）。之后任务每次以结果 3 退出，直到有人处理。
- 每次检查的结论写在 `Logs-Watchdog\tx_watchdog_status.json`（OK、STARTING、STARTED、RESTARTED、STALE_COOLDOWN、HOLD、PAUSED_IDENTITY、ERROR）。重启写事件 4102，脚本出错写 4103。
- TX-Host 的 watchdog 只看 `library.json` 里的 Magic，并核对 TX-Host 自己的 login，三户的心跳不会再掩盖 TX-Host 卡死。

暂停后：读 alert 文件和心跳里的 login、server、strategy_id，查明原因并修正，再用上文的恢复命令启动，它会解除 hold。

安装脚本注册任务时已带上 login、server、magic 和策略 id。只想重新注册任务、不碰终端时，用下面的命令。三户目前是 SHADOW，不带 `-AllowAlgoTrading`；LIVE 账户要带上：

```powershell
& "$tools\Install-TxHostTask.ps1" -TerminalDir $term -BaseConfig $ini -ProfileName "Forward-$login" -TaskName $task `
    -Magic $magic -Login $login -Server 'GoldenRiverHolding-Trade' -StrategyId $id
```
