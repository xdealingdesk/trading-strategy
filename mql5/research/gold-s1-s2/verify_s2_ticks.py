"""Reconcile S2 real-tick tests. Never sends orders or constructs simulated fills."""
import argparse
import csv
from datetime import date
from decimal import Decimal
import json
from pathlib import Path
from random import Random

from verify_gold import HERE, require, verify, number

WINDOWS = {
    'Dec': ('2026.12.01', '2026.12.11'),
    'JanNov': ('2026.01.02', '2026.12.01'),
    'Full': ('2026.01.02', '2026.12.12'),
    'First': ('2026.01.02', '2026.07.01'),
    'Second': ('2026.07.01', '2026.12.01'),
    'Spring': ('2026.01.02', '2026.04.01'),
    'Summer': ('2026.04.01', '2026.07.01'),
    'Fall': ('2026.10.01', '2026.12.01'),
    'Late': ('2026.12.11', '2026.12.12'),
}
PLANS = {
    'Control': ('原仓位对照', {}),
    'Risk': ('原风险版 0.25%', {}),
    'Budget': ('止损定仓 0.75%', dict(InpS2Filter=1, InpRiskPct=0.75)),
    'Aligned': ('日线同向 0.75%', dict(InpS2Filter=2, InpRiskPct=0.75)),
    'AlignedLow': ('日线同向 0.25%', dict(InpS2Filter=2)),
    'Trend': ('DI 同向与 ADX 上行 0.75%', dict(InpS2Filter=3, InpRiskPct=0.75)),
    'Compact': ('日线同向与 1 ATR 止损 0.25%', dict(InpS2Filter=2, InpAtrStopMult=1, InpTpRMult=3)),
}


def stress_interval(start, end, records):
    """Descriptive sensitivity of realized P&L, not a simulation of the EA or new orders."""
    span = (date.fromisoformat(end) - date.fromisoformat(start)).days
    if span < 90 or not records:
        return None
    daily = [0] * span
    for record in records:
        dt = date.fromisoformat(record[3][:10].replace('.', '-'))
        day = (dt - date.fromisoformat(start)).days
        # Net at the actual recorded volume, plus USD 7 round trip per lot.
        daily[day] += int((record[-1] - record[5] * 7) * 100)
    # Resample contiguous fortnight blocks. Keep every no-trade day and the
    # original horizon. Use identical indices across profiles for each horizon.
    daily += daily[:13]
    rng = Random(20261213)
    totals = []
    for _ in range(5000):
        total = 0
        for offset in range(0, span, 14):
            first = rng.randrange(span)
            total += sum(daily[first:first + min(14, span - offset)])
        totals.append(total)
    totals.sort()
    return dict(p05=totals[249] / 100, median=totals[2499] / 100, p95=totals[4749] / 100)


def check(labs, profile, window):
    config = json.loads((HERE / 'gold-strategies.json').read_bytes())
    spec, = [s for s in config['instances'] if s['ea'] == 'TX_GoldS2_EA']
    study = dict(id='S2', ea=spec['ea'], magic=spec['magic'], timeframe=spec['tf'])
    ledger = []
    res = verify(labs, study, profile, window, tick_plan=(WINDOWS[window], *PLANS[profile]), ledger=ledger)
    start, end = res.pop('fromUtc'), res.pop('toUtc')
    require(res['deposit'] == 10000 and res['historyQualityPct'] == 100, 'Unexpected capital or coverage')
    peak = streak = 0
    months = {}
    records = []
    for op, close, pnl in ledger:
        require(op[0] >= start.replace('-', '.') and close[0] < end.replace('-', '.'), 'Trade outside window')
        streak = streak + 1 if pnl < 0 else 0
        peak = max(streak, peak)
        month = close[0][:7].replace('.', '-')
        months[month] = months.get(month, Decimal(0)) + pnl
        records.append([profile, window, op[0], close[0], op[3], number(op[5]), number(op[6]),
                        number(close[6]), number(op[9]) + number(close[9]), pnl])
    res.update(profile=profile, window=window, fromServer=start, toExclusiveServer=end,
               maxConsecutiveLosses=peak, lastExitServer=ledger[-1][1][0] if ledger else None,
               netByExitMonth={k: float(v) for k, v in months.items()},
               stress14DayBlockUsd=stress_interval(start, end, records))
    return res, records


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('labs', nargs='+', type=Path)
    parser.add_argument('--windows', nargs='+', choices=WINDOWS, default=['Dec', 'JanNov', 'Full', 'First', 'Second'])
    parser.add_argument('--output', required=True, type=Path)
    parser.add_argument('--ledger', type=Path)
    args = parser.parse_args()
    require(len(set(args.windows)) == len(args.windows), 'Duplicate windows')
    runs, ledger = [], []
    for window in args.windows:
        for profile in PLANS:
            row, trades = check(args.labs, profile, window)
            runs.append(row)
            ledger.extend(trades)
    require(len({r['expertSha256'] for r in runs}) == 1, 'Different EX5 builds across runs')
    for profile in PLANS:
        require(len({r['inputsSha256'] for r in runs if r['profile'] == profile}) == 1, 'Parameter drift')
    if 'Dec' in args.windows:
        control = [t for t in ledger if t[:2] == ['Control', 'Dec']]
        evidence = HERE.parents[2] / 'docs/review/evidence/2026-12-13-s2-december.csv'
        with evidence.open(encoding='utf-8-sig') as f:
            original = list(csv.DictReader(f))
        require(len(control) == len(original) == 7, 'Control trade count changed')
        for t, o in zip(control, original):
            require(t[2:] == [o['entryServer'], o['exitServer'], o['side'], number(o['lots']),
                               number(o['entryPrice']), number(o['exitPrice']), Decimal(0), number(o['netUSD'])],
                    'Control path changed')
    if args.ledger:
        args.ledger.parent.mkdir(parents=True, exist_ok=True)
        with args.ledger.open('w', newline='', encoding='ascii') as f:
            out = csv.writer(f, lineterminator='\n')
            out.writerow(['profile','window','entryServer','exitServer','side','lots','entryPrice',
                          'exitPrice','swapUSD','netUSD'])
            out.writerows(ledger)
    result = dict(note='各窗口独立投入 10,000 USD。按券商服务器日期计算，结束日不计入。区间重叠，不可合计。0.75% 只用于研究。', runs=runs)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_bytes((json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False) + '\n').encode())
    print(f'Verified {len(runs)} runs and {len(ledger)} window-level round trips.')


if __name__ == '__main__':
    main()
