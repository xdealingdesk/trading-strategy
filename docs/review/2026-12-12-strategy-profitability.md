# Trading X 策略盈利能力审查

2026-12-12（Sydney） · 交易代码基线 `01fa91f` · 资产以 XAUUSD CFD 为重点。本文回答策略是否有扣除成本后仍值得交易的优势。实盘执行缺陷另见[执行与产品审查](2026-12-12-strategy-execution-product-review.md)。

## 研究决策

| 策略 | 判断 | 资源安排 |
|---|---|---|
| 库版 EMA Cross，黄金 H1 | [中确信] 当前证据最好的候选。四段本地行情回放均有正的累计 R，早期优势薄，收益集中于少数大趋势。 | 优先给它做真实成本的逐笔验证和前向 Shadow。保留多空两侧。 |
| 库版 Donchian，黄金 H4 | [中确信] 收盘突破后的价格延续强于匹配时段均值，但各年差异明显，原 EA 的 tick 入场和通道退出仍待验证。 | 第二候选。量出有效突破、点差触发突破、假突破三组的净 R。 |
| 库版 Pyramid，黄金 H4 | [中确信] 历史表为正，入场与 Donchian 共享突破因子。额外收益可能来自更高的持仓暴露。 | 作为加仓方案接受检验。用同一入场、同一篮子风险比较单层和多层。 |
| S1 Traditional，黄金 M30 / M15 | [中确信] 在文档区间之前的六年中，M30 的每笔毛优势只够覆盖约 $0.376/oz 往返成本。M15 连零成本情景也亏。 | M30 留作对照。M15 暂停实盘立项。 |
| S2 XHS，黄金 H1 | [低确信/需验证] 有已报告的正收益。尚不能确认四引擎相对简单趋势规则的贡献，也不能把固定数量的 Pine 战绩沿用到动态仓位 EA。 | 先在一份交易基准上做模块消融，再决定是否继续投入。 |
| Grid / Martingale | [高确信] 当前配置具有明确尾部敞口，现有历史轨迹不支持交给客户自动跟随。 | 保留为极端风险、保证金与 stop-out 压测样本。 |

**实盘盈利结论 [低确信/需验证]**　本次取得了历史报价和回测汇总，尚未取得能按策略逐笔对账的真实账户记录，以同时核实期末持仓、出入金、成交价格、佣金及 swap。没有一套策略达到“已证明能持续实盘盈利”的证据标准。以下分开列出可复算事实与交易判断。

## 1. EMA H1 有延续性，但最怕错过少数大盈利单

[高确信] 规则固定为 9/21 EMA 交叉，收盘价处于 EMA200 对应方向时才入场，下一根 H1 开盘执行，初始 SL 为 2×Wilder ATR14，反交叉退出，无固定 TP。本地 GoldenRiverHolding-Trade 的 XAUUSD.a 共 22,269 根已完成 H1，其 OHLC 与同源 M15 聚合逐根吻合。每年以空仓开始，末期剩余仓位按最后收盘估值。四段实际结束时都已空仓。[原 EA](../../mql5/Experts/TradingX/TX_EmaCross_EA.mq5#L84) · [离线回放](evidence/replay_ema_cache.py)

| 本地行情期间 | 笔数 | $0.40/oz 往返成本，累计 R | PF（按 R） | $0.80/oz，累计 R | 去掉当期最佳五笔后的 R（$0.40） |
|---|---:|---:|---:|---:|---:|
| 2023-01-23 至年末 | 136 | +8.38 | 1.107 | +1.50 | −32.79 |
| 2024 | 132 | +15.75 | 1.213 | +10.88 | −19.91 |
| 2025 | 119 | +42.84 | 1.723 | +40.43 | +4.10 |
| 2026-01-02 至 11-26 | 121 | +26.82 | 1.462 | +25.50 | −8.66 |

1R 为该笔交易**入场到初始止损的价格距离**。累计 R 为逐笔净价格变动除以各自初始风险后求和，不能读作账户回报率。成本是假设的每盎司往返总扣减。行情为单一 OHLC 序列，跳空越过 SL 按开盘价，其余触及 SL 按止损价。没有加入真实 swap、时变 bid/ask、拒单、滑点尾部、手数取整、动态资金、交易时段风控或熔断。本地回放的交易数和旧表也有差异。[旧表与原测试设置](2026-12-11-trading-x-review.md#L204)

**交易判断 [中确信]**　2023 年把单笔成本从 $0.40 加到 $0.80，PF 降至 1.018。四段中有三段去掉五笔最大盈利后转负。这个统计衡量对大趋势的依赖，不能用来推导应提前止盈。更值得压测的是趋势启动时的拒单、市场跳空、停机后的错失和补单滑点。2023–2025 年空头贡献均为负，2026 年截至 11 月却有 +22.42R 来自空头。现在删掉空头会引入明显的样本选择。研究对照应加入按相同波动风险持有黄金的基准，并以同步入场和费用来比较。

## 2. S1 的六年对照显示，换手可以吃掉全部毛优势

[高确信] 在 2019-01-01 至 2024-12-31 的公开 XAUUSD UTC bars 上独立重放 Pine 规则。保持 SuperTrend(14, 3)、EMA50/200、原 UTC 入场/退出窗口、收盘决策及下一根可用 bar 开盘成交。反向 flip 若遇旧仓则先平仓，同次决策不再开新。没有加入 Pine 只写入 webhook 的灾难 SL。固定每笔持有 1 oz 便于比较，以下金额按美元计。不同 bar 周期的交易集不同。[原策略](../../pine/gold_trad_supertrend_intraday_cfd.pine#L44) · [回放脚本](evidence/replay_s1_reference.py) · [行情数据说明](https://huggingface.co/datasets/vichetkao/xauusd_dataset_2026) · [TradingView 成交模型](https://www.tradingview.com/pine-script-docs/concepts/strategies/)

| 周期 | 笔数 | 未扣费累计 | $0.40/oz 往返成本下累计 | 对应 PF | 盈利年份 | $0.80/oz 下累计 |
|---|---:|---:|---:|---:|---:|---:|
| M30 | 641 | +240.84 | −15.56 | 0.994 | 3/6 | −271.96 |
| M15 | 1,326 | −170.22 | −700.62 | 0.855 | 0/6 | −1,231.02 |

M30 在 $0.40 情景下的年度净额依次为 −39.54、−61.76、+28.39、+44.82、+16.98、−4.44。其毛收益除以笔数只有 $0.376/oz，低于该成本情景。M15 即使每笔成交免费，仍损失 $170.22。原 README 报告的是 OANDA 数据上的另一段时期。这里使用 HistData 与另一 broker 报价整理的参考序列。它检验跨时期、跨报价源的稳定性，不能据此认定 README 数字错误。[原报告](../../README.md#L9)

**改进试验 [中确信]**　其余规则保持固定，仅去掉 EMA 过滤。M30 的交易数从 641 增至 1,207，$0.40 成本下 PF 从 0.994 到 1.016。M15 的 PF 四舍五入后仍为 0.855，累计损失扩大。放开过滤没有提供足够的改善依据。下一项有经济含义的实验是把日终平仓后、次日趋势仍持续的交易日单列。当前代码只认新 flip，可能在趋势形成于入场窗口外时错过后半段。只预设一个“次日首次顺势回调再入”版本，记录新增交易的净 R、点差和换手，并对原有交易单列影响。[入场约束](../../pine/gold_trad_supertrend_intraday_cfd.pine#L71)

**费用与数据边界 [高确信]**　M30 有 88 笔持仓超过 24 小时，M15 有 79 笔。没有 broker 的历史融资表，实际 swap 可正可负。不能认定这组交易严格不过夜。原 Pine 自身还有每侧 5 ticks 滑点及每侧 $0.20/contract 费用。本报告的 $0.40 和 $0.80 是两个恒定往返总成本情景。2019–2024 年 70,845 根 M30 均与 M15 聚合逐根吻合。两套独立实现对全部 1,967 笔的方向、开平时刻一致，期末都为空仓。[Pine 成本与撮合配置](../../pine/gold_trad_supertrend_intraday_cfd.pine#L7)

## 3. Donchian 的入场有迹象，Pyramid 的加仓价值尚未分离

**Donchian [中确信]**　在本地 XAUUSD.a 的 6,051 根 H4 上，用同源 M15 逐根核验，再做价格事件研究。收盘首次突破此前 20 根高低点，取次根开盘到随后第 10 根收盘的有向价格变动，按突破前 ATR20 归一。多空合并取非重叠事件。为减去市场本身的方向效应，以相同年、季度和 broker 时刻的全部合格窗口按该事件方向计算基准。[事件研究脚本](evidence/check_donchian_events.py)

| 2023-01 至 2026-11 的事件 | 次数 | 平均有向变动 | 匹配基准 | 相对基准 |
|---|---:|---:|---:|---:|
| 向上突破 | 155 | +0.599 ATR | +0.374 ATR | +0.225 ATR |
| 向下突破 | 114 | +0.020 ATR | −0.124 ATR | +0.144 ATR |
| 合计 | 269 | +0.353 ATR | +0.163 ATR | +0.191 ATR |

逐年相对基准为 −0.152、+0.076、+0.335、+0.548 ATR。向下突破虽然优于该侧基准，平均绝对可捕获变动却只有 +0.020 ATR，尤其需要检验执行成本。基准窗口之间有重叠，未据此声称统计显著。此研究只验证**价格延续假设**。真实 EA 用 tick 穿越入场、2 ATR 初始止损和反向 10 根通道离场。若目标图表采用 Bid bars，代码用 ask 越历史高做多，可出现 bid 尚未创新高即触发。应在同一套 bid/ask ticks 上比较现行触发和同侧价格触发，分别计算多空净 R。[EA 通道](../../mql5/Experts/TradingX/TX_Donchian_EA.mq5#L95) · [EA 入退出](../../mql5/Experts/TradingX/TX_Donchian_EA.mq5#L156)

**Pyramid [高确信]**　首笔采用 20 根收盘突破与 EMA100 过滤，行情每有利移动 1 ATR 后加仓，默认后层为前层手数的 0.7 倍，共用止损。若首单和 broker 最小手同为 0.01，四层理论合计 0.02533 手，框架向上夹到最小手后可能实际成交 0.04 手。即使忽略取整和滑点，首单 1 手、初始止损 2 ATR，涨 1 ATR 后加 0.7 手，若共同止损位于初始价下方 1 ATR，整个篮子回止损会亏初始风险的 1.2 倍。单看每层都在顺势加仓，会漏掉这一层组合风险。[Pyramid 加仓](../../mql5/Experts/TradingX/TX_Pyramid_EA.mq5#L90) · [最小手处理](../../mql5/Include/TradingX/TxCore.mqh#L1034)

**可验证的改法**　同一组首笔信号分别运行单层和多层版本，约束两者的篮子风险与账户资金占用。每次加仓前，用所有腿的最终手数、共同止损和跳空压力价测算总损失。低于最小手的新增腿直接略过。以每个完整篮子的净 R、峰值占用保证金、最深浮亏和趋势反转时损失验收。金字塔只有在这个对照下仍有增量，才值得单独分配风险预算。

## 4. S2 的首要问题是能否解释增量优势

[高确信] 评分中 MA 20 分、MACD 15 分、SuperTrend 20 分、结构方向 15 分、日线 EMA 20 分都来自价格。仅 MA、SuperTrend 与日线 EMA 同向便得到 60 分，达到默认方向门槛，随后还要过 ADX 和过热 veto。FVG 在当前 Pine 中仅用于显示。“TimesFM”项是当前波动率与历史中位数的比值，Pine 固定数量，动态倍率在 webhook/EA 路径才影响仓位。[方向计分](../../pine/gold_xhs_ai_quant_intraday_cfd.pine#L147) · [FVG](../../pine/gold_xhs_ai_quant_intraday_cfd.pine#L105) · [波动倍率](../../pine/gold_xhs_ai_quant_intraday_cfd.pine#L61)

[高确信] **数据缺失本身能改变信号。** 原始多头 55 分时，有成交量且 OBV 不确认得 55/100，低于 60。若相同 OHLC 上 volume 缺失，分母变为 90，得到约 61 分，可以通过方向门槛。这会让相同价格在不同 CFD 数据源上触发不同交易。原 Pine 的保护单还可能在入场后的下一次收盘计算才提交。先统一首根持仓 bar 的保护、数量、报价和退出时机，再用结果评价模型。[分母与阈值](../../pine/gold_xhs_ai_quant_intraday_cfd.pine#L118) · [保护单时机](../../pine/gold_xhs_ai_quant_intraday_cfd.pine#L186)

**研究顺序 [中确信]**　冻结简单趋势基线，逐项加入结构、OBV、过热 veto。每次保留被新增和被删掉的具体交易，统计其样本外净 R 及最坏月份。最后在**完全相同的入退出清单**上对比固定风险与波动率调仓，再判断改善来自选时还是更低的暴露。为缺量数据定义稳定规则并单独报结果。口径统一以前，README 所列 PF 1.311 不能决定 S2 的实盘优先级。[README](../../README.md#L15)

## 5. Grid、Martingale 和其他策略如何取舍

**Grid / Martingale [高确信]**　黄金 Grid 在旧表的 2025 年有 7,724 个平仓事件，已实现利润 $1,474。维持原成交不变，每个已平事件多 $0.191 成本便会抹去这笔利润，单位是每个平仓事件的美元金额。2026 年至 12 月 1 日，同配置报告 −$2,266、峰谷回撤 30.6%。黄金 Martingale 同期为 −$2,709、回撤 35.5%。其默认从 0.01 手起六层翻倍，若全部成交，总仓位 0.63 手，是首层的 63 倍。盈利小单的数量衡量不了趋势单边时账户承受的风险。历史表还遗漏了期末浮动损益。[年度表](2026-12-11-trading-x-review.md#L210) · [马丁层数](../../mql5/Experts/TradingX/TX_Martingale_EA.mq5#L51) · [期末浮盈问题](2026-12-12-strategy-execution-product-review.md#L64)

**21 个库实例的完整分布 [高确信]**　按旧表的两个独立资金窗口，3 个两段都正，9 个一正一负，9 个两段都负。简单相加仅 4 个为正，都是黄金趋势，第四个是库版 SuperTrend Flip M30，与 S1 Traditional 的规则和业绩各自独立。这是已实现美元的分布，没有模拟共享本金组合。[旧表](2026-12-11-trading-x-review.md#L210)

| 配置分组 | 对应实例 | 处理 |
|---|---|---|
| 两段均正 | 黄金 EMA、Donchian、Pyramid | 用上述真实成本、同风险基准和篮子检验决定后续投入。 |
| 盈亏交替 | 黄金 SuperTrend、EURUSD MACD、USDJPY Ichimoku、EURJPY ADX、白银 Squeeze、NAS100 Volatility Breakout、SPX500 RSI-2、黄金 Martingale、黄金 Grid | 黄金 SuperTrend 可留作趋势对照。其余按机制分别验证，当前业绩不足以支持调参扩张。 |
| 两段均负 | GBPUSD Parabolic SAR、NAS100 UT Bot、US30 Chandelier、GBPUSD London ORB、AUDCAD Bollinger RSI、USDCAD Stoch Pullback、EURGBP Martingale、AUDCAD Grid、USOil Pyramid | 暂停现默认配置。若重启研究，应说明改变的是哪条市场假设，以及用什么未参与修改的资料验证。 |

**值得修的两个研究细节 [高确信]**

- London ORB 若要捕捉伦敦当地开盘效应，固定 UTC 07:00 会在冬夏对应不同当地时刻，且现行规则在早盘数据不完整时仍可能接受区间。先按 Europe/London 交易日历固定当地窗口并校验覆盖率，再分冬夏验证净 R。[London ORB](../../mql5/Experts/TradingX/TX_LondonOrb_EA.mq5#L96)
- 宏观黄金 Pine 在 4H 图上对重复的日线收益率收盘做 EMA。若一个交易日有六根图表 bar，20 期 EMA 给该日新值的有效权重约 45.1%，而 20 日 EMA 应为 9.52%。将 EMA 放进日线数据上下文，保持只用已完成日线，再以相同多空暴露对比纯突破、加入 DXY、再加入 US10Y 三个版本。[宏观策略](../../pine/gold_macro_cross_asset_hedge.pine#L25)

NOUS OrderFlow 属于单独的数据研究。缺 footprint 时策略不能入场。ABSORPTION 模式使用的“前日 POC”取自当日成交量最大的一根 bar，与按价累积全日成交量的 POC 可能不同。若用 GC 期货产生信号并在 XAUUSD 执行，要记录合约换月、基差、双边报价和时间戳映射。其余 4H SuperTrend 基线未取得可复核逐笔，Cockpit 是 indicator，均不列入已有盈利候选。[NOUS](../../pine/gold_nous_orderflow_strategy.pine#L157) · [4H 基线](../../pine/gold_supertrend_ema_regime.pine#L2) · [Cockpit](../../pine/gold_pro_cockpit_indicator.pine#L2)

## 资金准入与复算

候选来自已看过成绩的策略库。更早年份和独立报价检验的是稳健性，仍属回溯数据。建议冻结策略与运行参数后，把后续 Shadow 信号全部记录，包括触发后未成交的信号。按相同测试区间逐笔对比理论价、当时可成交 bid/ask、保护单、swap、费用及期末权益。重点验证成本压力下的每笔净期望、趋势行情的捕获率、连续亏损、最差月份和账户层回撤。根据**净期望估计的不确定性及风险预算**决定是否进入小额验证，不用任意固定的胜率或交易笔数代替判断。历史报告称每笔风险 1%、Pyramid 固定手数，但当前 TxCore 默认为 0.50%，Pyramid 调用风险定仓函数，历史参数以原始 TesterInputs 为准。[当前默认值](../../mql5/Include/TradingX/TxCore.mqh#L98) · [Pyramid 首单](../../mql5/Experts/TradingX/TX_Pyramid_EA.mq5#L132)

三个脚本均在本地离线运行，无需账户登录，不会发送订单。前两项读取本机现有缓存，支持 `--cache-dir`。第三项需要 Python、numpy、pandas、pyarrow 以及本地公开行情文件。对应数据集 revision 为 `72e87ef64dbdf592ccd7adc169a60ca620b0dce4`，使用 `data/bars_reference/` 中的 OHLC。M30 SHA-256 为 `613707d6433bac45e7a5f4438b72afb4056ac2d36e867ea89f4cdc1df7bb8838`，M15 为 `432e8951418d960b85701f158e95cbd4fd4e6dfefecdf55479fc37acde881659`。[行情文件](https://huggingface.co/datasets/vichetkao/xauusd_dataset_2026/tree/72e87ef64dbdf592ccd7adc169a60ca620b0dce4/data/bars_reference)

```powershell
python docs/review/evidence/replay_ema_cache.py --costs 0.40 0.80
python docs/review/evidence/check_donchian_events.py
python docs/review/evidence/replay_s1_reference.py xauusd_M30.parquet --from-year 2019 --until-year 2025
python docs/review/evidence/replay_s1_reference.py xauusd_M15.parquet --from-year 2019 --until-year 2025
python docs/review/evidence/replay_s1_reference.py xauusd_M30.parquet --no-ema-filter
```
