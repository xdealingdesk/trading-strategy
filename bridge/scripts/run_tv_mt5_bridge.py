"""Local Server Entrypoint: TradingView Webhook + WebSocket -> Local MT5 Execution Bridge."""

from __future__ import annotations

import argparse
from pathlib import Path

import uvicorn

from tradingview_mcp.bridge.hub import create_bridge_app
from tradingview_mcp.bridge.models import BridgeConfig
from tradingview_mcp.bridge.mt5_executor import ExecutionRouter, LiveMT5Backend
from tradingview_mcp.bridge.store import BridgeStore

REPO_ROOT = Path(__file__).resolve().parent.parent


def build_app(config_path: Path):
    cfg = BridgeConfig.load(config_path)
    db_path = Path(cfg.db_path)
    if not db_path.is_absolute():
        db_path = REPO_ROOT / db_path
    store = BridgeStore(db_path)
    backend = LiveMT5Backend(terminal_path=cfg.mt5_terminal_path, portable=cfg.mt5_portable)
    router = ExecutionRouter(config=cfg, store=store, backend=backend)
    return cfg, create_bridge_app(config=cfg, router=router, enable_background_tasks=True)


def main() -> None:
    parser = argparse.ArgumentParser(description="Run TradingView Webhook + WebSocket -> Local MT5 Bridge")
    parser.add_argument(
        "--config",
        type=Path,
        default=REPO_ROOT / "config" / "bridge_config.json",
        help="Path to bridge JSON config file",
    )
    parser.add_argument("--host", type=str, default=None, help="Override bind host")
    parser.add_argument("--port", type=int, default=None, help="Override bind port")
    args = parser.parse_args()

    cfg, app = build_app(args.config)
    host = args.host or cfg.host
    port = args.port or cfg.port
    print(f"[TV-MT5 Bridge] Mode={cfg.execution_mode.upper()} | Dashboard: http://{host}:{port}/")
    print(f"[TV-MT5 Bridge] Webhook POST: http://{host}:{port}/webhook/tradingview")
    print(f"[TV-MT5 Bridge] WebSocket UI: ws://{host}:{port}/ws/stream")
    print(f"[TV-MT5 Bridge] WebSocket Relay: ws://{host}:{port}/ws/mt5-relay?token=***")
    print(
        f"[TV-MT5 Bridge] CFD No-Overnight Guard: enabled={cfg.no_overnight.enabled} "
        f"(entry {cfg.no_overnight.entry_open_utc}-{cfg.no_overnight.entry_cutoff_utc} UTC, "
        f"force flat {cfg.no_overnight.force_flatten_utc} UTC)"
    )
    uvicorn.run(app, host=host, port=port, log_level="info")


if __name__ == "__main__":
    main()
