"""Typed models and configuration schema for the TradingView -> MT5 Execution Bridge."""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator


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
    enabled: bool = True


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
    webhook_secret: str = Field(..., min_length=8)
    execution_mode: ExecutionMode = "shadow"
    confirm_live_account: int | None = None
    allowed_demo_accounts: list[int] = Field(default_factory=lambda: [10000011, 10000012])
    mt5_terminal_path: str | None = None
    mt5_portable: bool = False
    default_broker_symbol: str = "XAUUSD"
    db_path: str = "data/tv_mt5_bridge.db"
    symbol_map: dict[str, str] = Field(
        default_factory=lambda: {
            "OANDA:XAUUSD": "XAUUSD",
            "TVC:GOLD": "XAUUSD",
            "FX_IDC:XAUUSD": "XAUUSD",
            "PEPPERSTONE:XAUUSD": "XAUUSD",
            "COMEX:GC1!": "XAUUSD",
            "XAUUSD": "XAUUSD",
            "XAUUSD.a": "XAUUSD",
        }
    )
    strategies: dict[str, StrategySpec] = Field(
        default_factory=lambda: {
            "TRAD_ST_EMA": StrategySpec(
                strategy_id="TRAD_ST_EMA",
                display_name="S1 传统趋势 (SuperTrend+EMA50/200)",
                magic=20262101,
                timeframe="30m",
                base_lot=0.05,
                max_lot=0.10,
                use_vol_mult=False,
                enabled=True,
            ),
            "XHS_AI_4ENGINE": StrategySpec(
                strategy_id="XHS_AI_4ENGINE",
                display_name="S2 小红书量化 (XHS AI 4-Engine)",
                magic=20262102,
                timeframe="1h",
                base_lot=0.05,
                max_lot=0.10,
                use_vol_mult=True,
                enabled=True,
            ),
        }
    )
    risk: RiskConfig = Field(default_factory=RiskConfig)
    no_overnight: NoOvernightConfig = Field(default_factory=NoOvernightConfig)

    def resolve_broker_symbol(self, tv_symbol: str) -> str:
        key = tv_symbol.strip()
        if key in self.symbol_map:
            return self.symbol_map[key]
        upper = key.upper()
        for k, v in self.symbol_map.items():
            if k.upper() == upper:
                return v
        if "XAU" in upper or "GOLD" in upper or "GC1!" in upper:
            return self.default_broker_symbol
        return key.split(":")[-1]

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
    fill_price: float | None = None
    sl: float | None = None
    tp: float | None = None
    spread_points: int | None = None
    ticket: int | None = None
    closed_count: int = 0
    realized_pnl_usd: float | None = None
    message: str = ""
    latency_ms: float = 0.0
    timestamp_utc: str = ""
    extra: dict[str, Any] = Field(default_factory=dict)
