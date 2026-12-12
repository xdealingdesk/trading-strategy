"""Thread-safe MetaTrader 5 Execution Gateway with Shadow / Demo / Live safety locks."""

from __future__ import annotations

import threading
import time
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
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
    def list_managed_positions(self, magics: set[int]) -> list[dict[str, Any]]: ...
    def daily_realized_pnl(self, magics: set[int], now_utc: datetime) -> float: ...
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
    ) -> dict[str, Any]: ...
    def close_positions_by_magic(
        self,
        magic: int,
        side_filter: str | None,
        deviation: int,
        comment: str,
    ) -> dict[str, Any]: ...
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

    @staticmethod
    def _pick_filling_mode(si: Any) -> int:
        fm = int(getattr(si, "filling_mode", 0))
        if fm & 1:
            return int(mt5.ORDER_FILLING_FOK)
        if fm & 2:
            return int(mt5.ORDER_FILLING_IOC)
        return int(mt5.ORDER_FILLING_RETURN)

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

    def list_managed_positions(self, magics: set[int]) -> list[dict[str, Any]]:
        with self._lock:
            ok, _ = self._ensure_connected()
            if not ok:
                return []
            raw = mt5.positions_get() or []
            out: list[dict[str, Any]] = []
            for p in raw:
                if int(p.magic) not in magics:
                    continue
                out.append(
                    {
                        "ticket": int(p.ticket),
                        "magic": int(p.magic),
                        "symbol": str(p.symbol),
                        "side": "BUY" if int(p.type) == 0 else "SELL",
                        "lot": float(p.volume),
                        "entry_price": float(p.price_open),
                        "current_price": float(p.price_current),
                        "sl": float(p.sl),
                        "tp": float(p.tp),
                        "profit": round(float(p.profit), 2),
                        "swap": round(float(p.swap), 2),
                        "comment": str(p.comment),
                    }
                )
            return out

    def daily_realized_pnl(self, magics: set[int], now_utc: datetime) -> float:
        with self._lock:
            ok, _ = self._ensure_connected()
            if not ok:
                return 0.0
            day_start = datetime(now_utc.year, now_utc.month, now_utc.day, tzinfo=timezone.utc)
            deals = mt5.history_deals_get(day_start, now_utc + timedelta(minutes=5)) or []
            total = 0.0
            for d in deals:
                if int(d.magic) in magics and int(d.entry) in (1, 2):
                    total += float(d.profit) + float(d.swap) + float(d.commission)
            return round(total, 2)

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
        with self._lock:
            ok, err = self._ensure_connected()
            if not ok:
                return {"ok": False, "error": err}
            resolved = self._resolve_mt5_symbol(symbol)
            if resolved is None:
                return {"ok": False, "code": "REJECTED_UNKNOWN_SYMBOL", "error": f"Symbol '{symbol}' not found on broker (refusing cross-symbol fallback)"}
            si = mt5.symbol_info(resolved)
            tick = mt5.symbol_info_tick(resolved)
            if si is None or tick is None:
                return {"ok": False, "code": "REJECTED_UNKNOWN_SYMBOL", "error": f"Symbol/tick unavailable for {resolved}"}

            digits = int(si.digits)
            point = float(getattr(si, "point", 0.0) or 0.0)
            stops_dist = int(getattr(si, "trade_stops_level", 0) or 0) * point
            price = float(tick.ask) if side == "BUY" else float(tick.bid)
            close_ref = float(tick.bid) if side == "BUY" else float(tick.ask)
            order_type = mt5.ORDER_TYPE_BUY if side == "BUY" else mt5.ORDER_TYPE_SELL
            req: dict[str, Any] = {
                "action": mt5.TRADE_ACTION_DEAL,
                "symbol": resolved,
                "volume": float(lot),
                "type": order_type,
                "price": price,
                "deviation": deviation,
                "magic": magic,
                "comment": comment[:31],
                "type_time": mt5.ORDER_TIME_GTC,
                "type_filling": self._pick_filling_mode(si),
            }
            # E2: NEVER silently drop a requested SL/TP and send a naked order!
            if sl and sl > 0:
                valid_sl = (
                    (side == "BUY" and sl < close_ref and (close_ref - sl) >= stops_dist - 1e-9)
                    or (side == "SELL" and sl > close_ref and (sl - close_ref) >= stops_dist - 1e-9)
                )
                if not valid_sl:
                    return {
                        "ok": False,
                        "code": "REJECTED_INVALID_SL",
                        "error": f"Requested SL={sl} is invalid for {side} at bid={tick.bid}/ask={tick.ask} (minDist={stops_dist}); refusing naked order",
                    }
                req["sl"] = round(sl, digits)
            if tp and tp > 0:
                valid_tp = (
                    (side == "BUY" and tp > close_ref and (tp - close_ref) >= stops_dist - 1e-9)
                    or (side == "SELL" and tp < close_ref and (close_ref - tp) >= stops_dist - 1e-9)
                )
                if not valid_tp:
                    return {
                        "ok": False,
                        "code": "REJECTED_INVALID_TP",
                        "error": f"Requested TP={tp} is invalid for {side} at bid={tick.bid}/ask={tick.ask} (minDist={stops_dist})",
                    }
                req["tp"] = round(tp, digits)

            res = mt5.order_send(req)
            rc = int(getattr(res, "retcode", -1)) if res is not None else None
            done_codes = (mt5.TRADE_RETCODE_DONE, getattr(mt5, "TRADE_RETCODE_DONE_PARTIAL", 10010))
            if res is None or rc not in done_codes:
                return {
                    "ok": False,
                    "retcode": rc,
                    "requested_lot": float(lot),
                    "filled_lot": 0.0,
                    "remaining_lot": float(lot),
                    "error": f"order_send failed: retcode={rc} comment={getattr(res, 'comment', None)}",
                }
            filled = float(getattr(res, "volume", lot) or 0.0)
            if filled <= 0.0 and rc == mt5.TRADE_RETCODE_DONE:
                filled = float(lot)
            remaining = round(max(0.0, float(lot) - filled), 4)
            return {
                "ok": filled > 0.0,
                "partial": rc != mt5.TRADE_RETCODE_DONE or remaining > 1e-6,
                "ticket": int(res.order),
                "deal": int(res.deal),
                "requested_lot": float(lot),
                "filled_lot": round(filled, 4),
                "remaining_lot": remaining,
                "fill_price": float(res.price),
                "sl": req.get("sl", 0.0),
                "tp": req.get("tp", 0.0),
                "symbol": resolved,
            }

    def close_positions_by_magic(
        self,
        magic: int,
        side_filter: str | None,
        deviation: int,
        comment: str,
    ) -> dict[str, Any]:
        with self._lock:
            ok, err = self._ensure_connected()
            if not ok:
                return {"ok": False, "closed": 0, "error": err}
            raw = mt5.positions_get()
            if raw is None:
                return {"ok": False, "closed": 0, "error": f"positions_get failed: {mt5.last_error()}"}
            targets = []
            for p in raw:
                if int(p.magic) != magic:
                    continue
                p_side = "BUY" if int(p.type) == 0 else "SELL"
                if side_filter and p_side != side_filter:
                    continue
                targets.append((p, p_side))

            if not targets:
                return {
                    "ok": True,
                    "closed": 0,
                    "requested_lot": 0.0,
                    "filled_lot": 0.0,
                    "remaining_lot": 0.0,
                    "pnl_usd": 0.0,
                    "fill_price": None,
                }

            closed = 0
            requested_lot = 0.0
            filled_lot = 0.0
            total_pnl = 0.0
            last_price: float | None = None
            errors: list[str] = []
            partial_retcode = getattr(mt5, "TRADE_RETCODE_DONE_PARTIAL", 10010)
            for p, p_side in targets:
                pos_vol = float(p.volume)
                requested_lot += pos_vol
                si = mt5.symbol_info(p.symbol)
                tick = mt5.symbol_info_tick(p.symbol)
                if si is None or tick is None:
                    errors.append(f"tick unavailable for {p.symbol}")
                    continue
                close_type = mt5.ORDER_TYPE_SELL if p_side == "BUY" else mt5.ORDER_TYPE_BUY
                close_price = float(tick.bid) if p_side == "BUY" else float(tick.ask)
                req = {
                    "action": mt5.TRADE_ACTION_DEAL,
                    "symbol": str(p.symbol),
                    "position": int(p.ticket),
                    "volume": pos_vol,
                    "type": close_type,
                    "price": close_price,
                    "deviation": deviation,
                    "magic": magic,
                    "comment": comment[:31],
                    "type_time": mt5.ORDER_TIME_GTC,
                    "type_filling": self._pick_filling_mode(si),
                }
                res = mt5.order_send(req)
                rc = int(getattr(res, "retcode", -1)) if res is not None else -1
                if res is None or rc not in (mt5.TRADE_RETCODE_DONE, partial_retcode):
                    errors.append(
                        f"ticket {p.ticket} close failed: retcode={getattr(res, 'retcode', None)} comment={getattr(res, 'comment', None)}"
                    )
                    continue
                res_vol = float(getattr(res, "volume", 0.0) or 0.0)
                if res_vol <= 0.0 and rc == mt5.TRADE_RETCODE_DONE:
                    res_vol = pos_vol
                filled_lot += res_vol
                last_price = float(getattr(res, "price", 0.0) or close_price)
                if rc == partial_retcode or res_vol < pos_vol - 1e-6:
                    rem = max(0.0, pos_vol - res_vol)
                    errors.append(
                        f"ticket {p.ticket} partially closed: filled={res_vol:.4f} of {pos_vol:.4f} (remaining={rem:.4f})"
                    )
                else:
                    closed += 1
                    total_pnl += float(p.profit) + float(p.swap)

            remaining_lot = round(max(0.0, requested_lot - filled_lot), 6)
            return {
                "ok": len(errors) == 0 and remaining_lot <= 1e-6,
                "closed": closed,
                "requested_lot": round(requested_lot, 6),
                "filled_lot": round(filled_lot, 6),
                "remaining_lot": remaining_lot,
                "pnl_usd": round(total_pnl, 2),
                "fill_price": last_price,
                "error": "; ".join(errors) if errors else None,
            }

    def shutdown(self) -> None:
        with self._lock:
            if self._initialized and mt5 is not None:
                mt5.shutdown()
                self._initialized = False


class ExecutionRouter:
    """Orchestrates idempotency, risk checks, safety locks, and Shadow/Demo/Live execution."""

    def __init__(
        self,
        config: BridgeConfig,
        store: BridgeStore,
        backend: MT5BackendProtocol,
    ) -> None:
        # Re-check here too: a config mutated after validation must not trade an EA's magic.
        problems = config.strategy_magic_problems()
        if problems:
            raise ValueError("; ".join(problems))
        self.config = config
        self.store = store
        self.backend = backend
        self._exec_lock = threading.RLock()

    def _validate_account_safety(self, snap: MarketSnapshot) -> tuple[bool, str]:
        mode = self.config.execution_mode
        if mode == "shadow":
            return True, "shadow_mode_safe"
        if not snap.connected:
            return False, f"MT5 terminal disconnected: {snap.error}"
        if not snap.trade_allowed:
            return False, "MT5 AutoTrading (Algo Trading) button is OFF in terminal"
        if mode == "demo":
            if snap.trade_mode != 0:
                return (
                    False,
                    f"SAFETY BLOCK: execution_mode=demo refuses non-DEMO account {snap.login} (mode={snap.account_type_label})",
                )
            if self.config.allowed_demo_accounts and snap.login not in self.config.allowed_demo_accounts:
                return (
                    False,
                    f"SAFETY BLOCK: demo account {snap.login} not in allowed_demo_accounts={self.config.allowed_demo_accounts}",
                )
            return True, "demo_verified"
        if mode == "live":
            if self.config.confirm_live_account is None or snap.login != self.config.confirm_live_account:
                return (
                    False,
                    f"SAFETY BLOCK: execution_mode=live requires confirm_live_account == {snap.login}",
                )
            return True, "live_verified"
        return False, f"Unknown execution_mode: {mode}"

    def _get_open_positions(self) -> list[dict[str, Any]]:
        if self.config.execution_mode == "shadow":
            snap = self.backend.get_snapshot(self.config.default_broker_symbol)
            positions = self.store.list_shadow_positions()
            enriched: list[dict[str, Any]] = []
            for p in positions:
                cur_px = (snap.bid if p["side"] == "BUY" else snap.ask) if snap.bid and snap.ask else p["entry_price"]
                direction = 1.0 if p["side"] == "BUY" else -1.0
                flt = round(direction * ((cur_px or p["entry_price"]) - p["entry_price"]) * p["lot"] * snap.contract_size, 2)
                enriched.append({**p, "current_price": cur_px, "profit": flt, "swap": 0.0, "mode": "shadow"})
            return enriched
        return self.backend.list_managed_positions(self.config.managed_magics())

    def get_live_state(self, now_utc: datetime | None = None) -> dict[str, Any]:
        now = now_utc or datetime.now(timezone.utc)
        snap = self.backend.get_snapshot(self.config.default_broker_symbol)
        positions = self._get_open_positions()
        daily_pnl = (
            self.store.shadow_daily_pnl_usd(now)
            if self.config.execution_mode == "shadow"
            else self.backend.daily_realized_pnl(self.config.managed_magics(), now)
        )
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
                        ok=prev_ok or existing.get("status") != "ERROR_MT5_CLOSE",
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

            snap = self.backend.get_snapshot(broker_symbol)
            if self.config.execution_mode != "shadow" and (snap.bid is None or snap.ask is None):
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

            # 4. Mode & Account safety latch
            safe_ok, safe_reason = self._validate_account_safety(snap)
            if not safe_ok:
                res = ExecutionResult(
                    ok=False,
                    status="REJECTED_SAFETY_LOCK",
                    mode=self.config.execution_mode,
                    event_id=signal.event_id,
                    strategy_id=spec.strategy_id,
                    action=signal.action,
                    broker_symbol=broker_symbol,
                    magic=spec.magic,
                    spread_points=snap.spread_points,
                    message=safe_reason,
                    latency_ms=round((time.perf_counter() - t0) * 1000, 2),
                    timestamp_utc=ts_str,
                )
                self.store.record_event(signal.event_id, spec.strategy_id, signal.action, broker_symbol, res.status, signal.model_dump(), res.model_dump())
                return res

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
            daily_pnl = (
                self.store.shadow_daily_pnl_usd(now)
                if self.config.execution_mode == "shadow"
                else self.backend.daily_realized_pnl(self.config.managed_magics(), now)
            )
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

            # 7. Execute Entry (Shadow vs Demo/Live MT5)
            if self.config.execution_mode == "shadow":
                fill_px = (snap.ask if side == "BUY" else snap.bid) or signal.price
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
            else:
                out = self.backend.send_market_open(
                    symbol=broker_symbol,
                    side=side,
                    lot=lot,
                    sl=signal.sl,
                    tp=signal.tp,
                    magic=spec.magic,
                    comment=signal.comment or f"{spec.strategy_id}_{side}",
                    deviation=self.config.risk.deviation_points,
                )
                ok_flag = bool(out.get("ok"))
                filled_lot = float(out.get("filled_lot", lot if ok_flag else 0.0))
                remaining_lot = float(out.get("remaining_lot", 0.0 if ok_flag else lot))
                status = (
                    ("PARTIALLY_EXECUTED" if out.get("partial") else "EXECUTED")
                    if ok_flag
                    else str(out.get("code") or "ERROR_MT5_ORDER")
                )
                res = ExecutionResult(
                    ok=ok_flag,
                    status=status,
                    mode=self.config.execution_mode,
                    event_id=signal.event_id,
                    strategy_id=spec.strategy_id,
                    action=signal.action,
                    broker_symbol=out.get("symbol", broker_symbol),
                    magic=spec.magic,
                    lot=filled_lot if ok_flag else lot,
                    requested_lot=lot,
                    filled_lot=filled_lot,
                    remaining_lot=remaining_lot,
                    fill_price=out.get("fill_price"),
                    sl=out.get("sl"),
                    tp=out.get("tp"),
                    spread_points=snap.spread_points,
                    ticket=out.get("ticket"),
                    deal_id=out.get("deal"),
                    message="MT5 order executed" if ok_flag else str(out.get("error")),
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
        if self.config.execution_mode == "shadow":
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
            exit_px = (snap.bid if pos["side"] == "BUY" else snap.ask) or signal.price or pos["entry_price"]
            closed = self.store.close_shadow_position(
                spec.strategy_id, exit_px, snap.contract_size, signal.comment or signal.action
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

        out = self.backend.close_positions_by_magic(
            magic=spec.magic,
            side_filter=side_filter,
            deviation=self.config.risk.deviation_points,
            comment=signal.comment or signal.action,
        )
        closed_n = int(out.get("closed", 0))
        return ExecutionResult(
            ok=bool(out.get("ok")),
            status=("EXECUTED_CLOSE" if closed_n > 0 else "NO_POSITION") if out.get("ok") else "ERROR_MT5_CLOSE",
            mode=self.config.execution_mode,
            event_id=signal.event_id,
            strategy_id=spec.strategy_id,
            action=signal.action,
            broker_symbol=snap.symbol,
            magic=spec.magic,
            fill_price=out.get("fill_price"),
            closed_count=closed_n,
            realized_pnl_usd=out.get("pnl_usd"),
            spread_points=snap.spread_points,
            message=f"Closed {closed_n} MT5 position(s)" if out.get("ok") else str(out.get("error")),
            latency_ms=round((time.perf_counter() - t0) * 1000, 2),
            timestamp_utc=ts_str,
        )

    def flatten_all_managed(
        self,
        reason: str = "WATCHDOG_EOD_FLATTEN",
        event_id: str | None = None,
        now_utc: datetime | None = None,
    ) -> ExecutionResult:
        """Flatten ALL open positions belonging strictly to managed strategy Magic numbers."""
        t0 = time.perf_counter()
        now = now_utc or datetime.now(timezone.utc)
        ts_str = now.strftime("%Y-%m-%dT%H:%M:%SZ")
        eid = event_id or f"WATCHDOG_FLAT|{now.strftime('%Y%m%d_%H%M%S')}"
        snap = self.backend.get_snapshot(self.config.default_broker_symbol)

        with self._exec_lock:
            total_closed = 0
            total_pnl = 0.0
            errors: list[str] = []

            if self.config.execution_mode == "shadow":
                for pos in self.store.list_shadow_positions():
                    exit_px = (snap.bid if pos["side"] == "BUY" else snap.ask) or pos["entry_price"]
                    c = self.store.close_shadow_position(pos["strategy_id"], exit_px, snap.contract_size, reason)
                    if c:
                        total_closed += 1
                        total_pnl += float(c["pnl_usd"])
            else:
                safe_ok, safe_reason = self._validate_account_safety(snap)
                if not safe_ok:
                    return ExecutionResult(
                        ok=False,
                        status="REJECTED_SAFETY_LOCK",
                        mode=self.config.execution_mode,
                        event_id=eid,
                        strategy_id="ALL",
                        action="FLATTEN_ALL",
                        broker_symbol=snap.symbol,
                        message=safe_reason,
                        latency_ms=round((time.perf_counter() - t0) * 1000, 2),
                        timestamp_utc=ts_str,
                    )
                for spec in self.config.strategies.values():
                    out = self.backend.close_positions_by_magic(
                        magic=spec.magic,
                        side_filter=None,
                        deviation=self.config.risk.deviation_points,
                        comment=reason,
                    )
                    total_closed += int(out.get("closed", 0))
                    total_pnl += float(out.get("pnl_usd") or 0.0)
                    if not out.get("ok") and out.get("error"):
                        errors.append(str(out["error"]))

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
        if self.config.execution_mode != "shadow":
            return []
        snap = self.backend.get_snapshot(self.config.default_broker_symbol)
        if snap.bid is None or snap.ask is None:
            return []
        triggered: list[dict[str, Any]] = []
        with self._exec_lock:
            for pos in self.store.list_shadow_positions():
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
                    c = self.store.close_shadow_position(pos["strategy_id"], exit_px, snap.contract_size, reason)
                    if c:
                        triggered.append(c)
        return triggered
