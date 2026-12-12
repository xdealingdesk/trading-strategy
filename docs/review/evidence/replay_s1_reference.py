"""Offline replay of the default S1 Pine market-order rules on UTC XAUUSD bars.

Requires numpy, pandas and pyarrow. Input is a local bars_reference M15 or M30 parquet.
Prints results per ounce. The optional CSV contains gross trades before costs.
"""

import argparse
from pathlib import Path

import numpy as np
import pandas as pd


def trend_direction(bars):
    high = bars.high.to_numpy()
    low = bars.low.to_numpy()
    close = bars.close.to_numpy()
    previous_close = np.r_[close[0], close[:-1]]
    true_range = np.maximum(high - low, np.maximum(abs(high - previous_close), abs(low - previous_close)))
    atr = true_range[:14].mean()
    direction = np.ones(len(bars), dtype=int)  # Pine convention: -1 is bullish.
    for i in range(13, len(bars)):
        middle = (high[i] + low[i]) / 2
        if i == 13:
            upper, lower = middle + 3 * atr, middle - 3 * atr
            continue
        atr = (13 * atr + true_range[i]) / 14
        new_upper, new_lower = middle + 3 * atr, middle - 3 * atr
        if new_upper < upper or close[i - 1] > upper:
            upper = new_upper
        if new_lower > lower or close[i - 1] < lower:
            lower = new_lower
        if direction[i - 1] == 1:
            direction[i] = -1 if close[i] > upper else 1
        else:
            direction[i] = 1 if close[i] < lower else -1
    return direction


def replay(path, first_year, end_year, require_ema=True):
    start = pd.Timestamp(year=first_year, month=1, day=1, tz="UTC")
    end = pd.Timestamp(year=end_year, month=1, day=1, tz="UTC")
    bars = pd.read_parquet(path, columns=["time_utc", "open", "high", "low", "close"]).set_index("time_utc")
    if str(bars.index.tz) != "UTC" or not bars.index.is_monotonic_increasing or not bars.index.is_unique:
        raise ValueError("Expected unique UTC bars in chronological order")
    if bars.index[-1] < end - pd.Timedelta(days=7):
        raise ValueError("Insufficient data at the end of the period")
    bars = bars[(bars.index >= start - pd.DateOffset(years=1)) & (bars.index < end)]
    first = bars.index.searchsorted(start)
    if first < 1000 or len(bars) <= first + 1:
        raise ValueError("Insufficient warm-up or evaluation bars")
    if bars.isna().any().any() or not np.isfinite(bars.to_numpy()).all():
        raise ValueError("Missing or non-finite prices")
    prices = bars[["open", "close"]]
    if (bars.low <= 0).any() or (bars.high < prices.max(axis=1)).any() or (bars.low > prices.min(axis=1)).any():
        raise ValueError("Invalid OHLC ordering or non-positive price")
    step = bars.index.to_series().diff().mode().iloc[0]
    if step not in (pd.Timedelta(minutes=15), pd.Timedelta(minutes=30)):
        raise ValueError("Expected M15 or M30 bars")

    ema50 = bars.close.ewm(span=50, adjust=False).mean().to_numpy()
    ema200 = bars.close.ewm(span=200, adjust=False).mean().to_numpy()
    direction = trend_direction(bars)
    close = bars.close.to_numpy()
    opening = bars.open.to_numpy()
    minutes = bars.index.hour * 60 + bars.index.minute
    trades = []
    side = 0

    def settle(exit_bar, exit_price, reason):
        trades.append((bars.index[entry_bar], bars.index[exit_bar], side, entry_price, exit_price,
                       side * (exit_price - entry_price), reason))

    for i in range(first, len(bars) - 1):
        flip = direction[i] != direction[i - 1]
        long_signal = flip and direction[i] == -1
        short_signal = flip and direction[i] == 1
        force_flat = minutes[i] >= 21 * 60 + 30 or minutes[i] < 30
        # An exit generated against an existing position precludes entry at this decision.
        if side:
            reverse = (side == 1 and short_signal) or (side == -1 and long_signal)
            if force_flat or reverse:
                settle(i + 1, opening[i + 1], "TIME" if force_flat else "FLIP")
                side = 0
        elif 60 <= minutes[i] < 20 * 60:
            if long_signal and (not require_ema or (close[i] > ema200[i] and ema50[i] > ema200[i])):
                side = 1
            elif short_signal and (not require_ema or (close[i] < ema200[i] and ema50[i] < ema200[i])):
                side = -1
            if side:
                entry_bar = i + 1
                entry_price = opening[entry_bar]
    if side:
        settle(len(bars) - 1, close[-1], "END_MARK")
    return pd.DataFrame(trades, columns=["entry_utc", "exit_utc", "side", "entry", "exit", "gross_usd_per_oz", "reason"])


def summarize(trades, cost):
    pnl = trades.gross_usd_per_oz.astype(float) - cost
    gross_loss = -pnl[pnl < 0].sum()
    return {"trades": len(pnl), "net_per_oz": round(pnl.sum(), 2),
            "PF": round(pnl[pnl > 0].sum() / gross_loss, 3) if gross_loss else None,
            "long_net": round(pnl[trades.side == 1].sum(), 2),
            "short_net": round(pnl[trades.side == -1].sum(), 2),
            "net_ex_best_five": round(pnl.sum() - pnl.nlargest(5).sum(), 2)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bars", type=Path)
    parser.add_argument("--from-year", type=int, default=2019)
    parser.add_argument("--until-year", type=int, default=2025, help="Exclusive")
    parser.add_argument("--trades", type=Path, help="Optional gross-trade output CSV")
    parser.add_argument("--no-ema-filter", action="store_true", help="Ablation: accept flips without the EMA regime condition")
    args = parser.parse_args()
    if args.from_year >= args.until_year:
        parser.error("--until-year must be greater than --from-year")
    results = replay(args.bars, args.from_year, args.until_year, require_ema=not args.no_ema_filter)
    if not results.empty:
        for year, group in results.groupby(results.exit_utc.dt.year):
            print(year, summarize(group, 0.40))
    for cost in (0.0, 0.40, 0.80, 1.20):
        print("aggregate", cost, summarize(results, cost))
    if args.trades:
        results.to_csv(args.trades, index=False)
