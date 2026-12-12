"""Local Server Entrypoint: TradingView Webhook + WebSocket -> Local MT5 Execution Bridge."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

import uvicorn

BRIDGE_ROOT = Path(__file__).resolve().parent.parent
# bridge/src is not pip-installed: put this repo's copy of `tradingx_bridge` first on the path.
sys.path.insert(0, str(BRIDGE_ROOT / "src"))

from tradingx_bridge.hub import create_bridge_app  # noqa: E402
from tradingx_bridge.models import BridgeConfig  # noqa: E402
from tradingx_bridge.mt5_executor import ExecutionRouter, LiveMT5Backend  # noqa: E402
from tradingx_bridge.store import BridgeStore  # noqa: E402


def build_app(config_path: Path):
    cfg = BridgeConfig.load(config_path)
    if cfg.webhook_secret.upper().startswith("CHANGE_ME"):
        raise SystemExit("webhook_secret is still the example placeholder; set a long random secret (or TV_BRIDGE_SECRET)")
    db_path = Path(cfg.db_path)
    if not db_path.is_absolute():
        db_path = BRIDGE_ROOT / db_path
    store = BridgeStore(db_path)
    backend = LiveMT5Backend(terminal_path=cfg.mt5_terminal_path, portable=cfg.mt5_portable)
    router = ExecutionRouter(config=cfg, store=store, backend=backend)
    return cfg, create_bridge_app(config=cfg, router=router, enable_background_tasks=True)


def main() -> None:
    parser = argparse.ArgumentParser(description="Run TradingView Webhook + WebSocket -> Local MT5 Bridge")
    parser.add_argument(
        "--config",
        type=Path,
        default=BRIDGE_ROOT / "config" / "bridge_config.json",
        help="Path to bridge JSON config file",
    )
    parser.add_argument("--host", type=str, default=None, help="Override bind host")
    parser.add_argument("--port", type=int, default=None, help="Override bind port")
    args = parser.parse_args()

    cfg, app = build_app(args.config)
    host = args.host or cfg.host
    port = args.port or cfg.port
    print(f"[TV-MT5 Bridge] Mode={cfg.execution_mode.upper()} | Dashboard: http://{host}:{port}/")
    print(f"[TV-MT5 Bridge] Webhook POST: http://{host}:{port}/webhook/tradingview (secret in the JSON body)")
    print(f"[TV-MT5 Bridge] WebSocket UI: ws://{host}:{port}/ws/stream (Authorization: Bearer header, or an auth first message)")
    print(f"[TV-MT5 Bridge] WebSocket Relay: ws://{host}:{port}/ws/mt5-relay (Authorization: Bearer header)")
    print(f"[TV-MT5 Bridge] Allowed WebSocket origins: {cfg.ws_allowed_origins}")
    print(f"[TV-MT5 Bridge] Strategies: {sorted(cfg.strategies)} | magics {sorted(cfg.managed_magics())}")
    print(
        f"[TV-MT5 Bridge] CFD No-Overnight Guard: enabled={cfg.no_overnight.enabled} "
        f"(entry {cfg.no_overnight.entry_open_utc}-{cfg.no_overnight.entry_cutoff_utc} UTC, "
        f"force flat {cfg.no_overnight.force_flatten_utc} UTC)"
    )
    uvicorn.run(app, host=host, port=port, log_level="info")


if __name__ == "__main__":
    main()
