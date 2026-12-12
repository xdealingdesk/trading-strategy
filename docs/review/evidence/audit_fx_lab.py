"""Reconcile FX research summaries with MT5 orders and deals. Never places orders."""
import argparse
import csv
import hashlib
import json
from collections import defaultdict
from datetime import datetime
from decimal import Decimal
from pathlib import Path
from statistics import correlation

from audit_native_deals import amount, process, rows


def verify_inputs(run, manifest):
    item, = [i for i in manifest["instances"] if i["magic"] == int(run["Magic"])]
    values = {**manifest["defaults"]["inputs"], **item["inputs"],
              "InpMagicNumber": item["magic"], "InpRunMode": 2, "InpShowHud": False}
    lines = "\n".join(f"{key}={str(values[key]).lower()}" for key in sorted(values, key=str.casefold))
    if hashlib.sha256(lines.encode()).hexdigest().upper() != run["InputsSha256"]:
        raise ValueError(f"Input checksum mismatch for {run['Magic']}")
    if ((item["ea"], item["tf"], item["symbol"] + ".") != (run["EA"], run["TF"], run["Symbol"])
            or amount(run["Deposit"]) != values["InpAllocatedCapital"]
            or run["Leverage"] != "500" or run["Mode"] != "TESTER"):
        raise ValueError(f"Experiment identity or capital mismatch for {run['Magic']}")


def verify_orders(report, run, *, outage_exits=(), expected_native_dd=None):
    raw = report.read_bytes()
    document = raw.decode("utf-16" if raw.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig")
    orders, open_dates, outcomes = {}, set(), []
    drawdown = position = None
    for cells in rows(document):
        if len(cells) == 6 and cells[4].rstrip(":") in {"相对净值亏损", "Equity Drawdown Relative"}:
            drawdown = amount(cells[5].split("%")[0])
        if len(cells) == 11 and cells[1].isdigit() and cells[3].lower() in {"buy", "sell"}:
            if cells[1] in orders or cells[9].lower() != "filled":
                raise ValueError(f"Duplicate or unfilled order in {report.name}")
            orders[cells[1]] = cells
        if len(cells) != 13 or cells[3].lower() not in {"buy", "sell"}:
            continue
        order = orders.pop(cells[7])
        time = datetime.strptime(cells[0], "%Y.%m.%d %H:%M:%S")
        side = 1 if cells[3].lower() == "buy" else -1
        volume = amount(cells[5])
        if order[2] != run["Symbol"] or order[3] != cells[3] or volume <= 0:
            raise ValueError(f"Symbol, side or volume mismatch in {report.name}")
        if cells[4].lower() == "in":
            stop = amount(order[6] or "0")
            if position or stop <= 0 or side * (amount(cells[6]) - stop) <= 0:
                raise ValueError(f"Overlapping or unprotected entry {cells[7]} in {report.name}")
            if run["TF"] == "H1" and time.date() in open_dates:
                raise ValueError(f"Second intraday entry on {time.date()} in {report.name}")
            open_dates.add(time.date())
            position = (time, side, volume)
        else:
            if not position or position[1:] != (-side, volume) or position[0] > time:
                raise ValueError(f"Unmatched exit in {report.name}")
            if (run["TF"] == "H1" and time.date() != position[0].date()
                    and (position[0], time) not in outage_exits):
                raise ValueError(f"Overnight intraday position in {report.name}")
            outcomes.append(sum(amount(value) for value in cells[8:11]))
            position = None
    if position or orders or len(outcomes) != int(run["Trades"]):
        raise ValueError(f"Unmatched order, position or trade count in {report.name}")
    expected = amount(run["MaxDD"]) if expected_native_dd is None else expected_native_dd
    if drawdown is None or abs(drawdown - expected) > Decimal("0.01"):
        raise ValueError(f"MT5 equity drawdown {drawdown} differs from expected {expected} in {report.name}")
    return {"NativeEquityDDPct": drawdown, "HardStopEntries": len(outcomes),
            "WorstExitUsd": min(outcomes, default=0)}


def reconcile(build, report_dirs):
    path = Path(__file__).resolve().parents[3] / "mql5/research/fx-lab/fx-lab.json"
    manifest = json.loads(path.read_text(encoding="utf-8"))
    binaries, seen = {}, set()
    for summary in sorted(build.glob("backtests_fxlab-*.csv")):
        with summary.open(encoding="utf-8-sig", newline="") as stream:
            run, = csv.DictReader(stream)
        if run["Status"] != "OK":
            yield run
            continue
        verify_inputs(run, manifest)
        key = (run["Magic"], run["From"], run["To"], run["Model"])
        if key in seen or binaries.setdefault(run["EA"], run["ExpertSha256"]) != run["ExpertSha256"]:
            raise ValueError(f"Duplicate period or inconsistent binary in {summary.name}")
        seen.add(key)
        tag = summary.stem.removeprefix("backtests_")
        name = f"{run['EA']}_{run['Symbol'].rstrip('.')}_{run['TF']}_{tag}.htm"
        report, = [d / name for d in report_dirs if (d / name).is_file()]
        native = process(run, report, Decimal(7))
        if amount(run["Floating"]) != 0 or amount(run["Net"]) != native["Net"]:
            raise ValueError(f"Unreconciled net P&L in {name}")
        stress = native["NetAfterExtraCost"] - max(Decimal(0), native["Swap"])
        yield {**run, **native, "StressExSwap": stress, **verify_orders(report, run)}


def compare_intraday(results, report_dirs, gold_daily):
    """Intraday only. verify_orders already checked for any cross-day exposure."""
    with gold_daily.open(encoding="utf-8-sig", newline="") as stream:
        gold = {r["date"]: amount(r["20263230"]) for r in csv.DictReader(stream)
                if "2025-01-01" <= r["date"] < "2026-12-01"}
    groups = defaultdict(list)
    for run in results:
        if (run["Status"] == "OK" and run["TF"] == "H1" and run["Model"] == "1"
                and run["From"] in {"2025.01.01", "2026.01.01"}):
            groups[run["Magic"]].append(run)
    for magic, runs in groups.items():
        if len(runs) != 2 or any(r["StressExSwap"] <= 0 for r in runs):
            continue
        pnl = defaultdict(Decimal)
        for run in runs:
            report, = [d / run["Html"] for d in report_dirs if (d / run["Html"]).is_file()]
            raw = report.read_bytes()
            document = raw.decode("utf-16" if raw.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig")
            for c in rows(document):
                if len(c) == 13 and c[3].lower() in {"buy", "sell"}:
                    pnl[c[0][:10].replace(".", "-")] += sum(amount(v) for v in c[8:11])
        if sum(pnl.values()) != sum(r["Net"] for r in runs):
            raise ValueError(f"Daily P&L mismatch for {magic}")
        days = sorted(d for d in gold.keys() | pnl.keys() if gold.get(d) or pnl.get(d))
        rho = correlation([float(gold.get(d, 0)) for d in days], [float(pnl.get(d, 0)) for d in days])
        print(f"{magic} vs 20263230  nonzero union days={len(days)}  rho={rho:.4f}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("build", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("report_dirs", type=Path, nargs="+")
    parser.add_argument("--gold-daily", type=Path)
    args = parser.parse_args()
    results = list(reconcile(args.build, args.report_dirs))
    if not results:
        raise ValueError("No FX research summaries found")
    if args.gold_daily:
        compare_intraday(results, args.report_dirs, args.gold_daily)
    with args.output.open("w", encoding="utf-8", newline="") as stream:
        fields = list(dict.fromkeys(key for row in results for key in row))
        writer = csv.DictWriter(stream, fieldnames=fields, lineterminator="\n")
        writer.writeheader()
        writer.writerows(results)
