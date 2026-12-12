import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createServer } from 'vite';

const root = fileURLToPath(new URL('../', import.meta.url));
const server = await createServer({ root, logLevel: 'error', optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true, hmr: false, watch: null } });
after(() => server.close());
const { PortfolioView, rankStrategies } = await server.ssrLoadModule('/src/components/operator/PortfolioWorkspace.tsx');
const { ResearchCompare } = await server.ssrLoadModule('/src/components/operator/ResearchCompare.tsx');
const { GoldEaResearch, filterGoldStudies, validGoldRun } = await server.ssrLoadModule('/src/components/library/GoldEaResearch.tsx');
const { S2TickComparison, validTickRun } = await server.ssrLoadModule('/src/components/library/S2Research.tsx');
const { BacktestArchive } = await server.ssrLoadModule('/src/components/library/BacktestArchive.tsx');
const goldFile = (await server.ssrLoadModule('/src/data/goldEaResearch.json')).default;
const { closeTarget, openTarget, createTradeBook, streamUrl, startOperatorStream, parseSnapshot, keepNewerReviews } = await server.ssrLoadModule('/src/lib/operatorStream.ts');
const { setAccessTokenProvider } = await server.ssrLoadModule('/src/lib/http.ts');
const ignore = () => {};
const data = {
  asOfUtc: '2026-12-12T00:00:00Z', currency: 'USD', complete: false, accountsComplete: true, verifiedCount: 0, totalCount: 1,
  balance: 10000, equity: 10012, totalPnl: null, realizedPnl: null, floatingPnl: null, returnPct: null,
};
const baseStrategy = {
  magic: 6001, login: 70001, name: 'Example', strategyId: 'fixture', symbol: 'XAUUSD', timeframe: 'H1',
  group: 'Restricted', server: 'Fixture', currency: 'USD', state: 'IDENTITY_MISMATCH', brokerVerified: false, accountVerified: true,
  accountBalance: 10000, accountEquity: 10012, accountPositions: [], positions: [], recentTrades: [], online: false,
  heartbeatUtc: null, brokerAsOfUtc: null, halted: null, dayBlocked: null, quotesFresh: null,
  commission: null, realizedSwap: null, openSwap: null, swap: null, fee: null, netFunding: null, closedTrades: null,
  review: { note: 'fixture-note', nextReviewDate: '2026-12-15', version: 1, updatedUtc: null },
};
function renderPortfolio(strategy, selected = null, extra = {}) {
  return renderToStaticMarkup(React.createElement(PortfolioView, {
    data: { ...data, ...extra, strategies: [strategy] }, selected, choose: ignore, research: ignore, save: ignore, reload: ignore,
  }));
}

test('unattributed money never enters strategy P&L; independently verified account equity remains visible', () => {
  const output = renderPortfolio({ ...baseStrategy, totalPnl: 6543.21 });
  assert.match(output, /\$10,012\.00/);
  assert.doesNotMatch(output, /6,543\.21/);
  assert.match(output, /部分策略盈亏尚待核对/);
});

test('account-only exposure remains visible through an identity mismatch', () => {
  const output = renderPortfolio({ ...baseStrategy,
    accountPositions: [{ positionId: 818181, lots: 0.1, side: 'LONG', symbol: 'XAUUSD', priceOpen: 2800, priceCurrent: 2812, floatingProfit: 12, swap: 0 }],
  }, 6001);
  assert.match(output, /柜台账户持仓/);
  assert.match(output, /818181/);
  assert.match(output, /\+\$12\.00/);
  assert.doesNotMatch(output, /尚无平仓记录/);
});

test('a stale EA heartbeat does not hide verified broker returns, closed position count, and ownership notes', () => {
  const s = { ...baseStrategy, state: 'STALE_HEARTBEAT', brokerVerified: true, totalPnl: 17.24, realizedPnl: 17.24,
    rolling30DayRealizedPnl: 14.03, rolling30DayFromUtc: '2026-12-11T15:00:00Z', rolling30DayToUtc: '2026-12-12T00:00:00Z',
    floatingPnl: 0, closedTrades: 3, swap: -1.25, realizedSwap: -0.25, openSwap: -1 };
  const output = renderPortfolio(s, 6001);
  assert.match(output, /心跳过期/);
  assert.match(output, /\+\$17\.24/);
  assert.match(output, /累计库存费/);
  assert.match(output, /\+\$14\.03/);
  assert.match(output, /2026-12-11 15:00:00/);
  assert.match(output, /fixture-note/);
  assert.match(output, /2026-12-15/);
});

test('research comparison rejects superseded binaries and different sizing in the same window', () => {
  const client = new QueryClient();
  const run = { strategyId: 'tx-ema-cross', engine: 'TESTER', model: '1-minute OHLC', deposit: 10000, leverage: 500,
    fromUtc: '2026-01-01', toUtc: '2026-12-01', trades: 3, equityReturnPct: -0.2246,
    expertSha256: '74e8b51cb42c5a05e097914147f7998a3265fe0b678a1a16b1668832ee6c50c3',
    inputsSha256: 'c43e2b80f7949812ce4705f5b5a7ef6a6acbfdd54a215d14d0654236335939a8' };
  const group = { magic: 20263010, ea: 'TX_EmaCross_EA', strategyId: 'tx-ema-cross', timeframe: 'H1', symbol: 'XAUUSD' };
  const study = { id: group.strategyId, magic: group.magic, title: 'EMA', symbol: group.symbol, timeframe: group.timeframe,
    deposit: run.deposit, leverage: run.leverage, expert: run.expertSha256, inputs: run.inputsSha256, benchmark: true };
  const fx = { ...study, id: 'fx', magic: 991, title: 'FX', symbol: 'EURJPY', timeframe: 'H4', benchmark: false };
  client.setQueryData(['library-archive'], { rejectedRows: 0, studies: [study, fx],
    correlation: { fromDate: '2025-01-01', throughDate: '2026-11-30', note: '样本有缺口', pairs: [
      { left: study.magic, right: fx.magic, activeDays: 201, mtmRho: -0.1234, overlapPctUnion: 5.33 },
      { left: study.magic, right: 999, activeDays: 99, mtmRho: 0.9876, overlapPctUnion: 8.01 }] },
    groups: [
    { ...group, runs: [{ ...run, inputsSha256: 'e'.repeat(64), equityReturnPct: 88 }] },
    { ...group, symbol: 'XAUUSD.', runs: [run, { ...run, expertSha256: 'c'.repeat(64), equityReturnPct: 99 }] },
    { strategyId: fx.id, magic: fx.magic, timeframe: fx.timeframe, symbol: fx.symbol, runs: [
        { ...run, strategyId: fx.id, equityReturnPct: 3.14, maxDrawdownPct: 1.23, historyQualityPct: 97 },
        { ...run, strategyId: fx.id, model: 'Every tick based on real ticks', trades: 0, netPnl: 0, endFloatingPnl: 0,
          equityReturnPct: 0, maxDrawdownPct: 0 },
        { ...run, strategyId: fx.id, leverage: 100, equityReturnPct: 99 },
        { ...run, strategyId: '', equityReturnPct: 77 }] },
  ] });
  const view = renderToStaticMarkup(React.createElement(QueryClientProvider, { client }, React.createElement(ResearchCompare, { open: ignore })));
  assert.match(view, /-0\.22%/);
  assert.match(view, /离线基准/);
  assert.match(view, /EURJPY · H4/);
  assert.match(view, /3\.14%/);
  assert.match(view, /EA 最大回撤 1\.23%/);
  assert.match(view, /历史质量 97%/);
  assert.match(view, /无平仓样本/);
  assert.match(view, /201 天/);
  assert.match(view, /-0\.1234/);
  assert.match(view, /5\.33%/);
  assert.match(view, /样本有缺口/);
  assert.doesNotMatch(view, /0\.9876/);
  assert.doesNotMatch(view, /77\.00%|88\.00%|99\.00%/);
  client.clear();
});

test('sorts broker P&L and drawdown independently, keeping unverified or unavailable values last', () => {
  const a = { ...baseStrategy, brokerVerified: true, totalPnl: -100, returnPct: null, drawdown: { maxPct: 4 } };
  const b = { ...a, totalPnl: 120, returnPct: 1.2, drawdown: { maxPct: 2 } };
  const unknown = { ...baseStrategy, totalPnl: 1000, drawdown: { maxPct: 7 } };
  const rows = [unknown, b, a];
  assert.deepEqual(rankStrategies(rows, 'totalPnl', true), [b, a, unknown]);
  assert.deepEqual(rankStrategies(rows, 'maxPct', true), [a, b, unknown]);
  assert.deepEqual(rankStrategies(rows, 'maxPct', false), [b, a, unknown]);
  assert.equal(rankStrategies(rows, 'returnPct', false)[0], b);
  assert.equal(rows[0], unknown);
});

const goldWindow = {
  fromUtc: '2024-01-01', toUtc: '2025-01-01', label: '风险版', model: 'Every tick based on real ticks',
  profitFactor: 1.002, trades: 32, netPnl: 12.34, maxDrawdownPct: 4.67, historyQualityPct: 96,
  overnightTrades: 0, swapUsd: 0,
  expertSha256: '2'.repeat(64), inputsSha256: 'a'.repeat(64),
};
const goldFixture = { tradesLabel: '平仓笔数', drawdownLabel: '相对净值回撤', studies: [
  { id: 'S1', title: '研究一', symbol: 'XAUUSD.', ea: 'Gold_Test', timeframe: 'M15', magic: 123, runs: [goldWindow,
    { ...goldWindow, label: '原仓位对照', inputsSha256: 'b'.repeat(64), profitFactor: 0.923, netPnl: -456.7, halted: true,
      overnightTrades: 3, swapUsd: -5.78 }] },
  { id: 'S2', title: '研究二', symbol: 'XAUUSD.', timeframe: 'H1', runs: [
    { ...goldWindow, trades: 0, profitFactor: null, historyQualityPct: null, netPnl: 0, maxDrawdownPct: 0 }] },
] };

test('gold research keeps sizing variants, losses and fingerprints separate, without trading controls', () => {
  const view = renderToStaticMarkup(React.createElement(GoldEaResearch, { data: goldFixture }));
  assert.match(view, /黄金 EA 研究回测/);
  assert.match(view, /结果不计入组合业绩/);
  assert.match(view, /部分区间重叠，请勿合计/);
  assert.match(view, /跨日 0 笔/);
  assert.match(view, /class="op-badge is-warn">跨日 3 笔/);
  assert.match(view, /隔夜费 -\$5\.78/);
  assert.match(view, /风险版/);
  assert.match(view, /原仓位对照/);
  assert.match(view, /2024-01-01 至 2025-01-01/);
  assert.match(view, /真实逐笔报价/);
  assert.match(view, /平仓笔数/);
  assert.match(view, /相对净值回撤/);
  assert.match(view, /4\.67%/);
  assert.match(view, /96%/);
  assert.match(view, /\+\$12\.34/);
  assert.match(view, /-\$456\.70/);
  assert.match(view, /1\.002/);
  assert.match(view, /0\.923/);
  assert.match(view, /触发熔断/);
  assert.match(view, /无交易样本/);
  assert.match(view, /EX5 2{64}/);
  assert.match(view, /Inputs a{64}/);
  assert.match(view, /Inputs b{64}/);
  assert.doesNotMatch(view, /<button|<form|生产账户|实时交易|虚拟资金|NaN|Infinity/);
  assert.deepEqual(filterGoldStudies(goldFixture, ['黄金', 'm15']), [goldFixture.studies[0]]);
  assert.deepEqual(filterGoldStudies(goldFixture, ['s2', 'xauusd']), [goldFixture.studies[1]]);
  assert.deepEqual(filterGoldStudies(goldFixture, ['20263230']), []);
  assert.equal(renderToStaticMarkup(React.createElement(GoldEaResearch, { data: { studies: [] } })), '');
});

test('gold research hides invalid intervals, metrics or untraceable builds instead of using zeros', () => {
  for (const bad of [
    { toUtc: goldWindow.fromUtc }, { fromUtc: 'invalid' }, { historyQualityPct: 101 }, { model: '' },
    { overnightTrades: -1 }, { swapUsd: NaN },
    { maxDrawdownPct: -1 }, { trades: 1.25 }, { profitFactor: -0.1 }, { netPnl: NaN },
    { inputsSha256: '' }, { expertSha256: 'not-a-hash' }, { htmlSha256: '?' },
  ]) assert.equal(validGoldRun({ ...goldWindow, ...bad }), false);
  const study = { ...goldFixture.studies[0], runs: [{ ...goldWindow, expertSha256: '' }] };
  const view = renderToStaticMarkup(React.createElement(GoldEaResearch, { data: { studies: [study] } }));
  assert.match(view, /1 份报告未通过/);
  assert.doesNotMatch(view, /12\.34|1\.002/);
});

test('S2 December trades match the standalone report and agent log evidence, separate from the October run', async () => {
  const { reportSHA256, trades } = (await server.ssrLoadModule('/src/data/s2December.json')).default;
  const [header, ...rows] = readFileSync(new URL('../../../docs/review/evidence/2026-12-13-s2-december.csv', import.meta.url), 'utf8').trim().split(/\r?\n/);
  const fields = header.split(',');
  assert.equal(rows.length, 7);
  assert.equal(trades.length, rows.length);
  rows.forEach((row, i) => {
    const values = row.split(',');
    assert.equal(values[fields.indexOf('reportSHA256')], reportSHA256);
    for (const [key, value] of Object.entries(trades[i])) {
      const raw = values[fields.indexOf(key)];
      assert.equal(value, typeof value === 'number' ? Number(raw) : raw, key);
    }
  });
  const study = goldFile.studies.find(s => s.id === 'S2');
  const report = study.runs.find(r => r.htmlSha256 === reportSHA256);
  assert.equal(report.trades, trades.length);
  assert.equal(Math.round(report.netPnl * 100), trades.reduce((sum, t) => sum + Math.round(t.netUSD * 100), 0));
  const render = runs => renderToStaticMarkup(React.createElement(GoldEaResearch, { data: { studies: [{ ...study, runs }] } }));
  const view = render(study.runs);
  assert.match(view, /连续亏损 7 笔.*-\$1,961\.88.*-19\.62%.*20\.88%/);
  assert.match(view, /6 笔止损合计 -\$1,893\.07/);
  assert.match(view, /日线下行.*1\.50.*0\.15 手.*392\.25/);
  assert.match(view, /空方评分达到 65 分，触发 REV_S/);
  assert.match(view, /11 笔，2 胜 9 负.*-\$2,234\.06/);
  assert.equal(view.match(/拦截 \d{2}:\d{2}:\d{2}/g)?.length, 4);
  assert.doesNotMatch(render([]), /逐笔诊断|连续亏损 7 笔/);
});

test('S2 tick comparisons show one period at a time and never treat zero trades as a return', () => {
  const dec = { ...goldWindow, profile: 'Control', deposit: 10000, leverage: 500, halted: false, label: '独立原仓位', window: 'Dec', fromServer: '2026-12-01',
    toExclusiveServer: '2026-12-11', lastExitServer: '2026.12.09 21:00:08', maxConsecutiveLosses: 7,
    netAfterExtra7UsdPerLot: -1966.99, netPnl: -1961.88, maxDrawdownPct: 20.88, trades: 7, profitFactor: 0, htmlSha256: 'c'.repeat(64) };
  const year = { ...dec, window: 'JanNov', fromServer: '2026-01-02', toExclusiveServer: '2026-12-01',
    lastExitServer: '2026.11.09 09:00:00', halted: true, label: '跨期对照', htmlSha256: 'd'.repeat(64) };
  const empty = { ...dec, profile: 'Risk', label: '空窗口', trades: 0, maxConsecutiveLosses: 0, netPnl: 0,
    netAfterExtra7UsdPerLot: 0, profitFactor: null, maxDrawdownPct: 0, lastExitServer: null, htmlSha256: 'e'.repeat(64) };
  const view = renderToStaticMarkup(React.createElement(S2TickComparison, { runs: [year, dec, empty] }));
  assert.match(view, /独立原仓位.*-19\.62%.*20\.88%.*-0\.94.*-\$1,966\.99/);
  assert.match(view, /2026-01-02 至 2026-12-01/);
  assert.match(view, /无交易样本/);
  assert.doesNotMatch(view, /跨期对照|触发总回撤停机|\$0\.00|NaN|Infinity/);
  const halted = renderToStaticMarkup(React.createElement(S2TickComparison, { runs: [year] }));
  assert.match(halted, /2026\.11\.09 09:00:00.*触发总回撤停机/);
  for (const invalid of [{ deposit: 50000 }, { model: '1-minute OHLC' }, { htmlSha256: '' }, { lastExitServer: dec.toExclusiveServer }, { maxConsecutiveLosses: 8 },
    { netAfterExtra7UsdPerLot: NaN }, { maxDrawdownPct: -1 }]) assert.equal(validTickRun({ ...dec, ...invalid }), false);
});

test('all published S2 tick windows have traceable and distinct runs', async () => {
  const { runs } = (await server.ssrLoadModule('/src/data/s2Ticks.json')).default;
  assert.equal(runs.length, 35);
  assert.equal(new Set(runs.map(r => r.expertSha256)).size, 1);
  assert.equal(new Set(runs.map(r => r.inputsSha256)).size, 7);
  assert.equal(new Set(runs.map(r => [r.fromServer, r.toExclusiveServer, r.profile].join('|'))).size, runs.length);
  for (const window of ['Dec', 'JanNov', 'Full', 'First', 'Second']) {
    assert.equal(runs.filter(r => r.window === window).length, 7);
  }
  const control = runs.find(r => r.window === 'Dec' && r.profile === 'Control');
  assert.deepEqual([control.trades, control.netPnl, control.maxDrawdownPct], [7, -1961.88, 20.88]);
  assert.equal(runs.find(r => r.window === 'Second' && r.profile === 'Control').halted, true);
  for (const run of runs) {
    assert.ok(validTickRun(run), `${run.window} / ${run.profile}`);
    const view = renderToStaticMarkup(React.createElement(S2TickComparison, { runs: [run] }));
    for (const sha of [run.expertSha256, run.inputsSha256, run.htmlSha256]) assert.ok(view.includes(sha));
    assert.doesNotMatch(view, /NaN|Infinity/);
  }
});

test('published gold runs are traceable and never merged into API archive counts or strategy pages', () => {
  const client = new QueryClient();
  const render = initialSearch => renderToStaticMarkup(React.createElement(QueryClientProvider, { client },
    React.createElement(BacktestArchive, { initialSearch })));
  try {
    assert.deepEqual(goldFile.studies.map(s => s.id).sort(), ['S1', 'S2']);
    for (const study of goldFile.studies) {
      assert.match(study.symbol, /^XAUUSD(?:\..*)?$/);
      assert.equal(study.runs.length, 10);
      assert.ok(study.runs.every(validGoldRun));
      assert.equal(new Set(study.runs.map(r => r.expertSha256)).size, 1);
      assert.equal(new Set(study.runs.map(r => r.inputsSha256)).size, 2);
      assert.equal(new Set(study.runs.map(r => [r.fromUtc, r.toUtc, r.model, r.inputsSha256].join('|'))).size, 10);
      const view = render(study.id);
      assert.match(view, /黄金 EA 研究回测/);
      assert.doesNotMatch(view, /损益敏感性|虚拟资金|生产账户|核对开仓|确认平仓/);
      for (const run of study.runs) assert.ok(view.includes(run.htmlSha256));
      assert.match(view, /正在加载常规回测档案/);
    }
    const archive = { groups: [{ magic: 20263230, strategyId: 'existing', ea: 'ExistingEA', symbol: 'XAUUSD', timeframe: 'H1', runs: [] },
      { magic: 20262101, strategyId: 'gold-s1-supertrend-ema', ea: 'TX_GoldS1_EA', symbol: 'XAUUSD', timeframe: 'M30', runs: [] }],
      rejectedRows: 0 };
    client.setQueryData(['library-archive'], archive);
    const all = render('');
    assert.match(all, /常规档案 · 2 组策略配置 · 0 份报告/);
    assert.match(all, /历史归档/);
    assert.match(all, /黄金 EA 研究回测/);
    assert.doesNotMatch(render('20263230'), /黄金 EA 研究回测/);
    assert.doesNotMatch(render('s1'), /没有匹配的研究记录|ExistingEA|逐笔诊断|S2 版本对比/);
    assert.match(render('20262102'), /S2 12 月独立窗口逐笔诊断/);
    assert.doesNotMatch(renderPortfolio(baseStrategy, 6001), /黄金 EA 研究回测/);
    assert.deepEqual(client.getQueryData(['library-archive']), archive);
  } finally { client.clear(); }
});

test('sampled risk is distinct from EA self-report and stays blank for incomplete portfolios', () => {
  const drawdown = { sinceUtc: data.asOfUtc, asOfUtc: data.asOfUtc, peakEquity: 10200, samples: 10, currentPct: 1.21, maxPct: 3.45, longestGapSeconds: 200 };
  const strategy = { ...baseStrategy, brokerVerified: true, online: true, state: 'VERIFIED', drawdown,
    eaDrawdown: { peakEquity: 11000, currentPct: 8.44, maxPct: 9.76 } };
  const detail = renderPortfolio(strategy, 6001);
  assert.match(detail, /1\.21%/);
  assert.match(detail, /3\.45%/);
  assert.match(detail, /8\.44% \/ 9\.76%/);
  assert.match(detail, /最长采样间隔 4 分钟/);
  const invalid = renderPortfolio({ ...strategy, brokerVerified: false }, null, { drawdown });
  assert.doesNotMatch(invalid, /1\.21%|3\.45%|8\.44%/);
});

const streamBook = { ...data, strategies: [baseStrategy] };
const tick = { magic: 6001, symbol: 'XAUUSD', bid: 3084.25, ask: 3084.47, digits: 2, timeUtc: data.asOfUtc, fresh: true };
const snapshot = { type: 'snapshot', seq: 1, asOfUtc: data.asOfUtc, portfolio: streamBook, quotes: [tick] };

test('WebSocket origin uses encrypted transport and rejects credentials in URLs', () => {
  const base = 'https://desk.example';
  assert.equal(streamUrl(base, 'https://api.example/api/operator/stream'), 'wss://api.example/api/operator/stream');
  assert.equal(streamUrl('http://localhost:5173', '/api/operator/stream'), 'ws://localhost:5173/api/operator/stream');
  for (const path of ['http://api.example/private', 'https://a:b@api.example', '/api/operator/stream?token=unsafe', '/api/operator/stream#unsafe'])
    assert.throws(() => streamUrl(base, path));
});

test('invalid or foreign prices cannot replace or hide a valid position snapshot', () => {
  for (const bad of [undefined, '', 'broken', '{}', '{"type":"snapshot","seq":99}', JSON.stringify({ ...snapshot, seq: -1 })])
    assert.equal(parseSnapshot(bad), null);
  const quotes = [tick, { ...tick, symbol: 'XAUUSD.' }, { ...tick, magic: 8001 }, { ...tick, ask: 10 },
    { ...tick, bid: 0 }, { ...tick, timeUtc: 'invalid' }, { ...tick, fresh: 'false' }];
  const parsed = parseSnapshot(JSON.stringify({ ...snapshot, quotes }));
  assert.deepEqual(parsed.quotes, [tick]);
  assert.deepEqual(parsed.portfolio, streamBook);
  const newReview = { ...baseStrategy.review, version: 3, bindingId: 'book-1' };
  const old = { ...data, strategies: [{ ...baseStrategy, review: newReview }] };
  const next = { ...data, strategies: [{ ...baseStrategy, review: { ...newReview, version: 1 } }] };
  assert.equal(keepNewerReviews(next, old).strategies[0].review.version, 3);
  assert.equal(keepNewerReviews(streamBook, old).strategies[0].review.version, 1);
});

test('quote status is independent from connection status and holds lossless position IDs', () => {
  function render(mode, fresh) {
    return renderToStaticMarkup(React.createElement(PortfolioView, {
      data: { ...data, strategies: [{ ...baseStrategy, accountPositions: [{ positionId: 9007199254740992,
        positionTicket: '9007199254740993', symbol: 'XAUUSD', side: 'LONG', lots: 0.1 }] }] },
      selected: 6001, choose: ignore, research: ignore, save: ignore, reload: ignore, stream: { mode, frame: { ...snapshot, quotes: [{ ...tick, fresh }] } },
    }));
  }
  const valid = render('live', true);
  assert.match(valid, /3084\.25/);
  assert.match(valid, /3084\.47/);
  assert.match(valid, /9007199254740993/);
  assert.doesNotMatch(valid, /9007199254740992/);
  assert.match(valid, /整户持仓 1 笔/);
  assert.match(valid, /报价有效/);
  const stale = render('live', false);
  assert.match(stale, /报价已过期/);
  const fallback = render('fallback', true);
  assert.match(fallback, /推送中断/);
  assert.doesNotMatch(fallback, /3084\.25|3084\.47|报价有效/);
});

test('auth before data, reconnect after silence, resync position deletions, refuse old socket frames and stop on revoked roles', async () => {
  const oldSocket = globalThis.WebSocket;
  const oldWindow = globalThis.window, oldDocument = globalThis.document;
  const timers = new Map(), sockets = [], frames = [];
  let fallback = 0, denied = 0, id = 0, token = 'fake-1';
  class FakeSocket {
    constructor(url) { this.url = url; sockets.push(this); }
    send(message) { this.auth = JSON.parse(message); }
    close() { this.closed = true; }
    receive(message) { this.onmessage({ data: JSON.stringify(message) }); }
  }
  globalThis.WebSocket = FakeSocket;
  globalThis.window = { location: { origin: 'https://desk.example' }, addEventListener: ignore, removeEventListener: ignore,
    setTimeout(fn, delay) { timers.set(++id, { fn, delay }); return id; },
    clearTimeout(key) { timers.delete(key); } };
  globalThis.document = { addEventListener: ignore, removeEventListener: ignore };
  const turn = () => new Promise(resolve => setImmediate(resolve));
  const fire = async (min, max) => {
    assert.equal(timers.size, 1);
    const [key, { fn, delay }] = Array.from(timers)[0];
    assert.ok(delay >= min && delay <= max);
    timers.delete(key);
    fn();
    await turn();
  };
  setAccessTokenProvider(() => token);
  const { stop } = startOperatorStream({ snapshot: (frame, first) => frames.push([frame, first]), fallback: () => fallback++, denied: () => denied++ });
  try {
    await turn();
    const first = sockets[0];
    assert.doesNotMatch(first.url, /fake-1|[?#]/);
    first.onopen();
    assert.deepEqual(first.auth, { type: 'auth', token: 'fake-1' });
    first.receive({ ...snapshot, seq: 5, portfolio: { ...data, strategies: [{ ...baseStrategy, positions: [{ positionId: 7 }] }] } });
    first.receive({ ...snapshot, seq: 5 });
    first.receive({ ...snapshot, seq: 4 });
    assert.equal(frames.length, 1);
    first.receive({ ...snapshot, seq: 6 });
    assert.equal(frames[1][0].portfolio.strategies[0].positions.length, 0);
    assert.equal(frames[1][1], false);
    await fire(12000, 12000);
    assert.equal(fallback, 1);
    assert.equal(first.closed, true);
    token = 'fake-2';
    await fire(500, 750);
    const second = sockets[1];
    second.onopen();
    assert.equal(second.auth.token, 'fake-2');
    first.receive({ ...snapshot, seq: 88 });
    second.receive(snapshot);
    assert.equal(frames.length, 3);
    assert.equal(frames[2][1], true);
    second.onclose({ code: 4403 });
    assert.equal(denied, 1);
    assert.equal(timers.size, 0);
    second.receive({ ...snapshot, seq: 2 });
    assert.equal(frames.length, 3);
  } finally {
    stop();
    setAccessTokenProvider(() => null);
    globalThis.WebSocket = oldSocket;
    globalThis.window = oldWindow;
    globalThis.document = oldDocument;
  }
});

function liveHolding() {
  const now = new Date().toISOString();
  const p = { positionTicket: '9007199254740993', login: baseStrategy.login, magicNumber: baseStrategy.magic,
    symbol: baseStrategy.symbol, lots: 0.06, side: 'SHORT' };
  const row = { ...baseStrategy, state: 'VERIFIED', brokerVerified: true, online: true, brokerAsOfUtc: now, heartbeatUtc: now, executionStatus: 'ACTIVE',
    review: { ...baseStrategy.review, bindingId: 'verified-binding' }, positions: [p], accountPositions: [p] };
  const frame = { ...snapshot, asOfUtc: now, portfolio: { ...data, asOfUtc: now, strategies: [row] },
    closeEnabled: true, quotes: [{ ...tick, timeUtc: now }] };
  const target = closeTarget(frame, row, p, Date.now());
  return { p, row, frame, target };
}

test('ticket close needs fresh live permission, exact binding/side and an unambiguous broker ticket', () => {
  const { p, row, frame, target } = liveHolding();
  assert.equal(target.positionTicket, '9007199254740993');
  const now = Date.now();
  for (const invalid of [
    { closeEnabled: false }, { closeEnabled: 'true' }, { closeEnabled: undefined }, { quotes: [] },
    { quotes: [tick, tick] }, { quotes: [{ ...frame.quotes[0], fresh: false }] },
    { quotes: [{ ...frame.quotes[0], timeUtc: new Date(now - 6000).toISOString() }] },
    { asOfUtc: new Date(now - 6000).toISOString() },
  ]) assert.equal(closeTarget({ ...frame, ...invalid }, row, p, now), null);
  for (const bad of [{ online: false }, { brokerVerified: false }, { state: 'IDENTITY_MISMATCH' }, { positions: [p, p] },
    { heartbeatUtc: null }, { executionStatus: 'ALGO_DISABLED' }, { accountPositions: [{ ...p, lots: 1 }] },
    { accountVerified: false }, { review: null }, { brokerAsOfUtc: new Date(now - 11000).toISOString() }])
    assert.equal(closeTarget(frame, { ...row, ...bad }, p, now), null);
  for (const bad of [{ login: 1 }, { magicNumber: 0 }, { symbol: 'OTHER' }, { lots: 0 }, { side: 'BUY' }, { positionTicket: 10 },
    { positionTicket: '18446744073709551616' }, { positionTicket: '1.0' }]) {
    const badPosition = { ...p, ...bad };
    assert.equal(closeTarget(frame, { ...row, positions: [badPosition] }, badPosition, now), null);
  }
  const render = (stream) => renderToStaticMarkup(React.createElement(PortfolioView, {
    data: frame.portfolio, selected: row.magic, choose: ignore, research: ignore, save: ignore,
    reload: ignore, stream, execute: { close: ignore, receipt: null, book: createTradeBook() },
  }));
  assert.match(render({ mode: 'live', frame }), />平仓<\/button>/);
  assert.doesNotMatch(render({ mode: 'live', frame: { ...frame, closeEnabled: false } }), />平仓<\/button>/);
  assert.doesNotMatch(render({ mode: 'fallback' }), />平仓<\/button>/);
});

function liveEmpty() {
  const base = liveHolding();
  const row = { ...base.row, halted: false, dayBlocked: false, quotesFresh: true, positions: [], accountPositions: [] };
  const frame = { ...base.frame, openEnabled: true, portfolio: { ...base.frame.portfolio, strategies: [row] } };
  const long = { side: 'LONG', lots: 0.06, stopLoss: 3080, takeProfit: 3096 };
  const short = { side: 'SHORT', lots: 0.06, stopLoss: 3087, takeProfit: 3075 };
  return { row, frame, long, short, base };
}

test('open requires a fresh flat binding, both EA risk checks and the specific opening permission', () => {
  const { row, frame, long, short, base } = liveEmpty();
  const now = Date.now();
  const buy = openTarget({ ...frame, closeEnabled: false }, row, long, now);
  assert.deepEqual(buy, { ...long, price: tick.ask, magic: row.magic, login: row.login, symbol: row.symbol, bindingId: row.review.bindingId });
  assert.equal(openTarget(frame, row, short, now).price, tick.bid);
  for (const invalid of [
    { openEnabled: false }, { openEnabled: undefined }, { openEnabled: 'true' }, { quotes: [] },
    { quotes: [...frame.quotes, ...frame.quotes] }, { quotes: [{ ...frame.quotes[0], fresh: false }] },
    { quotes: [{ ...frame.quotes[0], digits: null }] }, { quotes: [{ ...frame.quotes[0], digits: 1 }] },
    { quotes: [{ ...frame.quotes[0], timeUtc: new Date(now - 5001).toISOString() }] },
    { quotes: [{ ...frame.quotes[0], symbol: 'OTHER' }] }, { asOfUtc: new Date(now - 5001).toISOString() },
  ]) assert.equal(typeof openTarget({ ...frame, ...invalid }, row, long, now), 'string');
  for (const bad of [
    { halted: true }, { dayBlocked: true }, { halted: null }, { dayBlocked: null }, { quotesFresh: false },
    { positions: [base.p] }, { accountPositions: [base.p] }, { state: 'UNRECONCILED' }, { executionStatus: 'OUTSIDE_WINDOW' },
    { executionStatus: 'ALGO_DISABLED' }, { online: false }, { brokerVerified: false }, { accountVerified: false },
    { review: null }, { heartbeatUtc: new Date(now - 30001).toISOString() }, { brokerAsOfUtc: new Date(now - 10001).toISOString() },
  ]) assert.equal(typeof openTarget(frame, { ...row, ...bad }, long, now), 'string');
  // Intraday entry locks must not prevent an independently authorised exit.
  assert.deepEqual(closeTarget(base.frame, { ...base.row, halted: true, dayBlocked: true, executionStatus: 'HALTED' }, base.p, now), base.target);
});

test('opening prices are exact, directional, outside the spread and above 1:1 gross reward/risk', () => {
  const { row, frame, long, short } = liveEmpty();
  for (const order of [long, short]) {
    for (const bad of [
      { side: 'BUY' }, { side: null }, { lots: NaN }, { lots: 0 }, { lots: -2 }, { lots: '0.01' }, { lots: 0.000000001 },
      { stopLoss: 0 }, { stopLoss: null }, { stopLoss: 3084.3 }, { takeProfit: Infinity }, { takeProfit: 0 },
      { takeProfit: 3084.3 }, { stopLoss: order.takeProfit }, { takeProfit: order.stopLoss }, { stopLoss: order.stopLoss + 0.001 },
      { takeProfit: order.side === 'LONG' ? 3088.94 : 3081.5 },
    ]) assert.equal(typeof openTarget(frame, row, { ...order, ...bad }, Date.now()), 'string', JSON.stringify(bad));
  }
});

test('entry panel has no preset side or lots, disables trading on stale prices and vanishes on REST fallback', () => {
  const { row, frame } = liveEmpty();
  const render = (stream) => renderToStaticMarkup(React.createElement(PortfolioView, {
    data: frame.portfolio, selected: row.magic, choose: ignore, research: ignore, save: ignore,
    reload: ignore, stream, execute: { open: ignore, close: ignore, receipt: null, book: createTradeBook() },
  }));
  const view = render({ mode: 'live', frame });
  assert.match(view, /市价开仓/);
  assert.match(view, /买入做多/);
  assert.match(view, /卖出做空/);
  assert.match(view, /止损价 SL/);
  assert.match(view, /止盈价 TP/);
  assert.match(view, /主动交易计入策略业绩/);
  assert.doesNotMatch(view, /aria-pressed="true"|确认买入开仓|确认卖出开仓/);
  assert.equal(view.match(/inputMode="decimal"[^>]+value=""/g)?.length, 3);
  const stale = render({ mode: 'live', frame: { ...frame, quotes: [{ ...frame.quotes[0], fresh: false }] } });
  assert.match(stale, /<fieldset[^>]+disabled/);
  assert.match(stale, /等待有效的实时买卖报价/);
  const fallback = render({ mode: 'fallback' });
  assert.match(fallback, /当前只读/);
  assert.doesNotMatch(fallback, /买入做多|卖出做空|核对开仓/);
});

async function withTradeStream(run) {
  const oldSocket = globalThis.WebSocket, oldWindow = globalThis.window, oldDocument = globalThis.document;
  const sockets = [], receipts = [], frames = [], calls = [], timers = new Map();
  let id = 0;
  class FakeSocket {
    static OPEN = 1;
    readyState = 1;
    constructor() { sockets.push(this); }
    send(data) { frames.push(JSON.parse(data)); }
    close() { this.readyState = 3; }
    receive(message) { this.onmessage({ data: JSON.stringify(message) }); }
  }
  globalThis.WebSocket = FakeSocket;
  globalThis.window = { location: { origin: 'https://desk.example' }, addEventListener: ignore, removeEventListener: ignore,
    setTimeout(fn, delay) { timers.set(++id, { fn, delay }); return id; },
    clearTimeout(key) { timers.delete(key); } };
  globalThis.document = { addEventListener: ignore, removeEventListener: ignore };
  setAccessTokenProvider(renew => { calls.push(renew); return 'dummy'; });
  const listener = { snapshot: ignore, receipt: r => receipts.push(r), fallback: ignore, renewing: ignore, denied: ignore };
  const book = createTradeBook();
  let stream = startOperatorStream(listener, book);
  const turn = () => new Promise(resolve => setImmediate(resolve));
  const restart = () => {
    stream.stop();
    stream = startOperatorStream(listener, book);
    return stream;
  };
  try {
    await turn();
    await run({ stream, sockets, frames, receipts, timers, calls, turn, book, restart });
  } finally {
    stream.stop();
    setAccessTokenProvider(() => null);
    globalThis.WebSocket = oldSocket;
    globalThis.window = oldWindow;
    globalThis.document = oldDocument;
  }
}

test('close is sent only once with exact ticket, receipts correlated, and disconnect never replays orders', () =>
  withTradeStream(async ({ stream, sockets, frames, receipts, timers, calls, turn, book, restart }) => {
    const { frame, target, row, p } = liveHolding();
    const socket = sockets[0];
    socket.onopen();
    assert.equal(stream.close(target), false);
    socket.receive(frame);
    assert.equal(stream.close({ ...target, lots: 0.05 }), false);
    assert.equal(stream.close({ ...target, bindingId: 'old' }), false);
    assert.equal(stream.close(target), true);
    assert.equal(stream.close(target), false);
    const command = frames[1];
    assert.deepEqual(command, { type: 'close', requestId: command.requestId, magic: row.magic, bindingId: 'verified-binding',
      positionTicket: p.positionTicket, lots: p.lots, side: p.side, issuedUtc: command.issuedUtc });
    assert.match(command.requestId, /^[a-f0-9-]{36}$/i);
    assert.ok(Number.isFinite(Date.parse(command.issuedUtc)));
    const receipt = { type: 'execution', requestId: command.requestId, status: 'PENDING', reason: 'pending' };
    socket.receive({ ...receipt, requestId: 'another', status: 'CLOSED' });
    assert.equal(receipts.length, 1);
    socket.receive(receipt);
    assert.equal(receipts.at(-1).status, 'PENDING');
    socket.receive({ ...receipt, status: 'REJECTED' });
    assert.equal(receipts.at(-1).status, 'REJECTED');
    assert.equal(stream.close(target), false);
    const clock = Date.now;
    try {
      Date.now = () => clock() + 2500;
      assert.equal(stream.close(target), true);
    } finally { Date.now = clock; }
    socket.onclose({ code: 4401 });
    assert.equal(receipts.at(-1).status, 'UNKNOWN');
    await turn();
    assert.deepEqual(calls, [false, true]);
    const replacement = sockets[1];
    replacement.onopen();
    replacement.receive(frame);
    assert.equal(stream.close(target), false);
    assert.equal(frames.filter(x => x.type === 'close').length, 2);
    assert.equal(Array.from(timers.values()).some(x => x.delay === 15_000), false);
    stream = restart();
    await turn();
    sockets[2].onopen();
    const partial = { ...p, lots: 0.04 };
    sockets[2].receive({ ...frame, portfolio: { ...frame.portfolio, strategies: [{ ...row, positions: [partial], accountPositions: [partial] }] } });
    assert.equal(stream.close({ ...target, lots: 0.04 }), false);
    assert.equal(book.last.status, 'UNKNOWN');
    assert.equal(frames.filter(x => x.type === 'close').length, 2);
    const next = { ...partial, positionTicket: '97234' };
    sockets[2].receive({ ...frame, seq: 2, portfolio: { ...frame.portfolio, strategies: [{ ...row, positions: [next], accountPositions: [next] }] } });
    assert.equal(stream.close({ ...target, positionTicket: '97234', lots: 0.04 }), true);
    const last = frames.at(-1);
    const timeout = [...timers.values()].find(t => t.delay === 15_000);
    timeout.fn();
    assert.equal(book.last.status, 'UNKNOWN');
    sockets[2].receive({ ...receipt, requestId: last.requestId, status: 'CLOSED', reason: 'verified' });
    assert.equal(book.last.status, 'CLOSED');
    assert.equal(frames.filter(x => x.type === 'close').length, 3);
  }));

test('market orders send only the exact WSS protocol and wait for matching broker evidence before re-entry', () =>
  withTradeStream(async ({ stream, sockets, frames, receipts, book, turn }) => {
    const { frame, row, short, long, base } = liveEmpty();
    const target = openTarget(frame, row, short, Date.now());
    const socket = sockets[0];
    socket.onopen();
    assert.equal(stream.open(target), false);
    socket.receive(frame);
    for (const bad of [{ login: 9 }, { bindingId: 'old' }, { symbol: 'OTHER' }, { magic: -1 }, { price: tick.ask }, { lots: 0 }])
      assert.equal(stream.open({ ...target, ...bad }), false);
    socket.receive({ ...frame, seq: 2, quotes: [{ ...frame.quotes[0], bid: tick.bid + 0.1 }] });
    assert.equal(stream.open(target), false);
    socket.receive({ ...frame, seq: 3 });
    assert.equal(stream.open(target), true);
    assert.equal(stream.open(target), false);
    const command = frames[1];
    assert.deepEqual(command, { type: 'open', requestId: command.requestId, magic: row.magic, bindingId: row.review.bindingId,
      ...short, price: tick.bid, issuedUtc: command.issuedUtc });
    assert.match(command.requestId, /^[a-f0-9-]{36}$/);
    assert.ok(Number.isFinite(Date.parse(command.issuedUtc)));
    const receipt = { type: 'execution', requestId: command.requestId, status: 'OPENED', reason: 'verified' };
    socket.receive({ ...receipt, status: 'CLOSED' });
    socket.receive({ ...receipt, requestId: 'other' });
    assert.equal(receipts.length, 1);
    socket.receive(receipt);
    assert.equal(book.last.status, 'OPENED');
    const clock = Date.now;
    try {
      Date.now = () => clock() + 2500;
      const buy = openTarget(frame, row, long, Date.now());
      socket.receive({ ...frame, seq: 4 });
      assert.equal(stream.open(buy), false);
      socket.receive({ ...base.frame, openEnabled: true, seq: 5 });
      assert.equal(stream.open(buy), false);
      socket.receive({ ...frame, seq: 6 });
      assert.equal(stream.open(buy), true);
      assert.equal(frames.at(-1).price, tick.ask);
      socket.onclose({ code: 4401 });
      assert.equal(book.last.status, 'UNKNOWN');
      await turn();
      sockets[1].onopen();
      sockets[1].receive(frame);
      assert.equal(stream.open(target), false);
      assert.equal(frames.filter(x => x.type === 'open').length, 2);
    } finally { Date.now = clock; }
  }));

test('opening timeout or unconfirmed disconnect blocks new opens for this binding even across workspace remounts', () =>
  withTradeStream(async ({ stream, sockets, frames, timers, book, turn, restart }) => {
    const { frame, row, long, short } = liveEmpty();
    const target = openTarget(frame, row, long, Date.now());
    sockets[0].onopen();
    sockets[0].receive(frame);
    assert.equal(stream.open(target), true);
    [...timers.values()].find(t => t.delay === 15_000).fn();
    assert.equal(book.last.status, 'UNKNOWN');
    stream = restart();
    await turn();
    sockets[1].onopen();
    sockets[1].receive(frame);
    assert.equal(stream.open(openTarget(frame, row, short, Date.now())), false);
    assert.equal(frames.filter(x => x.type === 'open').length, 1);
  }));
