# Gold Intraday Quant Trading Strategies (`S1 Traditional` + `S2 XHS AI 4-Engine`)

Production source code for the **No-Overnight CFD Gold (`XAUUSD`) Quantitative Trading System**, pairing **TradingView Pine Script v6** research/alert strategies with **Native MT5 MQL5 EAs** deployed on AWS London (`eu-west-2`), plus an optional **TradingView Webhook + WebSocket -> Local MT5 Bridge** and **Daily SSM PnL Telemetry Reporter**.

---

## 1. Core Strategies (Verified No-Overnight CFD Performance)

Backtested on `OANDA:XAUUSD` via TradingView **Deep Backtesting** (`2025-01-01` to `2026-12-10`, `use_bar_magnifier = true`, fixed `0.10` lot on `$10,000` capital, `$0.40/oz` realistic round-trip spread + slippage, **zero overnight swap**):

| Strategy | Timeframe | MT5 Magic | Trades (2Y) | Win Rate | Avg W/L | Profit Factor | 2Y Net Profit | Max DD | Long / Short PF |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| **S1 Traditional (`SuperTrend 14,3 + EMA50/200`)** | **30m** | `20262101` | 196 | **47.96%** | 1.39 | **1.285** | **+$6,177** | 19.9% | 1.188 / 1.434 |
| S1 Traditional (Alt) | 15m | `20262101` | 386 | 44.04% | 1.60 | 1.260 | +$10,287 | 26.9% | 1.298 / 1.226 |
| **S2 XHS AI 4-Engine (`TimesFM + SMC + QuantKa + AI Committee`)** | **1H** | `20262102` | **644** | **46.74%** | **1.49** | **1.311** | **+$21,734** | **16.8%** | **1.199 / 1.424** |

> **No-Overnight CFD Protection**: Both strategies enforce strict UTC cutoff & pre-rollover flat windows (`21:30 UTC` / `21:00 UTC` Mon–Thu; `20:45 UTC` / `20:30 UTC` Fri) to avoid daily `22:00 UTC` CFD swap rollover fees (and Wednesday 3x swap).

---

## 2. Repository Structure

```text
trading-strategy/
├── pine/
│   ├── gold_trad_supertrend_intraday_cfd.pine     # S1 Traditional M30 No-Overnight (Pine v6 + Webhook JSON)
│   ├── gold_xhs_ai_quant_intraday_cfd.pine        # S2 XHS AI 4-Engine H1 No-Overnight (Pine v6 + Webhook JSON)
│   ├── gold_nous_orderflow_strategy.pine          # Native Pine v6 Footprint OrderFlow benchmark (COMEX GC1!)
│   ├── gold_supertrend_ema_regime.pine            # Original 4H SuperTrend+EMA baseline
│   └── gold_macro_cross_asset_hedge.pine          # Original 4H DXY+US10Y+Donchian baseline
├── mql5/
│   ├── Gold_S1_Trad_IntradayCFD_EA.mq5            # S1 Native MQL5 EA (Wilder RMA parity, No-Overnight Timer, JSON telemetry)
│   └── Gold_S2_XHS_AI_IntradayCFD_EA.mq5          # S2 Native MQL5 EA (4-Engine + TimesFM Vol Sizing, No-Overnight Timer, JSON telemetry)
└── bridge/
    ├── config/bridge_config.example.json          # Sanitized Webhook/WebSocket bridge config template
    ├── src/tradingview_mcp/bridge/                # Starlette HTTP Webhook + WebSocket Hub + Risk Kernel + MT5 Executor
    ├── scripts/
    │   ├── run_tv_mt5_bridge.py                   # Local Webhook + WebSocket server entrypoint
    │   ├── ws_mt5_client.py                       # Real-time WebSocket CLI monitor
    │   ├── fetch_london_ea_daily_report.py        # AWS SSM daily PnL, return %, win rate & zero-swap auditor
    │   └── configure_london_accounts.py           # Remote SSM MT5 startup INI provisioning helper
    └── tests/test_tv_mt5_bridge.py                # Unit & WebSocket integration tests
└── monitor/                                       # Decoupled Multi-Strategy Quant Surveillance System (10-100+ strategies)
    ├── README.md                                  # Windows Service & Netlify deployment guide
    ├── backend/                                   # C# .NET 10 LTS + Native MT5 Manager API (read-only) + SignalR + SQLite WAL
    └── frontend/                                  # React 19 + TS + Vite + TradingView Lightweight Charts v5 + Apache ECharts (Netlify)
```

---

## 3. Safety & Execution Notes

- Both MQL5 EAs default to **`InpAllowLiveTrading = false`** (safe on Strategy Tester & Demo accounts; real-money accounts require explicit manual opt-in).
- Both MQL5 EAs use isolated Magic Numbers (`20262101` for S1, `20262102` for S2) and never touch manual trades.
- Both MQL5 EAs emit live JSON telemetry (`quant_telemetry_S1.json`, `quant_telemetry_S2.json`) to MT5 `Common\Files` every 60 seconds for zero-interference daily PnL reporting via AWS SSM.
