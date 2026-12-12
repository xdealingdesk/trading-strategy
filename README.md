# Gold Intraday Quant Strategies and the Trading X Strategy Library

Source for the Trading X CFD strategy product: TradingView **Pine Script v6** research scripts, **MQL5 Expert
Advisors** on one shared framework (TxCore) that do all the trading on MetaTrader 5 (AWS London, `eu-west-2`), a
**C# monitor** (API + React site) that publishes their records, and a TradingView webhook **bridge** for
strategies that exist only on TradingView.

**One execution stack (decided 2026-12-12):** every strategy that places orders runs as an MQL5 EA on TxCore, and
services are C#. Python remains only for the TradingView bridge and for quant research scripts. No strategy
executes in two places: the bridge refuses the magic numbers that belong to EAs.

---

## 1. Gold intraday S1 / S2

| Strategy | EA | Chart | Magic | Pine reference |
|---|---|---|---|---|
| **S1 Traditional**: SuperTrend (14, 3) flip in the EMA 50/200 regime, 3 x ATR catastrophe stop | `TX_GoldS1_EA` | XAUUSD M30 | `20262101` | `pine/gold_trad_supertrend_intraday_cfd.pine` |
| **S2 XHS 4-Engine**: vol multiplier + SMC + QuantKa + rule score, 1.5 x ATR stop, 2 R target | `TX_GoldS2_EA` | XAUUSD H1 | `20262102` | `pine/gold_xhs_ai_quant_intraday_cfd.pine` |

Each runs on its own MT5 account and terminal, in **SHADOW first**; only a person switches an account to LIVE
([runbook](docs/operations/gold-s1-s2-ea.md)). Defaults: fixed 0.10 lot (S2 scaled 0.4–1.5x by volatility), at
most 0.25 lot, daily loss breaker 3 %, drawdown kill switch 30 %, broker-side stops.

The EA and its Pine script decide alike: on the bar that has just closed, with the same formulas, the same
same-bar rule (a bar that closes a position never opens one) and the same no-overnight schedule. Times are on
the session clock, New York + 5 h: UTC in US winter and one hour earlier in UTC during US daylight saving, so
nothing crosses the 17:00 New York rollover in summer.

| | Entries from (signal bar close) | Last signal bar closes before | Flatten |
|---|---|---|---|
| S1 Mon–Thu | 01:00 (20:00 NY the evening before) | 20:00 (15:00 NY) | 21:30 (16:30 NY) |
| S1 Friday | 01:00 | 19:00 (14:00 NY) | 20:30 (15:30 NY) |
| S2 Mon–Thu | 01:00 | 19:00 (14:00 NY) | 21:00 (16:00 NY) |
| S2 Friday | 01:00 | 18:00 (13:00 NY) | 20:00 (15:00 NY) |

Holiday early closes are not handled. Details and the remaining EA/Pine differences: [mql5/README.md](mql5/README.md).

### Historical Pine backtest (before the 2026-12-12 fixes)

> **Not current.** Recorded on `OANDA:XAUUSD` (`2025-01-01` to `2026-12-10`, `use_bar_magnifier = true`, fixed
> `0.10` lot on `$10,000`, `$0.40/oz` estimated spread + slippage) with the scripts as they were before the
> 2026-12-12 changes (US daylight-saving schedule, Friday times, S2 cutoffs, same-bar rule). The numbers no longer
> describe the current scripts and must be re-run. Pine results do not transfer to the MT5 EAs without broker-data
> verification. In S2 the "Vol-Adjusted Multiplier" is `medVol / curVol` (not an ML forecast) and the
> "Direction Score" is a rule-weighted technical score.

| Strategy | Timeframe | MT5 Magic | Trades (2Y) | Win Rate | Avg W/L | Profit Factor | 2Y Net Profit | Max DD | Long / Short PF |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| S1 Traditional (`SuperTrend 14,3 + EMA50/200`) | 30m | `20262101` | 196 | 47.96% | 1.39 | 1.285 | +$6,177 | 19.9% | 1.188 / 1.434 |
| S1 Traditional (Alt) | 15m | `20262101` | 386 | 44.04% | 1.60 | 1.260 | +$10,287 | 26.9% | 1.298 / 1.226 |
| S2 XHS 4-Engine (`Vol-Mult + SMC + QuantKa + Rule Score`) | 1H | `20262102` | 644 | 46.74% | 1.49 | 1.311 | +$21,734 | 16.8% | 1.199 / 1.424 |

---

## 2. Strategy library and forward pilots

- **Library**: 18 well-known public strategy ideas, 21 instances ([deploy/library.json](mql5/deploy/library.json)),
  running around the clock in SHADOW on the host terminal. Rules, magics, telemetry and tools:
  [mql5/README.md](mql5/README.md); backtests with costs: [2026-12-11 review](docs/review/2026-12-11-trading-x-review.md).
- **Forward pilots**: three EAs, each on its own test account
  ([deploy/forward-candidates.json](mql5/deploy/forward-candidates.json),
  [operations](docs/operations/golden-river-forward.md), [research](docs/operations/forward-candidate-research.md)).
- Pine-only research baselines (not executed): `gold_supertrend_ema_regime`, `gold_nous_orderflow_strategy`,
  `gold_macro_cross_asset_hedge`; `gold_pro_cockpit_indicator` is an indicator.

---

## 3. Repository structure

```text
trading-strategy/
├── pine/                                  # TradingView Pine v6: S1/S2 research references + baselines
├── mql5/
│   ├── Include/TradingX/                  # TxCore framework, Pine built-ins, restart-safe entry guards
│   ├── Experts/TradingX/TX_*_EA.mq5       # every executing strategy (S1/S2, library, forward pilots, market feed)
│   ├── TradingX_RealMt5*.mq5/.mqh         # real-account exporter EA + service for the monitor's RealMt5 mode
│   ├── deploy/*.json                      # manifests: library, forward pilots, gold S1/S2, account bindings
│   └── tools/*.ps1                        # build, backtest, publish, install, watchdog (Windows PowerShell 5.1)
├── monitor/                               # surveillance product (see monitor/README.md)
│   ├── backend/                           # C# .NET 10 API: MT5 Manager API (read-only), SignalR, SQLite
│   └── frontend/                          # React 19 + Vite site (Netlify)
├── bridge/                                # TradingView webhook/WebSocket -> MT5 bridge (Python), TradingView-only strategies
│   ├── config/bridge_config.example.json  # sanitized template (no S1/S2 mappings; EA magics are refused)
│   ├── src/tradingx_bridge/               # Starlette hub, risk kernel, MT5 executor, event store
│   ├── scripts/                           # run_tv_mt5_bridge.py, ws_mt5_client.py
│   └── tests/
└── docs/                                  # reviews (docs/review) and runbooks (docs/operations)
```

---

## 4. Safety and execution notes

- An EA sends real orders only when its run mode is not SHADOW, its account lock matches, algo trading is on,
  and, on a REAL account, a person set `InpAllowLiveTrading = true`. Deploy manifests cannot set it: the
  manifest validator rejects it.
- Installers default to SHADOW. LIVE needs explicit switches, a test-group confirmation and a verified SHADOW
  install of the same EX5; every install is written to an audit log and the Windows event log.
- Magic numbers: S1/S2 `20262101`/`20262102`, library `20263000–20263999`. One magic is one chart and one track
  record; never reuse one.
- Every EA writes `tx_strategy_<magic>.json` telemetry to MT5 `Common\Files` about every 15 s; the monitor
  reads it. A file that stops updating means the EA is offline, never "no signal".
- The bridge authenticates every endpoint except liveness with a 32+ character secret (header only, never in a
  URL), maps only allowlisted TradingView tickers and rejects orders without a stop loss unless configured.
