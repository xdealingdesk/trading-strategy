import React, { createContext, useCallback, useContext, useMemo, useState } from 'react';
import { useAllMarkets } from '../hooks/useArenaData';

export type ArenaTab =
  | 'trenches'
  | 'markets'
  | 'terminal'
  | 'flash'
  | 'replay'
  | 'callouts'
  | 'copytrade'
  | 'library'
  | 'monitor'
  | 'portfolio'
  | 'leaderboard';

/**
 * Data of the shareable result card. It is a PAPER-TRADING result: the card must say so, carry the time it
 * was generated and must not contain any "verified / certified / settled" wording.
 */
export interface ShareCardData {
  /** OPEN_POSITION = floating PnL of an open position, CLOSED_TRADE = realised net PnL, ACCOUNT = whole paper account. */
  kind: 'OPEN_POSITION' | 'CLOSED_TRADE' | 'ACCOUNT';
  /** Symbol, or the account mode name for kind = ACCOUNT. */
  title: string;
  side?: string;
  lots?: number;
  entryPrice?: number;
  /** Exit price (closed) or current price (open). */
  exitPrice?: number;
  digits?: number;
  /** USD: floating (open), net after commission and swap (closed), equity minus initial capital (account). */
  pnlUsd: number;
  returnPct: number;
  zeroOvernight?: boolean;
  accountMode?: string;
}

interface WorkspaceValue {
  activeTab: ArenaTab;
  navigate: (tab: ArenaTab) => void;
  /** Symbol shown in the terminal. null only while markets are loading or when no market is listed. */
  activeSymbol: string | null;
  /** Selects a symbol and opens the trading terminal. */
  openSymbol: (symbol: string) => void;
  /** Category filter shared by the radar and the market list ('ALL' | 'METALS' | ...). */
  category: string;
  setCategory: (category: string) => void;
  /**
   * Trader preselected in the copy-trade form (traderId of /api/arena/traders). Set by every "跟单" button
   * outside the copy-trade view (terminal, strategy library); the copy-trade view consumes it.
   */
  copyTarget: string | null;
  /** Opens the copy-trade view with `traderId` preselected in the form. */
  openCopyTrade: (traderId: string) => void;
  clearCopyTarget: () => void;
  shareCard: ShareCardData | null;
  openShareCard: (data: ShareCardData) => void;
  closeShareCard: () => void;
}

const WorkspaceContext = createContext<WorkspaceValue | null>(null);

export const WorkspaceProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [activeTab, setActiveTab] = useState<ArenaTab>('trenches');
  const [selectedSymbol, setSelectedSymbol] = useState<string | null>(null);
  const [category, setCategory] = useState<string>('ALL');
  const [copyTarget, setCopyTarget] = useState<string | null>(null);
  const [shareCard, setShareCard] = useState<ShareCardData | null>(null);
  const { data: markets } = useAllMarkets();

  // No hard-coded default instrument: until the user picks one, use the first market the server lists.
  const firstSymbol = markets?.[0]?.symbol ?? null;
  const activeSymbol = selectedSymbol ?? firstSymbol;

  const navigate = useCallback((tab: ArenaTab) => setActiveTab(tab), []);

  const openSymbol = useCallback((symbol: string) => {
    setSelectedSymbol(symbol.toUpperCase());
    setActiveTab('terminal');
  }, []);

  const openCopyTrade = useCallback((traderId: string) => {
    setCopyTarget(traderId);
    setActiveTab('copytrade');
  }, []);

  const clearCopyTarget = useCallback(() => setCopyTarget(null), []);

  const openShareCard = useCallback((data: ShareCardData) => setShareCard(data), []);
  const closeShareCard = useCallback(() => setShareCard(null), []);

  const value = useMemo<WorkspaceValue>(
    () => ({
      activeTab,
      navigate,
      activeSymbol,
      openSymbol,
      category,
      setCategory,
      copyTarget,
      openCopyTrade,
      clearCopyTarget,
      shareCard,
      openShareCard,
      closeShareCard,
    }),
    [
      activeTab,
      navigate,
      activeSymbol,
      openSymbol,
      category,
      copyTarget,
      openCopyTrade,
      clearCopyTarget,
      shareCard,
      openShareCard,
      closeShareCard,
    ],
  );

  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
};

export function useWorkspace(): WorkspaceValue {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) throw new Error('useWorkspace must be used inside <WorkspaceProvider>');
  return ctx;
}
