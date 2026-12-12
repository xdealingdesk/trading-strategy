# 12-12 修复改动核查

- 对象：基于 main `cdba8db` 的未提交改动（88 个已跟踪文件、18 个新文件），用来修 `2026-12-12-strategy-execution-product-review.md` 里的问题。
- 方法：后端、MQL5 与部署工具、策略逻辑与 Pine、Python 与前端，分四路只读审查；编译、测试；服务器只读检查（12-11 18:10 UTC）。
- 结论：方向对，但没改完，其中一部分已经带着新问题上了生产。

## 验证结果

| 项 | 结果 |
| --- | --- |
| MQL5 编译（MetaEditor 5.0.0.6380，26 个入口） | 全部通过，0 错误，0 警告 |
| 后端 `dotnet test` | 71/71 通过（原有 61 + 新增 10） |
| 后端探针测试（只在临时副本里） | 5 个缺陷全部复现 |
| Bridge 测试 | 13/13 通过（已排除同名包遮蔽） |
| 前端 `tsc -b`、`pnpm build` | 通过 |

## 生产现状（12-11 18:10 UTC）

- 后端运行的是 `api-a49a4d77a5ba`（16:57 UTC 部署）。它来自未提交的代码，GitHub 上没有对应版本。管理员配置还在；公开策略从 4 个增加到 10 个；`/health` 现在需要登录。
- 服务器上的 Python runner 与工作区版本逐字节相同，17:54 UTC 部署。17:47 前后曾反复崩溃重启（`validate_worker_isolation` 报 AttributeError）。现在 supervisor 拉起两个 worker：s1 用账户 500090，s2 用账户 500091，各自连一个终端。检查时两户都空仓。
- 终端情况：
  - TX-Host：策略库 21 个实例，SHADOW；
  - 3 个前向测试户：988812497/8/9，TxCore 1.4.1，按运维文档为 LIVE；
  - S1-Trad、S2-XHS。
- 主机内存 3.9 GB，可用约 1 GB；每个终端约占 105–135 MB。

## 必须修：已在生产上的

**Python runner（S1/S2，`strategies/tradingx_live_strategy_runner.py`）**
1. 初始同步默认开启（:661、:814-815、:826-831）。每次启动或重启都会按当前状态开仓，S1 不等翻转。
2. 处理过的 bar 不持久化，也不检查时效（:715-716、:777）。重启后会重做上一根 bar；如果原仓已被 SL/TP 平掉，会再开一次。
3. 同一根 bar 上反手（:804），Pine 在这种情况下不反手。
4. 交易时段写死为 UTC，不处理夏令时（:108-142）。必须在 2027-03-14 美国夏令时开始前修好。
5. S2 的时段默认值沿用了 S1（:117、:119、:138），也没有"周五停止开仓"参数（:140-141）。
6. `positions_get` 失败时当作空仓处理（:168-170），可能重复开仓；成交历史读取失败时，当日亏损按 0 算（:176）。
7. 不检查下单结果（:819-843）。订单被拒，仍记为已开仓。
8. 进程管理：
   - worker 的输出没有人采集（:973-975；`StrategyRunnerServiceHost.cs:37-51`）；
   - 没有单实例锁，新旧 worker 可能同时给同一个账户下单；
   - 隔离检查只看终端路径（:882-896），不查 login 和 magic 是否重复。

**后端（`api-a49a4d77a5ba`）**
9. 回撤峰值写入前不检查快照是否完整，而数据库里的峰值只升不降（`DrawdownWatermarks.cs:43-48`）。登录失败或持仓查询失败产生的快照都会写进去，假回撤永久留在库里（`RealMt5BridgeDataSource.cs:484,559`；`LiveMt5ManagerDataSource.cs:848-891,1022`）。另外，每 15 分钟重拉 180 天成交，也会写出假回撤（:807-822）。
10. 首页的"今日已实现 / 今日总额"仍是旧口径（`QuantMetricsEngine.cs:306-307`）。日初权益取当日第一次观测（`DrawdownWatermarks.cs:52-56`），如果那次登录失败，日初权益会是 1.0。
11. 跟单数据源在第一轮快照不完整时也标记为已初始化（`StrategyFeedService.cs:159`），下一轮会把老仓当作新开仓推给跟单者。
12. 账户池读文件或解密失败时，会清空整个账户池，或把密码写成空（`Mt5AccountPoolStore.cs:215-218,265-267`）。

**MQL5 与部署工具**
13. TxCore 1.4.1 等待下单回报时没有超时（`TxCore.mqh:1234-1244`）。订单状态一直查不到时，开仓和平仓（包括 kill switch 和日终强平，:1378）都会卡住，直到 EA 重启。3 个前向测试户用的就是 1.4.1。
14. TX-Host 看门狗失效（`Watch-TxHost.ps1:79`）。它取 Common\Files 下任意 `tx_strategy_*.json` 的最新修改时间，而前向终端每 15 秒写一次，所以主宿主挂死也判断不出来。

## 必须修：尚未上线的

- **Bridge**：
  - 名字带 XAU/GOLD/GC1! 的品种一律换成默认黄金（`models.py:111-112`），实测 `OANDA:XAUEUR`、`NYSE:GOLD` 都被当作 XAUUSD 下单。`allowed_symbols` 默认为空，即全部放行（:33）。
  - `allow_naked_orders` 是没有代码读取的字段（:32），不带止损的单照样发出。
  - `/health` 不需要认证，会返回登录号、账户类型、报价和持仓数（`hub.py:161-186`）。`/ws/stream` 不校验 Origin。URL 里的 token 仍被接受（:88、:259-260）。通过不加转发头的端口转发访问，可以绕过认证。
  - 包名 `tradingview_mcp` 与旁边的仓库冲突，运行时加载的是旧代码，这次的修复实际没有生效。
- **三端一致性**：
  - 平仓的那根 bar 上，Pine 不反手，EA 和 Python 会反手。涉及：Pine S1:90,99、S2:199；EA S1:585-627、S2:778-825；runner:781-843。
  - 夏令时期间，S1 约 22:30、S2 约 22:00 才平仓，都跨过了换日。假日提前收盘也没有处理。
  - 周五的时间三端不一致：

    | | Pine | EA | Python |
    | --- | --- | --- | --- |
    | S1 平仓 | 20:30 | 20:45 | 20:45 |
    | S2 停止开仓 / 平仓 | 18:00 / 20:00 | 19:00 / 20:30 | 19:00 / 20:45 |
- **前端**：`invoke('UnwatchSymbol', prev)`（`useLiveHub.ts:225`）与后端的无参方法（`StrategyMonitorHub.cs:91`）对不上，调用会被拒，离开页面后在线人数不减。
- **RealMt5 模式（生产没用）**：
  - poller 用最新 tick 估算服务器时差（`mt5_real_poller.py:291-316`），旧报价会被当成新的，而且这个估计值优先于 EA 提供的值（`RealMt5BridgeDataSource.cs:67-68,434`）。
  - 多账户时 poller 300 秒才轮一次，但 C# 超过 120 秒就判为过期。
- **文档**：
  - README 的业绩表来自修改前的 Pine；README:17 说成交早于换日，这只在冬令时成立；README:3、:32-33 仍说 S1/S2 以 EA 部署。
  - 12-11 审阅文档有两处错误：:205 说每笔风险 1%，代码默认是 0.50%；:237 说回撤相对入金，代码实际按峰值净值计算。

## 只修了一部分

- **后端**：
  - 30 日收益有两种口径，却在同一个榜单里排序（`LibraryArenaSources.cs:85` 与 `StrategyFeedService.cs:386-404`）。
  - 部分平仓只处理了减仓。没有报价时，减仓直接丢弃；小于最小手数的减仓永久丢弃（`TradingEngine.Lifecycle.cs:103,111-115`）。
  - 实盘标签有两条路径，判断方法不同：
    - 监控路径：REAL 账户只要组名含 test，就标成测试策略；
    - 库策略路径：靠 `TestAccountLogins` 判断，但仓库里没有这项配置。

    结果是前向测试的 3 户可能被标成真钱实盘，需要在生产上核实。
  - 币种读不到时回退为 USD；持仓浮盈和成交的已实现盈亏没有换算成美元。
  - "不过夜"规则：没有交易也判为合规。
- **TxCore**：
  - 待确认订单不持久化；EA 重启或离线期间发生的成交不会补记；signals 文件没有成交 ID。
  - 回测的浮动盈亏不扣平仓佣金，影子模式漏算整笔往返佣金。
  - LIVE→SHADOW→LIVE 切换一轮，熔断和 kill switch 状态都会被清掉。
- **日报**：同一策略内的正负 swap 仍会相互抵消；没有新鲜度检查，3 天前的遥测也判为正常。

## 已修好

- **后端**：
  - 单策略今日盈亏改为扣除出入金（`QuantMetricsEngine.cs:79-106`）。
  - "已实现"的口径改对了。
  - 成交重建修好了（`TradeReconstructor.cs:83-259`）。
  - 测试夹具加进了白名单（`.gitignore:15`），提交时要 `git add`。
  - 转发头（ForwardedHeaders）只信任本机回环地址，配置正确。
- **TxCore**：
  - 拒绝在净额账户上实盘运行。
  - 手数按修正后的止损重新计算。
  - 日亏熔断状态持久化。
  - 单次运行内，以成交回报为准发出 OPEN/CLOSE。
- **Bridge**：
  - 风控检查移到了平反向仓之前。
  - 平仓结果会被核对。
  - 失败的 CLOSE 可以用同一 event_id 重投。
  - 发单前先写记录。
- **Pine**：S1 的灾难止损生效；S2 下单数量乘以波动倍率；S2 在入场 bar 上同时挂 SL/TP。
- **Python runner**：
  - S1 翻转时要求 EMA 趋势一致。
  - S2 波动倍率的方向改对了。
  - SL/TP 随订单一起发送。
  - 每轮都核对 login、server 和 trade_mode。
  - 改为一户一个 worker。
- **3 个新 EA**：交易逻辑没有发现硬伤，不会用到未收盘的 bar，止损止盈和手数计算都正确。

## 建议

- **前向部署工具**：
  - 工具无条件打开实盘开关（`Install-TxForwardAccount.ps1:43`），这些账户是否属于测试组只靠人工核对。
  - 账户锁只比对 login，不比对 server。
  - 账户身份对不上时，看门狗应该暂停并告警，而不是每 30 分钟带着交易权限重启。
  - 部署工具应强制以 SYSTEM 身份运行。
- **发布记录**：EX5 编译结果不可复现，所以核准哈希应同时记录 commit、TxCore 版本和 MetaEditor build，并把 EX5 文件本身归档。导出的回测数据要带上框架版本，不要和 1.3.1 的结果混在一起。
- **研究文档**：
  - 没有样本外数据，样本也少（EURUSD 23 个月只有 3 笔）。
  - 佣金按 0 计，用的是 1 分钟 OHLC，不是真实 tick。
  - 12 月以来只成交了 3 笔，有成交的两个策略都亏损。
  - 标题建议从"收益验收"改为"回测筛选与前向观察"。
- **Python runner**：
  - 触发 REAL 锁后什么都不记录，没有影子模式。
  - strategy 字段只要不是 S1 就按 S2 运行。
  - D1 数据不足时默认看多，应改为不交易。
  - 应删除 `--sequential` 模式。

## 处理结果：12-12 部署

上述问题由 main `6909c9d` 处理：所有策略改为 TxCore 上的 MQL5 EA，Python runner 退役；同时改了部署工具、后端、Bridge 和文档。各项改动见该提交的说明。12-12 02:30–02:58 UTC 部署到生产。

| 部分 | 做了什么 | 核验 |
| --- | --- | --- |
| 后端 | 换成 `api-6909c9d`，只替换了 4 个变化的文件。配置沿用 `api-a49a4d77a5ba`，只把 `StrategyLibrary.TestAccountLogins` 补成 5 户。部署前备份数据库到 `C:\MT5-Quant\Monitor\backup\before-api-6909c9d_20261212-023427`；旧版本目录保留，可以回滚 | 健康检查 OK，`mt5Connected` 为 true；策略库 26 个策略全部在线；147 条旧回撤峰值按设计作废后重建 |
| 前端 | Netlify 生产部署 `6b1cb30b8a047e6b4f4b05df` | 首页和策略库页面正常；对 API 的请求都返回 200，控制台无错误；S1、S2 各出现一次 |
| TX-Host | `Publish-TxLibrary -Build`，24 个 EA 全部编译；`Deploy-TxHost` 部署为 SHADOW | 22/22 个 EA 加载，watchdog 状态 OK |
| S1/S2 | `Install-TxStrategyAccount` 装成 SHADOW（TX_GoldS1_EA、TX_GoldS2_EA） | 心跳、计划任务、状态文件正常；LIVE 的 `-WhatIf` 预演通过 |
| 前向 3 户 | 由 1.4.1 LIVE 重装为 1.4.2 SHADOW，重装前空仓 | 同上 |
| Python runner | `Uninstall-TxPythonRunner` 退役，归档到 `C:\MT5-Quant\Archive\python-runner-20261212_024644` | 服务注册已删除；退役前在券商侧核对，两户均为 0 持仓、0 挂单 |

5 个专属账户的核准哈希记录在 `docs/operations/gold-s1-s2-ea.md` 和 `docs/operations/golden-river-forward.md`。

部署中发现 3 个工具问题，已修复，修复已发布到服务器：

- `Write-TxJsonFile` 在 Windows PowerShell 5.1 下无法覆盖已有文件：`File.Replace` 的备份路径收到的是空字符串，不是 null。后果有两个：
  - watchdog 状态文件写不进去；
  - 再次写 `tx_binding.json` 会失败。例如 SHADOW 之后切 LIVE 时，终端已按 LIVE 启动，脚本才报错。

  现在改为传 `NullString`。用回归脚本在 5.1 下验证：旧代码复现报错，新代码通过；服务器上 6 个 watchdog 的状态文件都已正常写出。
- `Publish-TxLibrary` 解压时保留了工作站的本地时间（悉尼，UTC+11），服务器上的源码和 EX5 时间戳落在"未来"。结果 `Build-TxLibrary` 把编译成功的 3 个前向 EA 误报为失败。现在解压后把修改时间设为当前时间。
- 研究目录里还留着旧版 `Install-TxForwardAccount.ps1`（会无条件装成 LIVE）等 4 个工具，运维文档也指向那里。这 4 个工具已移入归档。主库的同名包装脚本改为默认使用 `accounts.json` 登记的 EX5，不再默认使用研究目录里的 1.4.1 版本。

还没做的：

- 5 个专属账户都是 SHADOW，切 LIVE 由人工执行。
- S2 和 TX-Host 共用账户 500091。S2 切 LIVE 前要给 TX-Host 换一个独立账户，否则 `Deploy-TxHost -Live` 会拒绝。
- `S2-XHS` 还兼作回测终端，跑回测会停掉 S2 的 EA。
- 跟随 S1/S2 旧监控 id 的跟单任务要改为跟随 `lib-20262101` / `lib-20262102`。
- RealMt5 exporter 和 service 的 EX5 仍在 TX-Host、S1-Trad、S2-XHS 的目录里。目前都没有运行，`tradingx_live_quotes.json` 只由 MarketFeed 写；一旦启用，会用另一种格式覆盖这个文件。
- 主机内存余量小：6 个终端运行时，可用内存约 800 MB（总量 3.9 GB）。
