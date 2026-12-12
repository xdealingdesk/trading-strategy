"""Read-only MT5 market data and local TradingView signal previews."""

from __future__ import annotations

import math
import threading
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Protocol

from tradingx_bridge.models import BridgeConfig, ExecutionResult, StrategySpec, TradingViewSignal
from tradingx_bridge.risk_kernel import compute_safe_lot, evaluate_entry_risk
from tradingx_bridge.store import BridgeStore

try:
    import MetaTrader5 as mt5
except Exception:  # pragma: no cover - optional on non-Windows CI
    mt5 = None  # type: ignore[assignment]


@dataclass
class MarketSnapshot:
    connected: bool
    trade_allowed: bool
    login: int | None
    server: str | None
    trade_mode: int | None  # 0=DEMO, 1=CONTEST, 2=REAL
    balance: float
    equity: float
    floating_pnl: float
    symbol: str
    bid: float | None
    ask: float | None
    spread_points: int | None
    digits: int
    contract_size: float
    min_lot: float
    lot_step: float
    max_lot: float
    swap_long: float | None
    swap_short: float | None
    error: str | None = None

    @property
    def account_type_label(self) -> str:
        if self.trade_mode == 0:
            return "DEMO"
        if self.trade_mode == 1:
            return "CONTEST"
        if self.trade_mode == 2:
            return "REAL_LIVE"
        return "UNKNOWN"

    def to_dict(self) -> dict[str, Any]:
        return {
            "connected": self.connected,
            "trade_allowed": self.trade_allowed,
            "login": self.login,
            "server": self.server,
            "trade_mode": self.trade_mode,
            "account_type": self.account_type_label,
            "balance": round(self.balance, 2),
            "equity": round(self.equity, 2),
            "floating_pnl": round(self.floating_pnl, 2),
            "symbol": self.symbol,
            "bid": self.bid,
            "ask": self.ask,
            "spread_points": self.spread_points,
            "digits": self.digits,
            "contract_size": self.contract_size,
            "min_lot": self.min_lot,
            "lot_step": self.lot_step,
            "max_lot": self.max_lot,
            "swap_long": self.swap_long,
            "swap_short": self.swap_short,
            "error": self.error,
        }


class MT5BackendProtocol(Protocol):
    def get_snapshot(self, symbol: str) -> MarketSnapshot: ...
    def preview_profit_usd(self, position: dict[str, Any], mark: float) -> float | None: ...
    def shutdown(self) -> None: ...


class LiveMT5Backend:
    """Thread-safe wrapper around official Windows MetaTrader5 Python IPC."""

    def __init__(self, terminal_path: str | None = None, portable: bool = False) -> None:
        self._terminal_path = terminal_path
        self._portable = portable
        self._lock = threading.RLock()
        self._initialized = False

    def _ensure_connected(self) -> tuple[bool, str | None]:
        if mt5 is None:
            return False, "MetaTrader5 Python package not installed"
        if self._initialized:
            ti = mt5.terminal_info()
            if ti is not None and ti.connected:
                return True, None
            mt5.shutdown()
            self._initialized = False

        kwargs: dict[str, Any] = {"timeout": 8000}
        if self._terminal_path:
            kwargs["path"] = self._terminal_path
            if self._portable:
                kwargs["portable"] = True
        ok = mt5.initialize(**kwargs)
        if not ok:
            return False, f"mt5.initialize failed: {mt5.last_error()}"
        self._initialized = True
        return True, None

    def _resolve_mt5_symbol(self, preferred: str) -> str | None:
        """Strictly resolve the requested broker symbol — NEVER silently substitute another instrument."""
        sym = (preferred or "").strip()
        if not sym:
            return None
        si = mt5.symbol_info(sym)
        if si is not None:
            if not si.visible:
                mt5.symbol_select(sym, True)
            return sym
        return None

    def get_snapshot(self, symbol: str) -> MarketSnapshot:
        with self._lock:
            ok, err = self._ensure_connected()
            if not ok:
                return MarketSnapshot(
                    connected=False,
                    trade_allowed=False,
                    login=None,
                    server=None,
                    trade_mode=None,
                    balance=0.0,
                    equity=0.0,
                    floating_pnl=0.0,
                    symbol=symbol,
                    bid=None,
                    ask=None,
                    spread_points=None,
                    digits=2,
                    contract_size=100.0,
                    min_lot=0.01,
                    lot_step=0.01,
                    max_lot=100.0,
                    swap_long=None,
                    swap_short=None,
                    error=err,
                )

            ti = mt5.terminal_info()
            ai = mt5.account_info()
            resolved = self._resolve_mt5_symbol(symbol)
            si = mt5.symbol_info(resolved) if resolved else None
            tick = mt5.symbol_info_tick(resolved) if resolved else None

            return MarketSnapshot(
                connected=bool(ti and ti.connected),
                trade_allowed=bool(ti and ti.trade_allowed),
                login=int(ai.login) if ai else None,
                server=str(ai.server) if ai else None,
                trade_mode=int(ai.trade_mode) if ai else None,
                balance=float(ai.balance) if ai else 0.0,
                equity=float(ai.equity) if ai else 0.0,
                floating_pnl=float(ai.profit) if ai else 0.0,
                symbol=resolved or symbol,
                bid=float(tick.bid) if tick else (float(si.bid) if si else None),
                ask=float(tick.ask) if tick else (float(si.ask) if si else None),
                spread_points=int(si.spread) if si else None,
                digits=int(si.digits) if si else 2,
                contract_size=float(si.trade_contract_size) if si else 100.0,
                min_lot=float(si.volume_min) if si else 0.01,
                lot_step=float(si.volume_step) if si else 0.01,
                max_lot=float(si.volume_max) if si else 100.0,
                swap_long=float(si.swap_long) if si else None,
                swap_short=float(si.swap_short) if si else None,
                error=None if (ti and ai and resolved and si) else (f"Symbol '{symbol}' not available on broker" if resolved is None else str(mt5.last_error())),
            )

    def preview_profit_usd(self, position: dict[str, Any], mark: float) -> float | None:
        """Use the contract's MT5 calculation and quote-currency conversion; the ledger is denominated in USD."""
        with self._lock:
            ok, _ = self._ensure_connected()
            account = mt5.account_info() if ok else None
            if not account or account.currency != "USD":
                return None
            action = mt5.ORDER_TYPE_BUY if position["side"] == "BUY" else mt5.ORDER_TYPE_SELL
            value = mt5.order_calc_profit(action, position["symbol"], position["lot"], position["entry_price"], mark)
            return round(value, 2) if value is not None and math.isfinite(value) else None

    def shutdown(self) -> None:
        with self._lock:
            if self._initialized and mt5 is not None:
                mt5.shutdown()
                self._initialized = False


class ExecutionRouter:
    """Maintains an isolated SQLite preview ledger. Broker execution belongs to the EAs."""

    def __init__(
        self,
        config: BridgeConfig,
        store: BridgeStore,
        backend: MT5BackendProtocol,
    ) -> None:
        # Re-check here too: a config mutated after validation must not trade an EA's magic.
        if config.execution_mode != "shadow":
            raise ValueError("TradingView previews require shadow mode. Run broker strategies as native EAs.")
        problems = config.strategy_magic_problems()
        if problems:
            raise ValueError("; ".join(problems))
        self.config = config
        self.store = store
        self.backend = backend
        self._exec_lock = threading.RLock()

    def _get_open_positions(self) -> list[dict[str, Any]]:
        enriched = []
        for position in self.store.list_shadow_positions():
            quote = self.backend.get_snapshot(position["symbol"])
            is_buy = position["side"] == "BUY"
            mark = quote.bid if is_buy else quote.ask
            profit = None
            if mark and quote.connected and quote.symbol == position["symbol"]:
                profit = self.backend.preview_profit_usd(position, mark)
            enriched.append({**position, "current_price": mark, "profit": profit, "swap": 0.0, "mode": "shadow"})
        return enriched

    def get_live_state(self, now_utc: datetime | None = None) -> dict[str, Any]:
        now = now_utc or datetime.now(timezone.utc)
        snap = self.backend.get_snapshot(self.config.default_broker_symbol)
        positions = self._get_open_positions()
        daily_pnl = self.store.shadow_daily_pnl_usd(now)
        return {
            "timestamp_utc": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "execution_mode": self.config.execution_mode,
            "mt5": snap.to_dict(),
            "daily_realized_pnl_usd": daily_pnl,
            "open_positions": positions,
            "strategies": {k: v.model_dump() for k, v in self.config.strategies.items()},
            "no_overnight": self.config.no_overnight.model_dump(),
            "risk": self.config.risk.model_dump(),
            "recent_events": self.store.recent_events(25),
            "recent_shadow_trades": self.store.recent_shadow_trades(15),
        }

    def process_signal(
        self,
        signal: TradingViewSignal,
        now_utc: datetime | None = None,
    ) -> ExecutionResult:
        t0 = time.perf_counter()
        now = now_utc or datetime.now(timezone.utc)
        ts_str = now.strftime("%Y-%m-%dT%H:%M:%SZ")
        mapped_symbol = self.config.resolve_broker_symbol(signal.symbol)
        broker_symbol = mapped_symbol or ""

        with self._exec_lock:
            # 1. Idempotency check (E3: failed CLOSE / FLATTEN events may be retried instead of silently ignored!)
            existing = self.store.has_event(signal.event_id)
            if existing is not None:
                prev_ok = bool(existing.get("result", {}).get("ok", False))
                is_close_action = signal.action in ("CLOSE_LONG", "CLOSE_SHORT", "FLATTEN_EOD", "FLATTEN_ALL")
                if not (is_close_action and not prev_ok):
                    return ExecutionResult(
                        ok=prev_ok,
                        status="DUPLICATE_IGNORED",
                        mode=self.config.execution_mode,
                        event_id=signal.event_id,
                        strategy_id=signal.strategy_id,
                        action=signal.action,
                        broker_symbol=broker_symbol,
                        message=f"Duplicate event_id already processed ({existing['status']}) at {existing['received_at_utc']}",
                        latency_ms=round((time.perf_counter() - t0) * 1000, 2),
                        timestamp_utc=ts_str,
                    )

            # 2. Global emergency flatten (doesn't require a single strategy_id)
            if signal.action == "FLATTEN_ALL":
                self.store.record_event(
                    signal.event_id, signal.strategy_id, signal.action, broker_symbol, "PENDING", signal.model_dump(), {"ok": False, "status": "PENDING"}
                )
                res = self.flatten_all_managed(reason=signal.comment or "WEBHOOK_FLATTEN_ALL", event_id=signal.event_id, now_utc=now)
                self.store.record_event(
                    signal.event_id, signal.strategy_id, signal.action, broker_symbol, res.status, signal.model_dump(), res.model_dump()
                )
                return res

            # 3. Resolve strategy spec
            spec: StrategySpec | None = self.config.strategies.get(signal.strategy_id)
            if spec is None:
                res = ExecutionResult(
                    ok=False,
                    status="REJECTED_UNKNOWN_STRATEGY",
                    mode=self.config.execution_mode,
                    event_id=signal.event_id,
                    strategy_id=signal.strategy_id,
                    action=signal.action,
                    broker_symbol=broker_symbol,
                    message=f"Unknown strategy_id '{signal.strategy_id}'. Known: {list(self.config.strategies.keys())}",
                    latency_ms=round((time.perf_counter() - t0) * 1000, 2),
                    timestamp_utc=ts_str,
                )
                self.store.record_event(signal.event_id, signal.strategy_id, signal.action, broker_symbol, res.status, signal.model_dump(), res.model_dump())
                return res

            # Only exact, allowlisted TradingView tickers are mapped; anything else never reaches the broker.
            if mapped_symbol is None:
                res = ExecutionResult(
                    ok=False,
                    status="REJECTED_SYMBOL_NOT_MAPPED",
                    mode=self.config.execution_mode,
                    event_id=signal.event_id,
                    strategy_id=spec.strategy_id,
                    action=signal.action,
                    broker_symbol=broker_symbol,
                    magic=spec.magic,
                    message=f"TradingView symbol '{signal.symbol}' is not in the symbol_map allowlist",
                    latency_ms=round((time.perf_counter() - t0) * 1000, 2),
                    timestamp_utc=ts_str,
                )
                self.store.record_event(signal.event_id, spec.strategy_id, signal.action, broker_symbol, res.status, signal.model_dump(), res.model_dump())
                return res

            # allowed_symbols is an allowlist: empty means the strategy may trade nothing.
            if broker_symbol not in set(spec.allowed_symbols):
                res = ExecutionResult(
                    ok=False,
                    status="REJECTED_SYMBOL_MISMATCH",
                    mode=self.config.execution_mode,
                    event_id=signal.event_id,
                    strategy_id=spec.strategy_id,
                    action=signal.action,
                    broker_symbol=broker_symbol,
                    magic=spec.magic,
                    message=(
                        f"Symbol '{broker_symbol}' is not allowed for strategy '{spec.strategy_id}' (allowed={spec.allowed_symbols})"
                        if spec.allowed_symbols
                        else f"Strategy '{spec.strategy_id}' has an empty allowed_symbols list (deny-all)"
                    ),
                    latency_ms=round((time.perf_counter() - t0) * 1000, 2),
                    timestamp_utc=ts_str,
                )
                self.store.record_event(signal.event_id, spec.strategy_id, signal.action, broker_symbol, res.status, signal.model_dump(), res.model_dump())
                return res

            open_position = self.store.get_shadow_position(spec.strategy_id)
            if open_position and open_position["symbol"] != broker_symbol:
                res = ExecutionResult(
                    ok=False, status="REJECTED_SYMBOL_MISMATCH", mode="shadow",
                    event_id=signal.event_id, strategy_id=spec.strategy_id, action=signal.action,
                    broker_symbol=broker_symbol, magic=spec.magic, timestamp_utc=ts_str,
                    message=f"Preview position is on {open_position['symbol']}; close it with that symbol.",
                )
                self.store.record_event(signal.event_id, spec.strategy_id, signal.action, broker_symbol,
                                        res.status, signal.model_dump(), res.model_dump())
                return res
            snap = self.backend.get_snapshot(broker_symbol)
            if not snap.connected or not snap.bid or not snap.ask or snap.symbol != broker_symbol:
                res = ExecutionResult(
                    ok=False,
                    status="REJECTED_UNKNOWN_SYMBOL",
                    mode=self.config.execution_mode,
                    event_id=signal.event_id,
                    strategy_id=spec.strategy_id,
                    action=signal.action,
                    broker_symbol=broker_symbol,
                    magic=spec.magic,
                    message=snap.error or f"Symbol '{broker_symbol}' has no live bid/ask on broker",
                    latency_ms=round((time.perf_counter() - t0) * 1000, 2),
                    timestamp_utc=ts_str,
                )
                self.store.record_event(signal.event_id, spec.strategy_id, signal.action, broker_symbol, res.status, signal.model_dump(), res.model_dump())
                return res
            broker_symbol = snap.symbol

            # 5. Route CLOSE / FLATTEN_EOD (always allowed even inside rollover blackout!)
            if signal.action in ("CLOSE_LONG", "CLOSE_SHORT", "FLATTEN_EOD"):
                self.store.record_event(
                    signal.event_id, spec.strategy_id, signal.action, broker_symbol, "PENDING", signal.model_dump(), {"ok": False, "status": "PENDING"}
                )
                side_filter = "BUY" if signal.action == "CLOSE_LONG" else "SELL" if signal.action == "CLOSE_SHORT" else None
                res = self._execute_close(spec, snap, signal, side_filter, t0, ts_str)
                self.store.record_event(signal.event_id, spec.strategy_id, signal.action, broker_symbol, res.status, signal.model_dump(), res.model_dump())
                return res

            # 6. Route ENTER_LONG / ENTER_SHORT
            side = "BUY" if signal.action == "ENTER_LONG" else "SELL"
            lot = compute_safe_lot(spec, signal.vol_mult, snap.min_lot, snap.lot_step, snap.max_lot)
            entry_price = snap.ask if side == "BUY" else snap.bid
            opposite_price = snap.bid if side == "BUY" else snap.ask
            preview = {"symbol": broker_symbol, "side": side, "entry_price": entry_price, "lot": lot}
            if self.backend.preview_profit_usd(preview, opposite_price) is None:
                res = ExecutionResult(
                    ok=False, status="PREVIEW_VALUATION_UNAVAILABLE", mode="shadow", event_id=signal.event_id,
                    strategy_id=spec.strategy_id, action=signal.action, broker_symbol=broker_symbol, magic=spec.magic,
                    message="Broker contract cannot be valued in the USD preview ledger.", timestamp_utc=ts_str,
                )
                self.store.record_event(signal.event_id, spec.strategy_id, signal.action, broker_symbol,
                                        res.status, signal.model_dump(), res.model_dump())
                return res
            open_positions = self._get_open_positions()
            strat_existing = [p for p in open_positions if int(p["magic"]) == spec.magic]
            opposite_side: str | None = None
            opposite_lots = 0.0
            if strat_existing:
                existing_side = strat_existing[0]["side"]
                if existing_side == side:
                    res = ExecutionResult(
                        ok=True,
                        status="SKIPPED_ALREADY_OPEN",
                        mode=self.config.execution_mode,
                        event_id=signal.event_id,
                        strategy_id=spec.strategy_id,
                        action=signal.action,
                        broker_symbol=broker_symbol,
                        magic=spec.magic,
                        message=f"Strategy {spec.strategy_id} already has open {existing_side} position",
                        latency_ms=round((time.perf_counter() - t0) * 1000, 2),
                        timestamp_utc=ts_str,
                    )
                    self.store.record_event(signal.event_id, spec.strategy_id, signal.action, broker_symbol, res.status, signal.model_dump(), res.model_dump())
                    return res
                opposite_side = existing_side
                opposite_lots = sum(float(p["lot"]) for p in strat_existing)

            # E3: Validate entry risk & protective SL/TP BEFORE closing any opposite position!
            effective_total_lot = max(0.0, sum(float(p["lot"]) for p in open_positions) - opposite_lots)
            daily_pnl = self.store.shadow_daily_pnl_usd(now)
            risk_decision = evaluate_entry_risk(
                signal=signal,
                spec=spec,
                cfg=self.config,
                now_utc=now,
                spread_points=snap.spread_points,
                current_total_lot=effective_total_lot,
                proposed_lot=lot,
                daily_pnl_usd=daily_pnl,
            )
            if not risk_decision.allowed:
                res = ExecutionResult(
                    ok=False,
                    status=risk_decision.code,
                    mode=self.config.execution_mode,
                    event_id=signal.event_id,
                    strategy_id=spec.strategy_id,
                    action=signal.action,
                    broker_symbol=broker_symbol,
                    magic=spec.magic,
                    lot=lot,
                    requested_lot=lot,
                    remaining_lot=lot,
                    spread_points=snap.spread_points,
                    message=risk_decision.reason,
                    latency_ms=round((time.perf_counter() - t0) * 1000, 2),
                    timestamp_utc=ts_str,
                )
                self.store.record_event(signal.event_id, spec.strategy_id, signal.action, broker_symbol, res.status, signal.model_dump(), res.model_dump())
                return res

            # E2: Pre-check SL/TP validity on live bid/ask before reversing or sending order
            close_ref = snap.bid if side == "BUY" else snap.ask
            if close_ref is not None:
                if signal.sl and signal.sl > 0:
                    if (side == "BUY" and signal.sl >= close_ref) or (side == "SELL" and signal.sl <= close_ref):
                        res = ExecutionResult(
                            ok=False,
                            status="REJECTED_INVALID_SL",
                            mode=self.config.execution_mode,
                            event_id=signal.event_id,
                            strategy_id=spec.strategy_id,
                            action=signal.action,
                            broker_symbol=broker_symbol,
                            magic=spec.magic,
                            lot=lot,
                            requested_lot=lot,
                            remaining_lot=lot,
                            spread_points=snap.spread_points,
                            message=f"SL={signal.sl} is on the wrong side of current {('bid' if side == 'BUY' else 'ask')}={close_ref}; refusing naked order",
                            latency_ms=round((time.perf_counter() - t0) * 1000, 2),
                            timestamp_utc=ts_str,
                        )
                        self.store.record_event(signal.event_id, spec.strategy_id, signal.action, broker_symbol, res.status, signal.model_dump(), res.model_dump())
                        return res
                if signal.tp and signal.tp > 0:
                    if (side == "BUY" and signal.tp <= close_ref) or (side == "SELL" and signal.tp >= close_ref):
                        res = ExecutionResult(
                            ok=False,
                            status="REJECTED_INVALID_TP",
                            mode=self.config.execution_mode,
                            event_id=signal.event_id,
                            strategy_id=spec.strategy_id,
                            action=signal.action,
                            broker_symbol=broker_symbol,
                            magic=spec.magic,
                            lot=lot,
                            requested_lot=lot,
                            remaining_lot=lot,
                            spread_points=snap.spread_points,
                            message=f"TP={signal.tp} is on the wrong side of current {('bid' if side == 'BUY' else 'ask')}={close_ref}",
                            latency_ms=round((time.perf_counter() - t0) * 1000, 2),
                            timestamp_utc=ts_str,
                        )
                        self.store.record_event(signal.event_id, spec.strategy_id, signal.action, broker_symbol, res.status, signal.model_dump(), res.model_dump())
                        return res

            # Persist intent BEFORE sending any broker order (E3 crash-window hardening)
            self.store.record_event(
                signal.event_id, spec.strategy_id, signal.action, broker_symbol, "PENDING", signal.model_dump(), {"ok": False, "status": "PENDING", "requested_lot": lot}
            )

            # Reversal: close opposite position AND verify it succeeded + remaining opposite exposure is 0
            if opposite_side is not None:
                close_res = self._execute_close(spec, snap, signal, opposite_side, t0, ts_str)
                open_positions = self._get_open_positions()
                still_opposite = [p for p in open_positions if int(p["magic"]) == spec.magic and p["side"] == opposite_side]
                if not close_res.ok or still_opposite:
                    res = ExecutionResult(
                        ok=False,
                        status="ERROR_REVERSE_CLOSE_FAILED",
                        mode=self.config.execution_mode,
                        event_id=signal.event_id,
                        strategy_id=spec.strategy_id,
                        action=signal.action,
                        broker_symbol=broker_symbol,
                        magic=spec.magic,
                        requested_lot=lot,
                        remaining_lot=lot,
                        spread_points=snap.spread_points,
                        message=f"Refused reverse entry: failed to fully close opposite {opposite_side} position ({close_res.message})",
                        latency_ms=round((time.perf_counter() - t0) * 1000, 2),
                        timestamp_utc=ts_str,
                    )
                    self.store.record_event(signal.event_id, spec.strategy_id, signal.action, broker_symbol, res.status, signal.model_dump(), res.model_dump())
                    return res

            fill_px = entry_price
            self.store.open_shadow_position(
                strategy_id=spec.strategy_id,
                magic=spec.magic,
                symbol=broker_symbol,
                side=side,
                lot=lot,
                entry_price=fill_px,
                sl=signal.sl,
                tp=signal.tp,
                comment=signal.comment or signal.action,
            )
            res = ExecutionResult(
                ok=True,
                status="SHADOW_EXECUTED",
                mode="shadow",
                event_id=signal.event_id,
                strategy_id=spec.strategy_id,
                action=signal.action,
                broker_symbol=broker_symbol,
                magic=spec.magic,
                lot=lot,
                requested_lot=lot,
                filled_lot=lot,
                remaining_lot=0.0,
                fill_price=fill_px,
                sl=signal.sl,
                tp=signal.tp,
                spread_points=snap.spread_points,
                message=f"[SHADOW] Opened {side} {lot} {broker_symbol} @ {fill_px} (no real order sent)",
                latency_ms=round((time.perf_counter() - t0) * 1000, 2),
                timestamp_utc=ts_str,
            )
            self.store.record_event(signal.event_id, spec.strategy_id, signal.action, broker_symbol, res.status, signal.model_dump(), res.model_dump())
            return res

    def _execute_close(
        self,
        spec: StrategySpec,
        snap: MarketSnapshot,
        signal: TradingViewSignal,
        side_filter: str | None,
        t0: float,
        ts_str: str,
    ) -> ExecutionResult:
        pos = self.store.get_shadow_position(spec.strategy_id)
        if pos is None or (side_filter and pos["side"] != side_filter):
            return ExecutionResult(
                ok=True,
                status="NO_POSITION",
                mode="shadow",
                event_id=signal.event_id,
                strategy_id=spec.strategy_id,
                action=signal.action,
                broker_symbol=snap.symbol,
                magic=spec.magic,
                message="No open shadow position to close",
                latency_ms=round((time.perf_counter() - t0) * 1000, 2),
                timestamp_utc=ts_str,
            )
        exit_px = snap.bid if pos["side"] == "BUY" else snap.ask
        closed = self._close_preview(pos, exit_px, signal.comment or signal.action)
        if closed is None:
            return ExecutionResult(
                ok=False, status="PREVIEW_VALUATION_UNAVAILABLE", mode="shadow", event_id=signal.event_id,
                strategy_id=spec.strategy_id, action=signal.action, broker_symbol=snap.symbol, magic=spec.magic,
                message="A broker USD valuation is unavailable; preview position retained.", timestamp_utc=ts_str,
            )
        return ExecutionResult(
            ok=True,
            status="SHADOW_CLOSED",
            mode="shadow",
            event_id=signal.event_id,
            strategy_id=spec.strategy_id,
            action=signal.action,
            broker_symbol=snap.symbol,
            magic=spec.magic,
            lot=float(pos["lot"]),
            fill_price=exit_px,
            closed_count=1,
            realized_pnl_usd=closed["pnl_usd"] if closed else 0.0,
            spread_points=snap.spread_points,
            message=f"[SHADOW] Closed {pos['side']} {pos['lot']} @ {exit_px}, PnL=${closed['pnl_usd']:+.2f}" if closed else "Closed",
            latency_ms=round((time.perf_counter() - t0) * 1000, 2),
            timestamp_utc=ts_str,
        )

    def _close_preview(self, pos: dict[str, Any], price: float | None, reason: str) -> dict[str, Any] | None:
        if not price:
            return None
        pnl = self.backend.preview_profit_usd(pos, price)
        if pnl is None:
            return None
        return self.store.close_shadow_position(pos["strategy_id"], price, pnl, reason)

    def flatten_all_managed(
        self,
        reason: str = "WATCHDOG_EOD_FLATTEN",
        event_id: str | None = None,
        now_utc: datetime | None = None,
    ) -> ExecutionResult:
        """Close the bridge's preview positions on quotes for their individual symbols."""
        t0 = time.perf_counter()
        now = now_utc or datetime.now(timezone.utc)
        ts_str = now.strftime("%Y-%m-%dT%H:%M:%SZ")
        eid = event_id or f"WATCHDOG_FLAT|{now.strftime('%Y%m%d_%H%M%S')}"
        snap = self.backend.get_snapshot(self.config.default_broker_symbol)

        with self._exec_lock:
            total_closed = 0
            total_pnl = 0.0
            errors: list[str] = []

            for pos in self.store.list_shadow_positions():
                quote = self.backend.get_snapshot(pos["symbol"])
                exit_px = quote.bid if pos["side"] == "BUY" else quote.ask
                if not quote.connected or not exit_px or quote.symbol != pos["symbol"]:
                    errors.append(f"No executable quote for {pos['symbol']}")
                    continue
                c = self._close_preview(pos, exit_px, reason)
                if c:
                    total_closed += 1
                    total_pnl += float(c["pnl_usd"])
                else:
                    errors.append(f"USD valuation unavailable for {pos['symbol']}")

            return ExecutionResult(
                ok=len(errors) == 0,
                status=("WATCHDOG_FLATTENED" if total_closed > 0 else "NO_POSITION") if not errors else "ERROR_FLATTEN",
                mode=self.config.execution_mode,
                event_id=eid,
                strategy_id="ALL",
                action="FLATTEN_ALL",
                broker_symbol=snap.symbol,
                closed_count=total_closed,
                realized_pnl_usd=round(total_pnl, 2),
                spread_points=snap.spread_points,
                message=f"{reason}: flattened {total_closed} managed position(s)" if not errors else "; ".join(errors),
                latency_ms=round((time.perf_counter() - t0) * 1000, 2),
                timestamp_utc=ts_str,
            )

    def check_shadow_sl_tp(self) -> list[dict[str, Any]]:
        """Evaluate open shadow positions against live MT5 bid/ask for realistic SL/TP fills."""
        triggered: list[dict[str, Any]] = []
        with self._exec_lock:
            for pos in self.store.list_shadow_positions():
                snap = self.backend.get_snapshot(pos["symbol"])
                if not snap.connected or not snap.bid or not snap.ask or snap.symbol != pos["symbol"]:
                    continue
                side = pos["side"]
                sl = float(pos["sl"] or 0.0)
                tp = float(pos["tp"] or 0.0)
                exit_px: float | None = None
                reason: str | None = None
                if side == "BUY":
                    if sl > 0 and snap.bid <= sl:
                        exit_px, reason = snap.bid, "SHADOW_SL_HIT"
                    elif tp > 0 and snap.bid >= tp:
                        exit_px, reason = snap.bid, "SHADOW_TP_HIT"
                else:
                    if sl > 0 and snap.ask >= sl:
                        exit_px, reason = snap.ask, "SHADOW_SL_HIT"
                    elif tp > 0 and snap.ask <= tp:
                        exit_px, reason = snap.ask, "SHADOW_TP_HIT"
                if exit_px is not None and reason is not None:
                    c = self._close_preview(pos, exit_px, reason)
                    if c:
                        triggered.append(c)
        return triggered
