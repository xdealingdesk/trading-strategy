"""Compare the exposure clocks of the two XAUUSD strategies using original MT5 deal receipts."""
import argparse
import csv
import hashlib
from collections import defaultdict
from datetime import datetime
from decimal import Decimal
from pathlib import Path
from statistics import correlation

from audit_native_deals import amount, rows


def trades(report, expected_hash):
    content = report.read_bytes()
    if hashlib.sha256(content).hexdigest() != expected_hash:
        raise ValueError(f"MT5 report checksum mismatch: {report.name}")
    for cells in rows(content.decode("utf-16")):
        if len(cells) != 13 or cells[3] not in ("buy", "sell") or cells[4] not in ("in", "out"):
            continue
        when = datetime.strptime(cells[0], "%Y.%m.%d %H:%M:%S")
        lots = amount(cells[5]) * (1 if cells[3] == "buy" else -1)
        net = sum(amount(cells[i]) for i in (8, 9, 10))
        yield when, lots, net


def compare(records, report_dir, start):
    pnl = [defaultdict(Decimal), defaultdict(Decimal)]
    events = defaultdict(lambda: [Decimal(0), Decimal(0)])
    for index, magic in enumerate(("20263230", "20263010")):
        matches = [r for r in records if (r["Magic"], r["From"]) == (magic, start)]
        if len(matches) != 1:
            raise ValueError(f"Expected a unique report for {magic} from {start}")
        run = matches[0]
        for when, lots, net in trades(report_dir / run["Html"], run["HtmlSha256"]):
            pnl[index][when.date()] += net
            events[when][index] += lots
        if sum(pnl[index].values()) != Decimal(run["Net"]):
            raise ValueError(f"Net profit mismatch for {magic}")

    days = sorted(set(pnl[0]) | set(pnl[1]))
    daily_correlation = correlation([float(pnl[0][d]) for d in days], [float(pnl[1][d]) for d in days])
    previous = None
    pullback = ema = Decimal(0)
    union_time = pullback_time = same_time = 0.0
    for when, (pullback_change, ema_change) in sorted(events.items()):
        if previous is not None:
            seconds = (when - previous).total_seconds()
            if pullback or ema:
                union_time += seconds
            if pullback:
                pullback_time += seconds
            if pullback * ema > 0:
                same_time += seconds
        pullback += pullback_change
        ema += ema_change
        previous = when
    if pullback or ema or not pullback_time:
        raise ValueError("Exposure comparison requires a complete round trip")
    return start, len(days), daily_correlation, 100 * same_time / union_time, 100 * same_time / pullback_time


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("report_dir", type=Path, help="Directory containing the original MT5 HTML reports")
    args = parser.parse_args()
    with Path(__file__).with_name("2026-12-12-deal-checks.csv").open(encoding="utf-8", newline="") as stream:
        ledger = list(csv.DictReader(stream))
    print("start,days_with_fills,booked_daily_correlation,same_pct_of_union,same_pct_of_pullback")
    for start_date in ("2025.01.01", "2026.01.01", "2026.12.01"):
        date, days, rho, union, pullback = compare(ledger, args.report_dir, start_date)
        print(f"{date},{days},{rho:.3f},{union:.2f},{pullback:.2f}")
