"""Verify native MT5 HTML reports against the EA summaries. No order or simulation API."""
import argparse
import csv
from decimal import Decimal
from hashlib import sha256
from html import unescape
import json
from pathlib import Path
import re

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
BUILD = ROOT / 'mql5' / 'build'
WINDOWS = {
    "2024": ("2024.01.01", "2025.01.01", '1'),
    "2025": ("2025.01.01", "2026.01.01", '1'),
    "2026": ("2026.01.01", "2026.12.01", '1'),
    "Autumn": ("2026.10.01", "2026.12.11", '4'),
    "December": ("2026.12.01", "2026.12.11", '4'),
}
MODELS = {'1': '1-minute OHLC', '4': 'Every tick based on real ticks'}
PROFILES = {'Risk': '风险版', 'Control': '原仓位对照', 'Capacity': '模拟本金敏感性测试'}


def require(ok, msg):
    if not ok:
        raise ValueError(msg)


def number(value):
    return Decimal(''.join(value.split()).replace(',', '.'))


def digest(data):
    return sha256(data).hexdigest().upper()


def cells(doc):
    for tr in re.findall(r'<tr\b[^>]*>(.*?)</tr>', doc, re.S | re.I):
        row = [unescape(re.sub(r'<[^>]+>', '', t)).strip()
               for t in re.findall(r'<t[dh]\b[^>]*>(.*?)</t[dh]>', tr, re.S | re.I)]
        if len(row) > 1:
            yield row


def verify(labs, study, version, label, *, tick_plan=None, ledger=None):
    sid = study["id"]
    if tick_plan is None:
        tag = f'GoldEA-{sid}-{version}-{label}'
        start, end, model = WINDOWS[label]
        title, overrides = PROFILES[version], {}
    else:
        tag = f'S2Tick-{version}-{label}'
        (start, end), title, overrides = tick_plan
        model = '4'
    deposit = 50000 if version == 'Capacity' else 10000
    with (BUILD / f'backtests_{tag}.csv').open(encoding='utf-8-sig', newline='') as f:
        row, = csv.DictReader(f)
    ea, tf, magic = study['ea'], study['timeframe'], str(study['magic'])
    require((row['From'], row['To'], row['Model']) == (start, end, model), tag + ' window/model')
    require((row['Status'], row['Mode'], row['EA'], row['Magic'], row['TF'], row['Symbol']) ==
            ('OK', 'TESTER', ea, magic, tf, 'XAUUSD.'), tag + ' identity')
    require(number(row['Deposit']) == deposit and row['Leverage'] == '500' and
            number(row['Floating']) == 0 and int(row['Layers']) <= 1, tag + ' sizing or inventory')
    reports = [lab / 'tx_reports' / f'{ea}_XAUUSD_{tf}_{tag}.htm' for lab in labs]
    report, = [path for path in reports if path.is_file()]
    ex5 = report.parents[1] / 'MQL5' / 'Experts' / 'TradingX' / f'{ea}.ex5'
    require(digest(ex5.read_bytes()) == row['ExpertSha256'], tag + ' wrong EX5')
    raw = report.read_bytes()
    rows = list(cells(raw.decode('utf-16')))
    fields = {r[0].rstrip(':'): r[1] for r in rows if r[0]}
    def field(en, zh):
        return fields.get(en, fields.get(zh))
    inputs = dict(r[1].split('=', 1) for r in rows if r[1].startswith('Inp') and '=' in r[1])
    risk = version != "Control"
    require(field('Expert', '专家') == ea and field('Symbol', '交易品种') == 'XAUUSD.' and
            field('Period', '期间') == f'{tf} ({start} - {end})' and field('Currency', '货币') == 'USD'
            and field('Leverage', '杠杆') == '1:500' and number(field('Initial Deposit', '初始入金')) == deposit,
            tag + ' wrong HTML')
    require(inputs['InpMagicNumber'] == magic and inputs['InpRunMode'] == '2' and
            inputs['InpGoldSessionGuard'] == str(risk).lower() and inputs['InpSizingMode'] == str(int(risk)) and
            inputs['InpAllowLiveTrading'] == 'false' and inputs['InpAllowedAccount'] == '0' and
            inputs['InpNoOvernight'] == 'true' and inputs['InpFridayFlat'] == 'true', tag + ' inputs')
    expected = json.loads((HERE / 'gold-strategies.json').read_text(encoding='utf-8'))['defaults']['inputs']
    if not risk:
        expected.update(InpSizingMode=0, InpFixedLots=0.1, InpMaxLots=0.25, InpDailyLossPct=3,
                        InpMaxDrawdownPct=30, InpSlippagePoints=30, InpMaxSpreadPoints=0, InpGoldSessionGuard=False)
    expected.update(overrides)
    expected.update(InpRunMode=2, InpMagicNumber=int(magic), InpAllocatedCapital=deposit)
    text = '\n'.join(f'{k}={str(v).lower()}' for k, v in sorted(expected.items(), key=lambda kv: kv[0].lower()))
    require(digest(text.encode()) == row['InputsSha256'], tag + ' parameter hash')
    # InputsSha256 covers explicit overrides. Also compare every compiled default
    # (signal lengths, timeframe, session, account locks) against the full preset.
    lines = (HERE / 'presets' / f'Gold-{sid}-Risk.set').read_text(encoding='ascii').splitlines()
    preset = dict(line.split('=', 1) for line in lines)
    require(len(preset) == len(lines), tag + ' duplicate preset inputs')
    if sid == 'S2' and (tick_plan is not None or 'InpS2Filter' in inputs):
        preset['InpS2Filter'] = '0'
    require(inputs.keys() == preset.keys(), tag + ' input list')
    for k, v in preset.items():
        if k in expected:
            override = expected[k]
            if version == 'Risk':
                require(v == str(override).lower() if isinstance(override, bool)
                        else number(v) == Decimal(str(override)), tag + ' preset drift ' + k)
            v = str(override).lower()
        require(inputs[k] == v or (v not in ('', 'true', 'false') and number(inputs[k]) == number(v)),
                tag + ' actual input ' + k)
    quality = field('History Quality', '质量历史')
    require(bool(re.match(r'^[0-9.,]+%', quality)), tag + ' missing data quality')
    pct = float(number(quality.split('%')[0]))
    require(pct == 100 and (model != '4' or re.search(r'real\s+ticks|真实报价|真实点价', quality, re.I)),
            tag + ' incomplete history or wrong tick model')
    trades = int(row['Trades'])
    deals = [r for r in rows if len(r) == 13 and re.fullmatch(r'\d+', r[1]) and r[3] != 'balance']
    require(len(deals) == 2 * trades and trades == int(field('Total Trades', '交易总计')), tag + ' deal count')
    pnl = []
    swap = Decimal(0)
    volume = Decimal(0)
    overnight = 0
    for entry, exit_ in zip(deals[::2], deals[1::2]):
        require(entry[2] == exit_[2] == 'XAUUSD.' and entry[4] == 'in' and exit_[4] == 'out' and
                entry[0] <= exit_[0] and {entry[3], exit_[3]} == {'buy', 'sell'} and
                number(entry[5]) == number(exit_[5]) > 0, tag + ' unmatched round trip')
        volume += number(entry[5])
        swap += number(entry[9]) + number(exit_[9])
        overnight += entry[0][:10] != exit_[0][:10]
        pnl.append(sum(number(d[i]) for d in (entry, exit_) for i in (8, 9, 10)))
        if ledger is not None:
            ledger.append((entry, exit_, pnl[-1]))
    net = sum(pnl, Decimal(0))
    require(net == number(row['Net']) == number(field('Total Net Profit', '总净盈利')), tag + ' P&L mismatch')
    wins = sum(p > 0 for p in pnl)
    gains = sum((p for p in pnl if p > 0), Decimal(0))
    losses = gains - net
    # TxCore prints one decimal for win rate, three for PF and uses 99 if there are only wins.
    pf = gains / losses if losses else Decimal(99 if gains else 0)
    rate = Decimal(100 * wins) / trades if trades else Decimal(0)
    rate_ok = (not trades and not row['WinPct']) or abs(rate - number(row['WinPct'])) <= Decimal('0.05')
    require(wins == int(row['Wins']) and rate_ok,
            tag + ' win count or rate')
    require(abs(pf - number(row['PF'])) <= Decimal('0.0005'), tag + ' profit factor')
    drawdowns = [r[5] for r in rows if len(r) >= 6 and r[4].rstrip(':') in ('相对净值亏损', 'Equity Drawdown Relative')]
    dd = float(number(drawdowns[0].split('%')[0]))
    require(not risk or (overnight == 0 and swap == 0), tag + ' overnight exposure in risk profile')
    return dict(label=title, fromUtc=start.replace('.', '-'), toUtc=end.replace('.', '-'),
                model=MODELS[model], trades=trades, netPnl=float(net), profitFactor=float(row['PF']) if trades else None,
                maxDrawdownPct=dd, winRatePct=float(row['WinPct']) if trades else None, historyQualityPct=pct,
                halted=row['Halted'] == '1', deposit=deposit, leverage=500, overnightTrades=overnight, swapUsd=float(swap),
                roundTripLots=float(volume), netAfterExtra7UsdPerLot=float(net - volume * 7),
                netWithoutBestThree=float(net - sum(sorted((p for p in pnl if p > 0), reverse=True)[:3])),
                expertSha256=row['ExpertSha256'], inputsSha256=row['InputsSha256'], htmlSha256=digest(raw))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('labs', type=Path, nargs='+', help='One or more isolated tester directories')
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--capacity', action='store_true', help='Verify only the six USD 50,000 sensitivity runs')
    args = parser.parse_args()
    result = dict(
        note='风险版按止损计量，单笔预算上限 0.25%，提前清仓。原仓位对照沿用 0.10 手基准和旧时段，曾发生跨日持仓。逐笔窗口与年度窗口有重叠，不能相加。零成交表示没有可评价样本。',
        drawdownLabel='相对净值回撤', tradesLabel='完整交易', studies=[])
    profiles = ('Risk', 'Control')
    windows = tuple(WINDOWS)
    if args.capacity:
        profiles = ('Capacity',)
        windows = ('2026', 'Autumn', 'December')
        result['note'] = '仅将模拟本金改为 50,000 USD，单笔风险预算仍为 0.25%。各窗口独立且有重叠，不能相加。'
    config = json.loads((HERE / 'gold-strategies.json').read_text(encoding='utf-8'))
    for inst in config['instances']:
        sid = inst['ea'].split('_')[1][-2:]
        study = dict(id=sid, strategyId=inst['id'], ea=inst['ea'], magic=inst['magic'], symbol=inst['symbol'] + '.',
                     timeframe=inst['tf'], title='SuperTrend 与 EMA 趋势过滤' if sid == 'S1' else 'XHS 多因子评分',
                     note='SuperTrend 翻转，EMA 50/200 过滤方向，反向翻转退出。' if sid == 'S1' else
                          '结合日线方向、市场结构和动量评分，按波动率调仓。采用规则打分，不调用外部模型。', runs=[])
        for profile in profiles:
            runs = [verify(args.labs, study, profile, label) for label in windows]
            require(len({r['inputsSha256'] for r in runs}) == 1, 'input drift')
            study['runs'].extend(runs)
        require(len({r['expertSha256'] for r in study['runs']}) == 1, 'EX5 drift')
        result['studies'].append(study)
    require(len(result['studies']) == 2, 'incomplete research catalog')
    args.output.parent.mkdir(exist_ok=True, parents=True)
    args.output.write_bytes((json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False) + '\n').encode())
    print(f'Verified 2 strategies x {len(profiles)} profiles x {len(windows)} windows.')


if __name__ == '__main__':
    main()
