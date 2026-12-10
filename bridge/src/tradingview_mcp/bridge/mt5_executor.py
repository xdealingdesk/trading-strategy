"""Thread-safe MetaTrader 5 Execution Gateway with Shadow / Demo / Live safety locks."""

from __future__ import annotations

import threading
import time
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Protocol

from tradingview_mcp.bridge.models import BridgeConfig, ExecutionResult, StrategySpec, TradingViewSignal
from tradingview_mcp.bridge.risk_kernel import compute_safe_lot, evaluate_entry_risk
from tradingview_mcp.bridge.store import BridgeStore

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

    def _resolve_mt5_symbol(self, preferred: str) -> str:
        candidates = [preferred, f"{preferred}.a", "XAUUSD", "XAUUSD.a", "GOLD"]
        seen: set[str] = set()
        for sym in candidates:
            if not sym or sym in seen:
                continue
            seen.add(sym)
            si = mt5.symbol_info(sym)
            if si is not None:
                if not si.visible:
                    mt5.symbol_select(sym, True)
                return sym
        return preferred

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
            si = mt5.symbol_info(resolved)
            tick = mt5.symbol_info_tick(resolved)

            return MarketSnapshot(
                connected=bool(ti and ti.connected),
                trade_allowed=bool(ti and ti.trade_allowed),
                login=int(ai.login) if ai else None,
                server=str(ai.server) if ai else None,
                trade_mode=int(ai.trade_mode) if ai else None,
                balance=float(ai.balance) if ai else 0.0,
                equity=float(ai.equity) if ai else 0.0,
                floating_pnl=float(ai.profit) if ai else 0.0,
                symbol=resolved,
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
                error=None if (ti and ai and si) else str(mt5.last_error()),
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
            si = mt5.symbol_info(resolved)
            tick = mt5.symbol_info_tick(resolved)
            if si is None or tick is None:
                return {"ok": False, "error": f"Symbol/tick unavailable for {resolved}"}

            digits = int(si.digits)
            price = float(tick.ask) if side == "BUY" else float(tick.bid)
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
            if sl and sl > 0:
                if (side == "BUY" and sl < price) or (side == "SELL" and sl > price):
                    req["sl"] = round(sl, digits)
            if tp and tp > 0:
                if (side == "BUY" and tp > price) or (side == "SELL" and tp < price):
                    req["tp"] = round(tp, digits)

            res = mt5.order_send(req)
            if res is None or int(res.retcode) != mt5.TRADE_RETCODE_DONE:
                return {
                    "ok": False,
                    "retcode": getattr(res, "retcode", None),
                    "error": f"order_send failed: retcode={getattr(res, 'retcode', None)} comment={getattr(res, 'comment', None)}",
                }
            return {
                "ok": True,
                "ticket": int(res.order),
                "deal": int(res.deal),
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
            raw = mt5.positions_get() or []
            targets = []
            for p in raw:
                if int(p.magic) != magic:
                    continue
                p_side = "BUY" if int(p.type) == 0 else "SELL"
                if side_filter and p_side != side_filter:
                    continue
                targets.append((p, p_side))

            if not targets:
                return {"ok": True, "closed": 0, "pnl_usd": 0.0, "fill_price": None}

            closed = 0
            total_pnl = 0.0
            last_price: float | None = None
            errors: list[str] = []
            for p, p_side in targets:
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
                    "volume": float(p.volume),
                    "type": close_type,
                    "price": close_price,
                    "deviation": deviation,
                    "magic": magic,
                    "comment": comment[:31],
                    "type_time": mt5.ORDER_TIME_GTC,
                    "type_filling": self._pick_filling_mode(si),
                }
                res = mt5.order_send(req)
                if res is None or int(res.retcode) != mt5.TRADE_RETCODE_DONE:
                    errors.append(
                        f"ticket {p.ticket} close failed: retcode={getattr(res, 'retcode', None)} comment={getattr(res, 'comment', None)}"
                    )
                else:
                    closed += 1
                    total_pnl += float(p.profit) + float(p.swap)
                    last_price = float(res.price)

            return {
                "ok": len(errors) == 0,
                "closed": closed,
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
        broker_symbol = self.config.resolve_broker_symbol(signal.symbol)

        with self._exec_lock:
            # 1. Idempotency check
            existing = self.store.has_event(signal.event_id)
            if existing is not None:
                return ExecutionResult(
                    ok=True,
                    status="DUPLICATE_IGNORED",
                    mode=self.config.execution_mode,
                    event_id=signal.event_id,
                    strategy_id=signal.strategy_id,
                    action=signal.action,
                    broker_symbol=broker_symbol,
                    message=f"Duplicate event_id already processed at {existing['received_at_utc']}",
                    latency_ms=round((time.perf_counter() - t0) * 1000, 2),
                    timestamp_utc=ts_str,
                )

            # 2. Global emergency flatten (doesn't require a single strategy_id)
            if signal.action == "FLATTEN_ALL":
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

            snap = self.backend.get_snapshot(broker_symbol)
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
                side_filter = "BUY" if signal.action == "CLOSE_LONG" else "SELL" if signal.action == "CLOSE_SHORT" else None
                res = self._execute_close(spec, snap, signal, side_filter, t0, ts_str)
                self.store.record_event(signal.event_id, spec.strategy_id, signal.action, broker_symbol, res.status, signal.model_dump(), res.model_dump())
                return res

            # 6. Route ENTER_LONG / ENTER_SHORT
            side = "BUY" if signal.action == "ENTER_LONG" else "SELL"
            lot = compute_safe_lot(spec, signal.vol_mult, snap.min_lot, snap.lot_step, snap.max_lot)
            open_positions = self._get_open_positions()
            strat_existing = [p for p in open_positions if int(p["magic"]) == spec.magic]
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
                # Close opposite position before reversing
                self._execute_close(spec, snap, signal, existing_side, t0, ts_str)
                open_positions = self._get_open_positions()

            current_total_lot = sum(float(p["lot"]) for p in open_positions)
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
                current_total_lot=current_total_lot,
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
                    spread_points=snap.spread_points,
                    message=risk_decision.reason,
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
                res = ExecutionResult(
                    ok=bool(out.get("ok")),
                    status="EXECUTED" if out.get("ok") else "ERROR_MT5_ORDER",
                    mode=self.config.execution_mode,
                    event_id=signal.event_id,
                    strategy_id=spec.strategy_id,
                    action=signal.action,
                    broker_symbol=out.get("symbol", broker_symbol),
                    magic=spec.magic,
                    lot=lot,
                    fill_price=out.get("fill_price"),
                    sl=out.get("sl"),
                    tp=out.get("tp"),
                    spread_points=snap.spread_points,
                    ticket=out.get("ticket"),
                    message="MT5 order executed" if out.get("ok") else str(out.get("error")),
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
