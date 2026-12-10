"""Starlette HTTP Webhook + WebSocket Real-Time Execution Hub for TradingView -> MT5."""

from __future__ import annotations

import asyncio
import hmac
import json
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from typing import Any

from pydantic import ValidationError
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import HTMLResponse, JSONResponse
from starlette.routing import Route, WebSocketRoute
from starlette.websockets import WebSocket, WebSocketDisconnect

from tradingview_mcp.bridge.models import BridgeConfig, TradingViewSignal
from tradingview_mcp.bridge.mt5_executor import ExecutionRouter
from tradingview_mcp.bridge.risk_kernel import (
    is_entry_allowed,
    seconds_until_flatten,
    should_force_flatten,
)


class WebSocketBroadcaster:
    """Manages active WebSocket subscribers (/ws/stream and /ws/mt5-relay)."""

    def __init__(self) -> None:
        self._clients: set[WebSocket] = set()
        self._relays: set[WebSocket] = set()

    @property
    def client_count(self) -> int:
        return len(self._clients)

    @property
    def relay_count(self) -> int:
        return len(self._relays)

    async def connect(self, ws: WebSocket, relay: bool = False) -> None:
        await ws.accept()
        if relay:
            self._relays.add(ws)
        else:
            self._clients.add(ws)

    def disconnect(self, ws: WebSocket) -> None:
        self._clients.discard(ws)
        self._relays.discard(ws)

    async def broadcast(self, event_type: str, data: dict[str, Any], include_relays: bool = True) -> None:
        payload = json.dumps(
            {
                "type": event_type,
                "ts_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                "data": data,
            },
            ensure_ascii=False,
        )
        targets = list(self._clients) + (list(self._relays) if include_relays else [])
        stale: list[WebSocket] = []
        for ws in targets:
            try:
                await ws.send_text(payload)
            except Exception:
                stale.append(ws)
        for ws in stale:
            self.disconnect(ws)


def _verify_secret(expected: str, provided: str | None) -> bool:
    if not provided:
        return False
    return hmac.compare_digest(expected.encode("utf-8"), provided.encode("utf-8"))


def _extract_auth_token(request: Request, body_dict: dict[str, Any] | None = None) -> str | None:
    if body_dict and isinstance(body_dict.get("secret"), str):
        return body_dict["secret"]
    hdr = request.headers.get("x-webhook-secret") or request.headers.get("authorization")
    if hdr:
        if hdr.lower().startswith("bearer "):
            return hdr[7:].strip()
        return hdr.strip()
    return request.query_params.get("token")


def create_bridge_app(
    config: BridgeConfig,
    router: ExecutionRouter,
    enable_background_tasks: bool = True,
) -> Starlette:
    hub = WebSocketBroadcaster()
    bg_tasks: list[asyncio.Task[Any]] = []

    async def _watchdog_loop() -> None:
        """Independent local CFD No-Overnight Guardian & Shadow SL/TP evaluator."""
        while True:
            try:
                now = datetime.now(timezone.utc)
                # 1. Evaluate Shadow SL/TP hits against live MT5 quotes
                sl_tp_hits = await asyncio.to_thread(router.check_shadow_sl_tp)
                for hit in sl_tp_hits:
                    await hub.broadcast("shadow_sl_tp", hit)

                # 2. Enforce local No-Overnight flatten cutoff regardless of TradingView alert arrival
                must_flat, reason = should_force_flatten(now, config.no_overnight)
                if must_flat:
                    state = await asyncio.to_thread(router.get_live_state, now)
                    if state["open_positions"]:
                        res = await asyncio.to_thread(
                            router.flatten_all_managed,
                            f"LOCAL_NO_OVERNIGHT_GUARD:{reason}",
                            None,
                            now,
                        )
                        await hub.broadcast("watchdog_flatten", res.model_dump())
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                await hub.broadcast("watchdog_error", {"error": str(exc)})
            await asyncio.sleep(config.no_overnight.watchdog_interval_sec)

    async def _telemetry_loop() -> None:
        while True:
            try:
                if hub.client_count > 0 or hub.relay_count > 0:
                    now = datetime.now(timezone.utc)
                    state = await asyncio.to_thread(router.get_live_state, now)
                    entry_ok, win_reason = is_entry_allowed(now, config.no_overnight)
                    state["session_gate"] = {
                        "entry_allowed": entry_ok,
                        "reason": win_reason,
                        "seconds_to_eod_flatten": seconds_until_flatten(now, config.no_overnight),
                        "ws_clients": hub.client_count,
                        "ws_relays": hub.relay_count,
                    }
                    await hub.broadcast("telemetry", state, include_relays=False)
            except asyncio.CancelledError:
                raise
            except Exception:
                pass
            await asyncio.sleep(2.0)

    @asynccontextmanager
    async def lifespan(_app: Starlette):
        if enable_background_tasks:
            bg_tasks.append(asyncio.create_task(_watchdog_loop()))
            bg_tasks.append(asyncio.create_task(_telemetry_loop()))
        try:
            yield
        finally:
            for t in bg_tasks:
                t.cancel()
            bg_tasks.clear()
            router.backend.shutdown()

    async def health(_request: Request) -> JSONResponse:
        now = datetime.now(timezone.utc)
        state = await asyncio.to_thread(router.get_live_state, now)
        entry_ok, win_reason = is_entry_allowed(now, config.no_overnight)
        return JSONResponse(
            {
                "status": "ok",
                "execution_mode": config.execution_mode,
                "mt5_connected": state["mt5"]["connected"],
                "mt5_login": state["mt5"]["login"],
                "mt5_account_type": state["mt5"]["account_type"],
                "mt5_trade_allowed": state["mt5"]["trade_allowed"],
                "symbol": state["mt5"]["symbol"],
                "bid": state["mt5"]["bid"],
                "ask": state["mt5"]["ask"],
                "spread_points": state["mt5"]["spread_points"],
                "swap_long": state["mt5"]["swap_long"],
                "no_overnight_enabled": config.no_overnight.enabled,
                "entry_window_open": entry_ok,
                "entry_window_reason": win_reason,
                "seconds_to_eod_flatten": seconds_until_flatten(now, config.no_overnight),
                "open_positions_count": len(state["open_positions"]),
                "ws_clients": hub.client_count,
                "ws_relays": hub.relay_count,
            }
        )

    async def api_state(_request: Request) -> JSONResponse:
        now = datetime.now(timezone.utc)
        state = await asyncio.to_thread(router.get_live_state, now)
        entry_ok, win_reason = is_entry_allowed(now, config.no_overnight)
        state["session_gate"] = {
            "entry_allowed": entry_ok,
            "reason": win_reason,
            "seconds_to_eod_flatten": seconds_until_flatten(now, config.no_overnight),
            "ws_clients": hub.client_count,
            "ws_relays": hub.relay_count,
        }
        return JSONResponse(state)

    async def webhook_tradingview(request: Request) -> JSONResponse:
        try:
            raw_body = await request.body()
            body_text = raw_body.decode("utf-8").strip()
            body_dict = json.loads(body_text)
            if not isinstance(body_dict, dict):
                return JSONResponse({"ok": False, "status": "INVALID_JSON", "message": "Expected JSON object"}, status_code=400)
        except Exception as exc:
            return JSONResponse({"ok": False, "status": "INVALID_JSON", "message": f"Malformed JSON: {exc}"}, status_code=400)

        token = _extract_auth_token(request, body_dict)
        if not _verify_secret(config.webhook_secret, token):
            return JSONResponse({"ok": False, "status": "REJECTED_AUTH", "message": "Invalid webhook secret"}, status_code=401)

        try:
            signal = TradingViewSignal.model_validate(body_dict)
        except ValidationError as exc:
            return JSONResponse(
                {"ok": False, "status": "INVALID_SCHEMA", "errors": json.loads(exc.json())},
                status_code=422,
            )

        res = await asyncio.to_thread(router.process_signal, signal)
        await hub.broadcast("execution", res.model_dump())
        http_code = 200 if res.ok or res.status.startswith(("DUPLICATE", "SKIPPED", "NO_POSITION", "REJECTED_")) else 500
        return JSONResponse(res.model_dump(), status_code=http_code)

    async def api_flatten_all(request: Request) -> JSONResponse:
        body_dict: dict[str, Any] | None = None
        try:
            raw = await request.body()
            if raw:
                body_dict = json.loads(raw.decode("utf-8"))
        except Exception:
            body_dict = None
        token = _extract_auth_token(request, body_dict)
        if not _verify_secret(config.webhook_secret, token):
            return JSONResponse({"ok": False, "status": "REJECTED_AUTH", "message": "Invalid secret"}, status_code=401)

        res = await asyncio.to_thread(router.flatten_all_managed, "MANUAL_API_FLATTEN")
        await hub.broadcast("execution", res.model_dump())
        return JSONResponse(res.model_dump())

    async def ws_stream(ws: WebSocket) -> None:
        await hub.connect(ws, relay=False)
        try:
            # Send immediate state snapshot on connect
            now = datetime.now(timezone.utc)
            state = await asyncio.to_thread(router.get_live_state, now)
            entry_ok, win_reason = is_entry_allowed(now, config.no_overnight)
            state["session_gate"] = {
                "entry_allowed": entry_ok,
                "reason": win_reason,
                "seconds_to_eod_flatten": seconds_until_flatten(now, config.no_overnight),
                "ws_clients": hub.client_count,
                "ws_relays": hub.relay_count,
            }
            await ws.send_text(json.dumps({"type": "telemetry", "data": state}, ensure_ascii=False))

            while True:
                msg_text = await ws.receive_text()
                try:
                    msg = json.loads(msg_text)
                except Exception:
                    await ws.send_text(json.dumps({"type": "error", "message": "invalid JSON"}))
                    continue

                cmd = str(msg.get("cmd", "")).lower()
                if cmd == "ping":
                    await ws.send_text(json.dumps({"type": "pong", "ts_utc": datetime.now(timezone.utc).isoformat()}))
                elif cmd == "status":
                    st = await asyncio.to_thread(router.get_live_state)
                    await ws.send_text(json.dumps({"type": "telemetry", "data": st}, ensure_ascii=False))
                elif cmd == "dispatch_signal":
                    if not _verify_secret(config.webhook_secret, msg.get("secret")):
                        await ws.send_text(json.dumps({"type": "error", "status": "REJECTED_AUTH", "message": "Invalid secret"}))
                        continue
                    try:
                        sig = TradingViewSignal.model_validate(msg.get("payload", {}))
                    except ValidationError as exc:
                        await ws.send_text(json.dumps({"type": "error", "status": "INVALID_SCHEMA", "errors": json.loads(exc.json())}))
                        continue
                    res = await asyncio.to_thread(router.process_signal, sig)
                    await hub.broadcast("execution", res.model_dump())
                else:
                    await ws.send_text(json.dumps({"type": "error", "message": f"Unknown cmd: {cmd}"}))
        except WebSocketDisconnect:
            hub.disconnect(ws)
        except Exception:
            hub.disconnect(ws)

    async def ws_mt5_relay(ws: WebSocket) -> None:
        """Authenticated WebSocket connector for remote/local MT5 worker relays."""
        token = ws.query_params.get("token") or ws.headers.get("x-webhook-secret")
        if not _verify_secret(config.webhook_secret, token):
            await ws.close(code=4401, reason="Unauthorized")
            return
        await hub.connect(ws, relay=True)
        try:
            await ws.send_text(
                json.dumps(
                    {
                        "type": "relay_connected",
                        "execution_mode": config.execution_mode,
                        "managed_magics": sorted(config.managed_magics()),
                    }
                )
            )
            while True:
                msg_text = await ws.receive_text()
                try:
                    msg = json.loads(msg_text)
                except Exception:
                    continue
                if msg.get("type") == "signal":
                    try:
                        sig = TradingViewSignal.model_validate(msg.get("payload", {}))
                        res = await asyncio.to_thread(router.process_signal, sig)
                        await hub.broadcast("execution", res.model_dump())
                    except ValidationError as exc:
                        await ws.send_text(json.dumps({"type": "ack_error", "errors": json.loads(exc.json())}))
                elif msg.get("type") == "ping":
                    await ws.send_text(json.dumps({"type": "pong"}))
        except WebSocketDisconnect:
            hub.disconnect(ws)
        except Exception:
            hub.disconnect(ws)

    async def dashboard(_request: Request) -> HTMLResponse:
        return HTMLResponse(_DASHBOARD_HTML)

    routes = [
        Route("/", dashboard, methods=["GET"]),
        Route("/health", health, methods=["GET"]),
        Route("/api/state", api_state, methods=["GET"]),
        Route("/webhook/tradingview", webhook_tradingview, methods=["POST"]),
        Route("/api/flatten-all", api_flatten_all, methods=["POST"]),
        WebSocketRoute("/ws/stream", ws_stream),
        WebSocketRoute("/ws/mt5-relay", ws_mt5_relay),
    ]
    return Starlette(debug=False, routes=routes, lifespan=lifespan)


_DASHBOARD_HTML = """<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>TradingView -> Local MT5 实时执行控制台 (WebSocket + No-Overnight CFD)</title>
<style>
  :root { --bg:#0b0f17; --card:#121826; --border:#1f2a40; --text:#e5e7eb; --muted:#94a3b8; --green:#10b981; --red:#ef4444; --amber:#f59e0b; --cyan:#06b6d4; }
  * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
  body { margin:0; background:var(--bg); color:var(--text); padding:20px; }
  .wrap { max-width:1280px; margin:0 auto; }
  .top { display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:12px; margin-bottom:18px; }
  h1 { margin:0; font-size:20px; color:#fff; letter-spacing:0.3px; }
  .badges { display:flex; gap:8px; flex-wrap:wrap; }
  .badge { padding:5px 10px; border-radius:999px; font-size:12px; font-weight:600; background:#1e293b; border:1px solid var(--border); }
  .b-ok { color:var(--green); border-color:#065f46; background:#064e3b44; }
  .b-warn { color:var(--amber); border-color:#92400e; background:#78350f44; }
  .b-err { color:var(--red); border-color:#991b1b; background:#7f1d1d44; }
  .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(270px,1fr)); gap:14px; margin-bottom:16px; }
  .card { background:var(--card); border:1px solid var(--border); border-radius:12px; padding:16px; }
  .label { font-size:12px; color:var(--muted); margin-bottom:6px; }
  .val { font-size:22px; font-weight:700; color:#fff; }
  .sub { font-size:12px; color:var(--muted); margin-top:6px; }
  table { width:100%; border-collapse:collapse; font-size:13px; }
  th, td { text-align:left; padding:8px 10px; border-bottom:1px solid var(--border); }
  th { color:var(--muted); font-weight:600; }
  .pos { color:var(--green); } .neg { color:var(--red); } .cyan { color:var(--cyan); }
  .controls { display:flex; gap:10px; flex-wrap:wrap; align-items:center; margin-top:10px; }
  input { background:#0b1220; border:1px solid var(--border); color:#fff; padding:7px 10px; border-radius:8px; font-size:13px; }
  button { cursor:pointer; border:none; border-radius:8px; padding:8px 14px; font-size:13px; font-weight:600; color:#fff; background:#2563eb; }
  button.buy { background:#059669; } button.sell { background:#dc2626; } button.flat { background:#d97706; }
  pre { background:#070b12; border:1px solid var(--border); padding:12px; border-radius:8px; max-height:260px; overflow:auto; font-size:12px; color:#cbd5e1; }
</style>
</head>
<body>
<div class="wrap">
  <div class="top">
    <h1>TradingView Cloud -> Local MT5 双向策略执行中枢</h1>
    <div class="badges">
      <span id="wsBadge" class="badge b-warn">WebSocket 连接中...</span>
      <span id="modeBadge" class="badge">MODE: -</span>
      <span id="mt5Badge" class="badge">MT5: -</span>
      <span id="eodBadge" class="badge b-ok">不过夜守护: -</span>
    </div>
  </div>

  <div class="grid">
    <div class="card">
      <div class="label">MT5 实盘/模拟账户</div>
      <div id="accVal" class="val">-</div>
      <div id="accSub" class="sub">-</div>
    </div>
    <div class="card">
      <div class="label">黄金实时报价与点差 / 隔夜仓息</div>
      <div id="quoteVal" class="val cyan">-</div>
      <div id="quoteSub" class="sub">-</div>
    </div>
    <div class="card">
      <div class="label">CFD 日内不过夜倒计时 (防仓息)</div>
      <div id="eodVal" class="val">-</div>
      <div id="eodSub" class="sub">-</div>
    </div>
    <div class="card">
      <div class="label">今日策略已实现盈亏</div>
      <div id="pnlVal" class="val">$0.00</div>
      <div id="pnlSub" class="sub">-</div>
    </div>
  </div>

  <div class="card" style="margin-bottom:16px">
    <div class="label">当前受控策略持仓（严格按 Magic 隔离，不碰手动单）</div>
    <table>
      <thead><tr><th>策略 / Magic</th><th>品种</th><th>方向</th><th>手数</th><th>开仓价</th><th>现价</th><th>止损 / 止盈</th><th>浮动盈亏</th></tr></thead>
      <tbody id="posBody"><tr><td colspan="8" style="color:#64748b">当前空仓</td></tr></tbody>
    </table>
    <div class="controls">
      <input id="secInput" type="password" placeholder="输入 webhook_secret 用于手动测试/一键全平" style="width:300px" />
      <button class="buy" onclick="sendTest('TRAD_ST_EMA','ENTER_LONG')">模拟 S1 传统做多</button>
      <button class="sell" onclick="sendTest('XHS_AI_4ENGINE','ENTER_SHORT')">模拟 S2 小红书做空</button>
      <button class="flat" onclick="flattenAll()">一键全平受控仓位</button>
    </div>
  </div>

  <div class="card">
    <div class="label">实时 WebSocket 事件审计流（最近执行记录）</div>
    <pre id="logBox">等待 WebSocket 推送...</pre>
  </div>
</div>

<script>
const wsProto = location.protocol === 'https:' ? 'wss' : 'ws';
let ws;
function fmtSec(s) {
  if (!s || s <= 0) return '已进入平仓/空仓期';
  const h = Math.floor(s/3600), m = Math.floor((s%3600)/60), sec = s%60;
  return `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}:${String(sec).padStart(2,'0')}`;
}
function renderState(st) {
  const m = st.mt5 || {};
  const g = st.session_gate || {};
  document.getElementById('modeBadge').textContent = `MODE: ${(st.execution_mode||'').toUpperCase()}`;
  document.getElementById('modeBadge').className = 'badge ' + (st.execution_mode === 'live' ? 'b-err' : 'b-warn');
  document.getElementById('mt5Badge').textContent = m.connected ? `MT5: ${m.login} (${m.account_type})` : 'MT5: 离线';
  document.getElementById('mt5Badge').className = 'badge ' + (m.connected ? 'b-ok' : 'b-err');
  document.getElementById('eodBadge').textContent = g.entry_allowed ? '日内交易窗口: 开放' : `风控拦截: ${g.reason||'休市'}`;
  document.getElementById('eodBadge').className = 'badge ' + (g.entry_allowed ? 'b-ok' : 'b-warn');

  document.getElementById('accVal').textContent = m.connected ? `$${Number(m.equity).toLocaleString()}` : '未连接';
  document.getElementById('accSub').textContent = m.connected ? `${m.server} | 余额 $${Number(m.balance).toLocaleString()} | 算法交易: ${m.trade_allowed ? '开启' : '关闭'}` : (m.error || '-');
  document.getElementById('quoteVal').textContent = m.bid ? `${m.bid.toFixed(2)} / ${m.ask.toFixed(2)}` : '-';
  document.getElementById('quoteSub').textContent = `${m.symbol||'-'} | 点差 ${m.spread_points??'-'} pts | 多头隔夜仓息 ${m.swap_long??'-'}`;
  document.getElementById('eodVal').textContent = fmtSec(g.seconds_to_eod_flatten);
  document.getElementById('eodSub').textContent = `停止开仓 ${st.no_overnight?.entry_cutoff_utc} UTC | 强制全平 ${st.no_overnight?.force_flatten_utc} UTC`;

  const pnl = Number(st.daily_realized_pnl_usd || 0);
  const pnlEl = document.getElementById('pnlVal');
  pnlEl.textContent = `${pnl >= 0 ? '+' : ''}$${pnl.toFixed(2)}`;
  pnlEl.className = 'val ' + (pnl >= 0 ? 'pos' : 'neg');
  document.getElementById('pnlSub').textContent = `日内熔断限额 -$${st.risk?.daily_loss_limit_usd} | WS连接 ${g.ws_clients||0} / Relay ${g.ws_relays||0}`;

  const body = document.getElementById('posBody');
  const pos = st.open_positions || [];
  if (!pos.length) {
    body.innerHTML = '<tr><td colspan="8" style="color:#64748b">当前无受控策略持仓（零隔夜风险）</td></tr>';
  } else {
    body.innerHTML = pos.map(p => `<tr>
      <td>${p.strategy_id || ''} [${p.magic}]</td><td>${p.symbol}</td>
      <td class="${p.side==='BUY'?'pos':'neg'}">${p.side}</td><td>${p.lot}</td>
      <td>${Number(p.entry_price).toFixed(2)}</td><td>${Number(p.current_price||0).toFixed(2)}</td>
      <td>${Number(p.sl||0).toFixed(2)} / ${Number(p.tp||0).toFixed(2)}</td>
      <td class="${Number(p.profit)>=0?'pos':'neg'}">${Number(p.profit)>=0?'+':''}$${Number(p.profit).toFixed(2)}</td>
    </tr>`).join('');
  }

  const evs = (st.recent_events || []).slice(0, 12);
  if (evs.length) {
    document.getElementById('logBox').textContent = evs.map(e => `[${e.received_at_utc}] ${e.strategy_id} ${e.action} -> ${e.status} | ${e.result?.message || ''}`).join('\\n');
  }
}
function connectWs() {
  ws = new WebSocket(`${wsProto}://${location.host}/ws/stream`);
  ws.onopen = () => { document.getElementById('wsBadge').textContent = 'WebSocket 已连接'; document.getElementById('wsBadge').className = 'badge b-ok'; };
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.type === 'telemetry') renderState(msg.data);
    else {
      const box = document.getElementById('logBox');
      box.textContent = `[WS ${msg.type}] ${JSON.stringify(msg.data)}\\n` + box.textContent;
    }
  };
  ws.onclose = () => {
    document.getElementById('wsBadge').textContent = 'WebSocket 断线重连中...';
    document.getElementById('wsBadge').className = 'badge b-err';
    setTimeout(connectWs, 2000);
  };
}
async function sendTest(stratId, action) {
  const secret = document.getElementById('secInput').value.trim();
  const payload = { secret, event_id: `UI_TEST|${stratId}|${Date.now()}|${action}`, strategy_id: stratId, action, symbol: 'OANDA:XAUUSD', tf: '30', price: 0, sl: 0, tp: 0, vol_mult: 1.0, confidence: 80, comment: 'UI_Test' };
  const r = await fetch('/webhook/tradingview', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(payload) });
  alert(JSON.stringify(await r.json(), null, 2));
}
async function flattenAll() {
  const secret = document.getElementById('secInput').value.trim();
  const r = await fetch('/api/flatten-all', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({secret}) });
  alert(JSON.stringify(await r.json(), null, 2));
}
connectWs();
</script>
</body>
</html>
"""
