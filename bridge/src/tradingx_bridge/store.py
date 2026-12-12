"""SQLite idempotency ledger, audit trail, and shadow-execution position book."""

from __future__ import annotations

import json
import sqlite3
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


class BridgeStore:
    """Thread-safe SQLite store guaranteeing at-most-once webhook execution."""

    def __init__(self, db_path: str | Path) -> None:
        self._path = Path(db_path)
        self._path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._conn = sqlite3.connect(str(self._path), check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._init_schema()

    def _init_schema(self) -> None:
        with self._lock:
            cur = self._conn.cursor()
            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS processed_events (
                    event_id TEXT PRIMARY KEY,
                    strategy_id TEXT NOT NULL,
                    action TEXT NOT NULL,
                    symbol TEXT NOT NULL,
                    status TEXT NOT NULL,
                    received_at_utc TEXT NOT NULL,
                    payload_json TEXT NOT NULL,
                    result_json TEXT NOT NULL
                )
                """
            )
            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS shadow_positions (
                    strategy_id TEXT PRIMARY KEY,
                    magic INTEGER NOT NULL,
                    symbol TEXT NOT NULL,
                    side TEXT NOT NULL,
                    lot REAL NOT NULL,
                    entry_price REAL NOT NULL,
                    sl REAL NOT NULL,
                    tp REAL NOT NULL,
                    opened_at_utc TEXT NOT NULL,
                    comment TEXT NOT NULL
                )
                """
            )
            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS shadow_trades (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    strategy_id TEXT NOT NULL,
                    magic INTEGER NOT NULL,
                    symbol TEXT NOT NULL,
                    side TEXT NOT NULL,
                    lot REAL NOT NULL,
                    entry_price REAL NOT NULL,
                    exit_price REAL NOT NULL,
                    pnl_usd REAL NOT NULL,
                    opened_at_utc TEXT NOT NULL,
                    closed_at_utc TEXT NOT NULL,
                    exit_reason TEXT NOT NULL
                )
                """
            )
            self._conn.commit()

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    # --- Idempotency & Audit Log ---
    def has_event(self, event_id: str) -> dict[str, Any] | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT event_id, status, received_at_utc, result_json FROM processed_events WHERE event_id = ?",
                (event_id,),
            ).fetchone()
            if row is None:
                return None
            return {
                "event_id": row["event_id"],
                "status": row["status"],
                "received_at_utc": row["received_at_utc"],
                "result": json.loads(row["result_json"]),
            }

    def record_event(
        self,
        event_id: str,
        strategy_id: str,
        action: str,
        symbol: str,
        status: str,
        payload: dict[str, Any],
        result: dict[str, Any],
    ) -> None:
        now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        safe_payload = {k: ("***" if k == "secret" else v) for k, v in payload.items()}
        with self._lock:
            self._conn.execute(
                """
                INSERT OR REPLACE INTO processed_events
                (event_id, strategy_id, action, symbol, status, received_at_utc, payload_json, result_json)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    event_id,
                    strategy_id,
                    action,
                    symbol,
                    status,
                    now,
                    json.dumps(safe_payload, ensure_ascii=False),
                    json.dumps(result, ensure_ascii=False),
                ),
            )
            self._conn.commit()

    def recent_events(self, limit: int = 40) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT event_id, strategy_id, action, symbol, status, received_at_utc, result_json
                FROM processed_events
                ORDER BY rowid DESC
                LIMIT ?
                """,
                (limit,),
            ).fetchall()
            return [
                {
                    "event_id": r["event_id"],
                    "strategy_id": r["strategy_id"],
                    "action": r["action"],
                    "symbol": r["symbol"],
                    "status": r["status"],
                    "received_at_utc": r["received_at_utc"],
                    "result": json.loads(r["result_json"]),
                }
                for r in rows
            ]

    # --- Shadow Position Book (Zero-Risk Live-Quote Simulation) ---
    def get_shadow_position(self, strategy_id: str) -> dict[str, Any] | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM shadow_positions WHERE strategy_id = ?", (strategy_id,)
            ).fetchone()
            return dict(row) if row else None

    def list_shadow_positions(self) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute("SELECT * FROM shadow_positions ORDER BY opened_at_utc").fetchall()
            return [dict(r) for r in rows]

    def open_shadow_position(
        self,
        strategy_id: str,
        magic: int,
        symbol: str,
        side: str,
        lot: float,
        entry_price: float,
        sl: float,
        tp: float,
        comment: str,
    ) -> dict[str, Any]:
        now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        with self._lock:
            self._conn.execute(
                """
                INSERT OR REPLACE INTO shadow_positions
                (strategy_id, magic, symbol, side, lot, entry_price, sl, tp, opened_at_utc, comment)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (strategy_id, magic, symbol, side, lot, entry_price, sl, tp, now, comment),
            )
            self._conn.commit()
            return self.get_shadow_position(strategy_id) or {}

    def close_shadow_position(
        self,
        strategy_id: str,
        exit_price: float,
        contract_size: float,
        exit_reason: str,
    ) -> dict[str, Any] | None:
        now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        with self._lock:
            pos = self.get_shadow_position(strategy_id)
            if pos is None:
                return None
            direction = 1.0 if pos["side"] == "BUY" else -1.0
            pnl_usd = round(direction * (exit_price - pos["entry_price"]) * pos["lot"] * contract_size, 2)
            self._conn.execute(
                """
                INSERT INTO shadow_trades
                (strategy_id, magic, symbol, side, lot, entry_price, exit_price, pnl_usd, opened_at_utc, closed_at_utc, exit_reason)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    pos["strategy_id"],
                    pos["magic"],
                    pos["symbol"],
                    pos["side"],
                    pos["lot"],
                    pos["entry_price"],
                    exit_price,
                    pnl_usd,
                    pos["opened_at_utc"],
                    now,
                    exit_reason,
                ),
            )
            self._conn.execute("DELETE FROM shadow_positions WHERE strategy_id = ?", (strategy_id,))
            self._conn.commit()
            return {
                **pos,
                "exit_price": exit_price,
                "pnl_usd": pnl_usd,
                "closed_at_utc": now,
                "exit_reason": exit_reason,
            }

    def shadow_daily_pnl_usd(self, now_utc: datetime | None = None) -> float:
        day_prefix = (now_utc or datetime.now(timezone.utc)).strftime("%Y-%m-%d")
        with self._lock:
            row = self._conn.execute(
                "SELECT COALESCE(SUM(pnl_usd), 0.0) AS total FROM shadow_trades WHERE closed_at_utc LIKE ?",
                (f"{day_prefix}%",),
            ).fetchone()
            return round(float(row["total"]) if row else 0.0, 2)

    def recent_shadow_trades(self, limit: int = 30) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM shadow_trades ORDER BY id DESC LIMIT ?", (limit,)
            ).fetchall()
            return [dict(r) for r in rows]
