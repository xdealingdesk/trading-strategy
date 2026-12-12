"""Pure deterministic pre-trade risk & CFD No-Overnight policy kernel."""

from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import datetime, timezone

from tradingx_bridge.models import BridgeConfig, NoOvernightConfig, StrategySpec, TradingViewSignal


def _parse_hhmm(hhmm: str) -> int:
    parts = hhmm.strip().split(":")
    if len(parts) != 2:
        raise ValueError(f"Invalid HH:MM time string: {hhmm!r}")
    h, m = int(parts[0]), int(parts[1])
    if not (0 <= h <= 23 and 0 <= m <= 59):
        raise ValueError(f"Out of range HH:MM: {hhmm!r}")
    return h * 60 + m


def is_weekend_closed(now_utc: datetime) -> bool:
    """CFD Gold is closed Fri >= 22:00 UTC through Sun < 22:00 UTC."""
    wd = now_utc.weekday()  # Mon=0 .. Sun=6
    mins = now_utc.hour * 60 + now_utc.minute
    if wd == 5:  # Saturday
        return True
    if wd == 4 and mins >= 22 * 60:
        return True
    if wd == 6 and mins < 22 * 60:
        return True
    return False


def should_force_flatten(now_utc: datetime, cfg: NoOvernightConfig) -> tuple[bool, str]:
    """Return True if local No-Overnight Guardian must flatten all open CFD positions."""
    if not cfg.enabled:
        return False, "disabled"
    wd = now_utc.weekday()
    mins = now_utc.hour * 60 + now_utc.minute
    flat_mins = _parse_hhmm(cfg.friday_early_flatten_utc if wd == 4 else cfg.force_flatten_utc)
    open_mins = _parse_hhmm(cfg.entry_open_utc)

    # Flatten window runs from force_flatten_utc (e.g. 21:40 UTC) until daily rollover clears (e.g. 00:30 UTC)
    if mins >= flat_mins:
        return True, f"pre_rollover_cutoff({cfg.friday_early_flatten_utc if wd == 4 else cfg.force_flatten_utc}_UTC)"
    if mins < min(open_mins, 30):
        return True, "post_rollover_blackout"
    return False, "active_intraday"


def is_entry_allowed(now_utc: datetime, cfg: NoOvernightConfig) -> tuple[bool, str]:
    """Return True if opening a NEW CFD intraday position is allowed right now."""
    if not cfg.enabled:
        return True, "no_overnight_disabled"
    if is_weekend_closed(now_utc):
        return False, "weekend_market_closed"
    flat_now, flat_reason = should_force_flatten(now_utc, cfg)
    if flat_now:
        return False, f"in_flatten_window:{flat_reason}"

    wd = now_utc.weekday()
    mins = now_utc.hour * 60 + now_utc.minute
    open_mins = _parse_hhmm(cfg.entry_open_utc)
    cutoff_mins = _parse_hhmm(cfg.entry_cutoff_utc)
    if wd == 4:
        fri_flat = _parse_hhmm(cfg.friday_early_flatten_utc)
        cutoff_mins = min(cutoff_mins, max(0, fri_flat - 60))

    if mins < open_mins:
        return False, f"before_open_window({cfg.entry_open_utc}_UTC)"
    if mins >= cutoff_mins:
        return False, f"after_entry_cutoff({cfg.entry_cutoff_utc}_UTC)"
    return True, "ok"


def seconds_until_flatten(now_utc: datetime, cfg: NoOvernightConfig) -> int:
    """Compute countdown seconds until next No-Overnight force flatten cutoff."""
    wd = now_utc.weekday()
    flat_mins = _parse_hhmm(cfg.friday_early_flatten_utc if wd == 4 else cfg.force_flatten_utc)
    now_secs = now_utc.hour * 3600 + now_utc.minute * 60 + now_utc.second
    target_secs = flat_mins * 60
    if now_secs < target_secs:
        return target_secs - now_secs
    return 0


def compute_safe_lot(
    spec: StrategySpec,
    vol_mult: float,
    symbol_min_lot: float = 0.01,
    symbol_step: float = 0.01,
    symbol_max_lot: float = 100.0,
) -> float:
    raw = spec.base_lot * (vol_mult if spec.use_vol_mult else 1.0)
    capped = min(raw, spec.max_lot, symbol_max_lot)
    floored = max(capped, symbol_min_lot)
    if symbol_step <= 0:
        return round(floored, 2)
    steps = math.floor((floored + 1e-12) / symbol_step)
    lot = max(symbol_min_lot, steps * symbol_step)
    return round(lot, 4)


@dataclass(frozen=True)
class RiskDecision:
    allowed: bool
    code: str
    reason: str


def evaluate_entry_risk(
    signal: TradingViewSignal,
    spec: StrategySpec,
    cfg: BridgeConfig,
    now_utc: datetime,
    spread_points: int | None,
    current_total_lot: float,
    proposed_lot: float,
    daily_pnl_usd: float,
) -> RiskDecision:
    if not spec.enabled:
        return RiskDecision(False, "REJECTED_DISABLED", f"Strategy {spec.strategy_id} is disabled in config")

    # 0. Protective stop: an entry without SL is refused unless the strategy explicitly allows naked orders
    if not spec.allow_naked_orders and not (signal.sl and signal.sl > 0):
        return RiskDecision(
            False,
            "REJECTED_NAKED_ORDER",
            f"Entry for {spec.strategy_id} has no stop loss and allow_naked_orders is false",
        )

    # 1. Stale signal protection (ignore signals arriving too late after bar timestamp)
    if signal.bar_time_ms is not None and signal.bar_time_ms > 0:
        bar_dt = datetime.fromtimestamp(signal.bar_time_ms / 1000.0, tz=timezone.utc)
        # Note: bar_time_ms in Pine is bar OPEN time; allow timeframe duration + max_signal_age_sec
        tf_sec = _tf_to_seconds(signal.tf)
        age_sec = (now_utc - bar_dt).total_seconds() - tf_sec
        if age_sec > cfg.risk.max_signal_age_sec:
            return RiskDecision(
                False,
                "REJECTED_STALE",
                f"Signal too old ({age_sec:.0f}s past bar close > {cfg.risk.max_signal_age_sec}s limit)",
            )

    # 2. CFD No-Overnight entry window guard
    entry_ok, win_reason = is_entry_allowed(now_utc, cfg.no_overnight)
    if not entry_ok:
        return RiskDecision(
            False,
            "REJECTED_ROLLOVER",
            f"No-Overnight CFD guard blocked new entry: {win_reason}",
        )

    # 3. Daily loss circuit breaker
    if daily_pnl_usd <= -abs(cfg.risk.daily_loss_limit_usd):
        return RiskDecision(
            False,
            "REJECTED_DAILY_LOSS",
            f"Daily loss limit hit ({daily_pnl_usd:.2f} USD <= -{cfg.risk.daily_loss_limit_usd:.2f} USD)",
        )

    # 4. Spread spike guard
    if spread_points is not None and spread_points > cfg.risk.max_spread_points:
        return RiskDecision(
            False,
            "REJECTED_SPREAD",
            f"Broker spread {spread_points} pts exceeds max_spread_points={cfg.risk.max_spread_points}",
        )

    # 5. Aggregate exposure cap across all bridge strategies
    if current_total_lot + proposed_lot > cfg.risk.max_total_lot + 1e-9:
        return RiskDecision(
            False,
            "REJECTED_EXPOSURE",
            f"Total lot {current_total_lot + proposed_lot:.2f} exceeds max_total_lot={cfg.risk.max_total_lot:.2f}",
        )

    return RiskDecision(True, "OK", "passed")


def _tf_to_seconds(tf: str) -> int:
    s = tf.strip().upper()
    if s.isdigit():
        return int(s) * 60
    if s.endswith("M") and s[:-1].isdigit():
        return int(s[:-1]) * 60
    if s.endswith("H") and s[:-1].isdigit():
        return int(s[:-1]) * 3600
    if s in ("D", "1D"):
        return 86400
    return 3600
