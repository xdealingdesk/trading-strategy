import assert from 'node:assert/strict';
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
