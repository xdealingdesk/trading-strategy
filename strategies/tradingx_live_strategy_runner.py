"""
Trading X — 24/7 Headless Dual-Strategy MT5 Live Order Runner (S1 + S2)
-----------------------------------------------------------------------
100% mathematical parity with:
  - mql5/Gold_S1_Trad_IntradayCFD_EA.mq5   (SuperTrend(14,3) + EMA50/200, M30, Magic 20262101)
  - mql5/Gold_S2_XHS_AI_IntradayCFD_EA.mq5 (XHS 4-Engine AI Synthesis, H1, Magic 20262102)

Runs headlessly in Windows Session 0 (no RDP GUI required) via MetaQuotes' official
MetaTrader5 Python IPC API. Reads account credentials strictly from an external
gitignored JSON file (`C:\\MT5-Quant\\Strategies\\live_runners_config.json`).

Supports single-strategy worker mode (`--worker s1` / `--worker s2`) so each MT5 account
uses its own dedicated portable terminal with zero login-switching latency, and
supervisor mode (`--supervise`) that manages all configured workers cleanly.
"""

import argparse
import json
import math
import os
import subprocess
import sys
import time
from datetime import datetime, timezone

import MetaTrader5 as mt5

DEFAULT_CONFIG = os.environ.get(
    "TRADINGX_STRATEGY_CONFIG",
    r"C:\MT5-Quant\Strategies\live_runners_config.json",
)
STATUS_DIR = os.environ.get("TRADINGX_STRATEGY_STATUS_DIR", r"C:\MT5-Quant\Strategies")


# =====================================================================
# Shared Math Helpers (Exact Parity with TradingView Pine v6 & MQL5 EAs)
# =====================================================================

def compute_ema(src, period):
    n = len(src)
    out = [None] * n
    if n < period:
        return out
    alpha = 2.0 / (period + 1.0)
    out[period - 1] = sum(src[:period]) / period
    for i in range(period, n):
        out[i] = alpha * src[i] + (1.0 - alpha) * out[i - 1]
    return out


def compute_rma(src, period):
    n = len(src)
    out = [None] * n
    if n < period:
        return out
    out[period - 1] = sum(src[:period]) / period
    for i in range(period, n):
        out[i] = (out[i - 1] * (period - 1) + src[i]) / period
    return out


def compute_sma_at(src, idx, period):
    if idx < period - 1:
        return None
    return sum(src[idx - period + 1 : idx + 1]) / period


def compute_supertrend(highs, lows, closes, atr_arr, mult=3.0, atr_period=14):
    n = len(closes)
    dirs = [1] * n
    sts = [None] * n
    prev_u = None
    prev_l = None
    prev_st = None
    for i in range(atr_period - 1, n):
        a = atr_arr[i]
        if a is None:
            continue
        src = (highs[i] + lows[i]) * 0.5
        u = src + mult * a
        l = src - mult * a
        if prev_u is not None and prev_l is not None:
            pc = closes[i - 1]
            if not (l > prev_l or pc < prev_l):
                l = prev_l
            if not (u < prev_u or pc > prev_u):
                u = prev_u
        if prev_st is None or prev_u is None:
            d = 1
        elif prev_st == prev_u:
            d = -1 if closes[i] > u else 1
        else:
            d = 1 if closes[i] < l else -1
        cur_st = l if d == -1 else u
        dirs[i] = d
        sts[i] = cur_st
        prev_u = u
        prev_l = l
        prev_st = cur_st
    return dirs, sts


# =====================================================================
# UTC Zero-Overnight Guard
# =====================================================================

def is_force_flat_window(cfg):
    if not cfg.get("noOvernight", True):
        return False
    now = datetime.now(timezone.utc)
    wd = now.weekday()  # 0=Mon .. 4=Fri, 5=Sat, 6=Sun
    if wd == 5:
        return True
    mins = now.hour * 60 + now.minute
    if wd == 4:
        flat_mins = cfg.get("friFlatUtcHour", 20) * 60 + cfg.get("friFlatUtcMin", 45)
    else:
        flat_mins = cfg.get("flatUtcHour", 21) * 60 + cfg.get("flatUtcMin", 30)
    if mins >= flat_mins:
        return True
    if mins < 30:
        return True
    return False


def is_entry_window_open(cfg):
    if not cfg.get("noOvernight", True):
        return True
    if is_force_flat_window(cfg):
        return False
    now = datetime.now(timezone.utc)
    wd = now.weekday()
    if wd in (5, 6):
        return False
    mins = now.hour * 60 + now.minute
    open_mins = cfg.get("openUtcHour", 1) * 60
    cutoff_mins = cfg.get("cutoffUtcHour", 20) * 60
    if wd == 4:
        fri_flat_h = cfg.get("friFlatUtcHour", 20)
        cutoff_mins = min(cutoff_mins, fri_flat_h * 60 - 60)
    return open_mins <= mins < cutoff_mins


# =====================================================================
# MT5 Order Execution Helpers (Broker-Safe Filling Mode + Normalization)
# =====================================================================

def detect_filling_mode(sym_info):
    fm = getattr(sym_info, "filling_mode", 0)
    # Bitmask: 1 = FOK, 2 = IOC
    if fm & 2:
        return mt5.ORDER_FILLING_IOC
    if fm & 1:
        return mt5.ORDER_FILLING_FOK
    return mt5.ORDER_FILLING_RETURN


def normalize_lots(sym_info, raw_lots, max_lots):
    min_v = sym_info.volume_min or 0.01
    max_v = min(sym_info.volume_max or 100.0, max_lots)
    step = sym_info.volume_step or 0.01
    clamped = max(min_v, min(max_v, raw_lots))
    lots = math.floor(clamped / step + 1e-9) * step
    return round(max(min_v, lots), 2)


def get_owned_positions(symbol, magic):
    positions = mt5.positions_get(symbol=symbol) or []
    return [p for p in positions if int(p.magic) == int(magic)]


def get_today_realized_pnl(magic):
    now_utc = datetime.now(timezone.utc)
    day_start = datetime(now_utc.year, now_utc.month, now_utc.day)
    deals = mt5.history_deals_get(day_start, datetime(2035, 1, 1)) or []
    pnl = 0.0
    for d in deals:
        if int(d.magic) != int(magic):
            continue
        if d.entry in (mt5.DEAL_ENTRY_OUT, mt5.DEAL_ENTRY_INOUT):
            pnl += float(d.profit) + float(d.swap) + float(d.commission) + float(d.fee)
    return round(pnl, 2)


def close_owned_positions(symbol, magic, dir_filter, reason, sym_info):
    """dir_filter: 0=all, 1=LONG only, -1=SHORT only."""
    owned = get_owned_positions(symbol, magic)
    filling = detect_filling_mode(sym_info)
    closed_any = False
    for p in owned:
        is_buy = p.type == mt5.POSITION_TYPE_BUY
        if dir_filter == 1 and not is_buy:
            continue
        if dir_filter == -1 and is_buy:
            continue
        tick = mt5.symbol_info_tick(symbol)
        if not tick:
            continue
        price = tick.bid if is_buy else tick.ask
        order_type = mt5.ORDER_TYPE_SELL if is_buy else mt5.ORDER_TYPE_BUY
        req = {
            "action": mt5.TRADE_ACTION_DEAL,
            "symbol": symbol,
            "volume": float(p.volume),
            "type": order_type,
            "position": int(p.ticket),
            "price": float(price),
            "deviation": 30,
            "magic": int(magic),
            "comment": reason[:30],
            "type_time": mt5.ORDER_TIME_GTC,
            "type_filling": filling,
        }
        res = mt5.order_send(req)
        code = res.retcode if res else -1
        print(f"[{reason}] Close ticket={p.ticket} lots={p.volume} retcode={code}", flush=True)
        if res and res.retcode in (mt5.TRADE_RETCODE_DONE, mt5.TRADE_RETCODE_DONE_PARTIAL):
            closed_any = True
    return closed_any


def open_market_order(symbol, side, lots, sl, tp, magic, comment, sym_info):
    tick = mt5.symbol_info_tick(symbol)
    if not tick:
        return None
    digits = sym_info.digits
    is_buy = side == "LONG"
    price = float(tick.ask if is_buy else tick.bid)
    order_type = mt5.ORDER_TYPE_BUY if is_buy else mt5.ORDER_TYPE_SELL
    filling = detect_filling_mode(sym_info)

    # Enforce broker minimum stop level
    stops_dist = (sym_info.trade_stops_level or 0) * sym_info.point * 1.5
    final_sl = round(sl, digits) if sl and sl > 0 else 0.0
    final_tp = round(tp, digits) if tp and tp > 0 else 0.0
    if final_sl > 0:
        if is_buy and price - final_sl < stops_dist:
            final_sl = round(price - max(stops_dist, sym_info.point * 100), digits)
        elif not is_buy and final_sl - price < stops_dist:
            final_sl = round(price + max(stops_dist, sym_info.point * 100), digits)
    if final_tp > 0:
        if is_buy and final_tp - price < stops_dist:
            final_tp = round(price + max(stops_dist, sym_info.point * 100), digits)
        elif not is_buy and price - final_tp < stops_dist:
            final_tp = round(price - max(stops_dist, sym_info.point * 100), digits)

    req = {
        "action": mt5.TRADE_ACTION_DEAL,
        "symbol": symbol,
        "volume": float(lots),
        "type": order_type,
        "price": price,
        "sl": final_sl,
        "tp": final_tp,
        "deviation": 30,
        "magic": int(magic),
        "comment": comment[:30],
        "type_time": mt5.ORDER_TIME_GTC,
        "type_filling": filling,
    }
    res = mt5.order_send(req)
    if res is None:
        print(f"[{comment}] order_send returned None: {mt5.last_error()}", flush=True)
        return None
    print(
        f"[{comment}] {side} {lots}L {symbol} @ {price} SL={final_sl} TP={final_tp} -> retcode={res.retcode} deal={res.deal} order={res.order}",
        flush=True,
    )
    return res


# =====================================================================
# Strategy 1 Evaluation: SuperTrend(14,3) + EMA50/200 (M30)
# =====================================================================

def evaluate_s1(symbol):
    rates = mt5.copy_rates_from_pos(symbol, mt5.TIMEFRAME_M30, 1, 600)
    if rates is None or len(rates) < 260:
        return None
    n = len(rates)
    highs = [float(r["high"]) for r in rates]
    lows = [float(r["low"]) for r in rates]
    closes = [float(r["close"]) for r in rates]
    tr = [highs[0] - lows[0]]
    for i in range(1, n):
        pc = closes[i - 1]
        tr.append(max(highs[i] - lows[i], abs(highs[i] - pc), abs(lows[i] - pc)))
    atr = compute_rma(tr, 14)
    ema50 = compute_ema(closes, 50)
    ema200 = compute_ema(closes, 200)
    dirs, sts = compute_supertrend(highs, lows, closes, atr, mult=3.0, atr_period=14)

    last = n - 1
    if ema200[last] is None or sts[last] is None or atr[last] is None:
        return None
    cur_dir = dirs[last]
    prev_dir = dirs[last - 1]
    bull_regime = closes[last] > ema200[last] and ema50[last] > ema200[last]
    bear_regime = closes[last] < ema200[last] and ema50[last] < ema200[last]
    return {
        "barTime": int(rates[last]["time"]),
        "close": closes[last],
        "atr": atr[last],
        "supertrend": sts[last],
        "direction": cur_dir,  # -1=BULL, +1=BEAR
        "emaFast": ema50[last],
        "emaSlow": ema200[last],
        "bullRegime": bull_regime,
        "bearRegime": bear_regime,
        "flipLong": cur_dir == -1 and prev_dir == 1,
        "flipShort": cur_dir == 1 and prev_dir == -1,
        "regimeAlignedLong": cur_dir == -1 and bull_regime,
        "regimeAlignedShort": cur_dir == 1 and bear_regime,
    }


# =====================================================================
# Strategy 2 Evaluation: XHS AI 4-Engine Synthesis (H1 + D1 HTF)
# =====================================================================

def compute_d1_htf_bull(symbol):
    d1 = mt5.copy_rates_from_pos(symbol, mt5.TIMEFRAME_D1, 1, 150)
    if d1 is None or len(d1) < 60:
        return True
    closes = [float(r["close"]) for r in d1]
    ema50 = compute_ema(closes, 50)
    if ema50[-1] is None:
        return True
    return closes[-1] > ema50[-1]


def evaluate_s2(symbol, min_conf=60, min_adx=18.0, swing_len=5):
    rates = mt5.copy_rates_from_pos(symbol, mt5.TIMEFRAME_H1, 1, 500)
    if rates is None or len(rates) < 260:
        return None
    n = len(rates)
    highs = [float(r["high"]) for r in rates]
    lows = [float(r["low"]) for r in rates]
    closes = [float(r["close"]) for r in rates]
    vols = [float(r["tick_volume"]) for r in rates]

    tr = [highs[0] - lows[0]]
    up_dm = [0.0]
    dn_dm = [0.0]
    gain = [0.0]
    loss = [0.0]
    obv = [0.0]
    log_ret = [0.0]

    for i in range(1, n):
        pc = closes[i - 1]
        tr.append(max(highs[i] - lows[i], abs(highs[i] - pc), abs(lows[i] - pc)))
        u_move = highs[i] - highs[i - 1]
        d_move = lows[i - 1] - lows[i]
        up_dm.append(u_move if (u_move > d_move and u_move > 0.0) else 0.0)
        dn_dm.append(d_move if (d_move > u_move and d_move > 0.0) else 0.0)
        chg = closes[i] - pc
        gain.append(chg if chg > 0.0 else 0.0)
        loss.append(-chg if chg < 0.0 else 0.0)
        if closes[i] > pc:
            obv.append(obv[-1] + vols[i])
        elif closes[i] < pc:
            obv.append(obv[-1] - vols[i])
        else:
            obv.append(obv[-1])
        log_ret.append(math.log(closes[i] / pc) if (pc > 0 and closes[i] > 0) else 0.0)

    atr14 = compute_rma(tr, 14)
    sm_up = compute_rma(up_dm, 14)
    sm_dn = compute_rma(dn_dm, 14)
    avg_gain = compute_rma(gain, 14)
    avg_loss = compute_rma(loss, 14)
    obv_ema = compute_ema(obv, 20)
    ema12 = compute_ema(closes, 12)
    ema26 = compute_ema(closes, 26)

    dx = [0.0] * n
    for i in range(13, n):
        a = atr14[i]
        if a and a > 0:
            dip = 100.0 * sm_up[i] / a
            dim = 100.0 * sm_dn[i] / a
            s = dip + dim
            dx[i] = (100.0 * abs(dip - dim) / s) if s > 0 else 0.0
    adx14 = compute_rma(dx, 14)

    macd_line = [0.0] * n
    for i in range(25, n):
        if ema12[i] is not None and ema26[i] is not None:
            macd_line[i] = ema12[i] - ema26[i]
    macd_sig = compute_ema(macd_line, 9)
    st_dir, _ = compute_supertrend(highs, lows, closes, atr14, mult=3.0, atr_period=14)

    # Engine 1: TimesFM Vol Multiplier
    vol_win, med_win = 20, 200
    cur_vol_arr = [0.0] * n
    for i in range(vol_win - 1, n):
        seg = log_ret[i - vol_win + 1 : i + 1]
        mean = sum(seg) / vol_win
        cur_vol_arr[i] = math.sqrt(sum((x - mean) ** 2 for x in seg) / vol_win)
    med_sample = sorted(cur_vol_arr[n - med_win : n])
    med_vol = med_sample[med_win // 2]
    cur_vol = cur_vol_arr[-1]
    vol_mult = min(1.50, max(0.40, med_vol / cur_vol)) if (cur_vol > 0 and med_vol > 0) else 1.00

    # Engine 2: SMC Pivot BOS/CHoCH
    struct_dir = [0] * n
    last_hi = None
    last_lo = None
    hi_broken = False
    lo_broken = False
    cur_struct = 0
    for i in range(n):
        p_idx = i - swing_len
        if p_idx >= swing_len:
            c_hi = highs[p_idx]
            c_lo = lows[p_idx]
            is_ph = all(highs[k] < c_hi for k in range(p_idx - swing_len, p_idx + swing_len + 1) if k != p_idx)
            is_pl = all(lows[k] > c_lo for k in range(p_idx - swing_len, p_idx + swing_len + 1) if k != p_idx)
            if is_ph:
                last_hi = c_hi
                hi_broken = False
            if is_pl:
                last_lo = c_lo
                lo_broken = False
        if last_hi is not None and not hi_broken and closes[i] > last_hi:
            hi_broken = True
            cur_struct = 1
        if last_lo is not None and not lo_broken and closes[i] < last_lo:
            lo_broken = True
            cur_struct = -1
        struct_dir[i] = cur_struct

    # Engine 3: Nine-Turn (9, 4)
    up_turn = [0] * n
    dn_turn = [0] * n
    u_t, d_t = 0, 0
    for i in range(n):
        if i >= 4:
            if closes[i] > closes[i - 4]:
                u_t = 1 if u_t >= 9 else u_t + 1
                d_t = 0
            elif closes[i] < closes[i - 4]:
                d_t = 1 if d_t >= 9 else d_t + 1
                u_t = 0
            else:
                u_t = d_t = 0
        up_turn[i] = u_t
        dn_turn[i] = d_t

    htf_bull = compute_d1_htf_bull(symbol)

    def eval_slot(idx):
        ma5 = compute_sma_at(closes, idx, 5)
        ma10 = compute_sma_at(closes, idx, 10)
        ma20 = compute_sma_at(closes, idx, 20)
        ma_bull = ma5 > ma10 > ma20
        ma_bear = ma5 < ma10 < ma20
        macd_bull = macd_line[idx] > (macd_sig[idx] or 0.0)
        st_bull = st_dir[idx] < 0
        has_vol = vols[idx] > 0
        obv_bull = has_vol and obv_ema[idx] is not None and obv[idx] > obv_ema[idx]
        obv_bear = has_vol and obv_ema[idx] is not None and obv[idx] < obv_ema[idx]

        max_pts = 100.0 if has_vol else 90.0
        raw_bull = (
            (20.0 if ma_bull else 0.0)
            + (15.0 if macd_bull else 0.0)
            + (20.0 if st_bull else 0.0)
            + (10.0 if obv_bull else 0.0)
            + (15.0 if struct_dir[idx] > 0 else 0.0)
            + (20.0 if htf_bull else 0.0)
        )
        raw_bear = (
            (20.0 if ma_bear else 0.0)
            + (15.0 if not macd_bull else 0.0)
            + (20.0 if not st_bull else 0.0)
            + (10.0 if obv_bear else 0.0)
            + (15.0 if struct_dir[idx] < 0 else 0.0)
            + (20.0 if not htf_bull else 0.0)
        )
        b_pts = int(round(raw_bull * 100.0 / max_pts))
        s_pts = int(round(raw_bear * 100.0 / max_pts))

        ag = avg_gain[idx] or 0.0
        al = avg_loss[idx] or 0.0
        rsi = (100.0 if ag > 0 else 50.0) if al == 0.0 else (100.0 - 100.0 / (1.0 + ag / al))

        hi20 = max(highs[idx - 19 : idx + 1])
        lo20 = min(lows[idx - 19 : idx + 1])
        a14 = atr14[idx] or 1.0
        ext_atr = abs(closes[idx] - ma20) / a14
        up_room = (hi20 - closes[idx]) / a14
        dn_room = (closes[idx] - lo20) / a14

        b_veto = up_turn[idx] >= 8 or rsi >= 72.0 or ext_atr >= 2.2 or (up_room < 0.25 and ext_atr > 1.2)
        s_veto = dn_turn[idx] >= 8 or rsi <= 28.0 or ext_atr >= 2.2 or (dn_room < 0.25 and ext_atr > 1.2)
        adx = adx14[idx] or 0.0
        ent_l = b_pts >= min_conf and not b_veto and adx >= min_adx
        ent_s = s_pts >= min_conf and not s_veto and adx >= min_adx
        return b_pts, s_pts, b_veto, s_veto, rsi, adx, ent_l, ent_s

    _, _, _, _, _, _, prev_l, prev_s = eval_slot(n - 2)
    b_pts, s_pts, b_veto, s_veto, rsi, adx, ent_l, ent_s = eval_slot(n - 1)

    return {
        "barTime": int(rates[n - 1]["time"]),
        "close": closes[n - 1],
        "atr14": atr14[n - 1],
        "adx14": round(adx, 2),
        "rsi14": round(rsi, 2),
        "volMult": round(vol_mult, 3),
        "structDir": struct_dir[n - 1],
        "htfBull": htf_bull,
        "stBull": st_dir[n - 1] < 0,
        "bullPts": b_pts,
        "bearPts": s_pts,
        "bullVeto": b_veto,
        "bearVeto": s_veto,
        "prevEnterLong": prev_l,
        "prevEnterShort": prev_s,
        "enterLong": ent_l,
        "enterShort": ent_s,
    }


def atomic_write_json(path, payload):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
    os.replace(tmp, path)


# =====================================================================
# Isolated Worker Loop (One Account + Dedicated Portable Terminal)
# =====================================================================

def run_worker(worker_cfg):
    sid = worker_cfg["id"]
    kind = worker_cfg["strategy"]  # "S1" or "S2"
    login = int(worker_cfg["login"])
    password = str(worker_cfg["password"])
    server = str(worker_cfg["server"])
    terminal_path = str(worker_cfg["terminalPath"])
    symbol = str(worker_cfg.get("symbol", "XAUUSD."))
    magic = int(worker_cfg["magic"])
    base_lots = float(worker_cfg.get("lots", 0.10))
    max_lots = float(worker_cfg.get("maxLots", 0.25))
    daily_loss_limit = float(worker_cfg.get("dailyLossLimitUsd", 500.0))
    max_spread_pts = int(worker_cfg.get("maxSpreadPoints", 80))
    allow_initial_sync = bool(worker_cfg.get("allowInitialRegimeSync", True))
    status_file = os.path.join(STATUS_DIR, f"status_{sid}.json")

    ok = False
    try:
        ok = mt5.initialize(path=terminal_path, portable=True, login=login, password=password, server=server)
    except TypeError:
        ok = mt5.initialize(path=terminal_path, login=login, password=password, server=server)
    if not ok:
        print(f"[{sid}] MT5 initialize failed: {mt5.last_error()}", flush=True)
        sys.exit(1)

    mt5.symbol_select(symbol, True)
    time.sleep(1.0)
    info = mt5.account_info()
    print(
        f"[{sid}] Live worker ONLINE: login={login} server={info.server if info else server} "
        f"balance={info.balance if info else 0} symbol={symbol} magic={magic} strategy={kind}",
        flush=True,
    )

    last_bar_time = 0
    first_cycle = True

    try:
        while True:
            try:
                sym_info = mt5.symbol_info(symbol)
                acct = mt5.account_info()
                if sym_info is None or acct is None:
                    mt5.symbol_select(symbol, True)
                    time.sleep(5)
                    continue

                # 1. Independent 10s No-Overnight Force-Flatten Guard
                owned = get_owned_positions(symbol, magic)
                if is_force_flat_window(worker_cfg):
                    if owned:
                        close_owned_positions(symbol, magic, 0, f"{kind}_UTC_NoOvernight", sym_info)
                    atomic_write_json(status_file, {
                        "id": sid,
                        "strategy": kind,
                        "login": login,
                        "magic": magic,
                        "symbol": symbol,
                        "state": "NO_OVERNIGHT_FLAT",
                        "balance": round(float(acct.balance), 2),
                        "equity": round(float(acct.equity), 2),
                        "openPositions": len(get_owned_positions(symbol, magic)),
                        "updatedUtc": datetime.now(timezone.utc).isoformat(),
                    })
                    time.sleep(10)
                    continue

                # 2. Evaluate Closed Bar State
                ev = evaluate_s1(symbol) if kind == "S1" else evaluate_s2(symbol)
                if ev is None:
                    time.sleep(10)
                    continue

                bar_time = ev["barTime"]
                is_new_bar = bar_time != last_bar_time
                pos_dir = 0
                open_pnl = 0.0
                if owned:
                    pos_dir = 1 if owned[0].type == mt5.POSITION_TYPE_BUY else -1
                    open_pnl = sum(float(p.profit) + float(p.swap) for p in owned)
                today_realized = get_today_realized_pnl(magic)
                entry_open = is_entry_window_open(worker_cfg)
                spread_pts = int(sym_info.spread or 0)
                last_action = "HOLD"

                if is_new_bar:
                    last_bar_time = bar_time

                    # Process strategy exits first
                    if kind == "S1":
                        if ev["flipLong"] and pos_dir == -1:
                            close_owned_positions(symbol, magic, -1, "S1_ST_Flip_Long", sym_info)
                            pos_dir = 0
                            last_action = "CLOSE_SHORT_FLIP"
                        elif ev["flipShort"] and pos_dir == 1:
                            close_owned_positions(symbol, magic, 1, "S1_ST_Flip_Short", sym_info)
                            pos_dir = 0
                            last_action = "CLOSE_LONG_FLIP"
                    else:
                        if pos_dir == 1 and ev["bearPts"] >= 60:
                            close_owned_positions(symbol, magic, 1, "S2_XHS_RevShort", sym_info)
                            pos_dir = 0
                            last_action = "CLOSE_LONG_REV"
                        elif pos_dir == -1 and ev["bullPts"] >= 60:
                            close_owned_positions(symbol, magic, -1, "S2_XHS_RevLong", sym_info)
                            pos_dir = 0
                            last_action = "CLOSE_SHORT_REV"

                    # Process entries if flat & risk/window/spread gates pass
                    loss_ok = daily_loss_limit <= 0 or (today_realized + open_pnl) > -daily_loss_limit
                    spread_ok = max_spread_pts <= 0 or spread_pts <= max_spread_pts

                    if pos_dir == 0 and entry_open and loss_ok and spread_ok:
                        tick = mt5.symbol_info_tick(symbol)
                        if tick:
                            if kind == "S1":
                                want_long = ev["flipLong"] or (first_cycle and allow_initial_sync and ev["regimeAlignedLong"])
                                want_short = ev["flipShort"] or (first_cycle and allow_initial_sync and ev["regimeAlignedShort"])
                                lots = normalize_lots(sym_info, base_lots, max_lots)
                                if want_long:
                                    sl = min(ev["supertrend"], tick.ask - 3.0 * ev["atr"])
                                    open_market_order(symbol, "LONG", lots, sl, 0.0, magic, "S1_Trad_Long", sym_info)
                                    last_action = "OPEN_LONG"
                                elif want_short:
                                    sl = max(ev["supertrend"], tick.bid + 3.0 * ev["atr"])
                                    open_market_order(symbol, "SHORT", lots, sl, 0.0, magic, "S1_Trad_Short", sym_info)
                                    last_action = "OPEN_SHORT"
                            else:
                                want_long = (ev["enterLong"] and not ev["prevEnterLong"]) or (
                                    first_cycle and allow_initial_sync and ev["enterLong"]
                                )
                                want_short = (ev["enterShort"] and not ev["prevEnterShort"]) or (
                                    first_cycle and allow_initial_sync and ev["enterShort"]
                                )
                                lots = normalize_lots(sym_info, base_lots * ev["volMult"], max_lots)
                                r_dist = 1.5 * ev["atr14"]
                                if want_long:
                                    sl = tick.ask - r_dist
                                    tp = tick.ask + 2.0 * r_dist
                                    open_market_order(symbol, "LONG", lots, sl, tp, magic, f"S2_XHS_L_{ev['bullPts']}", sym_info)
                                    last_action = "OPEN_LONG"
                                elif want_short:
                                    sl = tick.bid + r_dist
                                    tp = tick.bid - 2.0 * r_dist
                                    open_market_order(symbol, "SHORT", lots, sl, tp, magic, f"S2_XHS_S_{ev['bearPts']}", sym_info)
                                    last_action = "OPEN_SHORT"
                    first_cycle = False

                refreshed_pos = get_owned_positions(symbol, magic)
                atomic_write_json(status_file, {
                    "id": sid,
                    "strategy": kind,
                    "login": login,
                    "magic": magic,
                    "symbol": symbol,
                    "state": "RUNNING",
                    "entryWindowOpen": entry_open,
                    "spreadPoints": spread_pts,
                    "balance": round(float(acct.balance), 2),
                    "equity": round(float(acct.equity), 2),
                    "todayRealizedPnl": today_realized,
                    "openPositions": len(refreshed_pos),
                    "openPositionSide": ("LONG" if refreshed_pos[0].type == mt5.POSITION_TYPE_BUY else "SHORT") if refreshed_pos else "FLAT",
                    "openPositionLots": float(refreshed_pos[0].volume) if refreshed_pos else 0.0,
                    "lastAction": last_action,
                    "indicators": ev,
                    "updatedUtc": datetime.now(timezone.utc).isoformat(),
                })
            except Exception as ex:
                print(f"[{sid}] Loop error: {ex}", flush=True)
            time.sleep(10)
    finally:
        mt5.shutdown()


# =====================================================================
# Supervisor Mode (Spawns & Monitors All Configured Strategy Workers)
# =====================================================================

def run_supervisor(config_path):
    with open(config_path, "r", encoding="utf-8-sig") as f:
        workers = json.load(f)

    procs = {}
    script_self = os.path.abspath(__file__)

    def spawn(w):
        wid = w["id"]
        p = subprocess.Popen(
            [sys.executable, script_self, "--config", config_path, "--worker", wid],
            cwd=os.path.dirname(script_self),
        )
        procs[wid] = (w, p)
        print(f"[Supervisor] Launched worker '{wid}' (login={w['login']}, strategy={w['strategy']}, pid={p.pid})", flush=True)

    for w in workers:
        spawn(w)

    try:
        while True:
            for wid, (w, p) in list(procs.items()):
                rc = p.poll()
                if rc is not None:
                    print(f"[Supervisor] Worker '{wid}' exited with rc={rc}; restarting in 5s.", flush=True)
                    time.sleep(5)
                    spawn(w)
            time.sleep(5)
    finally:
        for _, (_, p) in procs.items():
            try:
                p.terminate()
            except Exception:
                pass


# =====================================================================
# Single-Terminal Sequential Multi-Strategy Loop (Zero IPC Collisions)
# =====================================================================

def run_sequential_all(config_path):
    with open(config_path, "r", encoding="utf-8-sig") as f:
        workers = json.load(f)
    if not workers:
        print("[Runner] No workers configured.", flush=True)
        time.sleep(10)
        return

    terminal_path = str(workers[0]["terminalPath"])
    first = workers[0]
    ok = False
    try:
        ok = mt5.initialize(
            path=terminal_path,
            portable=True,
            login=int(first["login"]),
            password=str(first["password"]),
            server=str(first["server"]),
        )
    except TypeError:
        ok = mt5.initialize(
            path=terminal_path,
            login=int(first["login"]),
            password=str(first["password"]),
            server=str(first["server"]),
        )
    if not ok:
        print(f"[Runner] MT5 initialize failed: {mt5.last_error()}", flush=True)
        sys.exit(1)

    current_login = int(first["login"])
    last_bar_by_id = {w["id"]: 0 for w in workers}
    first_cycle_by_id = {w["id"]: True for w in workers}
    print(f"[Runner] Single-terminal multi-strategy engine ONLINE ({len(workers)} strategies on {terminal_path})", flush=True)

    try:
        while True:
            for worker_cfg in workers:
                sid = worker_cfg["id"]
                kind = worker_cfg["strategy"]
                login = int(worker_cfg["login"])
                password = str(worker_cfg["password"])
                server = str(worker_cfg["server"])
                symbol = str(worker_cfg.get("symbol", "XAUUSD."))
                magic = int(worker_cfg["magic"])
                base_lots = float(worker_cfg.get("lots", 0.10))
                max_lots = float(worker_cfg.get("maxLots", 0.25))
                daily_loss_limit = float(worker_cfg.get("dailyLossLimitUsd", 500.0))
                max_spread_pts = int(worker_cfg.get("maxSpreadPoints", 80))
                allow_initial_sync = bool(worker_cfg.get("allowInitialRegimeSync", True))
                status_file = os.path.join(STATUS_DIR, f"status_{sid}.json")

                try:
                    if current_login != login:
                        if not mt5.login(login=login, password=password, server=server):
                            print(f"[{sid}] login({login}) failed: {mt5.last_error()}", flush=True)
                            continue
                        current_login = login
                        time.sleep(0.8)

                    mt5.symbol_select(symbol, True)
                    sym_info = mt5.symbol_info(symbol)
                    acct = mt5.account_info()
                    if sym_info is None or acct is None:
                        continue

                    owned = get_owned_positions(symbol, magic)
                    if is_force_flat_window(worker_cfg):
                        if owned:
                            close_owned_positions(symbol, magic, 0, f"{kind}_UTC_NoOvernight", sym_info)
                        atomic_write_json(status_file, {
                            "id": sid,
                            "strategy": kind,
                            "login": login,
                            "magic": magic,
                            "symbol": symbol,
                            "state": "NO_OVERNIGHT_FLAT",
                            "balance": round(float(acct.balance), 2),
                            "equity": round(float(acct.equity), 2),
                            "openPositions": len(get_owned_positions(symbol, magic)),
                            "updatedUtc": datetime.now(timezone.utc).isoformat(),
                        })
                        continue

                    ev = evaluate_s1(symbol) if kind == "S1" else evaluate_s2(symbol)
                    if ev is None:
                        print(f"[{sid}] Waiting for sufficient historical bars on {symbol}", flush=True)
                        continue

                    bar_time = ev["barTime"]
                    is_new_bar = bar_time != last_bar_by_id[sid]
                    pos_dir = 0
                    open_pnl = 0.0
                    if owned:
                        pos_dir = 1 if owned[0].type == mt5.POSITION_TYPE_BUY else -1
                        open_pnl = sum(float(p.profit) + float(p.swap) for p in owned)
                    today_realized = get_today_realized_pnl(magic)
                    entry_open = is_entry_window_open(worker_cfg)
                    spread_pts = int(sym_info.spread or 0)
                    last_action = "HOLD"

                    if is_new_bar:
                        last_bar_by_id[sid] = bar_time

                        if kind == "S1":
                            if ev["flipLong"] and pos_dir == -1:
                                close_owned_positions(symbol, magic, -1, "S1_ST_Flip_Long", sym_info)
                                pos_dir = 0
                                last_action = "CLOSE_SHORT_FLIP"
                            elif ev["flipShort"] and pos_dir == 1:
                                close_owned_positions(symbol, magic, 1, "S1_ST_Flip_Short", sym_info)
                                pos_dir = 0
                                last_action = "CLOSE_LONG_FLIP"
                        else:
                            if pos_dir == 1 and ev["bearPts"] >= 60:
                                close_owned_positions(symbol, magic, 1, "S2_XHS_RevShort", sym_info)
                                pos_dir = 0
                                last_action = "CLOSE_LONG_REV"
                            elif pos_dir == -1 and ev["bullPts"] >= 60:
                                close_owned_positions(symbol, magic, -1, "S2_XHS_RevLong", sym_info)
                                pos_dir = 0
                                last_action = "CLOSE_SHORT_REV"

                        loss_ok = daily_loss_limit <= 0 or (today_realized + open_pnl) > -daily_loss_limit
                        spread_ok = max_spread_pts <= 0 or spread_pts <= max_spread_pts

                        if pos_dir == 0 and entry_open and loss_ok and spread_ok:
                            tick = mt5.symbol_info_tick(symbol)
                            if tick:
                                is_first = first_cycle_by_id[sid]
                                if kind == "S1":
                                    want_long = ev["flipLong"] or (is_first and allow_initial_sync and ev["regimeAlignedLong"])
                                    want_short = ev["flipShort"] or (is_first and allow_initial_sync and ev["regimeAlignedShort"])
                                    lots = normalize_lots(sym_info, base_lots, max_lots)
                                    if want_long:
                                        sl = min(ev["supertrend"], tick.ask - 3.0 * ev["atr"])
                                        open_market_order(symbol, "LONG", lots, sl, 0.0, magic, "S1_Trad_Long", sym_info)
                                        last_action = "OPEN_LONG"
                                    elif want_short:
                                        sl = max(ev["supertrend"], tick.bid + 3.0 * ev["atr"])
                                        open_market_order(symbol, "SHORT", lots, sl, 0.0, magic, "S1_Trad_Short", sym_info)
                                        last_action = "OPEN_SHORT"
                                else:
                                    want_long = (ev["enterLong"] and not ev["prevEnterLong"]) or (
                                        is_first and allow_initial_sync and ev["enterLong"]
                                    )
                                    want_short = (ev["enterShort"] and not ev["prevEnterShort"]) or (
                                        is_first and allow_initial_sync and ev["enterShort"]
                                    )
                                    lots = normalize_lots(sym_info, base_lots * ev["volMult"], max_lots)
                                    r_dist = 1.5 * ev["atr14"]
                                    if want_long:
                                        sl = tick.ask - r_dist
                                        tp = tick.ask + 2.0 * r_dist
                                        open_market_order(symbol, "LONG", lots, sl, tp, magic, f"S2_XHS_L_{ev['bullPts']}", sym_info)
                                        last_action = "OPEN_LONG"
                                    elif want_short:
                                        sl = tick.bid + r_dist
                                        tp = tick.bid - 2.0 * r_dist
                                        open_market_order(symbol, "SHORT", lots, sl, tp, magic, f"S2_XHS_S_{ev['bearPts']}", sym_info)
                                        last_action = "OPEN_SHORT"
                        first_cycle_by_id[sid] = False

                    refreshed_pos = get_owned_positions(symbol, magic)
                    atomic_write_json(status_file, {
                        "id": sid,
                        "strategy": kind,
                        "login": login,
                        "magic": magic,
                        "symbol": symbol,
                        "state": "RUNNING",
                        "entryWindowOpen": entry_open,
                        "spreadPoints": spread_pts,
                        "balance": round(float(acct.balance), 2),
                        "equity": round(float(acct.equity), 2),
                        "todayRealizedPnl": today_realized,
                        "openPositions": len(refreshed_pos),
                        "openPositionSide": ("LONG" if refreshed_pos[0].type == mt5.POSITION_TYPE_BUY else "SHORT") if refreshed_pos else "FLAT",
                        "openPositionLots": float(refreshed_pos[0].volume) if refreshed_pos else 0.0,
                        "lastAction": last_action,
                        "indicators": ev,
                        "updatedUtc": datetime.now(timezone.utc).isoformat(),
                    })
                except Exception as ex:
                    print(f"[{sid}] Loop error: {ex}", flush=True)
            time.sleep(10)
    finally:
        mt5.shutdown()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", default=DEFAULT_CONFIG)
    ap.add_argument("--worker", default="")
    ap.add_argument("--supervise", action="store_true")
    args = ap.parse_args()

    if args.worker:
        with open(args.config, "r", encoding="utf-8-sig") as f:
            workers = json.load(f)
        target = next((w for w in workers if w["id"] == args.worker), None)
        if not target:
            print(f"Worker '{args.worker}' not found in {args.config}", flush=True)
            sys.exit(1)
        run_worker(target)
    else:
        run_sequential_all(args.config)


if __name__ == "__main__":
    main()
