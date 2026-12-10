# QuantMonitor — Multi-Strategy MT5 Surveillance System

Decoupled full-stack quantitative strategy monitoring platform built for **10 → 100+ MT5 strategies**:

- **Backend (`monitor/backend`)**: **C# `.NET 10 LTS`** (`net10.0`, x64) — ASP.NET Core Minimal API + SignalR WebSocket push + SQLite WAL snapshot persistence + **strictly read-only native MetaQuotes MT5 Manager API** adapter (`LiveMt5ManagerDataSource`) + realistic multi-strategy simulator (`DemoSimulationDataSource`).
- **Frontend (`monitor/frontend`)**: **React 19 + TypeScript + Vite + Tailwind CSS v4** + **TradingView `lightweight-charts` v5** (K-line candlestick replay with MQ Buy/Sell/Close markers, P&L trade connectors, live SL/TP price lines) + **Apache `echarts`** (normalized multi-strategy equity curve overlay, underwater drawdown, pairwise daily-return correlation matrix). Designed for one-click deployment to **Netlify**.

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
- `GET /api/portfolio/compare?ids=id1,id2,...`
- WebSocket / SignalR Hub: `/hub/strategies`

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
