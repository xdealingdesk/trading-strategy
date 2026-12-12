"""Offline research replay for TX_EmaCross_EA on GoldenRiver XAUUSD.a H1 bars.

Python 3.10+ standard library. Run with --cache-dir PATH containing H1.hc
and M15.hc, or let Windows locate the matching GoldenRiver local cache.
Reads price data only. Each year starts flat and marks any remaining position
at the last close. Times retain the broker's bar clock. Costs are scenarios.

One R is each trade's initial 2-ATR stop distance. Profit factor uses the
sum of winning R divided by the absolute sum of losing R. Costs are charged
per ounce and trade. No historical swap, variable quote spread, broker lot
rounding, account leverage or TxCore risk breakers are simulated.
"""

import argparse
import csv
import hashlib
import math
import os
import struct
import sys
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path


@dataclass(frozen=True)
class Bar:
    time: int
    open: float
    high: float
    low: float
    close: float


@dataclass(frozen=True)
class Position:
    side: int
    entry: float
    distance: float

    @property
    def stop(self):
        return self.entry - self.side * self.distance

    def settle(self, price):
        return self.side, self.side * (price - self.entry), self.distance


def clock(timestamp):
    # Preserve the bar label as stored. No assumption about the broker's UTC offset.
    return datetime.fromtimestamp(timestamp, timezone.utc).replace(tzinfo=None)


def default_cache():
    appdata = os.environ.get("APPDATA")
    if not appdata:
        raise ValueError("Pass --cache-dir with a directory containing H1.hc and M15.hc")
    candidates = list((Path(appdata) / "MetaQuotes/Terminal").glob(
        "*/bases/GoldenRiverHolding-Trade/history/XAUUSD.a/cache/H1.hc"
    ))
    if len(candidates) != 1:
        raise ValueError(f"Found {len(candidates)} matching H1 files. Pass --cache-dir explicitly")
    return candidates[0].parent


def read_cache(path):
    # Verified layout of the observed MT5 HistoryCache v502: counted columns
    # starting at byte 428. Reject other headers or inconsistent columns.
    raw = path.read_bytes()
    if len(raw) < 432 or struct.unpack_from("<I", raw)[0] != 502 or not raw[132:164].decode("utf-16-le").startswith("HistoryCache"):
        raise ValueError(f"Unsupported price cache header in {path}")
    count = struct.unpack_from("<I", raw, 428)[0]
    if count <= 1 or len(raw) < 428 + 5 * (4 + count * 8):
        raise ValueError(f"Incomplete price cache in {path}")
    offset = 428
    columns = []
    for kind in ("q", "d", "d", "d", "d"):
        if struct.unpack_from("<I", raw, offset)[0] != count:
            raise ValueError(f"Invalid column length at byte {offset} in {path}")
        columns.append(struct.unpack_from(f"<{count}{kind}", raw, offset + 4))
        offset += 4 + 8 * count
    bars = [Bar(*row) for row in zip(*columns)]
    for i, b in enumerate(bars):
        if i and b.time <= bars[i - 1].time:
            raise ValueError(f"Non-increasing time at row {i} in {path}")
        if not (0 < b.low <= min(b.open, b.close) <= max(b.open, b.close) <= b.high < math.inf):
            raise ValueError(f"Invalid OHLC at row {i} in {path}")
    print(f"{path.name}: {count} bars; SHA256 {hashlib.sha256(raw).hexdigest()}", file=sys.stderr)
    return bars[:-1]  # The final stored candle can be incomplete.


def verify_hourly(hourly, quarters):
    combined = {}
    for b in quarters:
        hour = b.time // 3600 * 3600
        prior = combined.get(hour)
        combined[hour] = Bar(hour, prior.open if prior else b.open,
                             max(prior.high, b.high) if prior else b.high,
                             min(prior.low, b.low) if prior else b.low, b.close)
    mismatches = [b.time for b in hourly if b != combined.get(b.time)]
    if mismatches:
        raise ValueError(f"{len(mismatches)} H1 bars disagree with M15 or lack coverage; first {clock(mismatches[0])}")
    print(f"Verified {len(hourly)} complete H1 OHLC bars against local M15 aggregation.", file=sys.stderr)


def ema(closes, period):
    series = [closes[0]]
    alpha = 2 / (period + 1)
    for price in closes[1:]:
        series.append(series[-1] + alpha * (price - series[-1]))
    return series


def indicators(bars):
    closes = [b.close for b in bars]
    atr = []
    for i, b in enumerate(bars):
        prev = closes[i - 1] if i else b.close
        tr = max(b.high - b.low, abs(b.high - prev), abs(b.low - prev))
        window = min(i + 1, 14)
        atr.append(tr if not i else (atr[-1] * (window - 1) + tr) / window)
    return ema(closes, 9), ema(closes, 21), ema(closes, 200), atr


def replay_year(bars, indexes, series):
    fast, slow, trend, atr = series
    position = None
    trades = []
    for i in indexes:
        b = bars[i]
        prev = i - 1
        gap = fast[prev] - slow[prev]
        old_gap = fast[prev - 1] - slow[prev - 1]
        if position and ((b.open - position.stop) * position.side <= 0 or gap * position.side < 0):
            trades.append(position.settle(b.open))
            position = None
        if position is None:
            side = 0
            if gap > 0 >= old_gap and bars[prev].close > trend[prev]:
                side = 1
            elif gap < 0 <= old_gap and bars[prev].close <= trend[prev]:
                side = -1
            if side:
                position = Position(side, b.open, 2 * atr[prev])
        if position and (b.low <= position.stop if position.side > 0 else b.high >= position.stop):
            trades.append(position.settle(position.stop))
            position = None
    end_mark = position is not None
    if end_mark:
        trades.append(position.settle(bars[indexes[-1]].close))
    return trades, end_mark


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache-dir", type=Path)
    parser.add_argument("--years", nargs="+", type=int, default=[2023, 2024, 2025, 2026])
    parser.add_argument("--costs", nargs="+", type=float, default=[0, 0.40, 0.80],
                        help="Flat incremental round-trip charge per ounce in USD")
    args = parser.parse_args()
    if any(not math.isfinite(c) or c < 0 for c in args.costs):
        parser.error("Costs must be nonnegative finite dollar amounts")
    cache = args.cache_dir or default_cache()
    bars = read_cache(cache / "H1.hc")
    verify_hourly(bars, read_cache(cache / "M15.hc"))
    series = indicators(bars)
    out = csv.writer(sys.stdout, lineterminator="\n")
    out.writerow(["year", "first_bar", "last_bar", "round_trip_usd_oz", "trades",
                  "sum_R", "PF_in_R", "mean_R", "long_R", "short_R", "sum_R_ex_best_5",
                  "marked_at_end", "max_bar_gap_hours"])
    for year in args.years:
        indexes = [i for i in range(300, len(bars)) if clock(bars[i].time).year == year]
        if not indexes:
            parser.error(f"No bars available in {year} after the initial 300-bar warmup")
        trades, marked = replay_year(bars, indexes, series)
        max_gap = max(((bars[i].time - bars[i-1].time) / 3600 for i in indexes[1:]), default=0)
        for cost in args.costs:
            net = [(side, (move - cost) / distance) for side, move, distance in trades]
            values = [r for _, r in net]
            losses = -sum(r for r in values if r < 0)
            pf = f"{sum(r for r in values if r > 0) / losses:.3f}" if losses else ""
            out.writerow([year, clock(bars[indexes[0]].time), clock(bars[indexes[-1]].time),
                          cost, len(values), round(sum(values), 2), pf,
                          round(sum(values) / len(values), 3) if values else "",
                          round(sum(r for side, r in net if side > 0), 2),
                          round(sum(r for side, r in net if side < 0), 2),
                          round(sum(sorted(values, reverse=True)[5:]), 2), marked, max_gap])


if __name__ == "__main__":
    main()
