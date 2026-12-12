# FX 策略研究记录 · 2026-12-12

本目录归档实验源码和测试参数。生产账户清单、默认编译目录和部署清单均独立管理。原始成交、净利润和回撤的核对结果见[分期台账](../../../docs/review/evidence/2026-12-12-fx-lab.csv)。按 `Magic` 与区间关联 [fx-lab.json](fx-lab.json) 中的品种和输入。

## 结论

[高确信] 29 个组合、58 个主筛选区间共 4,386 笔。四个组合在两期均盈利，额外计入每标准手往返 7 USD 后只剩两个。逐期剔除最赚钱的三笔离场后，所有组合至少有一期净亏。全部留在研究档案，无 FX 生产绑定，未进入真实 tick 放行测试。

| 组合 | 2025 净利 / 压力后 USD | 2026 前 11 月净利 / 压力后 USD | MT5 相对净值回撤 | 与黄金日 P&L 相关系数 |
| --- | ---: | ---: | ---: | ---: |
| EURJPY 周中 20263541 | 20.41 / 2.63 | 59.14 / 38.28 | 1.75% / 0.78% | −0.0820，367 天 |
| AUDCAD 周中 20263544 | 66.45 / 26.34 | 18.37 / 8.50 | 0.91% / 0.82% | −0.1048，354 天 |

[高确信] 上表两组均为日内策略。按服务器交易日汇总已核对的 FX 成交，与[黄金 20263230 日净值变动](../../../docs/review/evidence/2026-12-12-diversified-daily.csv)对齐，纳入至少一边变动非零的日期，另一边空缺补零，计算 Pearson 相关系数。样本内低相关无法抵消收益对少数交易的依赖。

另对四个原始双期盈利组合回查 2024 年，对上表两组再回查 2023 年。2024 年 EURUSD 布林带回归亏 121.29 USD，AUDCAD 回调亏 62.02 USD。AUDCAD 周中在 2023、2024 年分别亏 213.42、331.63 USD。EURJPY 周中在这两年分别盈利 43.00、110.42 USD，2025 年压力后仅余 2.63 USD。

主筛选与历史对照合计 64 份原生报告、4,825 笔往返交易。四个 EA 在 MetaEditor 编译均无错误和警告。另通过 Codex CLI 指定 `gpt-6.3-astra`、`ultra` 复核源码和分期证据，结论同为不部署。

## 交易规则

| Magic 后两位 | 假设 | 入场与离场 |
| --- | --- | --- |
| 10–16 | H4 布林带回归 | 收盘从 20 期 2σ 外回到带内，距中轨至少 1 ATR。越过中轨平仓，止损 1.5 ATR |
| 20–25 | H4 单向回调 | 预设方向同 100 期 SMA 趋势，方向调整后的 RSI(2) ≤ 20 入场，≥ 70 或趋势失效退出，止损 1.5 ATR |
| 30–31 | 东京日内日元卖压 | 东京 10–16 时做多 USDJPY 或 EURJPY，止损 1.25 倍已收盘 H4 ATR |
| 32–35 | 伦敦定盘后美元回吐 | 伦敦 7–16 时美元升值至少 0.75 倍 H4 ATR，16 时卖出美元，20 时平仓，止损 1.25 倍 H4 ATR |
| 36–39 | 欧美交叠突破 | 纽约 01–07 时建立区间，08、09、10 时检查 H1 收盘突破，14 时平仓，止损 1.25 倍 H4 ATR |
| 40–45 | 周中方向偏差 | 周二及周三服务器时间 03–21 时持有预设方向，止损 1 倍已收盘 D1 ATR |

定盘与交易时段的研究动机来自 [Bank of Canada 工作论文](https://www.bankofcanada.ca/2021/10/staff-working-paper-2021-48/) 和 [Breedon 与 Ranaldo 的时段研究](https://www.qmul.ac.uk/sef/media/econ/research/workingpapers/2012/items/wp694.pdf)。表中时间、过滤和止损为本次实验规则。研究论文没有验证这些 EA。

## 口径与局限

- 区间为左闭右开，2025-01-01 至 2026-01-01，2026-01-01 至 2026-12-01。每段单独以 10,000 USD、1:500 启动。每次预估风险最多 0.25%，日亏损阈值 1.5%，峰值回撤阈值 8%，周五离场，一次最多一笔仓位。H1 策略使用日内平仓。止损跳价和隔夜费可能使实际损失超过预估。
- 模型 1 使用 [MT5 1 minute OHLC](https://www.mql5.com/en/docs/runtime/testing)，`Quality` 表示报告中的历史质量。模型 4 才申请真实 tick，另需检查实际覆盖率。1 分钟内价格路径、订单延迟和真实滑点仍有不确定性。
- 方向假设参考当前合约隔夜费，固定为 USDJPY、EURJPY、USDCAD、AUDCAD 做多，EURUSD、EURGBP 做空。EA 不读取未来的利率序列。使用当前合约选择历史方向仍有 selection bias。周中假设参考过 2023–24 年小时行情统计，2024 年不可作为该规则的独立留出期。多个组合共用了筛选样本，不能将筛选中最好的品种等同于已验证的收益。
- `Net` 含成交记录中的手续费、隔夜费和盈亏。`NetAfterExtraCost` 另扣每标准手往返 7 USD。`StressExSwap` 再剔除区间内为正的净隔夜收益。`NetWithoutTop3PositiveExits` 从原始净利剔除最多三笔最大正收益离场。`NativeEquityDDPct` 是 MT5 相对净值回撤百分数。`HardStopEntries` 是核对过开仓止损方向与价格的订单数。
- [高确信] EURJPY 2026-08-20 的回归策略止损交易亏损 24.14 USD，另有 3.06 USD 隔夜费，合计亏损 27.20 USD。该例说明硬止损无法限制全部费用。

## 复查

在独立 MT5 实验终端内编译相应 EA，使用仓库 `mql5/Include/TradingX`，生成文件放在终端的 `MQL5/Experts/TradingX`。在仓库根目录运行以下单个区间样例，变量分别指向实验终端和本机只读投资人配置。每次启动使用不同的区间标签，报告保留在实验终端的 `tx_reports`。

```powershell
.\mql5\tools\Invoke-TxBacktest.ps1 -TerminalDir $lab -BaseConfig $viewer -Manifest .\mql5\research\fx-lab\fx-lab.json -Filter 20263512 -SymbolSuffix '.' -Leverage 500 -From 2025.01.01 -To 2026.01.01 -Model 1 -ExtraInputs @{InpShowHud=$false} -Tag fxlab-20263512-2025
python -B .\docs\review\evidence\audit_fx_lab.py .\mql5\build .\mql5\build\fx-lab-verified.csv "$lab\tx_reports"
```

核对脚本读取全部 `backtests_fxlab-*.csv`。多终端运行时，将各自的 `tx_reports` 路径依次传入。附加 `--gold-daily docs/review/evidence/2026-12-12-diversified-daily.csv` 可复算双期压力后仍盈利的日内组合与黄金的相关系数。每条成功记录需唯一匹配一个 HTML，且通过输入、订单、成交、持仓、收益和回撤核验。原始报告留在本机，台账保留文件名与 SHA-256。
