"""Unit & integration tests for TradingView Webhook + WebSocket -> MT5 Bridge."""

from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import pytest
from starlette.testclient import TestClient

from tradingx_bridge.hub import create_bridge_app
from tradingx_bridge.models import BridgeConfig, NoOvernightConfig, StrategySpec, TradingViewSignal
from tradingx_bridge.mt5_executor import ExecutionRouter, MarketSnapshot
from tradingx_bridge.risk_kernel import (
    compute_safe_lot,
    is_entry_allowed,
    should_force_flatten,
)
from tradingx_bridge.store import BridgeStore

# TradingView-only test strategies. Their magics sit outside the EA-reserved ones
# (20262101/20262102 and 20263000-20263999), which the bridge refuses.
TREND_MAGIC = 20264001
VOL_MAGIC = 20264002


def _test_strategies() -> dict[str, StrategySpec]:
    return {
        "TV_TREND": StrategySpec(
            strategy_id="TV_TREND",
            display_name="TV trend (fixed lot)",
            magic=TREND_MAGIC,
            timeframe="30m",
            base_lot=0.05,
            max_lot=0.10,
            use_vol_mult=False,
            allowed_symbols=["XAUUSD"],
        ),
        "TV_VOL": StrategySpec(
            strategy_id="TV_VOL",
            display_name="TV vol-scaled",
            magic=VOL_MAGIC,
            timeframe="1h",
            base_lot=0.05,
            max_lot=0.10,
            use_vol_mult=True,
            allowed_symbols=["XAUUSD"],
        ),
    }


class FakeMT5Backend:
    """In-memory deterministic MT5 backend for unit/integration tests."""

    def __init__(self, trade_mode: int = 0, login: int = 10000011, trade_allowed: bool = True, spread: int = 30) -> None:
        self.trade_mode = trade_mode
        self.login = login
        self.trade_allowed = trade_allowed
        self.spread = spread
        self.bid = 3774.15
        self.ask = 3774.45
        self.positions: list[dict[str, Any]] = []
        self.open_calls: list[dict[str, Any]] = []
        self.close_calls: list[dict[str, Any]] = []
        self.daily_pnl = 0.0
        self._next_ticket = 90001

    def get_snapshot(self, symbol: str) -> MarketSnapshot:
        return MarketSnapshot(
            connected=True,
            trade_allowed=self.trade_allowed,
            login=self.login,
            server="MockBroker-MT5",
            trade_mode=self.trade_mode,
            balance=10000.0,
            equity=10000.0,
            floating_pnl=0.0,
            symbol=symbol,
            bid=self.bid,
            ask=self.ask,
            spread_points=self.spread,
            digits=2,
            contract_size=100.0,
            min_lot=0.01,
            lot_step=0.01,
            max_lot=50.0,
            swap_long=-72.52,
            swap_short=35.0,
        )

    def list_managed_positions(self, magics: set[int]) -> list[dict[str, Any]]:
        return [p for p in self.positions if p["magic"] in magics]

    def daily_realized_pnl(self, magics: set[int], now_utc: datetime) -> float:
        return self.daily_pnl

    def send_market_open(
        self, symbol: str, side: str, lot: float, sl: float, tp: float, magic: int, comment: str, deviation: int
    ) -> dict[str, Any]:
        px = self.ask if side == "BUY" else self.bid
        ticket = self._next_ticket
        self._next_ticket += 1
        rec = {
            "ticket": ticket,
            "magic": magic,
            "symbol": symbol,
            "side": side,
            "lot": lot,
            "entry_price": px,
            "current_price": px,
            "sl": sl,
            "tp": tp,
            "profit": 0.0,
            "swap": 0.0,
            "comment": comment,
        }
        self.positions.append(rec)
        self.open_calls.append(rec)
        return {"ok": True, "ticket": ticket, "deal": ticket, "fill_price": px, "sl": sl, "tp": tp, "symbol": symbol}

    def close_positions_by_magic(
        self, magic: int, side_filter: str | None, deviation: int, comment: str
    ) -> dict[str, Any]:
        kept = []
        closed = []
        for p in self.positions:
            if p["magic"] == magic and (side_filter is None or p["side"] == side_filter):
                closed.append(p)
            else:
                kept.append(p)
        self.positions = kept
        self.close_calls.append({"magic": magic, "side_filter": side_filter, "count": len(closed), "comment": comment})
        return {"ok": True, "closed": len(closed), "pnl_usd": 25.0 * len(closed), "fill_price": self.bid}

    def shutdown(self) -> None:
        return None


def _make_cfg(tmp_path: Path, mode: str = "shadow", confirm_live: int | None = None) -> BridgeConfig:
    return BridgeConfig(
        webhook_secret="super_secret_test_token_0123456789abcd",
        execution_mode=mode,  # type: ignore[arg-type]
        confirm_live_account=confirm_live,
        db_path=str(tmp_path / "bridge.db"),
        strategies=_test_strategies(),
    )


def test_no_overnight_windows_and_friday_early_close() -> None:
    cfg = NoOvernightConfig(
        enabled=True,
        entry_open_utc="01:00",
        entry_cutoff_utc="20:30",
        force_flatten_utc="21:40",
        friday_early_flatten_utc="20:45",
    )
    # Normal Thursday London/NY session -> entry allowed, no flatten
    thu_mid = datetime(2026, 12, 10, 14, 15, tzinfo=timezone.utc)
    assert is_entry_allowed(thu_mid, cfg)[0] is True
    assert should_force_flatten(thu_mid, cfg)[0] is False

    # Thursday 20:45 UTC -> entry blocked, not yet force-flat
    thu_late = datetime(2026, 12, 10, 20, 45, tzinfo=timezone.utc)
    assert is_entry_allowed(thu_late, cfg)[0] is False
    assert should_force_flatten(thu_late, cfg)[0] is False

    # Thursday 21:42 UTC -> force flatten active (before 22:00 swap rollover!)
    thu_flat = datetime(2026, 12, 10, 21, 42, tzinfo=timezone.utc)
    assert is_entry_allowed(thu_flat, cfg)[0] is False
    assert should_force_flatten(thu_flat, cfg)[0] is True

    # Friday 20:50 UTC -> early Friday force flatten active
    fri_flat = datetime(2026, 12, 11, 20, 50, tzinfo=timezone.utc)
    assert should_force_flatten(fri_flat, cfg)[0] is True

    # Saturday -> entry blocked
    sat = datetime(2026, 12, 12, 12, 0, tzinfo=timezone.utc)
    assert is_entry_allowed(sat, cfg)[0] is False


def test_shadow_execution_idempotency_and_eod_flatten(tmp_path: Path) -> None:
    cfg = _make_cfg(tmp_path, mode="shadow")
    store = BridgeStore(cfg.db_path)
    backend = FakeMT5Backend(trade_mode=2, login=2000001, trade_allowed=False)  # Live real account!
    router = ExecutionRouter(cfg, store, backend)

    now_ok = datetime(2026, 12, 10, 14, 0, tzinfo=timezone.utc)
    sig_s1 = TradingViewSignal(
        secret=cfg.webhook_secret,
        event_id="TV_TREND|OANDA:XAUUSD|30|1000|ENTER_LONG",
        strategy_id="TV_TREND",
        action="ENTER_LONG",
        symbol="OANDA:XAUUSD",
        tf="30",
        price=3774.45,
        sl=3750.0,
        tp=0.0,
    )
    res1 = router.process_signal(sig_s1, now_utc=now_ok)
    assert res1.ok is True
    assert res1.status == "SHADOW_EXECUTED"
    assert res1.magic == TREND_MAGIC
    assert len(backend.open_calls) == 0  # Zero real MT5 orders sent in shadow mode!

    # Duplicate webhook retry -> ignored idempotently
    res_dup = router.process_signal(sig_s1, now_utc=now_ok)
    assert res_dup.status == "DUPLICATE_IGNORED"

    # Vol-scaled strategy with vol_mult=1.4 -> scaled lot = 0.05 * 1.4 = 0.07
    sig_s2 = TradingViewSignal(
        secret=cfg.webhook_secret,
        event_id="TV_VOL|OANDA:XAUUSD|60|1001|ENTER_SHORT",
        strategy_id="TV_VOL",
        action="ENTER_SHORT",
        symbol="OANDA:XAUUSD",
        tf="60",
        price=3774.15,
        sl=3795.0,
        tp=3732.0,
        vol_mult=1.4,
        confidence=80,
    )
    res2 = router.process_signal(sig_s2, now_utc=now_ok)
    assert res2.ok is True
    assert res2.lot == 0.07
    assert res2.magic == VOL_MAGIC

    # Local Watchdog EOD Flatten closes BOTH shadow positions
    flat = router.flatten_all_managed(reason="WATCHDOG_TEST", now_utc=now_ok)
    assert flat.ok is True
    assert flat.closed_count == 2
    assert len(store.list_shadow_positions()) == 0
    store.close()


def test_demo_and_live_safety_latches_and_risk_guards(tmp_path: Path) -> None:
    now_ok = datetime(2026, 12, 10, 14, 0, tzinfo=timezone.utc)
    # 1. demo mode MUST block REAL_LIVE account (trade_mode=2)
    cfg_demo = _make_cfg(tmp_path, mode="demo")
    store = BridgeStore(cfg_demo.db_path)
    real_backend = FakeMT5Backend(trade_mode=2, login=2000001, trade_allowed=True)
    router_demo = ExecutionRouter(cfg_demo, store, real_backend)
    sig = TradingViewSignal(
        event_id="E_DEMO_LOCK",
        strategy_id="TV_TREND",
        action="ENTER_LONG",
        symbol="OANDA:XAUUSD",
        sl=3750.0,
    )
    res_block = router_demo.process_signal(sig, now_utc=now_ok)
    assert res_block.ok is False
    assert res_block.status == "REJECTED_SAFETY_LOCK"
    assert len(real_backend.open_calls) == 0

    # 2. Spread spike guard blocks wide spread
    demo_backend = FakeMT5Backend(trade_mode=0, login=10000011, trade_allowed=True, spread=95)
    router_spr = ExecutionRouter(cfg_demo, store, demo_backend)
    sig2 = TradingViewSignal(
        event_id="E_SPREAD",
        strategy_id="TV_TREND",
        action="ENTER_LONG",
        symbol="OANDA:XAUUSD",
        sl=3750.0,
    )
    res_spr = router_spr.process_signal(sig2, now_utc=now_ok)
    assert res_spr.status == "REJECTED_SPREAD"

    # 3. Rollover blackout blocks new entry at 21:00 UTC
    demo_backend.spread = 25
    sig3 = TradingViewSignal(
        event_id="E_ROLLOVER",
        strategy_id="TV_TREND",
        action="ENTER_LONG",
        symbol="OANDA:XAUUSD",
        sl=3750.0,
    )
    res_roll = router_spr.process_signal(sig3, now_utc=datetime(2026, 12, 10, 21, 0, tzinfo=timezone.utc))
    assert res_roll.status == "REJECTED_ROLLOVER"

    # 4. Valid Demo order executes cleanly with Magic isolation
    sig4 = TradingViewSignal(
        event_id="E_VALID_DEMO",
        strategy_id="TV_TREND",
        action="ENTER_LONG",
        symbol="OANDA:XAUUSD",
        sl=3750.0,
    )
    res_ok = router_spr.process_signal(sig4, now_utc=now_ok)
    assert res_ok.ok is True
    assert res_ok.status == "EXECUTED"
    assert res_ok.ticket == 90001
    assert len(demo_backend.open_calls) == 1
    store.close()


def test_http_webhook_and_websocket_stream_end_to_end(tmp_path: Path) -> None:
    cfg = _make_cfg(tmp_path, mode="shadow")
    cfg.no_overnight.enabled = False  # Deterministic regardless of test wall clock
    store = BridgeStore(cfg.db_path)
    backend = FakeMT5Backend(trade_mode=2, login=2000001, trade_allowed=False)
    router = ExecutionRouter(cfg, store, backend)
    app = create_bridge_app(cfg, router, enable_background_tasks=False)

    bearer = {"Authorization": f"Bearer {cfg.webhook_secret}"}

    with TestClient(app) as client:
        # Liveness check is public; account details need the secret
        h = client.get("/health")
        assert h.status_code == 200
        assert h.json() == {"status": "ok"}
        details = client.get("/health/details", headers=bearer)
        assert details.status_code == 200
        assert details.json()["mt5_login"] == 2000001

        # Reject invalid secret
        bad = client.post(
            "/webhook/tradingview",
            json={"secret": "wrong", "event_id": "BAD1", "strategy_id": "TV_TREND", "action": "ENTER_LONG", "symbol": "OANDA:XAUUSD"},
        )
        assert bad.status_code == 401

        # Connect WebSocket stream, fire webhook, verify real-time push!
        with client.websocket_connect("/ws/stream", headers=bearer) as ws:
            first = ws.receive_json()
            assert first["type"] == "telemetry"
            ws.send_json({"cmd": "ping"})
            assert ws.receive_json()["type"] == "pong"

            good = client.post(
                "/webhook/tradingview",
                json={
                    "secret": cfg.webhook_secret,
                    "event_id": "WS_E2E_1",
                    "strategy_id": "TV_VOL",
                    "action": "ENTER_LONG",
                    "symbol": "OANDA:XAUUSD",
                    "tf": "60",
                    "price": 3774.45,
                    "sl": 3755.0,
                    "tp": 3813.0,
                    "vol_mult": 1.2,
                    "confidence": 85,
                },
            )
            assert good.status_code == 200
            assert good.json()["status"] == "SHADOW_EXECUTED"

            pushed = ws.receive_json()
            assert pushed["type"] == "execution"
            assert pushed["data"]["event_id"] == "WS_E2E_1"
            assert pushed["data"]["lot"] == 0.06

        # Authenticated WebSocket MT5 Relay (secret in a header, never in the URL)
        with client.websocket_connect("/ws/mt5-relay", headers={"X-Webhook-Secret": cfg.webhook_secret}) as relay:
            hello = relay.receive_json()
            assert hello["type"] == "relay_connected"
            assert hello["managed_magics"] == [TREND_MAGIC, VOL_MAGIC]
            relay.send_json(
                {
                    "type": "signal",
                    "payload": {
                        "event_id": "RELAY_CLOSE_1",
                        "strategy_id": "TV_VOL",
                        "action": "FLATTEN_EOD",
                        "symbol": "OANDA:XAUUSD",
                    },
                }
            )
            ack = relay.receive_json()
            assert ack["type"] == "execution"
            assert ack["data"]["status"] == "SHADOW_CLOSED"

    store.close()


def test_lot_rounding_and_cap() -> None:
    spec = _test_strategies()["TV_VOL"]  # base=0.05, max=0.10, use_vol_mult=True
    assert compute_safe_lot(spec, 1.5, 0.01, 0.01, 100.0) == 0.07
    assert compute_safe_lot(spec, 3.0, 0.01, 0.01, 100.0) == 0.10
    assert compute_safe_lot(spec, 0.1, 0.01, 0.01, 100.0) == 0.01
