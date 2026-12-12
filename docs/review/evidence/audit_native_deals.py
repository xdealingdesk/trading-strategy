"""Audit original MT5 HTML against the published run ledger and apply a fixed extra cost per traded lot."""
import argparse
import csv
import hashlib
import html
import re
from decimal import Decimal
from pathlib import Path


def amount(value):
    return Decimal("".join(value.split()))


def rows(document):
    for tr in re.findall(r"<tr\b[^>]*>(.*?)</tr>", document, re.I | re.S):
        yield [html.unescape(re.sub(r"<[^>]+>", "", td)).strip()
               for td in re.findall(r"<t[dh]\b[^>]*>(.*?)</t[dh]>", tr, re.I | re.S)]


def process(run, report, extra_cost):
    raw = report.read_bytes()
    document = raw.decode("utf-16" if raw.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig")
    header = None
    deals = []
    quality = None
    for cells in rows(document):
        if not cells:
            continue
        if cells[0].rstrip(":") in {"质量历史", "History Quality"}:
            quality = cells[1]
        if {"成交", "库存费"}.issubset(cells) or {"Deal", "Swap"}.issubset(cells):
            header = cells
        elif header and len(cells) == len(header) and cells[1].isdigit() and cells[3].lower() in {"buy", "sell"}:
            if cells[4].lower() not in {"in", "out"} or cells[2] != run["Symbol"]:
                raise ValueError(f"Unexpected deal type or symbol in {report.name}: {cells[1]}")
            deals.append(cells)
    if not header or not quality:
        raise ValueError(f"Incomplete native report {report.name}")
    commission = sum((amount(c[8]) for c in deals), Decimal(0))
    swap = sum((amount(c[9]) for c in deals), Decimal(0))
    booked = commission + swap + sum((amount(c[10]) for c in deals), Decimal(0))
    lots = sum((amount(c[5]) for c in deals), Decimal(0)) / 2
    if abs(booked - amount(run["Net"]) - amount(run["Floating"])) > Decimal("0.011"):
        raise ValueError(f"Deal ledger mismatch in {report.name}: {booked}")
    exits = sorted((amount(c[8]) + amount(c[9]) + amount(c[10]) for c in deals if c[4].lower() == "out"), reverse=True)
    return dict(Magic=run["Magic"], From=run["From"], To=run["To"], Quality=quality, Deals=len(deals),
                NativeExits=len(exits), RoundTripLots=lots, Commission=commission, Swap=swap,
                Net=booked, NetAfterExtraCost=round(booked-extra_cost*lots, 2),
                NetWithoutTop3PositiveExits=booked-sum(value for value in exits[:3] if value > 0),
                Html=report.name, HtmlSha256=hashlib.sha256(raw).hexdigest())


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("ledger", type=Path)
    parser.add_argument("reports", type=Path, help="MT5 HTML directory containing reports.csv")
    parser.add_argument("output", type=Path)
    parser.add_argument("--extra-round-trip-usd", type=Decimal, default=Decimal(7))
    args = parser.parse_args()
    def read(path):
        with path.open(encoding="utf-8-sig", newline="") as stream:
            return list(csv.DictReader(stream))
    key = lambda r: (r["magic"], r["from"], r["to"])
    manifests = read(args.reports/"reports.csv")
    files = {key(m): m for m in manifests}
    results = []
    for run in read(args.ledger):
        native = files[(run["Magic"], run["From"], run["To"])]
        result = process(run, args.reports/native["file"], args.extra_round_trip_usd)
        if result["HtmlSha256"].lower() != native["sha256"].lower():
            raise ValueError(f"Native report checksum mismatch {native['file']}")
        results.append(result)
    if len(results) != len(files) or len(manifests) != len(files):
        raise ValueError("Ledger/report count mismatch")
    with args.output.open("w", encoding="utf-8", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=list(results[0]), lineterminator="\n")
        writer.writeheader()
        writer.writerows(results)


if __name__ == "__main__":
    main()
