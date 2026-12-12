# 黄金 S1 与 S2 原生 MT5 EA

当前 S2 v1.20 支持仅按止损风险定仓、已收盘 D1 方向过滤及 DI 与 ADX 确认。默认参数保留 v1.10 的成交逻辑。[12 月逐笔复盘与 35 组真实 Tick 对照](../../../docs/review/2026-12-13-s2-ticks.md)使用独立脚本 [Invoke-S2Ticks.ps1](Invoke-S2Ticks.ps1)。下文为 v1.10 的首次复测，两个批次分别保留。

**2026-12-12 研究结论**　保留两套源码及回测，不恢复旧账号。10,000 USD 下 S1 在最近三个窗口都没有可评估的成交，S2 的收益对年份和交易成本敏感。两套均未列入生产清单，网站仅展示研究结果。

| EA | GR 图表 | Magic | 主要交易规则 |
| --- | --- | ---: | --- |
| [S1](TX_GoldS1_EA.mq5) | XAUUSD. M30 | 20262101 | SuperTrend(14, 3) 翻转，收盘价与 EMA50 同处 EMA200 的趋势方向。止损取 SuperTrend 线与 3 ATR 保护价中较远者，反向信号或到时退出。 |
| [S2](TX_GoldS2_EA.mq5) | XAUUSD. H1 | 20262102 | 均线、MACD、SuperTrend、OBV、结构和已收盘 D1 合成方向分。首次满足 60 分、ADX ≥ 18 和入场过滤时交易。止损 1.5 ATR，目标 2R，反向评分达标可提前退出。旧名 XHS AI 使用固定规则评分。 |

两套沿用原策略标识和方向逻辑，复用当前 TxCore。通过 [CopyRates](https://www.mql5.com/en/docs/series/copyrates) 读取历史，按已完成 K 线产生信号，下一根相邻 K 线开始后 120 秒内才允许尝试。单个信号预留一次，退出信号同柱禁止反手。账户有其他仓位、委托或状态未知时拒绝开仓。部分平仓后保留退出标记，等待确认清仓。

## 10,000 USD 主回测

GR，杠杆 1:500。每格为 **净损益 USD / MT5 相对净值回撤 / 完整交易笔数**。每个窗口从独立初始资金启动，表中末日包含在内。报告和 JSON 的结束边界为次日 00:00，按 MT5 服务器日期筛选。10 月至 12 月与其他窗口有重叠，不能合计。真实 Tick 是历史行情回放，成交由 Strategy Tester 模拟。

| 时间与模型 | S1 风险版 | S2 风险版 | S1 原仓位对照 | S2 原仓位对照 |
| --- | ---: | ---: | ---: | ---: |
| 2024　M1 OHLC | +127.43 / 1.78% / 111 | −270.50 / 4.90% / 322 | +1,141.92 / 16.18% / 119 | −1,401.42 / 21.43% / 339 |
| 2025　M1 OHLC | +40.89 / 1.13% / 50 | +362.48 / 1.99% / 262 | −11.68 / 20.34% / 102 | +6,071.11 / 14.34% / 343 |
| 2026-01-01 至 11-30　M1 OHLC | 无成交 | −84.83 / 2.95% / 71 | +4,778.00 / 13.39% / 83 | +10,640.30 / 21.68% / 286 |
| 2026-10-01 至 12-10　真实 Tick | 无成交 | +50.75 / 1.65% / 25 | +289.28 / 15.40% / 19 | +1,295.15 / 19.63% / 61 |
| 2026-12-01 至 12-10　真实 Tick | 无成交 | 无成交 | +135.00 / 6.64% / 3 | −1,961.88 / 20.88% / 7 |

- **[高确信] S1 受到合约最小手数约束。** 2026 年前 11 个月的风险版记录了 83 次最小手数超预算。2024、2025 各自扣除最大的三笔盈利，净损益分别变为 −64.01、−69.98 USD。剔除大赢家用于检查盈利集中度，不能据此推算未来收益。
- **[高确信] S2 风险版优势很薄。** 三个不重叠的 M1 样本各自重置资金，净损益算术合计仅 +7.15 USD。按每往返一标准手额外扣 7 USD，合计降至 −68.17 USD。原仓位版 12 月独立窗口 7 笔全亏，损失本金的 19.62%。本金损失比例与峰值到谷底的相对回撤口径不同。
- **[高确信] 原版存在跨日敞口。** 2025 年 S1 跨日 58 笔，S2 跨日 103 笔，掉期分别为 −246.38、−437.36 USD。风险版和本金敏感性测试的 16 份报告中，跨日交易与掉期均为零。
- **[低确信/需验证] 持续盈利与分散效果。** 两套都交易黄金且使用趋势条件，不能从这组独立测试推定它们与现有 Gold TrendPullback 低相关。2026 年没有足够的 S1 同期成交用于比较。时段修正使用了已有样本，全部结果均属回顾性研究。

## 仓位和时段

风险版按 [OrderCalcProfit](https://www.mql5.com/en/docs/trading/ordercalcprofit) 估算账户币种的止损损失，开平仓各预留 10 points 滑点，每往返一标准手另预留 7 USD。单笔预算最多为权益的 0.25%，初始约 25 USD，再受当日亏损 1.5% 和峰值回撤 8% 的剩余额度约束。S2 波动率倍数只能下调风险。手数按合约步长向下取整，不足最小手数则跳过。开仓点差上限 65 points。预留成本仅用于计算手数，主表直接使用报告净损益。跳空或拒单可使实际损失超过预算。

[时段保护](TxBarEntry.mqh) 取原策略截止时间、GR 服务器 22:30（指定节假日前后 18:30）以及首个交易时段结束前 15 分钟三者中最早值。S1 提前 90 分钟停止开仓，S2 提前 120 分钟。[SymbolInfoSessionTrade](https://www.mql5.com/en/docs/marketinformation/symbolinfosessiontrade) 按星期查询，不能覆盖全部临时休市。可通过 `InpSkipServerDates` 指定禁入日期。报价中断、提前收市仍可能阻止退出。

对照版仅供 Tester 使用，基准 0.10 手，S2 按波动率乘 0.4 至 1.5 倍。保留旧时段、日损 3%、回撤 30%、滑点 30 points 和不限制点差的旧设置。两版改变了多项条件，不能把差额全部归因于手数。[历史六组](../../../docs/review/evidence/2026-12-12-gold-native-tester.json)的区间、模型、成交笔数和净损益已复现。回撤按原生 HTML 报告的 Equity Drawdown Relative 展示，旧 TxCore 采样回撤可能不同。

## 50,000 USD 模拟本金敏感性测试

只在 Tester 调整初始本金与策略分配额，单笔比例仍为 0.25%。生产资金未变。更大的现金预算提高可成交性，近期窗口仍有亏损。

| 时间与模型 | S1 净损益 / 回撤 / 笔数 | S2 净损益 / 回撤 / 笔数 |
| --- | ---: | ---: |
| 2026-01-01 至 11-30　M1 OHLC | +750.51 / 0.92% / 82 | +3,283.43 / 2.02% / 292 |
| 2026-10-01 至 12-10　真实 Tick | −9.13 / 0.81% / 19 | +557.53 / 1.85% / 65 |
| 2026-12-01 至 12-10　真实 Tick | −82.18 / 0.39% / 3 | −771.67 / 1.70% / 14 |

[20 组主回测与 SHA-256](../../../monitor/frontend/src/data/goldEaResearch.json) · [6 组模拟资金测试](../../../docs/review/evidence/2026-12-12-gold-capacity.json) · [Tester 最小手数超预算次数](../../../docs/review/evidence/2026-12-12-gold-minimum.csv) · [离线回归说明](tests/README.md)

## 复现

直接使用交付包时，将包内 MQL5 目录合并至独立 MT5 Tester 的数据目录，在 Strategy Tester 选择对应图表、周期和 `presets` 下的 Risk 参数。预设的 `InpRunMode=2` 使 Tester 使用原生订单引擎。实盘授权关闭，账号为 0，服务器为空，不可将旧生产账号套入。EX5 具有交易能力，只有显式开启 LIVE、指定匹配账户及服务器并通过风控才可在测试器外运行。

从源码复现时，在仓库根目录使用 Windows、PowerShell 7、MetaEditor 64 与 Python 3。环境变量分别指定 GR 终端分发目录和仓库外的只读登录配置。使用未占用的测试目录，同一轮只编译一次。不要并发执行相同策略、配置和窗口，CSV 使用固定文件名。

```powershell
$dir = '.\mql5\research\gold-s1-s2'
$lab = Join-Path $env:LOCALAPPDATA ('TradingX\Gold-' + [guid]::NewGuid().ToString('N'))
& .\mql5\tools\New-TxTesterLab.ps1 -SourceTerminal $env:TX_GR_SOURCE -Destination $lab
& "$dir\Build-GoldExperts.ps1" -TerminalDir $lab
foreach ($strategy in 'S1','S2') {
    $job = @{ TerminalDir=$lab; BaseConfig=$env:TX_INVESTOR_INI; Strategy=$strategy }
    foreach ($profile in 'Risk','Control') {
        & "$dir\Invoke-GoldResearch.ps1" @job -Profile $profile -Windows 2024,2025,2026,Autumn,December
    }
    & "$dir\Invoke-GoldResearch.ps1" @job -Profile Capacity -Windows 2026,Autumn,December
}
python "$dir\verify_gold.py" $lab --output mql5/build/gold-main.json
python "$dir\verify_gold.py" $lab --capacity --output mql5/build/gold-capacity.json
```

脚本核对每个报告的 EX5、参数、身份、杠杆、资金与窗口，逐笔匹配进出成交并复算损益、胜率和 PF。每份报告要求历史质量 100%，真实 Tick 还需对应标记。当前校验适用于单仓、完整进出配对，遇拆单或未平仓即停止发布。Python 只负责校验，交易逻辑和回测均由 MQL5 运行。
