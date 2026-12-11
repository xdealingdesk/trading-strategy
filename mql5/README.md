# Trading X strategy library (MQL5)

Eighteen strategy EAs plus one market-data EA, all built on one framework (`Include/TradingX/TxCore.mqh`).
Every EA publishes the same telemetry, so the product can rank, compare and mirror them without knowing
anything about the strategy inside.

```text
mql5/
├── Include/TradingX/TxCore.mqh      framework: position book, run modes, risk, telemetry, journals
├── Experts/TradingX/TX_*_EA.mq5     one file per strategy (+ TX_MarketFeed_EA, quotes and contract specs)
├── deploy/library.json              what runs where: EA, symbol, timeframe, magic, input overrides
└── tools/*.ps1                      build, backtest, publish, mount, watchdog (Windows PowerShell 5.1)
```

## Strategies

| EA | Strategy | Family | Risk | Default chart | Magic |
|---|---|---|---|---|---|
| `TX_EmaCross_EA` | EMA 9/21 cross with EMA 200 filter | TREND | MEDIUM | XAUUSD H1 | 20263010 |
| `TX_SuperTrend_EA` | SuperTrend flip | TREND | MEDIUM | XAUUSD M30 | 20263020 |
| `TX_MacdTrend_EA` | MACD signal cross with trend filter | MOMENTUM | MEDIUM | EURUSD H1 | 20263030 |
| `TX_Ichimoku_EA` | Ichimoku cloud breakout | TREND | MEDIUM | USDJPY H4 | 20263040 |
| `TX_ParabolicSar_EA` | Parabolic SAR trend | TREND | MEDIUM | GBPUSD H1 | 20263050 |
| `TX_UtBot_EA` | UT Bot ATR trailing stop | TREND | MEDIUM | NAS100 H1 | 20263060 |
| `TX_ChandelierExit_EA` | Chandelier Exit | TREND | MEDIUM | US30 H1 | 20263070 |
| `TX_AdxDmi_EA` | ADX / DMI trend | TREND | MEDIUM | EURJPY H4 | 20263080 |
| `TX_Donchian_EA` | Donchian (Turtle) breakout | BREAKOUT | MEDIUM | XAUUSD H4 | 20263090 |
| `TX_LondonOrb_EA` | London opening range breakout | BREAKOUT | MEDIUM | GBPUSD M15 | 20263100 |
| `TX_SqueezeMomentum_EA` | Bollinger / Keltner squeeze release | MOMENTUM | MEDIUM | XAGUSD H1 | 20263110 |
| `TX_VolatilityBreakout_EA` | Previous-day range breakout | BREAKOUT | MEDIUM | NAS100 M15 | 20263120 |
| `TX_BollingerRsi_EA` | Bollinger band + RSI reversion | MEAN_REVERSION | MEDIUM | AUDCAD H1 | 20263130 |
| `TX_Rsi2_EA` | Connors RSI-2 | MEAN_REVERSION | MEDIUM | SPX500 H4 | 20263140 |
| `TX_StochPullback_EA` | Stochastic pullback in trend | MEAN_REVERSION | MEDIUM | USDCAD H1 | 20263150 |
| `TX_Martingale_EA` | Martingale averaging (capped layers, basket stop) | MARTINGALE | EXTREME | EURGBP / XAUUSD M15 | 20263200, 20263201 |
| `TX_Grid_EA` | Hedged grid (capped layers, grid stop) | GRID | EXTREME | AUDCAD / XAUUSD M15 | 20263210, 20263211 |
| `TX_Pyramid_EA` | Breakout with pyramiding into profit | TREND | HIGH | USOil H1 / XAUUSD H4 | 20263220, 20263221 |

These are well-known public strategy ideas re-implemented from their published rules. None of them is a
promise of profit: martingale and grid in particular win often and lose big, which is exactly why they carry
the EXTREME label, a layer cap and a hard basket stop. Judge a strategy by its tracked record, not its name.

Magic numbers follow `2026 3SS I`: `SS` is the strategy number, `I` the instance. One magic = one chart = one
track record. Never reuse a magic.

## Safety model

An EA sends real orders only when **all** of these hold. Anything else runs in **SHADOW**: the same signals,
a virtual position book filled at live bid/ask with commission and swap, full telemetry, zero orders.

1. `InpRunMode` is not `SHADOW`.
2. The account is a demo or contest account, **or** `InpAllowLiveTrading = true` was set by hand
   (real accounts stay locked by default).
3. `InpAllowedAccount` is 0 or matches the login.
4. Algo trading is allowed for the terminal and for the EA (`expertmode=1` in the chart profile).

`New-TxChartProfile.ps1` writes `expertmode=0` unless told otherwise, and the deployment on the London
server additionally forces `InpRunMode=1`. Going live is a deliberate, manual act.

Framework risk controls, per strategy: capital allocation, risk-% or fixed sizing, max lots, daily loss
breaker, max drawdown kill switch (flatten + halt), spread guard, optional no-overnight and Friday flat.
Swing strategies hold over the weekend like their originals (`InpFridayFlat` is off by default); the two
intraday strategies (London ORB, volatility breakout) flatten before every rollover.

A bar's entry that the entry window or the spread guard refuses is not dropped: the framework offers that bar
again, once, as soon as entries are possible — within the same bar only. This matters on H4 and D1: on this
broker the Monday bar opens on Sunday UTC (weekend guard) and the bar at server midnight opens in the rollover
spread spike, so without it every such signal was lost. Exits are not delayed; they run in the first pass.

## Tools

All scripts take `-TerminalDir`, the folder of a **portable** MT5 terminal (`terminal64.exe`, `MetaEditor64.exe`).

```powershell
# compile everything (junctions the repo into the terminal's MQL5 tree)
.\tools\Build-TxLibrary.ps1 -TerminalDir D:\mt5\MyTerminal

# backtest the whole manifest, or one EA / magic (-Filter), results in build\backtests.csv
.\tools\Invoke-TxBacktest.ps1 -TerminalDir D:\mt5\MyTerminal -BaseConfig D:\mt5\MyTerminal\config\startup.ini -SymbolSuffix '.'

# write a chart profile with every manifest instance attached, then start the terminal on it
.\tools\New-TxChartProfile.ps1 -TerminalDir D:\mt5\MyTerminal -SymbolSuffix '.' -ExtraInputs @{ InpRunMode = 1 }
.\tools\Start-TxHost.ps1 -TerminalDir D:\mt5\MyTerminal -BaseConfig D:\mt5\MyTerminal\config\startup.ini
.\tools\Stop-TxHost.ps1  -TerminalDir D:\mt5\MyTerminal
```

`-BaseConfig` is an existing MT5 start config whose `[Common]` section holds the login; the tools copy that
section into a temporary config and delete it afterwards. Nothing in this repository stores credentials.

### The London server

Two terminals share one compiled library (both junction `C:\MT5-Quant\TradingX\mql5` into their MQL5 tree):

| Folder | Role |
|---|---|
| `C:\MT5-Quant\TX-Host` | the **host**: runs the chart profile `TradingX` around the clock, every strategy in SHADOW |
| `C:\MT5-Quant\S2-XHS` | the **lab**: compiling and Strategy Tester runs; also holds the start config with the login |

Rolling out a new build or a changed manifest:

```powershell
# 1. on the server: stop the host and keep the watchdog away (a recompile would reload the EAs mid-flight)
.\tools\Stop-TxHost.ps1 -TerminalDir C:\MT5-Quant\TX-Host -Hold

# 2. from the workstation: push sources + tools over AWS SSM and compile on the server
.\tools\Publish-TxLibrary.ps1 -InstanceId i-xxxxxxxx -Region eu-west-2 -Build -TerminalDir C:\MT5-Quant\S2-XHS

# 3. on the server: rebuild the chart profile from the manifest, start, verify every EA loaded
.\tools\Deploy-TxHost.ps1 -TerminalDir C:\MT5-Quant\TX-Host -BaseConfig C:\MT5-Quant\S2-XHS\config\startup_500091.ini -SymbolSuffix '.'
```

`Deploy-TxHost.ps1` forces SHADOW and writes the charts with per-EA algo trading off unless `-Live` is
passed. Track records survive a rollout (each EA restores its ledger from `tx_state_<magic>.txt`);
`-ResetLedger` archives them first so every strategy starts from zero — use it when a strategy's rules changed.

The scheduled task `TradingX-EA-Host` (SYSTEM, at boot and every 5 minutes) runs `Watch-TxHost.ps1`: it starts
the host when it is down and restarts it when every strategy stopped reporting. Register or remove it with:

```powershell
.\tools\Install-TxHostTask.ps1 -TerminalDir C:\MT5-Quant\TX-Host -BaseConfig C:\MT5-Quant\S2-XHS\config\startup_500091.ini
.\tools\Install-TxHostTask.ps1 -TerminalDir C:\MT5-Quant\TX-Host -BaseConfig C:\MT5-Quant\S2-XHS\config\startup_500091.ini -Remove
```

Its log is `C:\MT5-Quant\TradingX\logs\tx_host.log`.

Why a special launcher: a terminal started from a Windows service, an SSM command or a scheduled task lands
on a non-interactive window station, where MT5 cannot create chart windows — charts fail with
`MDI create failed` and **no EA is attached**, although the process looks healthy. `Start-TxHost.ps1`
starts it on `WinSta0\Default`, then verifies from the terminal journal that every EA reported
`loaded successfully`.

## Telemetry contract (`MetaQuotes\Terminal\Common\Files`)

| File | Writer | Content |
|---|---|---|
| `tx_strategy_<magic>.json` | every strategy EA, ~15 s | identity, run mode, signal stage / score / bias / trigger / note, position summary, `positions[]` (one entry per open position, with its ticket), equity, return, win rate, profit factor, drawdown, last signal |
| `tx_signals_<magic>.csv` | on every fill | `utc,seq,strategy_id,magic,symbol,mode,action,price,lots,sl,tp,reason,ticket` — `ticket` pairs an `OPEN_*` row with the `CLOSE_*` row of the same position |
| `tx_trades_<magic>.csv` | on every closed trade | `exit_utc,…,side,lots,entry_utc,entry_price,exit_price,sl,tp,gross,commission,swap,net,reason` |
| `tx_state_<magic>.txt` | EA | persisted ledger, restored after a restart |
| `tradingx_live_quotes.json` | `TX_MarketFeed_EA`, 1 s | bid / ask / last tick time / age / session flag per symbol, keyed by canonical name |
| `tx_market_symbols.json` | `TX_MarketFeed_EA`, 5 min | contract specs: digits, contract size, `value_per_unit`, volume limits, swaps, margin per lot |
| `tx_backtests.json` | `Export-TxBacktestSummary.ps1`, after a backtest run | per magic and test period: trades, wins, net, profit factor, max drawdown, kill switch fired — so the product shows each strategy's backtest beside its live record |

Signal stages: `IDLE`, `SETUP`, `ARMED`, `IN_POSITION`, `COOLDOWN`, `HALTED`. A telemetry file that stops
updating means the EA is not running — treat it as offline, never as "no signal".

Money per price move: use `value_per_unit` (account currency per 1.0 of price for one lot, measured with
`OrderCalcProfit`). Do **not** derive it from `tick_value`: on this broker the tick value of the oil and
Hang Seng CFDs disagrees with the contract by a factor of ten. The framework sizes positions the same way.

## Backtesting notes

- `Invoke-TxBacktest.ps1` prints one row per job; the `Mode` column says which engine produced it:
  `TESTER` (orders filled by the Strategy Tester) or `TESTER_SHADOW` (the framework's own shadow ledger,
  the engine the host runs — add `-ExtraInputs @{ InpRunMode = 1 }`).
- The Strategy Tester remembers the inputs of an EA's last run (`MQL5\Profiles\Tester\<EA>.set`) and silently
  reuses them for every input a new run does not set. The script deletes that file before each job; do the
  same when testing by hand, or one instance's inputs leak into the next.
- The shadow engine is the stricter of the two: it charges `InpShadowCommission` per lot and fills a stop
  at the first quote beyond it, so on one-minute OHLC data its results are slightly worse than the tester's.
- Publish the results for the product with one CSV per test period (run it where the telemetry lives):

  ```powershell
  .\tools\Export-TxBacktestSummary.ps1 -Csv build\backtests_2025.csv, build\backtests_2026.csv `
      -Label '2025', '2026' -From 2025-01-01, 2026-01-01 -To 2026-01-01, 2026-12-01 -SymbolSuffix '.'
  ```
- The tools resolve their default paths in the script body, not in `param()`: Windows PowerShell 5.1 leaves
  `$PSScriptRoot` empty in parameter defaults of an advanced script started with `powershell.exe -File`,
  which is how the scheduled task runs the watchdog. Keep it that way when adding a tool.

## Adding a strategy

1. Copy `TX_EmaCross_EA.mq5` (the smallest complete example). Set `TX_STRATEGY_ID`, `TX_STRATEGY_NAME`,
   `TX_FAMILY`, `TX_RISK_CLASS` and a new `TX_DEFAULT_MAGIC` **before** including `TxCore.mqh`.
2. Decide on closed bars only (`shift >= 1`), behind `TxOnTickBegin()` and `TxIsNewBar()`.
   Trade through `TxOpen` / `TxCloseAll`, size with `TxLotsForRisk(stopDistance)`, and publish the stage with
   `TxSignal(...)` every bar — the radar and the trenches board are built from it.
   `TxIsNewBar()` can return true more than once for the same bar (a failed data read, or an entry deferred by
   the entry window / spread guard), so keep the per-bar logic a function of the closed bars: no counters that
   step once per call.
3. Add an instance to `deploy/library.json`, then build, backtest and publish.
