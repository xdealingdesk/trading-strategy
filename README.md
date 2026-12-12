# Trading X 自营策略管理台

这个仓库维护运营者自己的策略、MT5 EA、回测和策略账户对账。三套执行策略各自绑定一个 T 组账户，管理台同时展示组合汇总、各户净值与回撤、持仓和对账状态。

| 用途 | 策略 | 品种与周期 | Magic |
| --- | --- | --- | ---: |
| T 组券商执行 | Gold TrendPullback | XAUUSD. H1 | 20263230 |
| T 组券商执行 | Dow Morning Drift | US30. H1 | 20263418 |
| T 组券商执行 | Nasdaq Week Open | NAS100. H1 | 20263423 |
| 离线比较基准 | EMA Cross | XAUUSD. H1 | 20263010 |
| 黄金研究 | [S1 SuperTrend + EMA](mql5/research/gold-s1-s2/) | XAUUSD. M30 | 20262101 |
| 黄金研究 | [S2 XHS 多因子评分](mql5/research/gold-s1-s2/) | XAUUSD. H1 | 20262102 |

## 日常使用

打开[生产网站](https://trading-x-arena.netlify.app)，使用运营者入口查看账户权益、已实现与浮动损益、持仓、风控、心跳和对账状态。运营备注和下次复核日期可以在策略详情中维护。回测档案按窗口、起始资金、模型、EX5 及参数版本展示。[分散化研究与验收](docs/review/2026-12-12-diversification.md) · [首版策略取舍](docs/review/2026-12-12-owner-desk.md)

## 代码与数据流

- [实时行情、持仓与执行权限](docs/operations/owner-stream.md)说明 MT5 Manager 事件、运营者 WebSocket、[C++20 接入库](native/TradingX.Stream/README.md)与 EA 的职责。三个 T 组生产账户允许已授权运营者市价开多、开空和按票全平，最终风控与执行由绑定 EA 完成。
- [MT5 生产绑定](mql5/deploy/accounts.json)登记专户、登录服务器、终端、策略和 watchdog。[策略参数](mql5/deploy/forward-candidates.json)和[基准参数](mql5/deploy/benchmark.json)分别进入执行和研究流程。报价专用 EA 独立运行。[MT5 开发与回测](mql5/README.md) · [生产运行手册](docs/operations/owner-cash.md)
- [监控服务与网站](monitor/README.md)采用 ASP.NET Core、SQLite、React 和 TypeScript。EA 心跳描述运行状态。MT5 Manager 提供柜台成交、账户、资金变动和持仓。网页保存运营记录，EA 交易入口位于专户终端。
- [交易执行](mql5/Experts/TradingX)通过共有 TxCore 处理 sizing、风控、交易回报和重启。研究与验收使用 MT5 Strategy Tester。
- 旧策略源码、Pine 研究和完整旧部署清单可从 Git 提交 `8e51e8f` 复查。2026-12-12 的[全库复核](docs/review/2026-12-12-ea-platform-upgrade.md)与原生报告证据保留，便于复算历史。独立的 Python webhook preview 工具不参与生产下单或台账。
