import React, { useId, useState } from 'react';
import { useAuth } from '../../../auth/AuthContext';
import type { BattleTerminalResponseDto, PaperClosedTradeDto, PaperPositionDto } from '../../../types/arena';
import { EmptyState, ErrorNotice, LoadingBlock } from '../../ui/QueryState';
import { OpenPositionsTable } from '../OpenPositionsTable';
import { ActivityTable } from './ActivityTable';
import { CalloutsPanel } from './CalloutsPanel';
import { ClosedTradesTable } from './ClosedTradesTable';
import { TradersTable } from './TradersTable';

type TabId = 'positions' | 'history' | 'activity' | 'traders' | 'callouts';

interface TerminalWorkbenchProps {
  symbol: string;
  digits: number | undefined;
  /** Terminal payload of this symbol, or undefined while not loaded. */
  terminal: BattleTerminalResponseDto | undefined;
  /** Error of the terminal request while there is no payload to show. */
  terminalError: unknown;
  onRetryTerminal: () => void;
  /** The viewer's live open positions on this symbol (useOpenPositions, filtered). */
  positions: PaperPositionDto[];
  /** true once the positions list has been loaded at least once. */
  positionsLoaded: boolean;
  /** Error of the latest positions request (the last loaded list stays visible). */
  positionsError: unknown;
  onRetryPositions: () => void;
  showCallouts: boolean;
  onCopyTrader?: (traderId: string) => void;
  onFocusTrade: (trade: PaperClosedTradeDto) => void;
  onShareTrade: (trade: PaperClosedTradeDto) => void;
}

/** Tabbed lower panel of the terminal: own positions and trades first, then the public activity on the symbol. */
export const TerminalWorkbench: React.FC<TerminalWorkbenchProps> = ({
  symbol,
  digits,
  terminal,
  terminalError,
  onRetryTerminal,
  positions,
  positionsLoaded,
  positionsError,
  onRetryPositions,
  showCallouts,
  onCopyTrader,
  onFocusTrade,
  onShareTrade,
}) => {
  const { isAuthenticated, openAuth } = useAuth();
  const baseId = useId();
  const [picked, setPicked] = useState<TabId | null>(null);

  const tabs: Array<{ id: TabId; label: string }> = [
    { id: 'positions', label: isAuthenticated ? `我的持仓 (${positions.length})` : '我的持仓' },
    { id: 'history', label: isAuthenticated && terminal ? `历史成交 (${terminal.userClosedTrades.length})` : '历史成交' },
    { id: 'activity', label: terminal ? `成交动态 (${terminal.recentActivity.length})` : '成交动态' },
    { id: 'traders', label: terminal ? `交易者 (${terminal.topTradersOnSymbol.length})` : '交易者' },
    ...(showCallouts
      ? [{ id: 'callouts' as const, label: terminal ? `观点 (${terminal.symbolCallouts.length})` : '观点' }]
      : []),
  ];
  // Until the user picks a tab: own positions when signed in, the public tape otherwise.
  const fallback: TabId = isAuthenticated ? 'positions' : 'activity';
  const tab: TabId = picked && tabs.some((t) => t.id === picked) ? picked : fallback;

  const signInPrompt = (title: string, description: string) => (
    <EmptyState
      title={title}
      description={description}
      action={
        <button
          type="button"
          onClick={() => openAuth('signin')}
          className="rounded-md bg-[#F0F5F5] px-3 py-1 text-[11px] font-bold text-[#0C0C0F] transition hover:bg-white"
        >
          登录
        </button>
      }
    />
  );

  const withTerminal = (render: (t: BattleTerminalResponseDto) => React.ReactNode) => {
    if (terminal) return render(terminal);
    if (terminalError) {
      return (
        <div className="p-3">
          <ErrorNotice compact title="终端数据加载失败" error={terminalError} onRetry={onRetryTerminal} />
        </div>
      );
    }
    return <LoadingBlock />;
  };

  const renderBody = () => {
    switch (tab) {
      case 'positions':
        if (!isAuthenticated) return signInPrompt('登录后查看持仓', `登录后可在这里管理 ${symbol} 的模拟持仓。`);
        if (!positionsLoaded) {
          return positionsError ? (
            <div className="p-3">
              <ErrorNotice compact title="持仓加载失败" error={positionsError} onRetry={onRetryPositions} />
            </div>
          ) : (
            <LoadingBlock label="正在加载持仓…" />
          );
        }
        return (
          <div className="space-y-2 p-3">
            {Boolean(positionsError) && (
              <ErrorNotice
                compact
                title="持仓刷新失败，显示的是上次加载的数据"
                error={positionsError}
                onRetry={onRetryPositions}
              />
            )}
            <OpenPositionsTable
              compact
              positions={positions}
              emptyTitle={`暂无 ${symbol} 持仓`}
              emptyDescription="在右侧下单面板开仓后，持仓会显示在这里，可修改止损止盈或平仓。"
            />
          </div>
        );
      case 'history':
        if (!isAuthenticated) return signInPrompt('登录后查看历史成交', `登录后可在这里查看你在 ${symbol} 上的平仓记录。`);
        return withTerminal((t) => (
          <ClosedTradesTable trades={t.userClosedTrades} digits={digits} onFocus={onFocusTrade} onShare={onShareTrade} />
        ));
      case 'activity':
        return withTerminal((t) => <ActivityTable items={t.recentActivity} digits={digits} />);
      case 'traders':
        return withTerminal((t) => <TradersTable traders={t.topTradersOnSymbol} onCopy={onCopyTrader} />);
      case 'callouts':
        return withTerminal((t) => (
          <CalloutsPanel key={symbol} symbol={symbol} callouts={t.symbolCallouts} positions={positions} digits={digits} />
        ));
      default:
        return null;
    }
  };

  return (
    <section className="tx-panel overflow-hidden rounded-xl" aria-label="持仓与成交">
      <div
        role="tablist"
        aria-label="终端数据"
        className="flex flex-wrap items-center gap-1 border-b border-[#22242A] bg-[#131418] px-3 py-2"
      >
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`${baseId}-tab-${t.id}`}
            aria-selected={tab === t.id}
            aria-controls={`${baseId}-panel`}
            onClick={() => setPicked(t.id)}
            className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition ${
              tab === t.id ? 'bg-[#252830] text-[#F0F5F5]' : 'text-[#757E80] hover:text-[#C4CCCC]'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div
        id={`${baseId}-panel`}
        role="tabpanel"
        aria-labelledby={`${baseId}-tab-${tab}`}
        className="max-h-[360px] overflow-auto"
      >
        {renderBody()}
      </div>
    </section>
  );
};
