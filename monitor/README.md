# GMFX / QuantMonitor — GMGN-Style CFD Paper Trading & Multi-Strategy MT5 Surveillance System

Decoupled full-stack platform combining a **GMGN.ai-style high-velocity CFD Paper Trading Arena (GMFX)** with a **10 → 100+ MT5 Multi-Strategy Surveillance Cockpit**:

- **Backend (`monitor/backend`)**: **C# `.NET 10 LTS`** (`net10.0`, x64) — ASP.NET Core Minimal API + SignalR dual live streams (`PortfolioSnapshot` + `ArenaTick`) + SQLite WAL persistence + **strictly read-only native MetaQuotes MT5 Manager API** adapter (`LiveMt5ManagerDataSource`) + **ECN CFD Paper Trading & Copy-Trade Engine** (`PaperTradingArenaService` with Bid/Ask spread fills, leverage margin/50% Stop-Out, 10%–100% partial close, Zero-Overnight auto-flat shield, 3-column Trenches signal radar, Smart Money K-line avatar feed, verified Callouts, and up to 10 concurrent Copy-Trade tasks).
- **Frontend (`monitor/frontend`)**: **React 19 + TypeScript + Vite + Tailwind CSS v4** styled in exact GMGN obsidian dark terminal tokens (`#0C0C0F` / `#111214` / `#86D99F` / `#F26682` / `#F2C366`) + **TradingView `lightweight-charts` v5** (K-line candlestick replay with overlaid circular Smart Money & Official EA avatars, live Entry/SL/TP lines) + **Apache `echarts`** (normalized multi-strategy equity curve overlay, underwater drawdown, pairwise daily-return correlation matrix) + HTML5 Canvas PNG PnL Share Card exporter. Designed for one-click deployment to **Netlify**.

---

## 1. Backend Quick Start (`.NET 10 LTS` on Windows x64)

### Local Development (Demo Mode — zero credentials needed)
```powershell
cd monitor/backend
dotnet test QuantMonitor.sln -c Release
dotnet run --project src/QuantMonitor.Api --urls http://0.0.0.0:5080
```
API endpoints:
- `GET /api/health`
- `GET /api/portfolio/overview`
- `GET /api/strategies`
- `GET /api/strategies/{id}`
- `GET /api/strategies/{id}/deals`
- `GET /api/strategies/{id}/trades`
- `GET /api/strategies/{id}/candles?tf=M30&bars=360`
- `GET /api/library/status` and `GET /api/library/strategies/{magic}` report EA heartbeat and TxCore entry checks separately. SHADOW uses virtual fills. LIVE on a designated test account uses the broker's order path with test funds.
- `GET /api/library/backtests` returns the MT5 Tester archive grouped by magic, EA, instrument and timeframe, including research EAs without a forward terminal. The website exposes it under **策略库 → EA 回测档案**. The archive reports invalid row counts and exposes recorded EX5/inputs hashes and leverage. Legacy reports without a closing mark retain a null equity return.
- An optional sibling `tx_research_coverage.json` supplies confirmed missing inputs under `coverageGaps`. Schema 1 contains an `items` array with magic, strategyId, ea, symbol, timeframe, status (`MISSING_DATA`), from, to and reason. Gaps are searchable independently of tested returns.
- `GET /api/portfolio/compare?ids=id1,id2,...`
- WebSocket / SignalR Hub: `/hub/strategies`

Library position and fill data come from the current EA journal identity (magic, symbol, strategy ID and execution mode). An individual partial close can have its own exit deal. The displayed fill tail is bounded; the trailing 30-day realized sum includes all matching exits in the window. The broker contract value is consumed as USD only when the feed supplies USD account currency. Journal files currently omit account login on individual rows. A deployment that assigns an existing magic and execution mode to another account must archive its old journal files or assign a new magic to preserve account attribution.

### Production Deployment on AWS London Windows Server 2025 (Live MT5 Manager Mode)
1. Place official MetaQuotes x64 SDK DLLs (gitignored) into `monitor/backend/libs/mt5/`:
   - `MetaQuotes.MT5CommonAPI64.dll`
   - `MetaQuotes.MT5ManagerAPI64.dll`
   - `MT5APIManager64.dll`
2. Publish a Release build:
   ```powershell
   dotnet publish src/QuantMonitor.Api/QuantMonitor.Api.csproj -c Release -r win-x64 --self-contained true -o C:\MT5-Quant\Monitor\app
   ```
3. Copy `appsettings.Example.json` to `C:\MT5-Quant\Monitor\app\appsettings.Local.json` (gitignored) and configure:
   - `Monitor:Mode = "Live"`
   - `Monitor:Auth:RequireApiKey = true` + strong random `ApiKey`
   - `Monitor:Mt5Manager:Server`, read-only `Login`, `Password`, and `GroupMask` (e.g. `demo\GR*`)
   - `Monitor:Cors:AllowedOrigins` with your Netlify domain (`https://<site>.netlify.app`)
4. Register as a native Windows Service:
   ```powershell
   sc.exe create QuantMonitorApi binPath= "C:\MT5-Quant\Monitor\app\QuantMonitor.Api.exe --urls http://127.0.0.1:5080" start= auto
   sc.exe start QuantMonitorApi
   ```
5. Put **Caddy** or **Cloudflare Tunnel** on port `443` (HTTPS/WSS) in front of `127.0.0.1:5080` so the Netlify HTTPS frontend connects cleanly over TLS/WSS.

### Strategy accounts: execution, labels, data quality

- **Execution.** Every strategy runs as a native MQL5 EA (TxCore). This service only reads: the MT5 Manager API (Live mode), the
  MQL5 exporter files (RealMt5 mode) and the TxCore telemetry in MT5 `Common\Files` (strategy library). It starts no Python process
  (the old `--strategy-runner-service` switch and the RealMt5 Python poller are gone).
- **S1 / S2.** The TxCore EAs keep magic `20262101` on login `500090` and `20262102` on `500091`, so the Live ids
  `mt5-500090-20262101` / `mt5-500091-20262102` stay valid. Once an EA also writes `tx_strategy_<magic>.json`, the arena lists
  that strategy once, as `lib-<magic>`; the monitor account leaves the arena and is only tracked to deliver reductions and closes
  of copies opened under it earlier. `Mt5Manager:StrategyLabels:<login>:LibraryMagic` is only needed when a login's Manager-API
  magic differs from its telemetry magic, and never hides an account whose telemetry is missing.
- **Real money vs test money** — one rule for the monitor accounts and the library (`Configuration/AccountClassifier.cs`):
  1. broker trade mode `DEMO` / `CONTEST` → test money;
  2. a login in `Monitor:AccountClassification:TestAccountLogins` → test money;
  3. an account group containing one of `TestGroupKeywords` (default `test`, `demo`, `contest`) → test money. TxCore telemetry and
     the RealMt5 exporter carry no group: the group last seen for that login through the Manager API is used;
  4. trade mode `REAL` **and** a login in `RealMoneyAccountLogins` → real money (`LIVE_STRATEGY`);
  5. anything else → `UNVERIFIED`, shown as simulated ("账户性质待核实"). Brokers host test groups on REAL servers
     (`GR\Test\STP_TEST`), so `REAL` alone never makes an account real money.

  The legacy keys `StrategyLibrary:TestAccountLogins` and `Arena:ShadowGroupKeywords` are still read and merged in. Example:
  ```json
  "AccountClassification": {
    "TestAccountLogins": [ 988812497, 988812498, 988812499, 500090, 500091 ],
    "RealMoneyAccountLogins": [],
    "TestGroupKeywords": [ "test", "demo", "contest" ]
  }
  ```
- **RealMt5 mode** (not used in production) reads only `tradingx_account_<login>.json` written by
  `mql5/TradingX_RealMt5Exporter.mq5` / `TradingX_RealMt5Service.mq5` (`Monitor:RealMt5:ExportDir`, default: the service
  account's MT5 `Common\Files`). An account is complete only after two consistent reads of a fresh file; older than
  `StaleThresholdSeconds` (120) it is `OFFLINE`. Server-time offset: the EA's value first, then the MarketFeed EA's
  `tx_market_symbols.json`, then `Monitor:RealMt5:ServerUtcOffsetSeconds`. Removed keys: `SnapshotPath`, `AutoManagePoller`,
  `PythonExePath`, `PollerScriptPath`.
- **Incomplete snapshots** (failed login, failed position or deal query, a balance that moved without its deal) never move
  drawdown peaks, the day-start equity, the history table or copy-trade state, and report no "today" figure; the home KPI sums
  the per-strategy today figures and counts the strategies left out. Drawdown marks stored before this rule are ignored at
  startup and rebuilt from complete snapshots (`strategy_drawdown_marks.confirmed`); trade-history drawdown is recomputed from the
  complete deal history every round.
- **Account pool** (`real_mt5_accounts.json`): a file that cannot be read or decrypted is reported (`503` with the reason, and in
  `/api/admin/diagnostics`) and never rewritten; fix or restore it by hand.

---

## 2. Frontend Quick Start & Netlify Deployment

### Local Development
```powershell
cd monitor/frontend
pnpm install
pnpm dev
```
Open `http://localhost:5173` (Vite proxies `/api` and `/hub` directly to `http://localhost:5080`).

### Deploy to Netlify
1. Connect `xdealingdesk/trading-strategy` in Netlify.
2. Set **Base directory** to `monitor/frontend` (Netlify automatically loads `monitor/frontend/netlify.toml`: `command = "pnpm build"`, `publish = "dist"`, SPA redirect `/* -> /index.html 200`).
3. Set environment variable `VITE_API_BASE_URL` to your London HTTPS endpoint (e.g. `https://quant-api.yourdomain.com`).
4. **Never store API keys in `VITE_*` variables.** Enter the Bearer API Key at runtime inside the app's **Connection Settings** modal.
