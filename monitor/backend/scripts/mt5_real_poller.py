"""
Trading X — Headless Read-Only MT5 Real Data Bridge Poller
----------------------------------------------------------
Runs supervised inside `QuantMonitorApi` (.NET 10 Windows Service) on AWS London EC2.
Reads strictly read-only MT5 investor accounts from `real_mt5_accounts.json` (gitignored),
connects via MetaQuotes' official `MetaTrader5` Python IPC library to a dedicated portable
MT5 reader terminal, and atomically writes:
  1. `real_mt5_snapshot.json`    — authoritative account_info, history_deals_get, positions_get,
                                   and real broker M5/M15/H1 OHLCV bars.
  2. `tradingx_live_quotes.json` — live broker Bid/Ask quotes for the CFD arena feed.

NEVER place orders from this process (investor passwords only).
"""

import json
import os
import sys
import time
from datetime import datetime, timezone

import MetaTrader5 as mt5

DATA_DIR = os.environ.get("TRADINGX_DATA_DIR", r"C:\MT5-Quant\Monitor\data")
ACCOUNTS_FILE = os.path.join(DATA_DIR, "real_mt5_accounts.json")
OUT_SNAPSHOT = os.path.join(DATA_DIR, "real_mt5_snapshot.json")
OUT_QUOTES = os.path.join(DATA_DIR, "tradingx_live_quotes.json")
TERMINAL_PATH = os.environ.get(
    "TRADINGX_MT5_TERMINAL", r"C:\MT5-Quant\Monitor\mt5_reader\terminal64.exe"
)

BASE_SYMBOL_ALIASES = {
    "XAUUSD": ["XAUUSD.", "XAUUSD", "XAUUSD.stp", "XAUUSDm", "GOLD"],
    "XAGUSD": ["XAGUSD.", "XAGUSD", "XAGUSD.stp", "SILVER"],
    "NAS100": ["NAS100.", "NAS100", "USTEC", "US100", "NDX100"],
    "US30": ["US30.", "US30", "DJ30", "WS30"],
    "GER40": ["GER40.", "GER40", "DE40", "DAX40"],
    "EURUSD": ["EURUSD.", "EURUSD", "EURUSD.stp"],
    "GBPUSD": ["GBPUSD.", "GBPUSD", "GBPUSD.stp"],
    "USDJPY": ["USDJPY.", "USDJPY", "USDJPY.stp"],
    "WTI": ["USOil.", "WTI.", "WTI", "USOIL", "XTIUSD", "USOUSD"],
}


def resolve_symbol(all_symbols, base_sym):
    aliases = BASE_SYMBOL_ALIASES.get(base_sym, [base_sym])
    upper_map = {s.upper(): s for s in all_symbols}
    for a in aliases:
        if a.upper() in upper_map:
            return upper_map[a.upper()]
    for s in all_symbols:
        su = s.upper()
        for a in aliases:
            if su.startswith(a.upper()):
                return s
    return None


def deal_type_str(t):
    if t == mt5.DEAL_TYPE_BUY:
        return "BUY"
    if t == mt5.DEAL_TYPE_SELL:
        return "SELL"
    if t == mt5.DEAL_TYPE_BALANCE:
        return "BALANCE"
    if t == mt5.DEAL_TYPE_CREDIT:
        return "CREDIT"
    return "OTHER"


def deal_entry_str(e):
    if e == mt5.DEAL_ENTRY_IN:
        return "IN"
    if e == mt5.DEAL_ENTRY_OUT:
        return "OUT"
    if e == mt5.DEAL_ENTRY_INOUT:
        return "INOUT"
    if e == mt5.DEAL_ENTRY_OUT_BY:
        return "OUT_BY"
    return "IN"


def deal_reason_str(r):
    mapping = {
        mt5.DEAL_REASON_EXPERT: "EXPERT",
        mt5.DEAL_REASON_SL: "SL",
        mt5.DEAL_REASON_TP: "TP",
        mt5.DEAL_REASON_SO: "STOP_OUT",
        mt5.DEAL_REASON_CLIENT: "CLIENT",
        mt5.DEAL_REASON_MOBILE: "MOBILE",
        mt5.DEAL_REASON_WEB: "WEB",
    }
    return mapping.get(r, "BROKER")


def atomic_write_json(path, payload):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False)
    os.replace(tmp, path)


def rates_to_list(rates):
    if rates is None or len(rates) == 0:
        return []
    return [
        {
            "time": int(r["time"]),
            "open": float(r["open"]),
            "high": float(r["high"]),
            "low": float(r["low"]),
            "close": float(r["close"]),
            "volume": float(r["tick_volume"]),
        }
        for r in rates
    ]


def poll_once(accounts, current_login, subscribed_quotes, fetch_bars=True, cached_bars=None):
    now_utc = datetime.now(timezone.utc)
    now_ts = int(now_utc.timestamp())
    from_dt = datetime(2020, 1, 1)
    to_dt = datetime(2035, 1, 1)

    account_results = []
    quotes_out = {}
    bars_m5 = dict((cached_bars or {}).get("m5", {}))
    bars_m15 = dict((cached_bars or {}).get("m15", {}))
    bars_h1 = dict((cached_bars or {}).get("h1", {}))
    broker_server = ""
    all_sym_names = []
    quotes_exported = False

    for acc in accounts:
        login = int(acc["login"])
        password = str(acc["password"])
        server = str(acc["server"])

        if current_login != login:
            if not mt5.login(login=login, password=password, server=server):
                err = mt5.last_error()
                account_results.append({
                    "login": login,
                    "name": acc.get("name", f"MT5 {login}"),
                    "group": acc.get("group", ""),
                    "server": server,
                    "timeframe": acc.get("timeframe", "M30"),
                    "tag": acc.get("tag", "GR-Test-STP"),
                    "connected": False,
                    "error": f"login failed: {err}",
                    "deals": [],
                    "positions": [],
                })
                continue
            current_login = login
            time.sleep(0.8)

        info = mt5.account_info()
        if info is None:
            continue
        broker_server = info.server

        if not all_sym_names:
            syms = mt5.symbols_get() or []
            all_sym_names = [s.name for s in syms]

        if not subscribed_quotes and all_sym_names:
            for base_sym in BASE_SYMBOL_ALIASES.keys():
                bs = resolve_symbol(all_sym_names, base_sym)
                if bs:
                    mt5.symbol_select(bs, True)
            time.sleep(0.6)
            subscribed_quotes = True

        deals_raw = mt5.history_deals_get(from_dt, to_dt) or []
        deals = []
        for d in deals_raw:
            side = deal_type_str(d.type)
            if side == "OTHER":
                continue
            deals.append({
                "ticket": int(d.ticket),
                "orderTicket": int(d.order),
                "positionId": int(d.position_id),
                "login": login,
                "magicNumber": int(d.magic),
                "symbol": d.symbol or "",
                "side": side,
                "entryType": deal_entry_str(d.entry),
                "lots": round(float(d.volume), 4),
                "price": float(d.price),
                "stopLoss": 0.0,
                "takeProfit": 0.0,
                "profit": round(float(d.profit), 2),
                "commission": round(float(d.commission), 2),
                "swap": round(float(d.swap), 2),
                "fee": round(float(d.fee), 2),
                "netProfit": round(float(d.profit + d.commission + d.swap + d.fee), 2),
                "timeUnix": int(d.time),
                "reason": deal_reason_str(d.reason),
                "comment": d.comment or "",
            })

        pos_raw = mt5.positions_get() or []
        positions = []
        for p in pos_raw:
            positions.append({
                "positionId": int(p.identifier),
                "login": login,
                "magicNumber": int(p.magic),
                "symbol": p.symbol,
                "side": "LONG" if p.type == mt5.POSITION_TYPE_BUY else "SHORT",
                "lots": round(float(p.volume), 4),
                "priceOpen": float(p.price_open),
                "priceCurrent": float(p.price_current),
                "stopLoss": float(p.sl),
                "takeProfit": float(p.tp),
                "floatingProfit": round(float(p.profit), 2),
                "swap": round(float(p.swap), 2),
                "openTimeUnix": int(p.time),
                "comment": p.comment or "",
            })

        gold_sym = resolve_symbol(all_sym_names, "XAUUSD") or "XAUUSD."
        primary_sym = positions[0]["symbol"] if positions else (
            next((d["symbol"] for d in reversed(deals) if d["symbol"]), gold_sym)
        )

        symbols_needed = {primary_sym, gold_sym}
        for p in positions:
            if p["symbol"]:
                symbols_needed.add(p["symbol"])
        for d in deals[-20:]:
            if d["symbol"]:
                symbols_needed.add(d["symbol"])

        if fetch_bars:
            for sym in symbols_needed:
                if not sym:
                    continue
                mt5.symbol_select(sym, True)
                r_m5 = mt5.copy_rates_from_pos(sym, mt5.TIMEFRAME_M5, 0, 500)
                r_m15 = mt5.copy_rates_from_pos(sym, mt5.TIMEFRAME_M15, 0, 600)
                r_h1 = mt5.copy_rates_from_pos(sym, mt5.TIMEFRAME_H1, 0, 480)
                if r_m5 is not None and len(r_m5) > 0:
                    bars_m5[sym] = rates_to_list(r_m5)
                if r_m15 is not None and len(r_m15) > 0:
                    bars_m15[sym] = rates_to_list(r_m15)
                if r_h1 is not None and len(r_h1) > 0:
                    bars_h1[sym] = rates_to_list(r_h1)

        if not quotes_exported:
            for base_sym in BASE_SYMBOL_ALIASES.keys():
                bs = resolve_symbol(all_sym_names, base_sym)
                if not bs:
                    continue
                tick = mt5.symbol_info_tick(bs)
                if tick and tick.bid > 0 and tick.ask > 0:
                    quotes_out[base_sym] = {
                        "brokerSymbol": bs,
                        "bid": float(tick.bid),
                        "ask": float(tick.ask),
                    }
            quotes_exported = True

        trade_mode = (
            "DEMO"
            if info.trade_mode == mt5.ACCOUNT_TRADE_MODE_DEMO
            else (
                "CONTEST"
                if info.trade_mode == mt5.ACCOUNT_TRADE_MODE_CONTEST
                else "REAL"
            )
        )

        account_results.append({
            "login": login,
            "name": acc.get("name") or info.name or f"MT5 {login}",
            "accountHolder": info.name or "",
            "company": info.company or "",
            "server": info.server or server,
            "group": acc.get("group", "GR\\Test\\STP_TEST"),
            "currency": info.currency or "USD",
            "tradeMode": trade_mode,
            "leverage": int(info.leverage),
            "timeframe": acc.get("timeframe", "M30"),
            "tag": acc.get("tag", "GR-Test-STP"),
            "primarySymbol": primary_sym,
            "connected": True,
            "balance": round(float(info.balance), 2),
            "equity": round(float(info.equity), 2),
            "floatingPnl": round(float(info.profit), 2),
            "margin": round(float(info.margin), 2),
            "marginFree": round(float(info.margin_free), 2),
            "marginLevel": round(float(info.margin_level), 2),
            "deals": deals,
            "positions": positions,
        })

    snapshot = {
        "updatedAtUtc": now_utc.isoformat(),
        "server": broker_server,
        "availableSymbolsCount": len(all_sym_names),
        "accounts": account_results,
        "barsM5BySymbol": bars_m5,
        "barsM15BySymbol": bars_m15,
        "barsH1BySymbol": bars_h1,
    }
    atomic_write_json(OUT_SNAPSHOT, snapshot)

    if quotes_out:
        atomic_write_json(OUT_QUOTES, {
            "updatedUtc": now_ts,
            "server": broker_server,
            "quotes": quotes_out,
        })
    return snapshot, current_login, subscribed_quotes, {
        "m5": bars_m5,
        "m15": bars_m15,
        "h1": bars_h1,
    }


def init_mt5(first):
    try:
        ok = mt5.initialize(
            path=TERMINAL_PATH,
            portable=True,
            login=int(first["login"]),
            password=str(first["password"]),
            server=str(first["server"]),
        )
        if ok:
            return True
    except TypeError:
        pass
    return mt5.initialize(
        path=TERMINAL_PATH,
        login=int(first["login"]),
        password=str(first["password"]),
        server=str(first["server"]),
    )


def main():
    with open(ACCOUNTS_FILE, "r", encoding="utf-8-sig") as f:
        accounts = json.load(f)

    if not accounts:
        print("No accounts configured in real_mt5_accounts.json; sleeping.", flush=True)
        time.sleep(10)
        sys.exit(0)

    current_login = None
    for acc in accounts:
        if init_mt5(acc):
            current_login = int(acc["login"])
            time.sleep(1.0)
            break
    if current_login is None:
        print(f"MT5 initialize failed: {mt5.last_error()}", flush=True)
        sys.exit(1)

    print(
        f"MT5 real bridge initialized (v{mt5.__version__}, initial login {current_login})",
        flush=True,
    )
    cached_bars = {}
    subscribed_quotes = False
    cycle = 0

    try:
        while True:
            try:
                with open(ACCOUNTS_FILE, "r", encoding="utf-8-sig") as f:
                    accounts = json.load(f)
                fetch_bars = cycle % 6 == 0
                snap, current_login, subscribed_quotes, cached_bars = poll_once(
                    accounts,
                    current_login=current_login,
                    subscribed_quotes=subscribed_quotes,
                    fetch_bars=fetch_bars,
                    cached_bars=cached_bars,
                )
                if cycle == 0 or cycle % 12 == 0:
                    connected_n = sum(1 for a in snap["accounts"] if a.get("connected"))
                    deals_n = sum(len(a.get("deals", [])) for a in snap["accounts"])
                    print(
                        f"Cycle #{cycle}: server={snap['server']} connected={connected_n}/{len(snap['accounts'])} totalDeals={deals_n}",
                        flush=True,
                    )
                cycle += 1
            except Exception as ex:
                print(f"Poll cycle error: {ex}", flush=True)
            time.sleep(5)
    finally:
        mt5.shutdown()


if __name__ == "__main__":
    main()
