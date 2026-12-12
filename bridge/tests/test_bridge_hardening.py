"""Tests for the 2026-12-12 bridge hardening: package rename, symbol allowlist, naked-order guard,
endpoint authentication, WebSocket origin checks and EA-reserved magics."""

from __future__ import annotations

import json
import sys
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from pydantic import ValidationError
from starlette.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

import tradingx_bridge
import tradingx_bridge.hub as hub_mod
import tradingx_bridge.models as models_mod
import tradingx_bridge.mt5_executor as executor_mod
import tradingx_bridge.risk_kernel as risk_mod
import tradingx_bridge.store as store_mod
from tradingx_bridge.hub import client_ip, create_bridge_app
from tradingx_bridge.models import BridgeConfig, NoOvernightConfig, StrategySpec, TradingViewSignal
from tradingx_bridge.mt5_executor import ExecutionRouter, MarketSnapshot
from tradingx_bridge.store import BridgeStore

BRIDGE_ROOT = Path(__file__).resolve().parents[1]
EXAMPLE_CONFIG = BRIDGE_ROOT / "config" / "bridge_config.example.json"
SECRET = "hardening-secret-0123456789abcdef0123"
TV_MAGIC = 20264001
NOW = datetime(2026, 12, 9, 10, 0, tzinfo=timezone.utc)
ALLOWED_ORIGIN = "http://127.0.0.1:8788"
# Spelled in two parts so this file does not match its own scan.
STALE_NAMES = ("tradingview" + "_mcp", "tradingview" + "-mcp")


class RecordingBackend:
    """Fake demo account that quotes several symbols, so only the bridge's own checks can block an order."""

    def __init__(self, known: tuple[str, ...] = ("XAUUSD", "XAUEUR", "GOLD", "BTCUSDT")) -> None:
        self.known = set(known)
        self.bid = 100.0
        self.ask = 100.2
        self.positions: list[dict[str, Any]] = []
        self.open_calls: list[dict[str, Any]] = []
        self.close_calls: list[dict[str, Any]] = []

    def get_snapshot(self, symbol: str) -> MarketSnapshot:
        quoted = symbol in self.known
        return MarketSnapshot(
            connected=True,
            trade_allowed=True,
            login=1001,
            server="Demo-Server",
            trade_mode=0,
            balance=10000.0,
            equity=10000.0,
            floating_pnl=0.0,
            symbol=symbol,
            bid=self.bid if quoted else None,
            ask=self.ask if quoted else None,
            spread_points=20 if quoted else None,
            digits=2,
            contract_size=100.0,
            min_lot=0.01,
            lot_step=0.01,
            max_lot=10.0,
            swap_long=0.0,
            swap_short=0.0,
        )

    def list_managed_positions(self, magics: set[int]) -> list[dict[str, Any]]:
        return [p for p in self.positions if p["magic"] in magics]

    def daily_realized_pnl(self, magics: set[int], now_utc: datetime) -> float:
        return 0.0

    def send_market_open(
        self, symbol: str, side: str, lot: float, sl: float, tp: float, magic: int, comment: str, deviation: int
    ) -> dict[str, Any]:
        price = self.ask if side == "BUY" else self.bid
        self.open_calls.append({"symbol": symbol, "side": side, "lot": lot, "sl": sl, "tp": tp, "magic": magic})
        ticket = 7000 + len(self.open_calls)
        self.positions.append(
            {"ticket": ticket, "symbol": symbol, "magic": magic, "side": side, "lot": lot, "entry_price": price,
             "sl": sl, "tp": tp, "profit": 0.0, "swap": 0.0}
        )
        return {"ok": True, "ticket": ticket, "fill_price": price, "requested_lot": lot, "filled_lot": lot,
                "remaining_lot": 0.0, "sl": sl, "tp": tp, "symbol": symbol}

    def close_positions_by_magic(self, magic: int, side_filter: str | None, deviation: int, comment: str) -> dict[str, Any]:
        self.close_calls.append({"magic": magic, "side_filter": side_filter})
        closed = [p for p in self.positions if p["magic"] == magic and (side_filter is None or p["side"] == side_filter)]
        self.positions = [p for p in self.positions if p not in closed]
        return {"ok": True, "closed": len(closed), "pnl_usd": 0.0, "fill_price": self.bid}

    def shutdown(self) -> None:
        return None


def _cfg(tmp_path: Path, *, mode: str = "demo", **spec_overrides: Any) -> BridgeConfig:
    spec: dict[str, Any] = {"strategy_id": "TV1", "display_name": "TV1", "magic": TV_MAGIC, "allowed_symbols": ["XAUUSD"]}
    spec.update(spec_overrides)
    return BridgeConfig(
        webhook_secret=SECRET,
        execution_mode=mode,  # type: ignore[arg-type]
        allowed_demo_accounts=[1001],
        db_path=str(tmp_path / "bridge.db"),
        no_overnight=NoOvernightConfig(enabled=False),
        strategies={"TV1": StrategySpec(**spec)},
    )


def _router(tmp_path: Path, backend: RecordingBackend, *, mode: str = "demo", **spec_overrides: Any) -> ExecutionRouter:
    cfg = _cfg(tmp_path, mode=mode, **spec_overrides)
    return ExecutionRouter(cfg, BridgeStore(cfg.db_path), backend)


def _signal(event_id: str, *, action: str = "ENTER_LONG", symbol: str = "OANDA:XAUUSD", sl: float = 95.0) -> TradingViewSignal:
    return TradingViewSignal(event_id=event_id, strategy_id="TV1", action=action, symbol=symbol, sl=sl)  # type: ignore[arg-type]


def _app(tmp_path: Path, backend: RecordingBackend | None = None) -> tuple[Any, RecordingBackend]:
    backend = backend or RecordingBackend()
    cfg = _cfg(tmp_path, mode="shadow")
    router = ExecutionRouter(cfg, BridgeStore(cfg.db_path), backend)
    return create_bridge_app(cfg, router, enable_background_tasks=False), backend


# ======================== Package rename (shadowed sibling package name -> tradingx_bridge) ========================


def test_package_is_imported_from_this_repo() -> None:
    pkg_dir = (BRIDGE_ROOT / "src" / "tradingx_bridge").resolve()
    for mod in (tradingx_bridge, hub_mod, models_mod, executor_mod, risk_mod, store_mod):
        path = Path(mod.__file__).resolve()
        print(f"{mod.__name__}: {path}")
        assert path.parent == pkg_dir, f"{mod.__name__} imported from {path}, expected {pkg_dir}"
    # The shadowing sibling package must never be loaded for the bridge.
    assert f"{STALE_NAMES[0]}.bridge" not in sys.modules


def test_no_stale_package_name_left_in_bridge() -> None:
    hits: list[str] = []
    for path in BRIDGE_ROOT.rglob("*"):
        if not path.is_file() or path.suffix not in {".py", ".json", ".md", ".txt", ".toml", ".cfg", ".ini"}:
            continue
        if "__pycache__" in path.parts or ".pytest_cache" in path.parts:
            continue
        text = path.read_text(encoding="utf-8")
        hits += [f"{path.relative_to(BRIDGE_ROOT)}: {name}" for name in STALE_NAMES if name in text]
    assert hits == []
    assert not (BRIDGE_ROOT / "src" / STALE_NAMES[0]).exists()


# ======================== Symbol allowlist ========================


def test_symbol_map_is_an_exact_allowlist() -> None:
    cfg = BridgeConfig(webhook_secret=SECRET)
    assert cfg.resolve_broker_symbol("OANDA:XAUUSD") == "XAUUSD"
    assert cfg.resolve_broker_symbol("  OANDA:XAUUSD ") == "XAUUSD"
    assert cfg.resolve_broker_symbol("TVC:GOLD") == "XAUUSD"
    # Previously all of these were ordered as gold (substring match on XAU / GOLD / GC1!) or passed through.
    for ticker in ("OANDA:XAUEUR", "NYSE:GOLD", "COMEX:GC1!", "oanda:xauusd", "XAUUSD.a", "BINANCE:BTCUSDT", "EURUSD"):
        assert cfg.resolve_broker_symbol(ticker) is None, ticker


def test_unmapped_tickers_never_reach_the_broker(tmp_path: Path) -> None:
    backend = RecordingBackend()
    router = _router(tmp_path, backend, allowed_symbols=["XAUUSD", "XAUEUR", "GOLD"])
    for i, ticker in enumerate(("OANDA:XAUEUR", "NYSE:GOLD", "COMEX:GC1!")):
        res = router.process_signal(_signal(f"unmapped-{i}", symbol=ticker), now_utc=NOW)
        assert res.ok is False
        assert res.status == "REJECTED_SYMBOL_NOT_MAPPED"
    close = router.process_signal(_signal("unmapped-close", action="CLOSE_LONG", symbol="NYSE:GOLD"), now_utc=NOW)
    assert close.status == "REJECTED_SYMBOL_NOT_MAPPED"
    assert backend.open_calls == [] and backend.close_calls == []

    ok = router.process_signal(_signal("mapped-1"), now_utc=NOW)
    assert ok.status == "EXECUTED" and backend.open_calls[0]["symbol"] == "XAUUSD"


def test_empty_allowed_symbols_denies_all(tmp_path: Path) -> None:
    assert StrategySpec(strategy_id="X", display_name="X", magic=TV_MAGIC).allowed_symbols == []
    backend = RecordingBackend()
    router = _router(tmp_path, backend, allowed_symbols=[])
    res = router.process_signal(_signal("deny-all"), now_utc=NOW)
    assert res.status == "REJECTED_SYMBOL_MISMATCH"
    assert "deny-all" in res.message
    close = router.process_signal(_signal("deny-all-close", action="CLOSE_LONG"), now_utc=NOW)
    assert close.status == "REJECTED_SYMBOL_MISMATCH"
    assert backend.open_calls == [] and backend.close_calls == []


def test_allowed_symbols_match_exactly(tmp_path: Path) -> None:
    backend = RecordingBackend()
    router = _router(tmp_path, backend, allowed_symbols=["xauusd", "XAUEUR"])
    res = router.process_signal(_signal("case-mismatch"), now_utc=NOW)
    assert res.status == "REJECTED_SYMBOL_MISMATCH"
    assert backend.open_calls == []


# ======================== allow_naked_orders ========================


@pytest.mark.parametrize("mode", ["demo", "shadow"])
def test_entry_without_stop_loss_is_rejected_by_default(tmp_path: Path, mode: str) -> None:
    assert StrategySpec(strategy_id="X", display_name="X", magic=TV_MAGIC).allow_naked_orders is False
    backend = RecordingBackend()
    router = _router(tmp_path, backend, mode=mode)
    res = router.process_signal(_signal("naked-1", sl=0.0), now_utc=NOW)
    assert res.ok is False
    assert res.status == "REJECTED_NAKED_ORDER"
    assert backend.open_calls == []
    assert router.store.list_shadow_positions() == []


def test_naked_reversal_is_rejected_before_closing_the_opposite_position(tmp_path: Path) -> None:
    backend = RecordingBackend()
    backend.positions.append(
        {"ticket": 55, "symbol": "XAUUSD", "magic": TV_MAGIC, "side": "SELL", "lot": 0.05, "entry_price": 101.0,
         "sl": 105.0, "tp": 0.0, "profit": 0.0, "swap": 0.0}
    )
    router = _router(tmp_path, backend)
    res = router.process_signal(_signal("naked-reverse", sl=0.0), now_utc=NOW)
    assert res.status == "REJECTED_NAKED_ORDER"
    assert backend.close_calls == [] and backend.open_calls == []
    assert len(backend.positions) == 1


def test_allow_naked_orders_true_permits_entry_without_stop(tmp_path: Path) -> None:
    backend = RecordingBackend()
    router = _router(tmp_path, backend, allow_naked_orders=True)
    res = router.process_signal(_signal("naked-allowed", sl=0.0), now_utc=NOW)
    assert res.ok is True and res.status == "EXECUTED"
    assert backend.open_calls[0]["sl"] == 0.0


# ======================== Endpoint authentication ========================


def test_health_is_liveness_only_and_details_need_auth(tmp_path: Path) -> None:
    app, _ = _app(tmp_path)
    with TestClient(app) as client:
        h = client.get("/health")
        assert h.status_code == 200
        assert h.json() == {"status": "ok"}
        assert client.get("/health/details").status_code == 401
        details = client.get("/health/details", headers={"Authorization": f"Bearer {SECRET}"})
        assert details.status_code == 200
        assert details.json()["mt5_login"] == 1001
        assert client.get("/health/details", headers={"X-Webhook-Secret": SECRET}).status_code == 200


@pytest.mark.parametrize("peer", ["127.0.0.1", "::1"])
def test_loopback_and_forwarded_headers_do_not_bypass_auth(tmp_path: Path, peer: str) -> None:
    app, backend = _app(tmp_path)
    spoofed = [{}, {"X-Forwarded-For": "127.0.0.1"}, {"Forwarded": "for=127.0.0.1"}, {"X-Real-IP": "127.0.0.1"}]
    with TestClient(app, client=(peer, 50000)) as client:
        for headers in spoofed:
            assert client.get("/api/state", headers=headers).status_code == 401
            assert client.get("/health/details", headers=headers).status_code == 401
            assert client.post("/api/flatten-all", json={}, headers=headers).status_code == 401
        assert client.get("/api/state", headers={"Authorization": f"Bearer {SECRET}"}).status_code == 200
    assert backend.close_calls == []


def test_tokens_in_url_query_are_rejected(tmp_path: Path) -> None:
    app, backend = _app(tmp_path)
    body = {"event_id": "url-token-1", "strategy_id": "TV1", "action": "ENTER_LONG", "symbol": "OANDA:XAUUSD", "sl": 95.0}
    with TestClient(app) as client:
        r = client.get(f"/api/state?token={SECRET}")
        assert r.status_code == 401
        assert "URL query string" in r.json()["message"]
        assert client.get(f"/health/details?secret={SECRET}").status_code == 401
        assert client.post(f"/webhook/tradingview?token={SECRET}", json=body).status_code == 401
        assert client.post(f"/api/flatten-all?token={SECRET}", json={}).status_code == 401
        # The same secret in the JSON body (how TradingView alerts send it) is accepted.
        ok = client.post("/webhook/tradingview", json={**body, "secret": SECRET})
        assert ok.status_code == 200 and ok.json()["status"] == "SHADOW_EXECUTED"
    assert backend.open_calls == []


def test_ws_stream_rejects_disallowed_origin(tmp_path: Path) -> None:
    app, _ = _app(tmp_path)
    with TestClient(app) as client:
        for origin in ("https://evil.example", "null", "http://127.0.0.1:9999"):
            with pytest.raises(WebSocketDisconnect) as exc:
                with client.websocket_connect(
                    "/ws/stream", headers={"Origin": origin, "Authorization": f"Bearer {SECRET}"}
                ) as ws:
                    ws.receive_json()
            assert exc.value.code == 1008


def test_ws_stream_browser_auth_by_first_message(tmp_path: Path) -> None:
    app, _ = _app(tmp_path)
    with TestClient(app) as client:
        with client.websocket_connect("/ws/stream", headers={"Origin": "HTTP://LOCALHOST:8788"}) as ws:
            ws.send_json({"cmd": "auth", "secret": SECRET})
            assert ws.receive_json()["type"] == "auth_ok"
            assert ws.receive_json()["type"] == "telemetry"

        bad_first_messages = [{"cmd": "auth", "secret": "wrong-secret"}, {"cmd": "ping"}, {"cmd": "auth", "secret": 12345678}]
        for msg in bad_first_messages:
            with client.websocket_connect("/ws/stream", headers={"Origin": ALLOWED_ORIGIN}) as ws:
                ws.send_json(msg)
                with pytest.raises(WebSocketDisconnect) as exc:
                    ws.receive_json()
                assert exc.value.code == 1008

        # A token in the URL is ignored: the socket still has to authenticate.
        with client.websocket_connect(f"/ws/stream?token={SECRET}", headers={"Origin": ALLOWED_ORIGIN}) as ws:
            ws.send_json({"cmd": "ping"})
            with pytest.raises(WebSocketDisconnect) as exc:
                ws.receive_json()
            assert exc.value.code == 1008


def test_ws_stream_first_message_auth_times_out(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(hub_mod, "WS_AUTH_TIMEOUT_SEC", 0.2)
    app, _ = _app(tmp_path)
    with TestClient(app) as client:
        with client.websocket_connect("/ws/stream") as ws:
            with pytest.raises(WebSocketDisconnect) as exc:
                ws.receive_json()
            assert exc.value.code == 1008


def test_ws_stream_header_auth_for_non_browser_clients(tmp_path: Path) -> None:
    app, _ = _app(tmp_path)
    with TestClient(app, client=("127.0.0.1", 50000)) as client:
        with client.websocket_connect("/ws/stream", headers={"Authorization": f"Bearer {SECRET}"}) as ws:
            assert ws.receive_json()["type"] == "telemetry"
        with pytest.raises(WebSocketDisconnect) as exc:
            with client.websocket_connect("/ws/stream", headers={"X-Bridge-Secret": "wrong-secret"}) as ws:
                ws.receive_json()
        assert exc.value.code == 1008


def test_ws_relay_requires_header_secret_and_allowed_origin(tmp_path: Path) -> None:
    app, _ = _app(tmp_path)
    with TestClient(app) as client:
        for url, headers in (
            (f"/ws/mt5-relay?token={SECRET}", {}),
            ("/ws/mt5-relay", {"X-Webhook-Secret": "wrong-secret"}),
            ("/ws/mt5-relay", {"X-Webhook-Secret": SECRET, "Origin": "https://evil.example"}),
        ):
            with pytest.raises(WebSocketDisconnect) as exc:
                with client.websocket_connect(url, headers=headers) as relay:
                    relay.receive_json()
            assert exc.value.code == 4401
        with client.websocket_connect("/ws/mt5-relay", headers={"Authorization": f"Bearer {SECRET}"}) as relay:
            hello = relay.receive_json()
            assert hello["type"] == "relay_connected" and hello["managed_magics"] == [TV_MAGIC]


def test_dashboard_uses_message_auth_and_has_no_s1_s2_order_buttons(tmp_path: Path) -> None:
    app, _ = _app(tmp_path)
    with TestClient(app) as client:
        html = client.get("/").text
    assert "cmd: 'auth'" in html
    assert "TRAD_ST_EMA" not in html and "XHS_AI_4ENGINE" not in html


def test_client_ip_believes_forwarded_for_only_from_configured_proxies() -> None:
    def conn(peer: str, xff: str | None = None) -> Any:
        return SimpleNamespace(client=SimpleNamespace(host=peer), headers={"x-forwarded-for": xff} if xff else {})

    none = BridgeConfig(webhook_secret=SECRET).trusted_proxy_networks()
    local = BridgeConfig(webhook_secret=SECRET, trusted_proxies=["127.0.0.1"]).trusted_proxy_networks()
    lan = BridgeConfig(webhook_secret=SECRET, trusted_proxies=["10.0.0.0/8", "::1"]).trusted_proxy_networks()

    assert client_ip(conn("127.0.0.1", "203.0.113.5"), none) == "127.0.0.1"
    assert client_ip(conn("127.0.0.1", "198.51.100.7, 203.0.113.5"), local) == "203.0.113.5"
    assert client_ip(conn("10.0.0.2", "203.0.113.5, 10.1.2.3"), lan) == "203.0.113.5"
    assert client_ip(conn("198.51.100.9", "1.2.3.4"), lan) == "198.51.100.9"
    assert client_ip(conn("127.0.0.1"), local) == "127.0.0.1"

    with pytest.raises(ValidationError):
        BridgeConfig(webhook_secret=SECRET, trusted_proxies=["not-an-ip"])


def test_ws_allowed_origins_are_validated_and_normalized() -> None:
    cfg = BridgeConfig(webhook_secret=SECRET, ws_allowed_origins=["HTTPS://Bridge.Example.com/"])
    assert cfg.ws_allowed_origins == ["https://bridge.example.com"]
    for bad in ("*", "null", "bridge.example.com"):
        with pytest.raises(ValidationError):
            BridgeConfig(webhook_secret=SECRET, ws_allowed_origins=[bad])


# ======================== EA-reserved magics ========================


def _spec(magic: int, sid: str = "TV1") -> StrategySpec:
    return StrategySpec(strategy_id=sid, display_name=sid, magic=magic, allowed_symbols=["XAUUSD"])


@pytest.mark.parametrize("magic", [20262101, 20262102, 20263000, 20263500, 20263999])
def test_reserved_ea_magics_are_refused(magic: int) -> None:
    with pytest.raises(ValidationError, match="reserved for native MQL5 EAs"):
        BridgeConfig(webhook_secret=SECRET, strategies={"TV1": _spec(magic)})


@pytest.mark.parametrize("magic", [20262100, 20262103, 20262999, 20264000, TV_MAGIC])
def test_magics_outside_the_reserved_set_are_accepted(magic: int) -> None:
    cfg = BridgeConfig(webhook_secret=SECRET, strategies={"TV1": _spec(magic)})
    assert cfg.managed_magics() == {magic}


def test_reserved_magics_are_configurable() -> None:
    open_cfg = BridgeConfig(webhook_secret=SECRET, reserved_magics=[], reserved_magic_ranges=[], strategies={"TV1": _spec(20262101)})
    assert open_cfg.managed_magics() == {20262101}
    with pytest.raises(ValidationError, match="reserved"):
        BridgeConfig(webhook_secret=SECRET, reserved_magics=[777], strategies={"TV1": _spec(777)})
    with pytest.raises(ValidationError, match="reserved"):
        BridgeConfig(webhook_secret=SECRET, reserved_magic_ranges=[[100, 200]], strategies={"TV1": _spec(150)})
    with pytest.raises(ValidationError, match="lo > hi"):
        BridgeConfig(webhook_secret=SECRET, reserved_magic_ranges=[[200, 100]])


def test_duplicate_strategy_magics_are_refused() -> None:
    with pytest.raises(ValidationError, match="share magic"):
        BridgeConfig(webhook_secret=SECRET, strategies={"A": _spec(TV_MAGIC, "A"), "B": _spec(TV_MAGIC, "B")})


def test_router_rechecks_reserved_magics_after_config_mutation(tmp_path: Path) -> None:
    cfg = _cfg(tmp_path)
    cfg.strategies["S1"] = _spec(20262101, "S1")
    with pytest.raises(ValueError, match="reserved"):
        ExecutionRouter(cfg, BridgeStore(cfg.db_path), RecordingBackend())


def test_default_config_routes_no_strategies() -> None:
    cfg = BridgeConfig(webhook_secret=SECRET)
    assert cfg.strategies == {}
    assert cfg.reserved_magics == [20262101, 20262102]
    assert cfg.reserved_magic_ranges == [(20263000, 20263999)]


def test_example_config_has_no_s1_s2_mappings_and_rejects_their_alerts(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    for var in ("TV_BRIDGE_SECRET", "TV_BRIDGE_MODE", "TV_BRIDGE_PORT"):
        monkeypatch.delenv(var, raising=False)
    raw = EXAMPLE_CONFIG.read_text(encoding="utf-8")
    assert "TRAD_ST_EMA" not in raw and "XHS_AI_4ENGINE" not in raw
    assert all(s["magic"] not in (20262101, 20262102) for s in json.loads(raw)["strategies"].values())
    cfg = BridgeConfig.load(EXAMPLE_CONFIG)
    assert all(not cfg.is_reserved_magic(m) for m in cfg.managed_magics())
    assert all(spec.allow_naked_orders is False for spec in cfg.strategies.values())
    assert all(spec.enabled is False for spec in cfg.strategies.values())
    assert cfg.resolve_broker_symbol("OANDA:XAUEUR") is None
    assert cfg.trusted_proxies == [] and cfg.ws_allowed_origins
    assert json.loads(raw)["reserved_magic_ranges"] == [[20263000, 20263999]]

    # A TradingView alert from the S1/S2 Pine scripts can no longer place an order through the bridge.
    cfg.db_path = str(tmp_path / "example.db")
    backend = RecordingBackend()
    router = ExecutionRouter(cfg, BridgeStore(cfg.db_path), backend)
    for sid in ("TRAD_ST_EMA", "XHS_AI_4ENGINE"):
        sig = TradingViewSignal(event_id=f"pine-{sid}", strategy_id=sid, action="ENTER_LONG", symbol="OANDA:XAUUSD", sl=95.0)
        assert router.process_signal(sig, now_utc=NOW).status == "REJECTED_UNKNOWN_STRATEGY"
    assert backend.open_calls == []
