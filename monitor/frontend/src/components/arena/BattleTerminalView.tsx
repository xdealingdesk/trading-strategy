import React, { useCallback, useMemo, useRef, useState } from 'react';
import { useAuth } from '../../auth/AuthContext';
import { useAllMarkets, useFeatures, useMarket, useOpenPositions, useTerminal } from '../../hooks/useArenaData';
import type { PaperClosedTradeDto } from '../../types/arena';
import { useWorkspace } from '../../workspace/WorkspaceContext';
import { EmptyState, ErrorNotice, LoadingBlock } from '../ui/QueryState';
import { useToast } from '../ui/ToastProvider';
import { AuditPanel } from './terminal/AuditPanel';
import { ChartPanel } from './terminal/ChartPanel';
import { cleanOhlc } from './terminal/chartModel';
import { MarketStatsCard } from './terminal/MarketStatsCard';
import { OrderTicket } from './terminal/OrderTicket';
import { TerminalHeader } from './terminal/TerminalHeader';
import { TerminalWorkbench } from './terminal/TerminalWorkbench';
import { DEFAULT_TIMEFRAME, sameSymbol, tradeFocusRange, type ChartFocus } from './terminal/terminalUtils';

/**
 * Trading terminal of the workspace's active symbol. Self-contained (no props): data comes from the arena
 * hooks, orders and other actions go through useTradeActions. The parts live in ./terminal/.
 */
export const BattleTerminalView: React.FC = () => {
  const { activeSymbol } = useWorkspace();
  const marketsQuery = useAllMarkets();

  if (activeSymbol) return <TerminalLayout symbol={activeSymbol} />;

  // No symbol yet: the market list says why (still loading, failed, or the server lists nothing).
  if (marketsQuery.isError) {
    return (
      <ErrorNotice title="行情列表加载失败" error={marketsQuery.error} onRetry={() => void marketsQuery.refetch()} />
    );
  }
  if (marketsQuery.isPending) {
    return (
      <div className="tx-panel rounded-xl">
        <LoadingBlock label="正在加载行情…" />
      </div>
    );
  }
  return (
    <div className="tx-panel rounded-xl">
      <EmptyState title="暂无可交易品种" description="服务端当前没有列出任何品种，请稍后再试。" />
    </div>
  );
};

/**
 * Not keyed by symbol on purpose: the chart stays mounted and only re-fits for a new symbol / timeframe.
 * Per-symbol state (order ticket, callout draft) is keyed further down.
 */
const TerminalLayout: React.FC<{ symbol: string }> = ({ symbol }) => {
  const [timeframe, setTimeframe] = useState<string>(DEFAULT_TIMEFRAME);
  const [focus, setFocus] = useState<ChartFocus | null>(null);
  const focusSeq = useRef(0);
  const { isAuthenticated } = useAuth();
  const { openCopyTrade, openShareCard } = useWorkspace();
  const features = useFeatures();
  const toast = useToast();

  const terminalQuery = useTerminal(symbol, timeframe);
  const liveMarket = useMarket(symbol);
  const positionsQuery = useOpenPositions();

  // Never show another instrument's payload under this symbol.
  const terminal =
    terminalQuery.data && sameSymbol(terminalQuery.data.market?.symbol, symbol) ? terminalQuery.data : undefined;
  const market = liveMarket ?? terminal?.market;
  const digits = market?.digits;
  const terminalError = terminalQuery.isError ? terminalQuery.error : null;
  const retryTerminal = () => void terminalQuery.refetch();

  // Live list (not the terminal snapshot) so that edits and closes show up at once.
  const positions = useMemo(
    () => (isAuthenticated ? (positionsQuery.data ?? []).filter((p) => sameSymbol(p.symbol, symbol)) : []),
    [isAuthenticated, positionsQuery.data, symbol],
  );

  const bars = terminal?.bars;
  const focusTrade = useCallback(
    (trade: PaperClosedTradeDto) => {
      const range = tradeFocusRange(trade, cleanOhlc(bars ?? []).map((b) => b.time));
      if (!range) {
        toast.info('这笔交易不在当前加载的 K 线范围内，可切换到更大的周期查看。');
        return;
      }
      focusSeq.current += 1;
      setFocus({ ...range, seq: focusSeq.current });
    },
    [bars, toast],
  );

  const shareTrade = useCallback(
    (t: PaperClosedTradeDto) =>
      openShareCard({
        kind: 'CLOSED_TRADE',
        title: t.symbol,
        side: t.side,
        lots: t.lots,
        entryPrice: t.entryPrice,
        exitPrice: t.exitPrice,
        digits,
        pnlUsd: t.netPnl,
        returnPct: t.returnPct,
      }),
    [digits, openShareCard],
  );

  const copyTrader = features.copyTrade ? openCopyTrade : undefined;

  return (
    <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1fr)_316px]">
      <div className="flex min-w-0 flex-col gap-3">
        {market ? (
          <TerminalHeader market={market} />
        ) : (
          <div className="tx-panel flex items-center gap-3 rounded-xl px-3.5 py-3">
            <span className="font-mono-num text-base font-extrabold text-[#F0F5F5]">{symbol}</span>
            <span className={`text-xs ${terminalError ? 'text-[#F26682]' : 'text-[#757E80]'}`}>
              {terminalError ? '该品种暂无行情数据' : '正在加载行情…'}
            </span>
          </div>
        )}

        {terminal && terminalError ? (
          <ErrorNotice
            compact
            title="终端数据刷新失败，显示的是上次成功加载的数据"
            error={terminalError}
            onRetry={retryTerminal}
          />
        ) : null}

        <ChartPanel
          symbol={symbol}
          timeframe={timeframe}
          onTimeframeChange={setTimeframe}
          bars={bars}
          fills={terminal?.avatarMarkers}
          positions={positions}
          digits={digits}
          tickSize={market?.tickSize}
          error={terminal ? null : terminalError}
          onRetry={retryTerminal}
          focus={focus}
          onCopyTrader={copyTrader}
        />

        <TerminalWorkbench
          symbol={symbol}
          digits={digits}
          terminal={terminal}
          terminalError={terminal ? null : terminalError}
          onRetryTerminal={retryTerminal}
          positions={positions}
          positionsLoaded={positionsQuery.data !== undefined}
          positionsError={positionsQuery.isError ? positionsQuery.error : null}
          onRetryPositions={() => void positionsQuery.refetch()}
          showCallouts={features.callouts}
          onCopyTrader={copyTrader}
          onFocusTrade={focusTrade}
          onShareTrade={shareTrade}
        />
      </div>

      <div className="flex min-w-0 flex-col gap-3">
        {market && <MarketStatsCard market={market} />}
        <OrderTicket
          key={symbol}
          symbol={symbol}
          market={market}
          unavailableReason={terminalError && !market ? '该品种暂无行情，无法下单' : null}
        />
        {market && <AuditPanel market={market} />}
      </div>
    </div>
  );
};
