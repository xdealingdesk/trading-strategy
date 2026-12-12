"""Price-only XAUUSD.a H4 breakout continuation study, Python standard library.

A first closing breakout of the prior 20 H4 highs/lows is observed at bar t.
Measure the signed move from open[t+1] to close[t+10], in Wilder ATR20[t-1].
Signals with overlapping holding windows are skipped, whichever side fires
first. No window crosses a year boundary. The descriptive baseline is the
same signed move at every eligible bar in the same year, quarter and broker
signal hour, equally weighted for each selected event. It includes breakout
times and overlapping windows. This is neither an independent test sample
nor an implementation of the EA's intrabar entries and channel exits.
"""

import argparse
import csv
import sys
from collections import defaultdict
from pathlib import Path
from statistics import mean, median

from replay_ema_cache import Bar, clock, default_cache, read_cache


CHANNEL = 20
HORIZON = 10


def verify_four_hour(bars, quarters):
    aggregate = {}
    for bar in quarters:
        start = bar.time // 14400 * 14400
        prior = aggregate.get(start)
        aggregate[start] = Bar(start, prior.open if prior else bar.open,
                               max(prior.high, bar.high) if prior else bar.high,
                               min(prior.low, bar.low) if prior else bar.low, bar.close)
    missing = [bar for bar in bars if aggregate.get(bar.time) != bar]
    if missing:
        raise ValueError(f"H4/M15 mismatch at {clock(missing[0].time)}; {len(missing)} missing/mismatched bars")
    print(f"Verified {len(bars)} H4 candles against M15 aggregation.", file=sys.stderr)


def breakout(bars, index):
    prior = bars[index - CHANNEL:index]
    if bars[index].close > max(bar.high for bar in prior):
        return 1
    if bars[index].close < min(bar.low for bar in prior):
        return -1
    return 0


def study(bars):
    atr = []
    for i, bar in enumerate(bars):
        prev = bars[i - 1].close if i else bar.close
        tr = max(bar.high - bar.low, abs(bar.high - prev), abs(bar.low - prev))
        count = min(i + 1, CHANNEL)
        atr.append(tr if not i else (atr[-1] * (count - 1) + tr) / count)

    baseline = defaultdict(list)
    selected = []
    next_index = 0
    for t in range(100, len(bars) - HORIZON):
        label = clock(bars[t].time)
        if label.year != clock(bars[t + HORIZON].time).year or atr[t - 1] <= 0:
            continue
        cell = (label.year, (label.month - 1) // 3, label.hour)
        move = (bars[t + HORIZON].close - bars[t + 1].open) / atr[t - 1]
        baseline[cell].append(move)
        if t < next_index:
            continue
        side = breakout(bars, t)
        if side and breakout(bars, t - 1) != side:
            selected.append((label, side, side * move, cell))
            next_index = t + HORIZON

    control_means = {cell: mean(moves) for cell, moves in baseline.items()}
    return [(label, side, move, side * control_means[cell]) for label, side, move, cell in selected]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache-dir", type=Path)
    args = parser.parse_args()
    cache = args.cache_dir or default_cache()
    bars = read_cache(cache / "H4.hc")
    verify_four_hour(bars, read_cache(cache / "M15.hc"))
    events = study(bars)
    if not events:
        raise ValueError("No observations")
    print(f"Price coverage: {clock(bars[0].time)} to {clock(bars[-1].time)}, broker bar labels",
          file=sys.stderr)
    out = csv.writer(sys.stdout, lineterminator="\n")
    out.writerow(["year", "direction", "events", "mean_move_ATR", "median_move_ATR",
                  "positive_fraction", "matched_control_ATR", "mean_excess_ATR"])
    years = sorted({row[0].year for row in events})
    for year in [*years, "all"]:
        for direction, side in [("long", 1), ("short", -1), ("both", 0)]:
            rows = [r for r in events if (year == "all" or r[0].year == year) and (not side or r[1] == side)]
            if not rows:
                continue
            moves = [r[2] for r in rows]
            control = mean(r[3] for r in rows)
            out.writerow([year, direction, len(rows), f"{mean(moves):.3f}", f"{median(moves):.3f}",
                          f"{sum(m > 0 for m in moves) / len(rows):.3f}", f"{control:.3f}",
                          f"{mean(moves) - control:.3f}"])


if __name__ == "__main__":
    main()
