"""Regression tests for bridge execution fixes (E2, E3) and bridge security fixes."""

from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from typing import Any

from starlette.testclient import TestClient

from tradingx_bridge.hub import create_bridge_app
from tradingx_bridge.models import (
    BridgeConfig,
    NoOvernightConfig,
    RiskConfig,
    StrategySpec,
    TradingViewSignal,
)
from tradingx_bridge.mt5_executor import ExecutionRouter, LiveMT5Backend, MarketSnapshot
from tradingx_bridge.store import BridgeStore

# A TradingView-only test strategy; its magic is outside the EA-reserved magics the bridge refuses.
TV_MAGIC = 20264001


class FakeDemoBackend:
    """In-memory fake MT5 backend supporting custom positions, close failures, and strict symbol/SL checks."""

    def __init__(self, *, bid: float = 100.0, ask: float = 100.2, known_symbols: set[str] | None = None):
        self.bid = bid
        self.ask = ask
        self.known_symbols = known_symbols if known_symbols is not None else {"XAUUSD"}
        self.positions: list[dict[str, Any]] = []
        self.open_calls: list[dict[str, Any]] = []
        self.close_calls: list[dict[str, Any]] = []
        self.fail_next_close: bool = False
        self.stops_level: int = 0
        self.point: float = 0.01

    def get_snapshot(self, broker_symbol: str) -> MarketSnapshot:
        if broker_symbol not in self.known_symbols:
            return MarketSnapshot(
                connected=True,
                trade_allowed=True,
                login=1001,
                server="Demo-Server",
                trade_mode=0,
                balance=10000.0,
                equity=10000.0,
                floating_pnl=0.0,
                symbol=broker_symbol,
                bid=None,
                ask=None,
                spread_points=None,
                digits=2,
                contract_size=100.0,
                min_lot=0.01,
                lot_step=0.01,
                max_lot=10.0,
                swap_long=None,
                swap_short=None,
                error=f"Symbol '{broker_symbol}' not found on broker (cross-symbol fallback disabled)",
            )
        return MarketSnapshot(
            connected=True,
            trade_allowed=True,
            login=1001,
            server="Demo-Server",
            trade_mode=0,
            balance=10000.0,
            equity=10000.0,
            floating_pnl=0.0,
            symbol=broker_symbol,
            bid=self.bid,
            ask=self.ask,
            spread_points=int(round((self.ask - self.bid) / self.point)),
            digits=2,
            contract_size=100.0,
            min_lot=0.01,
            lot_step=0.01,
            max_lot=10.0,
            swap_long=0.0,
            swap_short=0.0,
        )

    def list_managed_positions(self, magics: set[int]) -> list[dict[str, Any]]:
        if not magics:
            return list(self.positions)
        return [p for p in self.positions if p["magic"] in magics]

    def daily_realized_pnl(self, magics: set[int], now_utc: datetime) -> float:
        return 0.0

    def send_market_open(
        self,
        symbol: str,
        side: str,
        lot: float,
        sl: float,
        tp: float,
        magic: int,
        comment: str,
        deviation: int,
    ) -> dict[str, Any]:
        # Mirror MT5Backend strict SL/TP validation
        if symbol not in self.known_symbols:
            return {"ok": False, "error": f"Symbol '{symbol}' not found", "code": "REJECTED_UNKNOWN_SYMBOL"}
        price = self.ask if side == "BUY" else self.bid
        if sl is not None and sl > 0:
            if (side == "BUY" and sl >= price) or (side == "SELL" and sl <= price):
                return {"ok": False, "error": "Invalid SL side", "code": "REJECTED_INVALID_SL"}
        self.open_calls.append({"symbol": symbol, "side": side, "lot": lot, "sl": sl, "tp": tp, "magic": magic})
        ticket = 7000 + len(self.open_calls)
        self.positions.append(
            {
                "ticket": ticket,
                "symbol": symbol,
                "magic": magic,
                "side": side,
                "lot": lot,
                "entry_price": price,
                "sl": sl or 0.0,
                "tp": tp or 0.0,
                "profit": 0.0,
                "swap": 0.0,
            }
        )
        return {
            "ok": True,
            "ticket": ticket,
            "fill_price": price,
            "requested_lot": lot,
            "filled_lot": lot,
            "remaining_lot": 0.0,
        }

    def close_positions_by_magic(
        self,
        magic: int,
        side_filter: str | None = None,
        deviation: int = 30,
        comment: str = "close",
    ) -> dict[str, Any]:
        self.close_calls.append({"magic": magic, "side_filter": side_filter, "comment": comment})
        if self.fail_next_close:
            self.fail_next_close = False
            return {"ok": False, "closed": 0, "error": "broker requote / reject"}
        remaining = []
        closed = 0
        for p in self.positions:
            if p["magic"] == magic and (side_filter is None or p["side"] == side_filter):
                closed += 1
            else:
                remaining.append(p)
        self.positions = remaining
        return {"ok": True, "closed": closed, "pnl_usd": 0.0, "fill_price": self.bid}

    def shutdown(self) -> None:
        return None


def _make_demo_router(tmp_path: Path, backend: FakeDemoBackend, *, strategy_symbol: str = "XAUUSD") -> ExecutionRouter:
    cfg = BridgeConfig(
        execution_mode="demo",
        webhook_secret="secret-123456-0123456789abcdef012345",
        default_broker_symbol=strategy_symbol,
        allowed_demo_accounts=[1001],
        no_overnight=NoOvernightConfig(enabled=True, entry_open_utc="00:00", entry_cutoff_utc="23:00", force_flatten_utc="23:55"),
        risk=RiskConfig(max_spread_points=500, max_signal_age_sec=120),
        strategies={
            "TV1": StrategySpec(
                strategy_id="TV1",
                display_name="TV1",
                magic=TV_MAGIC,
                allowed_symbols=[strategy_symbol],
                base_lot=0.10,
                max_lot=0.50,
            )
        },
    )
    store = BridgeStore(tmp_path / "bridge.db")
    return ExecutionRouter(cfg, store, backend)


# ======================== E2: Bridge Symbol Mapping & SL Protection ========================


def test_e2_bridge_refuses_cross_symbol_fallback_and_invalid_sl(tmp_path: Path):
    # 1. LiveMT5Backend._resolve_mt5_symbol must NOT fall back EURUSD -> XAUUSD
    fake_mt5 = SimpleNamespace(
        symbol_info=lambda sym: SimpleNamespace(visible=True) if sym == "XAUUSD" else None,
        symbol_select=lambda sym, enable: sym == "XAUUSD",
    )
    import tradingx_bridge.mt5_executor as ex_mod

    orig_mt5 = ex_mod.mt5
    try:
        ex_mod.mt5 = fake_mt5
        live_backend = LiveMT5Backend()
        assert live_backend._resolve_mt5_symbol("EURUSD") is None
        assert live_backend._resolve_mt5_symbol("XAUUSD") == "XAUUSD"
    finally:
        ex_mod.mt5 = orig_mt5

    # 2. BUY signal with SL=99 when ask already fell to 98 -> MUST reject (0 naked orders sent!)
    backend = FakeDemoBackend(bid=97.8, ask=98.0, known_symbols={"XAUUSD"})
    router = _make_demo_router(tmp_path, backend)
    now = datetime(2026, 12, 9, 10, 0, 0, tzinfo=timezone.utc)
    sig = TradingViewSignal(
        event_id="ev-invalid-sl",
        strategy_id="TV1",
        action="ENTER_LONG",
        symbol="XAUUSD",
        price=100.0,
        sl=99.0,  # invalid because ask is 98.0
        bar_time_ms=int(now.timestamp() * 1000),
    )
    res = router.process_signal(sig, now_utc=now)
    assert not res.ok
    assert res.status == "REJECTED_INVALID_SL"
    assert len(backend.open_calls) == 0


# ======================== E3: Reversal Ordering, Close Failure, Retry Idempotency ========================


def test_e3_bridge_stale_reversal_preserves_position_and_failed_close_retries(tmp_path: Path):
    backend = FakeDemoBackend(bid=100.0, ask=100.2)
    backend.positions.append(
        {"ticket": 55, "symbol": "XAUUSD", "magic": TV_MAGIC, "side": "SELL", "lot": 0.10, "entry_price": 101.0, "sl": 0, "tp": 0, "profit": 10.0, "swap": 0.0}
    )
    router = _make_demo_router(tmp_path, backend)
    now = datetime(2026, 12, 9, 10, 0, 0, tzinfo=timezone.utc)

    # 1. Stale ENTER_LONG while SHORT is open -> MUST reject BEFORE closing the SHORT!
    # tf="30" (1800s) + 600s past bar close > 120s max_signal_age_sec
    stale_sig = TradingViewSignal(
        event_id="ev-stale-rev",
        strategy_id="TV1",
        action="ENTER_LONG",
        symbol="XAUUSD",
        tf="30",
        price=100.2,
        sl=95.0,
        bar_time_ms=int((now.timestamp() - 2400) * 1000),
    )
    res_stale = router.process_signal(stale_sig, now_utc=now)
    assert res_stale.status == "REJECTED_STALE"
    assert len(backend.close_calls) == 0
    assert len(backend.positions) == 1  # SHORT untouched!

    # 2. Fresh reversal when broker rejects close of SHORT -> MUST NOT open BUY!
    backend.fail_next_close = True
    rev_sig = TradingViewSignal(
        event_id="ev-rev-fail-close",
        strategy_id="TV1",
        action="ENTER_LONG",
        symbol="XAUUSD",
        price=100.2,
        sl=95.0,
        bar_time_ms=int(now.timestamp() * 1000),
    )
    res_rev = router.process_signal(rev_sig, now_utc=now)
    assert not res_rev.ok
    assert res_rev.status == "ERROR_REVERSE_CLOSE_FAILED"
    assert len(backend.open_calls) == 0
    assert len(backend.positions) == 1

    # 3. Failed CLOSE_SHORT redelivered with SAME event_id -> MUST retry instead of returning ok=True DUPLICATE_IGNORED!
    backend.fail_next_close = True
    close_sig = TradingViewSignal(
        event_id="ev-close-retry-1",
        strategy_id="TV1",
        action="CLOSE_SHORT",
        symbol="XAUUSD",
        bar_time_ms=int(now.timestamp() * 1000),
    )
    r1 = router.process_signal(close_sig, now_utc=now)
    assert not r1.ok
    assert len(backend.positions) == 1

    r2 = router.process_signal(close_sig, now_utc=now)
    assert r2.ok
    assert r2.status == "EXECUTED_CLOSE"
    assert len(backend.positions) == 0


# ======================== Bridge /api/state Auth (no loopback or proxy exemption) ========================


def test_bridge_api_state_requires_auth_behind_proxy(tmp_path: Path):
    cfg = BridgeConfig(execution_mode="shadow", webhook_secret="top-secret-key-0123456789abcdef012345", db_path=str(tmp_path / "hub.db"))
    router = ExecutionRouter(cfg, BridgeStore(tmp_path / "hub.db"), FakeDemoBackend())
    app = create_bridge_app(cfg, router=router, enable_background_tasks=False)
    # A port-forward or SSH/SSM tunnel reaches the bridge from 127.0.0.1 with no forwarded headers.
    with TestClient(app, client=("127.0.0.1", 50000)) as client:
        r_local = client.get("/api/state")
        assert r_local.status_code == 401

        # Behind reverse proxy (X-Forwarded-For present) without secret -> 401
        r_proxied_unauth = client.get("/api/state", headers={"X-Forwarded-For": "203.0.113.5"})
        assert r_proxied_unauth.status_code == 401

        # Behind reverse proxy WITH valid Bearer secret -> 200
        r_proxied_auth = client.get(
            "/api/state",
            headers={"X-Forwarded-For": "203.0.113.5", "Authorization": "Bearer top-secret-key-0123456789abcdef012345"},
        )
        assert r_proxied_auth.status_code == 200

        r_local_auth = client.get("/api/state", headers={"Authorization": "Bearer top-secret-key-0123456789abcdef012345"})
        assert r_local_auth.status_code == 200
