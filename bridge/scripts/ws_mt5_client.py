"""WebSocket CLI monitor for the local TradingView -> MT5 Execution Bridge."""

from __future__ import annotations

import argparse
import asyncio
import json

import websockets


async def monitor(url: str, max_messages: int = 0) -> None:
    print(f"Connecting to {url} ...")
    count = 0
    async with websockets.connect(url) as ws:
        await ws.send(json.dumps({"cmd": "ping"}))
        async for raw in ws:
            msg = json.loads(raw)
            mtype = msg.get("type")
            if mtype == "telemetry":
                d = msg.get("data", {})
                mt = d.get("mt5", {})
                sg = d.get("session_gate", {})
                print(
                    f"[TELEMETRY] mode={d.get('execution_mode')} mt5={mt.get('login')}({mt.get('account_type')}) "
                    f"{mt.get('symbol')}={mt.get('bid')}/{mt.get('ask')} spr={mt.get('spread_points')} "
                    f"pos={len(d.get('open_positions', []))} eod_sec={sg.get('seconds_to_eod_flatten')}"
                )
            else:
                print(f"[{str(mtype).upper()}] {json.dumps(msg.get('data', msg), ensure_ascii=False)}")
            count += 1
            if max_messages > 0 and count >= max_messages:
                break


def main() -> None:
    parser = argparse.ArgumentParser(description="Subscribe to local TV-MT5 WebSocket stream")
    parser.add_argument("--url", default="ws://127.0.0.1:8788/ws/stream")
    parser.add_argument("--max", type=int, default=0, help="Exit after N messages (0=forever)")
    args = parser.parse_args()
    asyncio.run(monitor(args.url, max_messages=args.max))


if __name__ == "__main__":
    main()
