"""Reconcile native fills and compare daily P&L including changes in unrealized P&L.
Requires locally retained MT5 HTML reports and read-only H1 exports from the same server.
No signals or simulated orders are generated here.
"""
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from decimal import Decimal as D
from itertools import combinations
from pathlib import Path
from statistics import correlation
import argparse
import csv
import hashlib
import json

from audit_native_deals import rows, amount, process
from audit_fx_lab import verify_inputs, verify_orders

HERE = Path(__file__).resolve().parent
BASE = "20263230"
# USD profit currency contract size and point for the symbols used here.
SPEC = {"XAUUSD": (100, D("0.01")), "US30": (1, D("0.1")), "NAS100": (1, D("0.1"))}


def read(path):
    with path.open(encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))


def history(directory, symbol):
    """H1 copy_rates_range export, with MT5 server clock encoded in time."""
    import numpy as np
    data = np.load(directory / f"tx_div_{symbol}.npy", allow_pickle=False)
    quotes = {}
    previous = None
    for b in data:
        stamp = datetime.fromtimestamp(int(b["time"]), timezone.utc)
        if previous is not None and stamp <= previous:
            raise ValueError("Nonmonotone history")
        previous = stamp
        quotes[stamp.date()] = D(str(float(b["close"]))), int(b["spread"])
    return quotes


def ledger(run, report_dir, prices):
    symbol = run["Symbol"].rstrip(".")
    raw = (report_dir / run["html"]).read_bytes()
    if hashlib.sha256(raw).hexdigest() != run["htmlSha256"].lower():
        raise ValueError(f'Corrupt report {run["html"]}')
    pending = None
    booked, floating, exposure = defaultdict(D), defaultdict(D), []
    for c in rows(raw.decode("utf-16")):
        if len(c) != 13 or c[3] not in ("buy", "sell"):
            continue
        when = datetime.strptime(c[0], "%Y.%m.%d %H:%M:%S")
        if c[2] != run["Symbol"] or c[4] not in ("in", "out"):
            raise ValueError(f"Unexpected deal {c[1]}")
        booked[when.date()] += sum(amount(c[i]) for i in (8, 9, 10))
        volume = amount(c[5]) * (1 if c[3] == "buy" else -1)
        if c[4] == "in":
            if pending is not None:
                raise ValueError("Overlapping exposure in single-entry EA")
            pending = when, volume, amount(c[6])
            continue
        if not pending or pending[1] != -volume or when < pending[0]:
            raise ValueError("Unmatched close")
        opened, lots, entry = pending
        pending = None
        exposure.append((opened, when))
        day = opened.date()
        while day < when.date():
            if day in prices:
                size, point = SPEC[symbol]
                bid, spread = prices[day]
                mark = bid if lots > 0 else bid + point * spread
                floating[day] = (mark - entry) * lots * size
            day += timedelta(days=1)
    if pending or len(exposure) != int(run["Trades"]) or sum(booked.values()) != amount(run["Net"]):
        raise ValueError(f'Profit or quantity mismatch {run["html"]}')
    # A missing quote carries the last marked value. A close books actual deal P&L.
    pnl = {}
    prev = D(0)
    for day in sorted(set(booked) | set(floating)):
        current = floating[day]
        pnl[day] = booked[day] + current - prev
        prev = current
    if sum(pnl.values()) != amount(run["Net"]):
        raise ValueError("MTM bridge failed")
    return booked, pnl, exposure


def compare(left, right):
    cash1, pnl1, a = left
    cash2, pnl2, b = right
    days = sorted(set(pnl1) | set(pnl2))
    def rho(x, y, sample):
        return round(correlation([float(x.get(d, 0)) for d in sample], [float(y.get(d, 0)) for d in sample]), 4)
    unaffected = [d for d in days if not "2026-01-08" <= d.isoformat() <= "2026-01-20"]
    length = lambda intervals: sum((end - start).total_seconds() for start, end in intervals)
    overlap = sum(max(0, (min(t, v) - max(s, u)).total_seconds()) for s, t in a for u, v in b)
    return {"activeDays": len(days), "cashRho": rho(cash1, cash2, days), "mtmRho": rho(pnl1, pnl2, days),
            "overlapPctUnion": round(100 * overlap / (length(a) + length(b) - overlap), 2),
            "overlapPctCandidate": round(100 * overlap / length(b), 2),
            "candidateOnWorst10Left": round(sum(pnl2.get(d, 0) for d in sorted(days, key=lambda d: pnl1.get(d, 0))[:10]), 2),
            "mtmRhoExGap": rho(pnl1, pnl2, unaffected)}


def portfolio(daily, magics):
    """Independent USD 10k sleeves, reset at each original test boundary."""
    for year in ("2025", "2026"):
        for group in [[m] for m in magics] + [magics]:
            initial = peak = equity = D(10000 * len(group))
            dd = D(0)
            for row in daily:
                if str(row["date"].year) != year:
                    continue
                equity += sum(row[m] for m in group)
                peak = max(peak, equity)
                dd = max(dd, (peak - equity) / peak)
            yield dict(period=year, allocation="+".join(group), startUsd=initial,
                       netUsd=round(equity - initial, 2), returnPct=round(100 * (equity/initial - 1), 2),
                       maxEndOfDayDrawdownPct=round(dd * 100, 2))


def write(path, values):
    with path.open("w", encoding="utf-8", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=values[0].keys(), lineterminator="\n")
        writer.writeheader()
        writer.writerows(values)


def validate_release(runs, reports):
    manifest = json.loads((HERE.parents[2] / "mql5/deploy/forward-candidates.json").read_text(encoding="utf-8-sig"))
    expected = {(str(s["magic"]), start) for s in manifest["instances"] if str(s["magic"]) != BASE
                for start in ("2024.01.01", "2025.01.01", "2026.01.01", "2026.12.01")}
    builds, checks = {}, []
    for run in runs:
        magic = run["Magic"]
        expected.remove((magic, run["From"]))
        verify_inputs(dict(run, Mode="TESTER"), manifest)
        if builds.setdefault(magic, run["ExpertSha256"]) != run["ExpertSha256"]:
            raise ValueError(f"Mixed builds for {magic}")
        path = reports / run["html"]
        result = process(run, path, D(7))
        quality = result["Quality"].replace("真实报价", " real ticks")
        if (result["HtmlSha256"] != run["htmlSha256"] or result["Net"] != amount(run["Net"])
                or amount(run["Floating"]) or quality != run["quality"]
                or (run["Model"] == "4" and quality != "100% real ticks")):
            raise ValueError(f"Invalid native evidence {path.name}")
        # No quote was available for the planned Jan 8 exit. The first returning quote
        # closed this one historical position. Other unplanned overnight trades fail.
        gap = {(datetime(2026, 1, 8, 9), datetime(2026, 1, 20, 5, 24))} if magic == "20263418" else set()
        # Preserve the independently measured drawdowns. This tick run is the one
        # documented discrepancy between TxUpdateRisk and the MT5 native report.
        known_delta = magic == "20263418" and run["From"] == "2026.12.01"
        if known_delta and amount(run["MaxDD"]) != D("0.47"):
            raise ValueError("Unexpected EA drawdown in the December US30 tick report")
        orders = verify_orders(path, run, outage_exits=gap, expected_native_dd=D("0.45") if known_delta else None)
        checks.append({**result, **orders, "EaMaxDDPct": run["MaxDD"],
                       "DDDeltaPp": amount(run["MaxDD"]) - orders["NativeEquityDDPct"]})
    if expected:
        raise ValueError(f"Missing windows {expected}")
    write(HERE / "2026-12-12-diversified-checks.csv", checks)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("reports", type=Path)
    parser.add_argument("rates", type=Path)
    parser.add_argument("--ledger", type=Path, default=HERE / "2026-12-12-diversified-tester.csv")
    args = parser.parse_args()
    baseline = read(HERE / "2026-12-12-owner-cash-tester.csv")
    release = read(args.ledger)
    validate_release(release, args.reports)
    data = [r for r in baseline if r["Magic"] == BASE] + release
    magics = sorted(set(r["Magic"] for r in data))
    comparison, daily = [], []
    combined = {m: ({}, {}, []) for m in magics}
    for year in ("2025", "2026"):
        current = {}
        for m in magics:
            run, = [r for r in data if r["Magic"] == m and r["From"] == year + ".01.01" and r["Model"] == "1"]
            current[m] = ledger(run, args.reports, history(args.rates, run["Symbol"].rstrip(".")))
            booked, marked, trades = current[m]
            combined[m][0].update(booked)
            combined[m][1].update(marked)
            combined[m][2].extend(trades)
        for day in sorted(set().union(*(v[1] for v in current.values()))):
            daily.append({"date": day, **{m: current[m][1].get(day, 0) for m in magics}})
        for a, b in combinations(magics, 2):
            comparison.append(dict(period=year, left=a, right=b, **compare(current[a], current[b])))
    for a, b in combinations(magics, 2):
        comparison.append(dict(period="pooled", left=a, right=b, **compare(combined[a], combined[b])))
    write(HERE / "2026-12-12-diversified-correlation.csv", comparison)
    write(HERE / "2026-12-12-diversified-daily.csv", daily)
    write(HERE / "2026-12-12-diversified-portfolio.csv", list(portfolio(daily, magics)))


if __name__ == "__main__":
    main()
