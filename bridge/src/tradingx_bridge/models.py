"""Typed models and configuration schema for the TradingView -> MT5 Execution Bridge."""

from __future__ import annotations

import ipaddress
import json
import os
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator, model_validator


# Magic numbers owned by native MQL5 EAs: 20262101 / 20262102 = S1 / S2 EAs,
# 20263000-20263999 = TxCore strategy library. The bridge refuses strategies that use them,
# otherwise its orders, closes and no-overnight flatten would act on the EAs' positions.
DEFAULT_RESERVED_MAGICS: tuple[int, ...] = (20262101, 20262102)
DEFAULT_RESERVED_MAGIC_RANGES: tuple[tuple[int, int], ...] = ((20263000, 20263999),)


def normalize_origin(origin: str) -> str:
    """Lower-case scheme://host[:port] without a trailing slash, the form browsers send."""
    return origin.strip().rstrip("/").lower()


ExecutionMode = Literal["shadow", "demo", "live"]
SignalAction = Literal[
    "ENTER_LONG",
    "ENTER_SHORT",
    "CLOSE_LONG",
    "CLOSE_SHORT",
    "FLATTEN_EOD",
    "FLATTEN_ALL",
]


class StrategySpec(BaseModel):
    strategy_id: str
    display_name: str
    magic: int = Field(..., ge=1)
    timeframe: str = "30m"
    base_lot: float = Field(0.05, gt=0.0, le=5.0)
    max_lot: float = Field(0.10, gt=0.0, le=5.0)
    use_vol_mult: bool = False
    # Entries without a stop loss are rejected unless this is explicitly true.
    allow_naked_orders: bool = False
    # Broker symbols (after symbol_map) this strategy may trade. Empty = deny all.
    allowed_symbols: list[str] = Field(default_factory=list)
    enabled: bool = True

    @field_validator("allowed_symbols")
    @classmethod
    def _strip_symbols(cls, v: list[str]) -> list[str]:
        return [s.strip() for s in v if s.strip()]


class RiskConfig(BaseModel):
    max_spread_points: int = Field(60, ge=5, le=500)
    max_total_lot: float = Field(0.20, gt=0.0, le=10.0)
    daily_loss_limit_usd: float = Field(300.0, gt=0.0)
    max_signal_age_sec: int = Field(300, ge=10, le=86400)
    deviation_points: int = Field(30, ge=5, le=200)


class NoOvernightConfig(BaseModel):
    enabled: bool = True
    entry_open_utc: str = "01:00"
    entry_cutoff_utc: str = "20:30"
    force_flatten_utc: str = "21:40"
    friday_early_flatten_utc: str = "20:45"
    watchdog_interval_sec: int = Field(10, ge=2, le=60)


class BridgeConfig(BaseModel):
    host: str = "127.0.0.1"
    port: int = Field(8788, ge=1024, le=65535)
    webhook_secret: str = Field(..., min_length=32)   # the only gate on every endpoint: 32+ random characters
    execution_mode: ExecutionMode = "shadow"
    confirm_live_account: int | None = None
    allowed_demo_accounts: list[int] = Field(default_factory=lambda: [10000011, 10000012])
    mt5_terminal_path: str | None = None
    mt5_portable: bool = False
    default_broker_symbol: str = "XAUUSD"
    db_path: str = "data/tv_mt5_bridge.db"
    # Explicit allowlist: exact TradingView ticker -> broker symbol. Unlisted tickers are rejected
    # (no case folding, no substring guessing, no exchange-prefix stripping).
    symbol_map: dict[str, str] = Field(
        default_factory=lambda: {
            "OANDA:XAUUSD": "XAUUSD",
            "FX_IDC:XAUUSD": "XAUUSD",
            "PEPPERSTONE:XAUUSD": "XAUUSD",
            "TVC:GOLD": "XAUUSD",
            "XAUUSD": "XAUUSD",
        }
    )
    # Strategies routed from TradingView alerts. Empty by default: S1/S2 run only as native EAs.
    strategies: dict[str, StrategySpec] = Field(default_factory=dict)
    # Magics owned by native EAs; a strategy using one of them is refused when the config loads.
    reserved_magics: list[int] = Field(default_factory=lambda: list(DEFAULT_RESERVED_MAGICS))
    reserved_magic_ranges: list[tuple[int, int]] = Field(
        default_factory=lambda: [tuple(r) for r in DEFAULT_RESERVED_MAGIC_RANGES]
    )
    # Browser origins (exact scheme://host[:port]) allowed to open the WebSockets. A handshake that
    # carries any other Origin is refused; clients that send no Origin (non-browser) still need the token.
    ws_allowed_origins: list[str] = Field(
        default_factory=lambda: ["http://127.0.0.1:8788", "http://localhost:8788"]
    )
    # Reverse proxies (IP or CIDR) whose X-Forwarded-For is believed for the client address in logs.
    # Authentication never depends on the client address or on forwarded headers.
    trusted_proxies: list[str] = Field(default_factory=list)
    risk: RiskConfig = Field(default_factory=RiskConfig)
    no_overnight: NoOvernightConfig = Field(default_factory=NoOvernightConfig)

    @field_validator("symbol_map")
    @classmethod
    def _clean_symbol_map(cls, v: dict[str, str]) -> dict[str, str]:
        cleaned = {str(k).strip(): str(s).strip() for k, s in v.items()}
        if any(not k or not s for k, s in cleaned.items()):
            raise ValueError("symbol_map keys and values must be non-empty")
        return cleaned

    @field_validator("reserved_magic_ranges")
    @classmethod
    def _check_ranges(cls, v: list[tuple[int, int]]) -> list[tuple[int, int]]:
        for lo, hi in v:
            if lo > hi:
                raise ValueError(f"reserved_magic_ranges entry [{lo}, {hi}] has lo > hi")
        return v

    @field_validator("ws_allowed_origins")
    @classmethod
    def _normalize_origins(cls, v: list[str]) -> list[str]:
        out: list[str] = []
        for origin in v:
            norm = normalize_origin(origin)
            if not norm.startswith(("http://", "https://")):
                raise ValueError(f"ws_allowed_origins entry {origin!r} must be an http(s)://host[:port] origin")
            out.append(norm)
        return out

    @field_validator("trusted_proxies")
    @classmethod
    def _check_proxies(cls, v: list[str]) -> list[str]:
        for entry in v:
            try:
                ipaddress.ip_network(entry.strip(), strict=False)
            except ValueError as exc:
                raise ValueError(f"trusted_proxies entry {entry!r} is not an IP address or CIDR") from exc
        return [entry.strip() for entry in v]

    @model_validator(mode="after")
    def _refuse_reserved_magics(self) -> "BridgeConfig":
        problems = self.strategy_magic_problems()
        if problems:
            raise ValueError("; ".join(problems))
        return self

    def is_reserved_magic(self, magic: int) -> bool:
        return magic in self.reserved_magics or any(lo <= magic <= hi for lo, hi in self.reserved_magic_ranges)

    def strategy_magic_problems(self) -> list[str]:
        """Strategies whose magic belongs to a native EA, or that share a magic with another strategy."""
        problems: list[str] = []
        owner: dict[int, str] = {}
        for sid, spec in self.strategies.items():
            if self.is_reserved_magic(spec.magic):
                problems.append(
                    f"strategy {sid!r} uses magic {spec.magic}, which is reserved for native MQL5 EAs "
                    f"(reserved_magics={self.reserved_magics}, reserved_magic_ranges={self.reserved_magic_ranges})"
                )
            if spec.magic in owner:
                problems.append(f"strategies {owner[spec.magic]!r} and {sid!r} share magic {spec.magic}")
            owner.setdefault(spec.magic, sid)
        return problems

    def resolve_broker_symbol(self, tv_symbol: str) -> str | None:
        """Broker symbol for an exact, allowlisted TradingView ticker; None for anything else."""
        return self.symbol_map.get(tv_symbol.strip())

    def trusted_proxy_networks(self) -> list[ipaddress.IPv4Network | ipaddress.IPv6Network]:
        return [ipaddress.ip_network(p, strict=False) for p in self.trusted_proxies]

    def managed_magics(self) -> set[int]:
        return {s.magic for s in self.strategies.values()}

    @classmethod
    def load(cls, path: Path) -> "BridgeConfig":
        raw = json.loads(path.read_text(encoding="utf-8"))
        # Optional environment overrides for 12-factor / cloud deployment
        if os.environ.get("TV_BRIDGE_SECRET"):
            raw["webhook_secret"] = os.environ["TV_BRIDGE_SECRET"]
        if os.environ.get("TV_BRIDGE_MODE"):
            raw["execution_mode"] = os.environ["TV_BRIDGE_MODE"]
        if os.environ.get("TV_BRIDGE_PORT"):
            raw["port"] = int(os.environ["TV_BRIDGE_PORT"])
        return cls.model_validate(raw)


class TradingViewSignal(BaseModel):
    secret: str | None = None
    event_id: str = Field(..., min_length=3, max_length=256)
    strategy_id: str = Field(..., min_length=2, max_length=64)
    action: SignalAction
    symbol: str = Field(..., min_length=2, max_length=64)
    tf: str = "30"
    price: float = Field(0.0, ge=0.0)
    sl: float = Field(0.0, ge=0.0)
    tp: float = Field(0.0, ge=0.0)
    vol_mult: float = Field(1.0, ge=0.1, le=3.0)
    confidence: float = Field(100.0, ge=0.0, le=100.0)
    no_overnight: bool = True
    bar_time_ms: int | None = None
    comment: str = ""

    @field_validator("strategy_id")
    @classmethod
    def _clean_strategy_id(cls, v: str) -> str:
        return v.strip()


class ExecutionResult(BaseModel):
    ok: bool
    status: str
    mode: ExecutionMode
    event_id: str
    strategy_id: str
    action: str
    broker_symbol: str
    magic: int | None = None
    lot: float = 0.0
    requested_lot: float = 0.0
    filled_lot: float = 0.0
    remaining_lot: float = 0.0
    fill_price: float | None = None
    sl: float | None = None
    tp: float | None = None
    spread_points: int | None = None
    ticket: int | None = None
    deal_id: int | None = None
    closed_count: int = 0
    realized_pnl_usd: float | None = None
    message: str = ""
    latency_ms: float = 0.0
    timestamp_utc: str = ""
    extra: dict[str, Any] = Field(default_factory=dict)
