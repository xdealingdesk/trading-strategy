# Trading X 策略、交易执行与产品审查

审查日期为 2026-12-12（Sydney），交易代码及测试基线为 `83ccb19`。审查期间 HEAD 更新至 `803e50b`，差异仅涉及前端字体打包，已按新提交重新构建。本报告覆盖 S1/S2 的 Pine、Python、原生 EA，策略库共用的 TxCore、MT5 Bridge、回测发布链，以及 Monitor 到 Arena 模拟跟单的关键路径。部署清单包含 18 个库策略、21 个交易实例，另有 1 个行情实例。对共同框架做了贯穿审查，策略规则重点抽查 S1、S2、Grid、Martingale 和 EMA。[策略清单](../../mql5/deploy/library.json#L9)

## 发布判断

| 使用场景 | 当前判断 | 直接影响 |
|---|---|---|
| 自动交易真实账户 | [高确信] 暂缓启用受影响的执行路径 | 错品种、失去 SL、反手平仓失败后继续开仓均有具体代码路径。其中多项已用本地替身复现。 |
| 策略研究与内部 Shadow | [高确信] 可继续采集信号与报价，历史成绩须按具体引擎解释 | S1 的 Python 信号与 Pine 不一致。S2 的仓位及首根 K 线保护不同。策略库 Shadow 报告遗漏期末浮盈亏。 |
| 对外战绩、排名、模拟跟单 | [高确信] 暂缓以当前指标给用户排序、推荐或宣称验证通过 | 注资会抬高 30 日收益，跨日持仓可令今日盈亏方向相反，一次持仓查询失败可能触发模拟跟随者平仓。 |

P0 表示在对应路径获得真实交易权限前应解决。P1 表示会改变策略评估、风险决策或已对用户承诺的功能。下文的确信度针对代码行为。没有用账户凭据、生产日志或经纪商结单认定任何线上事故。

## 一、真实交易路径的四个发布阻断

### E1 · P0 [高确信] Python runner 的账户隔离和 REAL 授权没有覆盖服务入口

Windows 服务传入 `--supervise`。CLI 识别该参数，却在没有 `--worker` 时一律调用 `run_sequential_all`。离线替换两个入口后实测，独立 supervisor 被调用 0 次，单终端循环被调用 1 次。该循环固定使用第一项的终端路径，只用缓存的 login 决定是否切号。取到 `account_info()` 后直接评估策略，没有比对实际 server、login 和账户资金模式，也没有原生 EA 的 REAL 显式开关。相同 login 存在于不同服务器，或共享终端被其他程序切号时，目标账户与下单账户可以分离。需交易权限和有效信号才会形成真实订单。[服务启动](https://github.com/xdealingdesk/trading-strategy/blob/cdba8db/monitor/backend/src/QuantMonitor.Api/Services/StrategyRunnerServiceHost.cs#L36) · [CLI 分派](https://github.com/xdealingdesk/trading-strategy/blob/cdba8db/strategies/tradingx_live_strategy_runner.py#L948) · [账户选择](https://github.com/xdealingdesk/trading-strategy/blob/cdba8db/strategies/tradingx_live_strategy_runner.py#L811)

**验收**　每个执行实例绑定明确的 environment、server、account、terminal。逐笔验证会话身份。用两个同 login 不同 server 的账户替身、一次外部切号和一个未授权 REAL 账户回放，三种情况均应产生零笔发送，并留下可识别的拒单原因。

### E2 · P0 [高确信] Bridge 会换品种，也会在价格跳动后去掉保护单

- **品种解析**　首选 broker symbol 找不到时，候选列表会继续尝试 XAUUSD、XAUUSD.a、GOLD，后续送单采用解析结果。在仅提供 XAUUSD 的本地替身上，请求 EURUSD 会解析为 XAUUSD。挂错图表或 broker 后缀配置错误都足以触发该路径。[品种回退](https://github.com/xdealingdesk/trading-strategy/blob/cdba8db/bridge/src/tradingview_mcp/bridge/mt5_executor.py#L135) · [开仓发送](https://github.com/xdealingdesk/trading-strategy/blob/cdba8db/bridge/src/tradingview_mcp/bridge/mt5_executor.py#L645)
- **保护单丢失**　模拟 BUY 的策略 SL 为 99，下单时 ask 已跌到 98。代码省略无效的 SL 字段，仍发送 BUY，替身返回成功。这是策略指定了风险边界、执行器却发出无 SL 订单的情形。[请求构建](https://github.com/xdealingdesk/trading-strategy/blob/cdba8db/bridge/src/tradingview_mcp/bridge/mt5_executor.py#L291)

**验收**　执行前校验 `strategy → instrument → broker symbol` 的明确映射和最终 bid/ask 上的保护价。未知品种、映射冲突、原本必需的 SL 不再有效时，发送数应为零。允许裸单的策略应有独立的显式规则。

### E3 · P0 [高确信] 多条路径把拒单、部分成交或受理误当作全部成交

| 路径 | 已核对的行为 | 交易后果 |
|---|---|---|
| Bridge 反手 | 先调用平旧仓，忽略该结果，随后才验证新信号的时效、启停和风控。FakeMT5 回放中，过期信号返回 `REJECTED_STALE`，原仓已消失。另一例平旧失败，开新仍返回 `EXECUTED`。 | 信号被拒却改变敞口，或在 hedging 账户同时留下两边仓位。[反手与风控顺序](https://github.com/xdealingdesk/trading-strategy/blob/cdba8db/bridge/src/tradingview_mcp/bridge/mt5_executor.py#L574) |
| Python runner 反手 | 默认循环平旧后直接设 `pos_dir = 0`。平空返回拒单的离线样本随后产生新的 BUY 请求。 | 默认状态可领先于经纪商实际持仓。[反手平仓](https://github.com/xdealingdesk/trading-strategy/blob/cdba8db/strategies/tradingx_live_strategy_runner.py#L863) · [开仓判定](https://github.com/xdealingdesk/trading-strategy/blob/cdba8db/strategies/tradingx_live_strategy_runner.py#L884) |
| TxCore 的 LIVE 路径 | 接受 `PLACED`、`DONE_PARTIAL`，按**申请量**发布 OPEN 信号。平仓仅按 `PositionClose` 的布尔返回发布全量 CLOSE 并移除本地仓位。改单也只看布尔值。 | 经纪商已受理、部分成交或拒绝时，信号流水、跟随者和本地风控会得到不准确的持仓。MetaQuotes 明确要求检查服务器 retcode。[开仓流水](../../mql5/Include/TradingX/TxCore.mqh#L1153) · [平仓](../../mql5/Include/TradingX/TxCore.mqh#L1228) · [改单](../../mql5/Include/TradingX/TxCore.mqh#L1285) · [官方 PositionClose 语义](https://www.mql5.com/en/docs/standardlibrary/tradeclasses/ctrade/ctradepositionclose) |
| Bridge 平仓重投 | 第一次 CLOSE 失败也会写为已处理事件。相同 event ID 重投直接返回 `ok=True / DUPLICATE_IGNORED`。离线样本中仓位仍然存在。发送和结果入库之间另有进程中断窗口。 | 发送方可能停止重试，值班端也无法由“已处理”判断仓位是否已经关闭。[查重](https://github.com/xdealingdesk/trading-strategy/blob/cdba8db/bridge/src/tradingview_mcp/bridge/mt5_executor.py#L479) · [失败落库](https://github.com/xdealingdesk/trading-strategy/blob/cdba8db/bridge/src/tradingview_mcp/bridge/mt5_executor.py#L546) · [开仓结果落库](https://github.com/xdealingdesk/trading-strategy/blob/cdba8db/bridge/src/tradingview_mcp/bridge/mt5_executor.py#L675) |

**验收**　交易意图先持久化。按券商成交 ID 幂等记账，分别保留申请量、成交量、剩余量和最终状态。反手先验证意图，再按已确认的剩余仓位推进。覆盖“已受理未成交、1 手只成 0.4 手、平仓被拒、发出后断线、恢复后重投”五种情况。历史成交、实际仓位、本地账本、发给跟随者的数量均须一致。紧急减仓有单独的操作语义。

### E4 · P0 [高确信] netting 账户仍允许启动依赖 hedging 和分层持仓的策略

TxCore 在非 hedging 账户仅打印 warning 并完成初始化，恢复仓位时按 position magic 认领整个仓位。Grid 在允许双向时可在同根 bar 上分别操作多头和空头，netting 会将同品种相反交易抵消。Martingale 用持仓条数计层，同向加仓合并后只保留一个净仓，层数限制会失去原本含义。独立的总手数限制仍可能生效。共享同品种的人工单和其他 EA 也无法仅靠 magic 获得独立的 broker position。[账户模式检查](../../mql5/Include/TradingX/TxCore.mqh#L1684) · [持仓筛选](../../mql5/Include/TradingX/TxCore.mqh#L967) · [双向网格](../../mql5/Experts/TradingX/TX_Grid_EA.mq5#L207) · [马丁层数](../../mql5/Experts/TradingX/TX_Martingale_EA.mq5#L124) · [MetaQuotes 持仓模式](https://www.mql5.com/en/docs/trading/positionselect)

**验收**　最小改动是对依赖独立持仓的策略在启动时拒绝不兼容的实单账户。若要支持 netting，应以成交维护每个策略的虚拟仓位，再在账户层合并净额并归因。以同品种两个 magic 加一笔人工仓复核，任何策略的退出都必须有可追溯的数量归属。

## 二、策略收益与 CFD 风控

### R1 · P1 [高确信] 同名策略跨实现会生成不同订单

| 策略 | 发现 | 验收样本 |
|---|---|---|
| S1 Traditional | 600 根合成 M30 bars，末收 1883.20，EMA50 为 1885.22，EMA200 为 1900.13。出现向上 SuperTrend flip 时，Pine 与原生 EA 要求 bullish EMA regime。关闭 initial sync 的 Python runner 仍发送 BUY 0.10。Pine 的灾难 SL 也只发到 webhook，Pine 自身的测算不会因此止损。 | 把这组条件加入三端逐 bar 对照，分别比对允许退出、允许新开、SL 和实际手数。[Python](https://github.com/xdealingdesk/trading-strategy/blob/cdba8db/strategies/tradingx_live_strategy_runner.py#L889) · [Pine](../../pine/gold_trad_supertrend_intraday_cfd.pine#L80) · [EA](https://github.com/xdealingdesk/trading-strategy/blob/cdba8db/mql5/Gold_S1_Trad_IntradayCFD_EA.mq5#L614) |
| S2 XHS | Pine 固定数量为 10，波动倍率写入 webhook。EA 实际按倍率调仓。Pine 在持仓已可见的后续收盘计算时才提交 SL/TP，入场后的第一根 H1 内穿过 SL 再反弹，历史测算可能继续持仓。Bar Magnifier 只能改善已提交订单的撮合。 | 用首小时穿过 SL 并反弹的行情以及不同波动倍率逐单比对，区分信号差异、下单时机和仓位差异。[Pine 数量](../../pine/gold_xhs_ai_quant_intraday_cfd.pine#L7) · [Pine 保护单](../../pine/gold_xhs_ai_quant_intraday_cfd.pine#L186) · [EA 手数](https://github.com/xdealingdesk/trading-strategy/blob/cdba8db/mql5/Gold_S2_XHS_AI_IntradayCFD_EA.mq5#L809) · [TradingView 策略执行模型](https://www.tradingview.com/pine-script-docs/concepts/strategies/) |

**产品影响**　README 中 S2 的 PF 1.311、净利 $21,734 和最大回撤 16.8% 是文档报告的特定 Pine 回测结果。仓库中的这些差异已经足以阻止把数字沿用到原生 EA 或 Python。历史数字本身仍需原始逐笔导出复核。S2 的 “TimesFM” 在所审实现中计算的是短期波动率与其历史中位数的比值，“AI 置信度”来自规则加权。建议在策略卡使用“波动调整倍率”“方向规则得分”，只有经过独立概率校准才展示预测胜率。[README 业绩表](../../README.md#L9) · [倍率](../../pine/gold_xhs_ai_quant_intraday_cfd.pine#L61) · [评分](../../pine/gold_xhs_ai_quant_intraday_cfd.pine#L147)

### R2 · P1 [高确信] “严格不过夜”同时缺少成交时间保证和有效的事后审计

两个生产用 Pine 脚本按 bar **开盘**时间触发，默认在收盘计算，市价单最早下一个可成交 tick 成交。按 README 采用的 22:00 UTC 换日以及连续报价推算，S1 的 21:30 M30 bar、S2 的 21:00 H1 bar 都到 22:00 才抵达最早成交边界。两个 Pine 脚本也没有 README 声称的周五提前平仓分支。实际 rollover、节假日和 DST 取决于目标 broker 的品种与账户组。[S1 触发条件](../../pine/gold_trad_supertrend_intraday_cfd.pine#L57) · [S2 触发条件](../../pine/gold_xhs_ai_quant_intraday_cfd.pine#L167) · [README 承诺](../../README.md#L17) · [TradingView 成交时序](https://www.tradingview.com/pine-script-docs/concepts/strategies/)

日报用**所有策略的净 swap 之和接近零**判定“严格不过夜零仓息”。两笔 swap 分别为 +10、−10，或两份遥测都缺失，都可能给出相同的通过结论。监控引擎也用净 swap 作零过夜判据。验收应按每个品种的 rollover 时点重建当时剩余手数，并逐笔核对 swap。界面区分“敞口已清零”“跨过换日”“记录缺失”，独立列出费用。测周五提前收盘、夏冬令切换和最后一笔平仓被拒。[日报缺报处理](https://github.com/xdealingdesk/trading-strategy/blob/cdba8db/bridge/scripts/fetch_london_ea_daily_report.py#L129) · [日报结论](https://github.com/xdealingdesk/trading-strategy/blob/cdba8db/bridge/scripts/fetch_london_ea_daily_report.py#L190) · [Monitor 判据](../../monitor/backend/src/QuantMonitor.Api/Analytics/QuantMetricsEngine.cs#L195)

### R3 · P1 [高确信] Shadow 回测丢失期末未平仓损益，且缺少账户保证金约束

TxCore 输出已实现 `net` 和 `floating` 两项，PowerShell 解析器匹配了后者却没有写入结果，发布器仅将前者作为 `netPnl`。执行原解析片段，输入已实现 +100、期末浮亏 −400，发布来源的 Net 为 +100。若这两项是期末全部损益且没有外部资金流，权益实际减少 300，尚未计最后清仓的额外费用。正浮盈也会被漏掉。对于跨期持有亏损篮子的网格或马丁，遗漏可直接改变年度结果的正负。[框架输出](../../mql5/Include/TradingX/TxCore.mqh#L1703) · [解析](../../mql5/tools/Invoke-TxBacktest.ps1#L151) · [发布](../../mql5/tools/Export-TxBacktestSummary.ps1#L70)

TxCore 的 SHADOW 分支通过入场和手数检查便增加虚拟仓位，未模拟账户的可用保证金、拒单或 margin-level stop-out。清单为每个实例设置 10,000 的独立分配资金。因此，单实例历史轨迹可用于研究，21 个实例也不能直接解读为一套共享本金的可交易组合。此结论针对 TxCore Shadow，Arena 的 paper engine 另有保证金检查。[虚拟开仓](../../mql5/Include/TradingX/TxCore.mqh#L1163) · [资本配置](../../mql5/deploy/library.json#L6) · [Arena 下单检查](../../monitor/backend/src/QuantMonitor.Api/Arena/TradingEngine.cs#L120)

**研究验收**　每期保留期初净值、期末余额、期末净值、已实现、未实现、费用、未平手数、数据和参数版本。以末日 bid/ask 对账。另做按实际账户组杠杆和 stop-out 阈值的运行。旧报告列出的三个两段均盈利实例都是 XAUUSD 趋势策略。即使重算后仍为正，也应以同一段冻结参数的样本外行情检验，并叠加三者同期敞口、换日点差、跳空和成本压力，再评估组合分散度。[原始成绩及区间](2026-12-11-trading-x-review.md#L204)

### R4 · P1 [高确信] 实际初始风险可超过配置，日亏熔断也会被同日重启解除

EMA 策略先用原始 ATR 止损距离求手数，TxCore 随后才按 broker 最低止损距离和 spread 调整价格，手数保持不变。距离扩大意味着送单时的计划损失已超预算。手数低于 broker 最小量时，框架还明确允许最小手的计划损失达到预算的两倍。这两项在波动低、最小手较大的品种上尤其重要。[调用入口](../../mql5/Experts/TradingX/TX_EmaCross_EA.mq5#L104) · [风险手数](../../mql5/Include/TradingX/TxCore.mqh#L1055) · [止损修正顺序](../../mql5/Include/TradingX/TxCore.mqh#L1135)

日亏达到阈值后 `g_txDayBlocked` 被置位，但持久化仅保留日初权益等字段，启动时将 blocked 置为 false。如果先触发 −3% 后浮亏回升到 −2%，同日重启即可再次具备入场资格。验收需先确定最终合法 SL，再按账户币种计算一手到止损的损失并向下取整。最小手超出硬预算则跳过。熔断事件要保存交易日、触发权益和原因，重启后只按指定交易日历解锁。[熔断](../../mql5/Include/TradingX/TxCore.mqh#L1438) · [持久化](../../mql5/Include/TradingX/TxCore.mqh#L703) · [初始化](../../mql5/Include/TradingX/TxCore.mqh#L1647)

## 三、交易者会看到的错误结果

### M1 · P1 [高确信] 业绩看板能把亏损写成盈利，把注资写成策略回报

下表三个结果均用当前 C# 源码在离线样本上执行。样本的本金为 10,000，金额单位为 USD。

| 样本 | 当前输出 | 正确口径 |
|---|---|---|
| 隔夜仓在日界处浮盈 1,000，下一次估值为 500，无出入金及其他成交 | 今日 P&L **+500** | 若日初浮盈为 1,000，今日 P&L 为 **−500**。需要日初权益和净外部资金流，基准缺失时显示不可计算。[计算](../../monitor/backend/src/QuantMonitor.Api/Analytics/QuantMetricsEngine.cs#L71) · [首页指标](../../monitor/frontend/src/components/monitor/PortfolioKpiBar.tsx#L97) |
| 同一组已观察到的净值依次为 11,000、10,500 | 最大回撤 **0%** | 峰谷回撤 **4.55%**。当前只持久化“已经算出的最坏回撤”，未保存浮动净值高点。应持久化现金流调整后的 equity high-water mark。[净值处理](../../monitor/backend/src/QuantMonitor.Api/Analytics/QuantMetricsEngine.cs#L144) · [水位存储](../../monitor/backend/src/QuantMonitor.Api/Analytics/DrawdownWatermarks.cs#L15) |
| 跟单目录的来源曲线从 10,000 到 15,000，全部来自注资，归一化权益保持 100 | 30 日收益 **+50%** | 交易收益 **0%**。按现金流调整后的净值指数计算区间收益。账户出金同理。该字段实际用于排序。[30 日计算](../../monitor/backend/src/QuantMonitor.Api/Arena/StrategyFeedService.cs#L310) · [交易员排序](../../monitor/backend/src/QuantMonitor.Api/Arena/TraderDirectory.cs#L161) |

同一路径还会混淆已实现和浮动盈亏。Monitor 的 `NetProfit` 已含浮动盈亏，Arena 将其赋给 `RealizedPnlUsd`，同时另列浮动盈亏。应从已实现字段或成交账本取值。验收时让开户后第一笔仓一直未平，已实现和未实现必须能够独立与账本对上。[总损益计算](../../monitor/backend/src/QuantMonitor.Api/Analytics/QuantMetricsEngine.cs#L69) · [Arena 映射](../../monitor/backend/src/QuantMonitor.Api/Arena/StrategyFeedService.cs#L119)

### M2 · P1 [高确信] MT5 净额反手的方向、平仓量、均价及佣金会重建错误

离线样本在同一 position ID 下先后发生三笔成交，分别为 BUY 1 @100，SELL 2 @110（INOUT），BUY 1 @105。成交佣金分别为 −1、−2、−1。正确结果是平多 1 手，再平空 1 手，总佣金 −4。当前输出为两笔 LONG，平仓量为 2 和 1，开仓均价都为 106.66667，总佣金 −6。原因是全组拿一个加权入场价，INOUT 又同时计进入场和出场集合。成交明细、策略胜负、历史回放和对账均会受影响。[重建算法](../../monitor/backend/src/QuantMonitor.Api/Analytics/TradeReconstructor.cs#L83) · [MT5 成交定义](https://www.mql5.com/en/docs/constants/tradingconstants/dealproperties) · [反手时的持仓标识](https://www.mql5.com/en/docs/constants/tradingconstants/positionproperties)

**验收**　按经纪商成交顺序维护有符号剩余仓位，把反手拆为平旧和开新，对拆分费用做守恒校验。覆盖加仓、部分平仓、反手、窗口只含退出成交，以及跨日手续费。缺少历史开仓时显式标记成本来源不完整。

### M3 · P1 [高确信] 行情文件仍在更新或持仓查询失败时，模拟跟单会采取错误动作

- **断价仍可模拟成交**　Python poller 输出 bid/ask，没有写入原始 tick 时间。Reader 缺 `t` 时用文件更新时间补齐，交易时段内的 stale guard 据此判断报价可交易。若 poller 定时重写而某品种卡价，旧价会被当作新价。这一条发生在选中 poller 文件时，原生 MarketFeed EA 的独立 tick 时间应保留。[poller 输出](https://github.com/xdealingdesk/trading-strategy/blob/cdba8db/monitor/backend/scripts/mt5_real_poller.py#L256) · [读取回退](../../monitor/backend/src/QuantMonitor.Api/Services/LiveQuoteBridgeService.cs#L127) · [交易门控](../../monitor/backend/src/QuantMonitor.Api/Arena/MarketDataService.cs#L181)
- **错误空快照可平跟随者**　`positions_get()` 失败会返回 `None`，poller 将其转为空列表，成功读取账户信息后仍发布 connected。监控重复读同一份不完整快照也会增加 missing 计数。已跟踪且仍在策略集合中的 leader 仓位在两次缺失后触发 CLOSE，跟随者可被平掉。行情恢复后同一仓位又可能作为新开出现。[快照写入](https://github.com/xdealingdesk/trading-strategy/blob/cdba8db/monitor/backend/scripts/mt5_real_poller.py#L203) · [缺失计数](../../monitor/backend/src/QuantMonitor.Api/Arena/StrategyFeedService.cs#L218) · [跟单退出](../../monitor/backend/src/QuantMonitor.Api/Arena/CopyTradeService.cs#L233) · [MT5 查询返回语义](https://www.mql5.com/en/docs/python_metatrader5/mt5positionsget_py)
- **部分减仓没有镜像**　paper leader 只有 `FullyClosed` 才发布离场。监控 leader 的同一 position key 仍存在时不会比较剩余手数。领单方从 1 手降到 0.2 手，跟随者可继续暴露原来的数量，直到全部平仓。[paper 成交订阅](../../monitor/backend/src/QuantMonitor.Api/Arena/CopyTradeService.cs#L273) · [监控持仓比较](../../monitor/backend/src/QuantMonitor.Api/Arena/StrategyFeedService.cs#L207)

**验收**　契约区分 source tick time、轮询完成时间、snapshot ID 和完整性。同一 snapshot 重读不得推进状态。明确完整的空仓和未知分开处理。用过期单品种报价、一次读失败重复消费三次、leader 部分平仓 80% 回放，分别验证禁止按旧价成交、零跟随平仓、跟随剩余仓位按原比例调整及最小手数规则处理。

### M4 · P1 [高确信] “实盘”标签和比例跟单金额依赖错误的账户元数据

Monitor 接入的 Arena 交易员用 group 字符串推断实盘或影子，poller 明明输出了 broker trade mode。DEMO 账户分组名为 VIP 时可被标成实盘，REAL 账户使用带 Test 的默认分组时可被标成影子。**这一问题针对 Monitor → Arena 的来源**，策略库自身已有 `LIVE && REAL` 判断。数据契约应分别表达账户资金性质、执行模式和行情来源，来源不明则展示“未核实”。[账户元数据](https://github.com/xdealingdesk/trading-strategy/blob/cdba8db/monitor/backend/scripts/mt5_real_poller.py#L281) · [Arena 分类](../../monitor/backend/src/QuantMonitor.Api/Arena/StrategyFeedService.cs#L154) · [策略库分类](../../monitor/backend/src/QuantMonitor.Api/Library/StrategyLibraryReader.cs#L28)

账户余额和权益以 deposit currency 计价。poller 传出了 currency，但此路径把数值直接标作 EquityUsd，再作为比例跟单的分母。假设 USDJPY=150、leader 净值 1,500,000 JPY、follower 净值 10,000 USD，两者资金相等。只看权益比值这一项，代码得到 1/150。最终手数还受合约倍率、风险上限和手数步长影响。验收覆盖 USD、JPY 及缺失汇率，携带资金币种、估值汇率及 as-of 时间，转换缺失则阻止相应比例单。[接入权益](../../monitor/backend/src/QuantMonitor.Api/DataSources/RealMt5BridgeDataSource.cs#L546) · [USD 字段](../../monitor/backend/src/QuantMonitor.Api/Arena/StrategyFeedService.cs#L117) · [比例公式](../../monitor/backend/src/QuantMonitor.Api/Arena/CopyTradeService.cs#L336) · [MetaQuotes 账户计价](https://www.mql5.com/en/docs/constants/environment_state/accountinformation)

## 四、产品设计与实施顺序

1. **执行负责人和 dealing desk 先取得同一份持仓事实。** 以账户身份、品种映射、决策时间、交易意图、成交 ID、剩余量和 SL 确认串起一笔订单。MT5 负责映射为 order/deal/position，后续 FIX 或其他适配器遵循相同的业务状态。值班视图优先列出“券商有仓、本地无仓”“待确认平仓”“必需 SL 缺失”“报价停滞”。出现差异时冻结受影响账户的新开仓，保留授权减仓和对账通道。交付物是 E1–E4 的故障回放记录和恢复后的持仓对账单。
2. **量化负责人按策略版本重新签发研究结果。** 每张策略卡绑定实现、版本、symbol、周期、数据区间、报价源、账户组、手数模型及完整成本。将逐笔导出、期末敞口和重算脚本关联到该次运行。先让 S1/S2 在相同输入上逐笔解释差异，再对候选策略做冻结参数的 walk-forward、点差扩大、首个可成交 tick 跳空、断流以及相关品种同时反向的压力测试。Grid/Martingale 另列最大篮子亏损、峰值占用保证金、持续水下时间和触发熔断时的剩余仓位。
3. **产品和中后台以用户决策验收。** 策略详情先回答“哪种资金、哪种执行、这段成绩包括哪些费用和敞口、当前是否可交易”。模拟跟单确认页给出账户币种换算、预计手数、SL 是否有效、部分平仓规则及最后有效报价时间。把利润、资金流、已实现、浮动、swap 分列。以 M1–M4 样本验证从原始输入到页面、排名、跟随余额的全链路。
4. **发布负责人补齐环境可复现性与权限交接。** 测试报价 fixture 使用独立文件名或测试目录专用例外。CI 从干净 checkout 构建。Bridge 的状态页与订阅可返回账户及持仓信息，默认绑定 loopback，若部署反代应验证读取权限。账户池文件当前直接序列化密码，建议改为受限服务账户可解密的凭据引用。实际公网可达性、文件 ACL 及使用的账户权限本次未核实。[fixture 排除规则](../../.gitignore#L14) · [Bridge 状态读取](https://github.com/xdealingdesk/trading-strategy/blob/cdba8db/bridge/src/tradingview_mcp/bridge/hub.py#L188) · [账户池写盘](../../monitor/backend/src/QuantMonitor.Api/Services/Mt5AccountPoolStore.cs#L220)

## 验证记录与可复核范围

| 检查 | 本次结果 |
|---|---|
| Monitor 后端 | [高确信] 从 `git archive HEAD` 提取已提交源文件，用本机 .NET SDK 10.0.405 和已安装的 MetaQuotes SDK DLL 构建并运行原有测试。原始结果 **60/61**。失败项 `QuoteBridge_UsesTheTickTimeAndTheBrokerSessionFlag` 在取空值时异常。确认唯一所需 fixture 存在于本机工作区、被仓库按文件名匹配的规则排除，补入隔离副本后原有 **61/61** 通过。[失败位置](../../monitor/backend/tests/QuantMonitor.Tests/StrategyLibraryTests.cs#L278) |
| MQL5 | [高确信] 23 个 `.mq5` 入口均已用本地 MetaEditor 命令行编译并生成 EX5，最终各为 0 errors / 0 warnings。Service 按其 include 约定置于 `MQL5/Services`，共享头置于 `MQL5/Experts`。编译没有启动交易终端。 |
| Bridge、前端 | [高确信] Bridge 的 5 个原有测试均通过，显式绑定本仓源码以避免同名相邻项目被 Python 优先导入。前端用已有依赖通过 TypeScript 和 Vite production build。未配置真实前端服务凭据，未进行托管环境或 GUI 端到端验收。 |
| 专项样本 | [高确信] runner CLI、S1 EMA 反例、平仓拒绝、过期反手、品种回退和 SL 丢失使用本地替身。期末浮盈使用原 PowerShell 解析片段。注资、隔夜浮盈及 INOUT 使用当前 C# 类运行。真实券商 reject/fill 频率和历史业绩差额尚无量化。 |
| 线上运营与盈利 | [低确信/需验证] 上一轮文档中的伦敦实例数、运行状态以及两套历史业绩表均为历史记录。本次未登录云主机或券商、未执行真实订单、未重新获取 TradingView Deep Backtesting 或以 broker real ticks 重跑历史。无法据本次审查确认线上损失、当前开关或任何策略的持续盈利能力。 |

独立复核可锁定开头的 commit，以 E1–E4、R1–R4、M1–M4 的输入和预期建立回归。需要重新签发历史业绩时，再附原始 signals/deals、到账户币种的费用、期末持仓、逐时行情、broker session 与参数快照。由第二位审查人先独立重建净值和仓位，再与产品输出逐项比较。
