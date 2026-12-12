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
const { PortfolioView } = await server.ssrLoadModule('/src/components/operator/PortfolioWorkspace.tsx');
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
  const run = { engine: 'TESTER', model: '1-minute OHLC', deposit: 10000, leverage: 500,
    fromUtc: '2026-01-01', toUtc: '2026-12-01', trades: 3, equityReturnPct: -0.2246,
    expertSha256: '74e8b51cb42c5a05e097914147f7998a3265fe0b678a1a16b1668832ee6c50c3',
    inputsSha256: 'c43e2b80f7949812ce4705f5b5a7ef6a6acbfdd54a215d14d0654236335939a8' };
  const group = { magic: 20263010, ea: 'TX_EmaCross_EA', strategyId: 'tx-ema-cross', timeframe: 'H1', symbol: 'XAUUSD' };
  client.setQueryData(['library-archive'], { rejectedRows: 0, groups: [
    { ...group, runs: [{ ...run, inputsSha256: 'e'.repeat(64), equityReturnPct: 88 }] },
    { ...group, symbol: 'XAUUSD.', runs: [run, { ...run, expertSha256: 'c'.repeat(64), equityReturnPct: 99 }] },
  ] });
  const view = renderToStaticMarkup(React.createElement(QueryClientProvider, { client }, React.createElement(ResearchCompare, { open: ignore })));
  assert.match(view, /-0\.22%/);
  assert.match(view, /离线基准/);
  assert.doesNotMatch(view, /88\.00%|99\.00%/);
  client.clear();
});
