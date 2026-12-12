# 历史记录：S1/S2 黄金 EA

旧生产图表和账号绑定已退役，原任务已禁用。当前 [S1 / S2 原生 EA 与回测结果](../../mql5/research/gold-s1-s2/) 独立维护，未分配交易账号。下文仅记录旧部署，不能沿用其中的账号、任务或执行方式。现行入口见[现金策略手册](owner-cash.md)。

S1、S2 原来由 Python live runner（Windows 服务 `TradingXStrategyRunner`）下单。2026-12-12 01:20 UTC 两户空仓时，该服务已停止并禁用。现在每户只跑一个原生 MQL5 EA（TxCore），先 SHADOW，只有人工可以切 LIVE。

| Login | 终端目录 | EA | 图表 | Magic | 策略 id | Profile | 计划任务 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 500090 | `C:\MT5-Quant\S1-Trad` | TX_GoldS1_EA | XAUUSD. M30 | 20262101 | gold-s1-supertrend-ema | Strategy-500090 | TradingX-Strategy-500090 |
| 500091 | `C:\MT5-Quant\S2-XHS` | TX_GoldS2_EA | XAUUSD. H1 | 20262102 | gold-s2-xhs-ai | Strategy-500091 | TradingX-Strategy-500091 |

Server 为 `GoldenRiverHolding-Trade`，组为 `GR\Test\STP_TEST`。绑定写在 `mql5\deploy\accounts.json`，EA 参数写在 `mql5\deploy\gold-strategies.json`。策略 id 必须等于 EA 源码里的 `TX_STRATEGY_ID`；EA 源码入库后先跑一次 `Test-TxDeployManifest.ps1`，不一致会报错。

## GR 原生 EA 回测

[高确信] 用本机独立 MT5 Strategy Tester、GR 投资者只读登录、XAUUSD.、USD 10,000、1:500 和部署清单的默认仓位规则逐窗重跑。每窗权益重新从 10,000 开始。六份 MT5 HTML 的 EA 身份、品种、Magic、日期、币种、杠杆、初始资金及账户净损益已与 CSV 对账。回撤列采用 EA 跟踪的最大权益回撤。EX5 与有效输入的 SHA-256 保存在[六次测试记录](../review/evidence/2026-12-12-gold-native-tester.json)。

| 窗口与模型 | S1 平仓数 / 净损益 USD / 回撤 | S2 平仓数 / 净损益 USD / 回撤 |
| --- | ---: | ---: |
| 2025 全年，M1 OHLC | 102 / −11.68 / 20.34% | 343 / +6,071.11 / 14.34% |
| 2026 年 1–11 月，M1 OHLC | 83 / +4,778.00 / 13.39% | 286 / +10,640.30 / 21.68% |
| 2026 年 12 月 1–10 日，100% 真实 tick | 3 / +135.00 / 6.78% | 7 / −1,961.88 / 20.91% |

[高确信] S1 在 2025 年承担 20.34% 回撤后接近盈亏平衡。S2 的两段 OHLC 样本均有盈利，12 月逐笔窗口连续七笔亏损，净损失占测试初始资金的 19.62%。年度结果和短期逐笔结果使用不同窗口与报价模型，无法仅凭差异归因于 tick 模型。现有记录不足以据此批准提高风险额度或转入真实资金执行。

## 当前状态（2026-12-12 02:58 UTC）

- 两户已按下文流程装成 SHADOW（500090 于 02:43:30 UTC，500091 于 02:43:47 UTC，事件 4111）。心跳为 SHADOW、core 1.4.2，`real_account_unlocked`、`ea_algo_allowed` 为 false；watchdog 状态 OK；空仓，0 笔成交。
- 核准 EX5（main `6909c9d`，TxCore 1.4.2，MetaEditor 5.0.0.6388）：

  | EA | SHA-256 |
  | --- | --- |
  | TX_GoldS1_EA | `84BDC340163678E46DDD4914C0C4E7898875E443CB42E557A0AA2FD6D797DEEE` |
  | TX_GoldS2_EA | `6C65442226860BB2098C915611A800C8D929AC2B23313EA79988B2BFD6796BE8` |

- 启动配置：两户的配置原本都在终端的 `config` 目录里，已原样复制到 `C:\MT5-Quant\TradingX-Secrets`（只有 SYSTEM 和 Administrators 可读），不需要手工新建。
- Python runner 已于 02:46:44 UTC 退役（事件 4120）：服务注册已删除，`C:\MT5-Quant\Strategies` 归档到 `C:\MT5-Quant\Archive\python-runner-20261212_024644`（`Strategies.zip` 的 SHA-256 为 `B2F05E3D0A220CEC51C42B74E24DF5652B1E9E5107402D9837646191BC99A5E1`）。退役前在券商侧核对，两户均为 0 持仓、0 挂单。
- 两户 LIVE 的 `-WhatIf` 预演已通过（02:52 UTC）。是否、何时切 LIVE 由人工决定；S2 切 LIVE 前先给 TX-Host 换独立账号（见下文）。
- 策略库 API 把两户标为影子策略（`SHADOW_STRATEGY`，模拟），在策略库里各出现一次（`lib-20262101`、`lib-20262102`）。原来跟随 S1/S2 旧监控 id 的跟单任务今后只会收到平仓，要改为跟随这两个 id。

以下命令都在服务器上以 SYSTEM 执行（SSM Run Command）。其他账户运行会直接报错退出。

```powershell
$tools = 'C:\MT5-Quant\TradingX\mql5\tools'
```

## 准备

1. 发布：`Publish-TxLibrary.ps1 -Build` 之后，工具、manifest 和 EX5 都在 `C:\MT5-Quant\TradingX\mql5`。检查 manifest，结果必须是 0 error：

   ```powershell
   & "$tools\Test-TxDeployManifest.ps1"
   ```

2. 核准 EX5：评审通过后，记录两个 EX5 的 SHA-256、git 提交、TxCore 版本和 MetaEditor build。EX5 不能逐字节复现，以记录的哈希为准。

   ```powershell
   Get-FileHash 'C:\MT5-Quant\TradingX\mql5\Experts\TradingX\TX_GoldS*_EA.ex5' -Algorithm SHA256
   ```

3. 启动配置（含密码，只放在服务器上）。建一个只有 SYSTEM 和 Administrators 能读的目录：

   ```powershell
   $sec = 'C:\MT5-Quant\TradingX-Secrets'
   New-Item -ItemType Directory -Force $sec | Out-Null
   icacls $sec /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F'
   Copy-Item 'C:\MT5-Quant\S2-XHS\config\startup_500091.ini' "$sec\startup_500091.ini"
   icacls "$sec\startup_500091.ini" /reset
   ```

   500090 若已有启动配置，照样复制；没有的话，通过 RDP 用管理员身份打开记事本，直接在该目录新建 `startup_500090.ini`：

   ```ini
   [Common]
   Login=500090
   Password=（在服务器上手工输入）
   Server=GoldenRiverHolding-Trade
   ```

   密码不进仓库、不进日志，也不要写进 SSM 命令文本（命令文本会留在 SSM 历史里）。`Server` 必须写服务器名，不能写 IP，否则安装脚本会因与绑定不符而拒绝。安装脚本只读取 login 和 server，从不输出密码。

## 安装 SHADOW

先用 `-WhatIf` 看计划。它会做全部检查并列出步骤，但不动终端、文件和任务：

```powershell
$s1Hash = '<TX_GoldS1_EA.ex5 的核准 SHA-256>'
$s2Hash = '<TX_GoldS2_EA.ex5 的核准 SHA-256>'
& "$tools\Install-TxStrategyAccount.ps1" -Login 500090 -ExpectedHash $s1Hash -WhatIf
& "$tools\Install-TxStrategyAccount.ps1" -Login 500091 -ExpectedHash $s2Hash -WhatIf
```

没有报错再正式安装：

```powershell
& "$tools\Install-TxStrategyAccount.ps1" -Login 500090 -ExpectedHash $s1Hash -Reason '<说明>'
& "$tools\Install-TxStrategyAccount.ps1" -Login 500091 -ExpectedHash $s2Hash -Reason '<说明>'
```

脚本依次做这些事：

1. 检查：manifest 合法；EX5 哈希相符；启动配置只有 SYSTEM/Administrators 可读，且 login、server 与绑定一致；没有别的终端在报告这个 Magic。
2. 停机并加 hold；把 EX5 复制到终端的 `MQL5\Experts\TradingX-Approved`（普通目录，重编库不会替换正在运行的 EA）；生成单图表 profile，参数为 `InpRunMode=1`、`InpAllowLiveTrading=false`、`InpAllowedAccount=<login>`，EA 和终端两级 Algo 关闭。
3. 启动并等待 EA 心跳：账号、server、Magic、策略 id、品种、周期一致，`run_mode` 为 SHADOW，`real_account_unlocked` 和 `ea_algo_allowed` 为 false。
4. 注册 watchdog 任务（带 login、server、Magic、策略 id，不带 Algo 权限），写 `<终端>\tx_binding.json`，追加审计记录（`%ProgramData%\TradingX\tx_account_audit.jsonl`），写事件 4111。

任何一步失败，终端保持停机并带 hold，写事件 4112。

## 验证

```powershell
$magic = 20262101; $term = 'C:\MT5-Quant\S1-Trad'; $task = 'TradingX-Strategy-500090'
Get-Content "$env:APPDATA\MetaQuotes\Terminal\Common\Files\tx_strategy_$magic.json" -Raw | ConvertFrom-Json |
    Select-Object strategy_id,magic,login,server,symbol,timeframe,run_mode,real_account_unlocked,ea_algo_allowed,terminal_algo_allowed,updated_utc
Get-ScheduledTaskInfo -TaskName $task | Select-Object LastRunTime,LastTaskResult,NextRunTime
Get-Content "$term\Logs-Watchdog\tx_watchdog_status.json" -Raw
Get-Content "$term\tx_binding.json" -Raw
```

S2 把三个变量换成 20262102、`C:\MT5-Quant\S2-XHS`、`TradingX-Strategy-500091`。心跳应每 15 秒左右更新，状态文件应为 OK。Watchdog 的行为（心跳停了就重启；身份不符就暂停、告警，不再重启）见 `golden-river-forward.md` 的 Watchdog 一节。

SHADOW 期间对照原 Python 版本复核影子记录：Common\Files 里的 `tx_signals_<magic>.csv`、`tx_trades_<magic>.csv`，以及心跳里的 `total_trades`、`realized_pnl`。

## 切换 LIVE（只能由人工执行）

前提：

- 已有本账户、本 EX5 哈希的 SHADOW 安装且验证通过（脚本会检查 `tx_binding.json`）。
- 在 Manager 中确认该账户仍在 `GR\Test\STP_TEST`（测试金），且账户空仓。
- 旧 Python runner 已退役（见下文），保证同一账户不会有两个执行者。
- TX-Host 目前也用 500091 的启动配置登录。它的 21 个 EA 都是 SHADOW，不发单；`Deploy-TxHost.ps1 -Live` 遇到与专属账户相同的 login 会拒绝。最好在 S2 切 LIVE 前给 TX-Host 换一个独立账号。

```powershell
& "$tools\Install-TxStrategyAccount.ps1" -Login 500090 -ExpectedHash $s1Hash `
    -Live -AllowLiveTrading -ConfirmTestGroup 'GR\Test\STP_TEST' -ApprovedBy '<审批人>' -Reason '<工单或说明>' -WhatIf
```

确认计划后去掉 `-WhatIf` 再执行。缺任何一个开关、组名不符、没有 SHADOW 记录，脚本都会拒绝。LIVE 时参数为 `InpRunMode=2`、`InpAllowLiveTrading=true`、`InpAllowedAccount=<login>`，两级 Algo 打开，watchdog 重启时也带 Algo 权限。验证时心跳应为 `run_mode` LIVE、`real_account_unlocked` true、两级 Algo 都为 true；事件 4110 记录审批人和原因。

## 回滚

- LIVE 改回 SHADOW：不带 `-Live` 重新执行安装命令。心跳显示 EA 仍有持仓时脚本会拒绝，先平仓，或者先停机。
- 完全停下：

  ```powershell
  & "$tools\Stop-TxHost.ps1" -TerminalDir 'C:\MT5-Quant\S1-Trad' -Hold
  & "$tools\Install-TxHostTask.ps1" -TerminalDir 'C:\MT5-Quant\S1-Trad' -BaseConfig 'C:\MT5-Quant\TradingX-Secrets\startup_500090.ini' -TaskName 'TradingX-Strategy-500090' -Remove
  ```

  停机不会平仓，已在券商侧的持仓、挂单和 SL/TP 继续存在，要明确停机期间由谁管理。
- 换回旧版 EX5：用旧版的核准哈希和 `-Binary <旧 EX5 路径>` 重新安装（先 SHADOW）。

## 退役 Python runner

在两户 EA 都验证通过后执行（SHADOW 阶段、两户空仓时最合适，切 LIVE 之前完成）。脚本满足以下全部条件才会动手，否则以退出码 2 拒绝，什么都不改：

1. 服务 `TradingXStrategyRunner` 已停止，没有 `tradingx_live_strategy_runner` 进程。
2. 两个 EA 的心跳（magic 20262101、20262102）在 10 分钟内更新过，并分别来自 500090、500091 和正确的 server。
3. 两户都没有 magic 20262101 或 20262102 的持仓或挂单。检查方法：终端必须已在运行（脚本不会启动终端）；用 runner 原来的 Python（`C:\MT5-Quant\Monitor\python312\python.exe`，隔离模式）通过 MetaTrader5 包只读连接该终端，核对账户 login 和 server，再按 magic 过滤 `positions_get()` 和 `orders_get()`。查到任何一笔、账户不符，或者查询失败（缺包、连不上、超时），都拒绝。EA 心跳显示 LIVE 且有持仓时也拒绝。

```powershell
& "$tools\Uninstall-TxPythonRunner.ps1" -WhatIf
& "$tools\Uninstall-TxPythonRunner.ps1" -Confirm:$false
```

正式执行时，脚本建 `C:\MT5-Quant\Archive\python-runner-<UTC 时间>`（只有 SYSTEM 和 Administrators 可读），导出服务配置（`.reg` 和 `sc qc` 文本），把 `C:\MT5-Quant\Strategies` 打包成 `Strategies.zip` 并记录 SHA-256，核对文件数后把原目录移进归档，然后删除服务注册，写 `retirement.json`、审计记录和事件 4120。`QuantMonitor.Api.exe` 和 `python312` 不动，因为 QuantMonitorApi 网站服务用的是同一个程序。归档里有原 runner 的凭据配置，不再需要时由人工安全删除。

退役回滚：

```powershell
$a = 'C:\MT5-Quant\Archive\python-runner-<UTC 时间>'
Move-Item -LiteralPath "$a\Strategies" -Destination 'C:\MT5-Quant\Strategies'
icacls 'C:\MT5-Quant\Strategies' /reset /T /C /Q
$r = Get-Content "$a\retirement.json" -Raw | ConvertFrom-Json
New-Service -Name 'TradingXStrategyRunner' -BinaryPathName $r.service_path -StartupType Disabled
```

服务以 Disabled 状态恢复。原来的显示名、运行账户等见归档里的 `.txt`；若运行账户不是 LocalSystem，要按记录另行设置。重新启用前，先停掉对应的 EA 终端并加 hold。

## 注意

- `C:\MT5-Quant\S2-XHS` 承载 500091 的 S2 前向实例。`Invoke-TxBacktest.ps1` 会拒绝绑定账户的目录和已启动的终端。用 `New-TxTesterLab.ps1` 建立独立目录，并在该目录中运行 Strategy Tester。
- 账户锁的双重保证：TxCore 的 `InpAllowedAccount` 只比对 login，工具另外在安装时和 watchdog 中比对 server。
