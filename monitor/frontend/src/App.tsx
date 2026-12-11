import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Session } from '@supabase/supabase-js';
import {
  Activity,
  Award,
  CandlestickChart,
  ChevronRight,
  Copy,
  FastForward,
  Flame,
  GitCompare,
  LogOut,
  Megaphone,
  Plus,
  Radio,
  Search,
  Trophy,
  Wallet,
  Zap,
} from 'lucide-react';
import {
  loadConnectionConfig,
  type ConnectionConfig,
} from './lib/connection';
import { getAuthClient } from './lib/supabase';
import { quantApi } from './lib/api';
import { arenaApi } from './lib/arenaApi';
import { useLiveMonitor } from './hooks/useLiveMonitor';
import type { LiveSnapshotBroadcastDto } from './types/quant';
import type { ArenaLiveTickDto } from './types/arena';
import { fmtCompactUsd, fmtPct, fmtUsd } from './lib/format';

// Trading X CFD Paper Trading Modules
import { GmgnLeftDock } from './components/gmgn/GmgnLeftDock';
import { GmgnBottomBar, type GmfxTab } from './components/gmgn/GmgnBottomBar';
import { ArenaPromoBanner } from './components/gmgn/ArenaPromoBanner';
import { TrenchesView } from './components/gmgn/TrenchesView';
import { HotMarketsView } from './components/gmgn/HotMarketsView';
import { BattleTerminalView } from './components/gmgn/BattleTerminalView';
import { CopyTradeView } from './components/gmgn/CopyTradeView';
import { CalloutsView } from './components/gmgn/CalloutsView';
import { PaperPortfolioView } from './components/gmgn/PaperPortfolioView';
import { FlashPredictView } from './components/gmgn/FlashPredictView';
import { BarReplayView } from './components/gmgn/BarReplayView';
import { PnlShareCardModal, type ShareableTradeData } from './components/gmgn/PnlShareCardModal';

// Unified Pure-Obsidian 10-100 MT5 Strategy Monitor Modules
import { PortfolioKpiBar } from './components/PortfolioKpiBar';
import { StrategyLeaderboard } from './components/StrategyLeaderboard';
import { MultiStrategyComparePanel } from './components/MultiStrategyComparePanel';
import { StrategyDetailView } from './components/StrategyDetailView';
import { Mt5PoolModal } from './components/Mt5PoolModal';
import {
  AuthModal,
  HomepageAuthHero,
  ProtectedSectionPrompt,
  type AuthIntent,
} from './components/AuthPanel';

export const App: React.FC = () => {
  const [rawConn] = useState<ConnectionConfig>(() => loadConnectionConfig());
  const [session, setSession] = useState<Session | null>(null);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authModalMode, setAuthModalMode] = useState<AuthIntent>('signin');

  useEffect(() => {
    const client = getAuthClient();
    if (!client) return;

    client.auth.getSession().then(({ data }) => {
      setSession(data.session ?? null);
    });

    const {
      data: { subscription },
    } = client.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession ?? null);
      if (nextSession) {
        setAuthModalOpen(false);
      }
    });

    return () => subscription.unsubscribe();
  }, []);

  const openAuth = useCallback((mode: AuthIntent = 'signin') => {
    setAuthModalMode(mode);
    setAuthModalOpen(true);
  }, []);

  const handleSignOut = useCallback(async () => {
    const client = getAuthClient();
    if (client) {
      await client.auth.signOut();
    }
    setSession(null);
  }, []);

  return (
    <TradingXWorkspace
      conn={rawConn}
      session={session}
      authModalOpen={authModalOpen}
      authModalMode={authModalMode}
      onOpenAuth={openAuth}
      onCloseAuth={() => setAuthModalOpen(false)}
      onSignOut={handleSignOut}
    />
  );
};

interface TradingXWorkspaceProps {
  conn: ConnectionConfig;
  session: Session | null;
  authModalOpen: boolean;
  authModalMode: AuthIntent;
  onOpenAuth: (mode?: AuthIntent) => void;
  onCloseAuth: () => void;
  onSignOut: () => Promise<void>;
}

const TradingXWorkspace: React.FC<TradingXWorkspaceProps> = ({
  conn: rawConn,
  session,
  authModalOpen,
  authModalMode,
  onOpenAuth,
  onCloseAuth,
  onSignOut,
}) => {
  const queryClient = useQueryClient();
  const isAuthenticated = Boolean(session?.access_token);
  const conn = useMemo<ConnectionConfig>(
    () => ({
      apiBaseUrl: rawConn.apiBaseUrl,
      apiKey: session?.access_token || rawConn.apiKey,
    }),
    [rawConn.apiBaseUrl, rawConn.apiKey, session?.access_token],
  );

  // Global Navigation & Layout State
  const [activeTab, setActiveTab] = useState<GmfxTab>('trenches');
  const [category, setCategory] = useState<string>('ALL');
  const [activeSymbol, setActiveSymbol] = useState<string>('XAUUSD');
  const [terminalTf, setTerminalTf] = useState<string>('M15');
  const [flashSymbol, setFlashSymbol] = useState<string>('XAUUSD');
  const [replaySymbol, setReplaySymbol] = useState<string>('XAUUSD');
  const [replayTf, setReplayTf] = useState<string>('M15');
  const [dockCollapsed, setDockCollapsed] = useState<boolean>(false);
  const [globalSearch, setGlobalSearch] = useState<string>('');
  const [surgeToast, setSurgeToast] = useState<string>('⚡ XAUUSD 1H 突破 +0.48% · S1+S2 多头共振');
  const [actionToast, setActionToast] = useState<{ ok: boolean; text: string } | null>(null);
  const [shareTrade, setShareTrade] = useState<ShareableTradeData | null>(null);

  // Sub-state for 10-100 Quant Strategy Monitor (`monitor` tab)
  const [monitorSubTab, setMonitorSubTab] = useState<'list' | 'compare' | 'detail'>('list');
  const [selectedStrategyId, setSelectedStrategyId] = useState<string>('');
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [strategyCandleTf, setStrategyCandleTf] = useState<string>('M30');
  const [poolModalOpen, setPoolModalOpen] = useState(false);

  const pushToast = useCallback((text: string, ok = true) => {
    setActionToast({ ok, text });
    window.setTimeout(() => {
      setActionToast((cur) => (cur?.text === text ? null : cur));
    }, 3600);
  }, []);

  // ================= QUERIES =================
  const healthQuery = useQuery({
    queryKey: ['health', conn.apiBaseUrl, conn.apiKey],
    queryFn: () => quantApi.getHealth(conn),
    refetchInterval: 20_000,
  });

  const marketsQuery = useQuery({
    queryKey: ['arena-markets', conn.apiBaseUrl, conn.apiKey, category],
    queryFn: () => arenaApi.getMarkets(conn, category),
    refetchInterval: 6_000,
  });

  const allMarketsQuery = useQuery({
    queryKey: ['arena-markets', conn.apiBaseUrl, conn.apiKey, 'ALL'],
    queryFn: () => arenaApi.getMarkets(conn, 'ALL'),
    refetchInterval: 6_000,
  });

  const trenchesQuery = useQuery({
    queryKey: ['arena-trenches', conn.apiBaseUrl, conn.apiKey, category],
    queryFn: () => arenaApi.getTrenches(conn, category),
    enabled: activeTab === 'trenches',
    refetchInterval: 5_000,
  });

  const terminalQuery = useQuery({
    queryKey: ['arena-terminal', conn.apiBaseUrl, conn.apiKey, activeSymbol, terminalTf],
    queryFn: () => arenaApi.getTerminal(conn, activeSymbol, terminalTf, 240),
    enabled: activeTab === 'terminal',
    refetchInterval: 4_000,
  });

  const flashQuery = useQuery({
    queryKey: ['arena-flash', conn.apiBaseUrl, conn.apiKey, flashSymbol],
    queryFn: () => arenaApi.getFlashState(conn, flashSymbol),
    enabled: activeTab === 'flash',
    refetchInterval: 2_000,
  });

  const replayQuery = useQuery({
    queryKey: ['arena-replay', conn.apiBaseUrl, conn.apiKey, replaySymbol, replayTf],
    queryFn: () => arenaApi.getBarReplay(conn, replaySymbol, replayTf, 420),
    enabled: activeTab === 'replay',
  });

  const paperAccountQuery = useQuery({
    queryKey: ['paper-account', conn.apiBaseUrl, conn.apiKey],
    queryFn: () => arenaApi.getPaperAccount(conn),
    enabled: isAuthenticated,
    refetchInterval: 5_000,
  });

  const openPositionsQuery = useQuery({
    queryKey: ['paper-positions', conn.apiBaseUrl, conn.apiKey],
    queryFn: () => arenaApi.getOpenPositions(conn),
    enabled: isAuthenticated,
    refetchInterval: 5_000,
  });

  const closedTradesQuery = useQuery({
    queryKey: ['paper-trades', conn.apiBaseUrl, conn.apiKey],
    queryFn: () => arenaApi.getClosedTrades(conn, 200),
    enabled: isAuthenticated && (activeTab === 'portfolio' || activeTab === 'rewards'),
  });

  const tradersQuery = useQuery({
    queryKey: ['arena-traders', conn.apiBaseUrl, conn.apiKey],
    queryFn: () => arenaApi.getTraders(conn),
    refetchInterval: 15_000,
  });

  const calloutsQuery = useQuery({
    queryKey: ['arena-callouts', conn.apiBaseUrl, conn.apiKey],
    queryFn: () => arenaApi.getCallouts(conn, 'ALL', 50),
    refetchInterval: 10_000,
  });

  const copyTasksQuery = useQuery({
    queryKey: ['arena-copy-tasks', conn.apiBaseUrl, conn.apiKey],
    queryFn: () => arenaApi.getCopyTasks(conn),
    enabled: isAuthenticated && activeTab === 'copytrade',
  });

  // QuantMonitor 10-100 Strategy Queries (strictly authenticated)
  const overviewQuery = useQuery({
    queryKey: ['overview', conn.apiBaseUrl, conn.apiKey],
    queryFn: () => quantApi.getOverview(conn),
    enabled: isAuthenticated && activeTab === 'monitor',
  });

  const strategiesQuery = useQuery({
    queryKey: ['strategies', conn.apiBaseUrl, conn.apiKey],
    queryFn: () => quantApi.getStrategies(conn),
    enabled: isAuthenticated && activeTab === 'monitor',
    refetchInterval: 5_000,
  });

  const mt5PoolQuery = useQuery({
    queryKey: ['mt5-pool', conn.apiBaseUrl, conn.apiKey],
    queryFn: () => quantApi.getMt5Pool(conn),
    enabled: isAuthenticated && (activeTab === 'monitor' || poolModalOpen),
    refetchInterval: poolModalOpen ? 4_000 : 15_000,
  });

  const compareQuery = useQuery({
    queryKey: ['compare', conn.apiBaseUrl, conn.apiKey, compareIds.join(',')],
    queryFn: () => quantApi.compareStrategies(conn, compareIds),
    enabled: isAuthenticated && activeTab === 'monitor' && monitorSubTab === 'compare' && compareIds.length > 0,
  });

  const strategyDetailQuery = useQuery({
    queryKey: ['detail', conn.apiBaseUrl, conn.apiKey, selectedStrategyId],
    queryFn: () => quantApi.getStrategyDetail(conn, selectedStrategyId),
    enabled: isAuthenticated && activeTab === 'monitor' && monitorSubTab === 'detail' && Boolean(selectedStrategyId),
  });

  const strategyDealsQuery = useQuery({
    queryKey: ['deals', conn.apiBaseUrl, conn.apiKey, selectedStrategyId],
    queryFn: () => quantApi.getStrategyDeals(conn, selectedStrategyId, 500),
    enabled: isAuthenticated && activeTab === 'monitor' && monitorSubTab === 'detail' && Boolean(selectedStrategyId),
  });

  const strategyCandlesQuery = useQuery({
    queryKey: ['candles', conn.apiBaseUrl, conn.apiKey, selectedStrategyId, strategyCandleTf],
    queryFn: () => quantApi.getStrategyCandles(conn, selectedStrategyId, strategyCandleTf, 320),
    enabled: isAuthenticated && activeTab === 'monitor' && monitorSubTab === 'detail' && Boolean(selectedStrategyId),
  });

  // ================= LIVE SIGNALR DUAL PUSH =================
  const handlePortfolioSnapshot = useCallback(
    (snapshot: LiveSnapshotBroadcastDto) => {
      queryClient.setQueryData(['overview', conn.apiBaseUrl, conn.apiKey], snapshot.overview);
      queryClient.setQueryData(['strategies', conn.apiBaseUrl, conn.apiKey], snapshot.strategies);
    },
    [queryClient, conn.apiBaseUrl, conn.apiKey],
  );

  const handleArenaTick = useCallback(
    (tick: ArenaLiveTickDto) => {
      queryClient.setQueryData(['arena-markets', conn.apiBaseUrl, conn.apiKey, 'ALL'], tick.markets);
      if (isAuthenticated) {
        queryClient.setQueryData(['paper-account', conn.apiBaseUrl, conn.apiKey], tick.paperAccount);
        queryClient.setQueryData(['paper-positions', conn.apiBaseUrl, conn.apiKey], tick.openPositions);
      }
      if (tick.surgeToastMessage) {
        setSurgeToast(tick.surgeToastMessage);
      }
    },
    [queryClient, conn.apiBaseUrl, conn.apiKey, isAuthenticated],
  );

  const { status: signalRStatus, latencyMs } = useLiveMonitor(
    conn,
    handlePortfolioSnapshot,
    handleArenaTick,
  );

  // Global `/` search shortcut
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === '/' && document.activeElement?.tagName !== 'INPUT' && document.activeElement?.tagName !== 'TEXTAREA') {
        e.preventDefault();
        document.getElementById('tradingx-global-search')?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // ================= ACTIONS =================
  const refreshPaperQueries = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['paper-account'] }),
      queryClient.invalidateQueries({ queryKey: ['paper-positions'] }),
      queryClient.invalidateQueries({ queryKey: ['paper-trades'] }),
      queryClient.invalidateQueries({ queryKey: ['arena-terminal'] }),
      queryClient.invalidateQueries({ queryKey: ['arena-copy-tasks'] }),
    ]);
  }, [queryClient]);

  const handleOpenSymbol = useCallback((symbol: string) => {
    setActiveSymbol(symbol.toUpperCase());
    setActiveTab('terminal');
  }, []);

  const handlePlaceOrder = useCallback(
    async (payload: {
      symbol: string;
      side: 'LONG' | 'SHORT';
      lots: number;
      stopLoss?: number | null;
      takeProfit?: number | null;
      zeroOvernight: boolean;
      preset: string;
    }) => {
      if (!isAuthenticated) {
        onOpenAuth('signin');
        return;
      }
      try {
        const res = await arenaApi.placeOrder(conn, payload);
        pushToast(
          `✅ 模拟成交: ${res.position.symbol} ${res.position.side} ${res.position.lots}L @ ${res.position.entryPrice} (${res.position.zeroOvernight ? '零过夜护盾ON' : '常规'})`,
          true,
        );
        await refreshPaperQueries();
      } catch (err) {
        pushToast(err instanceof Error ? err.message : '下单失败', false);
      }
    },
    [conn, isAuthenticated, onOpenAuth, pushToast, refreshPaperQueries],
  );

  const handleClosePosition = useCallback(
    async (positionId: string, closePercent: number) => {
      if (!isAuthenticated) {
        onOpenAuth('signin');
        return;
      }
      try {
        const res = await arenaApi.closePosition(conn, positionId, closePercent);
        const t = res.closedTrade;
        pushToast(
          `⚡ 已平仓 ${closePercent}% · ${t.symbol} 净盈亏 ${fmtUsd(t.netPnl, true)} (仓息 ${fmtUsd(t.swap)})`,
          t.netPnl >= 0,
        );
        await refreshPaperQueries();
      } catch (err) {
        pushToast(err instanceof Error ? err.message : '平仓失败', false);
      }
    },
    [conn, isAuthenticated, onOpenAuth, pushToast, refreshPaperQueries],
  );

  const handleQuickCopyTrader = useCallback(
    async (traderId: string) => {
      if (!isAuthenticated) {
        onOpenAuth('signin');
        return;
      }
      try {
        const task = await arenaApi.createCopyTask(conn, {
          targetTraderId: traderId,
          sizingMode: 'FIXED_LOT',
          fixedLots: 0.5,
          maxRiskUsd: 500,
          exitMode: 'MIRROR_AUTO',
          forceZeroOvernight: true,
        });
        pushToast(`🤖 已开启模拟跟单 ${task.targetHandle} (0.50 Lot · 强制零过夜)`, true);
        await queryClient.invalidateQueries({ queryKey: ['arena-copy-tasks'] });
      } catch (err) {
        pushToast(err instanceof Error ? err.message : '创建跟单失败', false);
      }
    },
    [conn, isAuthenticated, onOpenAuth, pushToast, queryClient],
  );

  const handleCreateCallout = useCallback(
    async (symbol: string, side: string, content: string, positionId?: string) => {
      if (!isAuthenticated) {
        onOpenAuth('signin');
        return;
      }
      try {
        await arenaApi.createCallout(conn, { symbol, side, content, positionId });
        pushToast(`📢 实仓绑定观点已发布 (${symbol} ${side})`, true);
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ['arena-callouts'] }),
          queryClient.invalidateQueries({ queryKey: ['arena-terminal'] }),
        ]);
      } catch (err) {
        pushToast(err instanceof Error ? err.message : '发布失败', false);
      }
    },
    [conn, isAuthenticated, onOpenAuth, pushToast, queryClient],
  );

  const handlePlaceFlashBet = useCallback(
    async (symbol: string, direction: 'UP' | 'DOWN', stakePts: number) => {
      if (!isAuthenticated) {
        onOpenAuth('signin');
        return;
      }
      try {
        const res = await arenaApi.placeFlashBet(conn, { symbol, direction, stakePts });
        pushToast(
          `⚡ 已下注 ${symbol} 5m ${direction === 'UP' ? '看涨 ↑' : '看跌 ↓'} · ${stakePts} PTS (锁定赔率 ${res.bet.lockedMultiplier.toFixed(2)}x)`,
          true,
        );
        queryClient.setQueryData(['arena-flash', conn.apiBaseUrl, conn.apiKey, symbol], res.state);
        await queryClient.invalidateQueries({ queryKey: ['paper-account'] });
      } catch (err) {
        pushToast(err instanceof Error ? err.message : '下注失败', false);
      }
    },
    [conn, isAuthenticated, onOpenAuth, pushToast, queryClient],
  );

  const handleGlobalSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const q = globalSearch.trim().toUpperCase();
    if (!q) return;
    const allM = allMarketsQuery.data ?? [];
    const hit = allM.find((m) => m.symbol.includes(q) || m.displayName.toUpperCase().includes(q));
    if (hit) {
      handleOpenSymbol(hit.symbol);
      setGlobalSearch('');
    } else {
      setActiveTab('monitor');
      setGlobalSearch('');
    }
  };

  const allMarkets = allMarketsQuery.data ?? [];
  const filteredMarkets = category === 'ALL' ? allMarkets : (marketsQuery.data ?? []);
  const paperAccount = paperAccountQuery.data;
  const openPositions = openPositionsQuery.data ?? [];
  const strategies = strategiesQuery.data ?? [];
  const isRealMt5Mode =
    healthQuery.data?.mode === 'RealMt5' || healthQuery.data?.mode === 'Live';

  // Auto-align selectedStrategyId & compareIds to live real MT5 strategy list
  useEffect(() => {
    if (strategies.length === 0) return;
    const validIds = new Set(strategies.map((s) => s.strategyId));
    if (!selectedStrategyId || !validIds.has(selectedStrategyId)) {
      setSelectedStrategyId(strategies[0].strategyId);
    }
    setCompareIds((prev) => {
      const kept = prev.filter((id) => validIds.has(id));
      if (kept.length > 0) return kept;
      return strategies.slice(0, Math.min(4, strategies.length)).map((s) => s.strategyId);
    });
  }, [strategies, selectedStrategyId]);

  const handleOpenPnlCardFromBar = () => {
    const pos = openPositions[0];
    if (pos) {
      setShareTrade({
        symbol: pos.symbol,
        side: pos.side,
        lots: pos.lots,
        entryPrice: pos.entryPrice,
        exitPrice: pos.currentPrice,
        netPnl: pos.floatingPnl,
        returnPct: pos.returnOnMarginPct,
        zeroSwap: pos.zeroOvernight,
      });
    } else if (paperAccount) {
      setShareTrade({
        symbol: 'PORTFOLIO',
        side: 'LONG',
        lots: 1.0,
        entryPrice: paperAccount.initialCapital,
        exitPrice: paperAccount.equity,
        netPnl: paperAccount.equity - paperAccount.initialCapital,
        returnPct: paperAccount.cumulativeReturnPct,
        zeroSwap: Math.abs(paperAccount.totalSwapPaid) < 0.01,
      });
    }
  };

  return (
    <div className="flex min-h-screen flex-col bg-[#111214] pb-[42px] text-[#F0F5F5]">
      {/* ================= TOP GLOBAL TRADING X BAR (48px) ================= */}
      <header className="sticky top-0 z-40 flex h-[48px] items-center justify-between gap-2 border-b border-[#22242A] bg-[#0C0C0F]/95 px-3 backdrop-blur-md">
        {/* Left: Trading X Emblem + Pure CFD Navigation */}
        <div className="flex items-center gap-0.5 overflow-x-auto">
          <button
            type="button"
            onClick={() => setActiveTab('trenches')}
            className="mr-2 flex shrink-0 items-center gap-1.5"
          >
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#86D99F] font-mono-num text-xs font-black text-[#0C0C0F] shadow-[0_0_12px_rgba(134,217,159,0.4)]">
              TX
            </span>
            <span className="hidden text-sm font-black tracking-tight text-[#F0F5F5] sm:inline">
              Trading X
            </span>
          </button>

          {[
            { id: 'trenches', label: '异动雷达', icon: Flame },
            { id: 'markets', label: 'CFD行情', icon: Activity },
            { id: 'terminal', label: '交易终端', icon: CandlestickChart },
            { id: 'flash', label: '5m预测', icon: Zap, badge: 'NEW' },
            { id: 'replay', label: 'K线回放', icon: FastForward },
            { id: 'callouts', label: '实仓观点', icon: Megaphone },
            { id: 'copytrade', label: '模拟跟单', icon: Copy },
            { id: 'monitor', label: 'EA监控', icon: Radio },
            { id: 'portfolio', label: '模拟资产', icon: Wallet },
            { id: 'rewards', label: '赛季奖励', icon: Trophy },
          ].map((nav) => {
            const active = activeTab === nav.id;
            return (
              <button
                key={nav.id}
                type="button"
                onClick={() => setActiveTab(nav.id as GmfxTab)}
                className={`relative shrink-0 rounded-md px-2 py-1.5 text-[11.5px] font-bold transition ${
                  active ? 'text-[#F0F5F5]' : 'text-[#757E80] hover:text-[#C4CCCC]'
                }`}
              >
                <span>{nav.label}</span>
                {nav.badge && (
                  <span className="ml-1 rounded bg-[#F2C366]/20 px-1 py-0.2 font-mono-num text-[8.5px] font-extrabold text-[#F2C366]">
                    {nav.badge}
                  </span>
                )}
                {active && (
                  <span className="absolute right-1.5 bottom-0 left-1.5 h-[2px] rounded-full bg-[#86D99F]" />
                )}
              </button>
            );
          })}
        </div>

        {/* Center-Right: Live Surge Pill + Global Search */}
        <div className="hidden items-center gap-2 xl:flex">
          <button
            type="button"
            onClick={() => handleOpenSymbol('XAUUSD')}
            className="hidden max-w-[230px] truncate rounded-full border border-[#86D99F]/25 bg-[#17181B] px-2.5 py-1 text-[10.5px] font-semibold text-[#86D99F] hover:border-[#86D99F]/60 2xl:inline-block"
          >
            {surgeToast}
          </button>

          <form onSubmit={handleGlobalSearchSubmit} className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[#757E80]" />
            <input
              id="tradingx-global-search"
              type="text"
              value={globalSearch}
              onChange={(e) => setGlobalSearch(e.target.value)}
              placeholder="搜索 XAUUSD / NAS100..."
              className="w-40 rounded-lg border border-[#252830] bg-[#15161A] py-1 pr-6 pl-8 text-xs text-[#F0F5F5] placeholder-[#5D6466] focus:border-[#86D99F] focus:outline-none"
            />
            <span className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 rounded border border-[#2F333D] bg-[#0C0C0F] px-1 font-mono-num text-[9px] text-[#757E80]">
              /
            </span>
          </form>
        </div>

        {/* Right: Paper Equity Pill + Settings + PnL Card CTA */}
        <div className="flex shrink-0 items-center gap-1.5">
          {dockCollapsed && (
            <button
              type="button"
              onClick={() => setDockCollapsed(false)}
              title="展开左侧栏"
              className="hidden rounded-lg border border-[#252830] bg-[#15161A] p-1.5 text-[#C4CCCC] hover:text-white xl:inline-flex"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          )}

          {paperAccount && (
            <button
              type="button"
              onClick={() => setActiveTab('portfolio')}
              className="font-mono-num hidden items-center gap-1.5 rounded-lg border border-[#252830] bg-[#15161A] px-2 py-1 text-[11px] transition hover:border-[#86D99F]/50 md:inline-flex"
            >
              <span className="rounded bg-[#86D99F]/15 px-1.5 py-0.2 text-[9px] font-extrabold text-[#86D99F]">
                CFD {paperAccount.leverage}x
              </span>
              <span className="font-bold text-[#F0F5F5]">{fmtCompactUsd(paperAccount.equity)}</span>
              <span className={`font-bold ${paperAccount.cumulativeReturnPct >= 0 ? 'text-[#86D99F]' : 'text-[#F26682]'}`}>
                {fmtPct(paperAccount.cumulativeReturnPct)}
              </span>
            </button>
          )}

          {session?.user?.email ? (
            <div className="flex items-center gap-1.5">
              <div className="hidden items-center gap-2 rounded-full border border-[#24242A] bg-[#141417] py-1 pr-2.5 pl-1.5 text-[11px] sm:inline-flex">
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-white text-[10px] font-black text-black">
                  {session.user.email[0].toUpperCase()}
                </span>
                <span className="max-w-[130px] truncate font-medium text-[#E4E4E7]">
                  {session.user.email}
                </span>
                <button
                  type="button"
                  onClick={() => void onSignOut()}
                  title="退出登录"
                  className="ml-0.5 rounded-full p-0.5 text-[#71717A] transition hover:text-[#F26682]"
                >
                  <LogOut className="h-3.5 w-3.5" />
                </button>
              </div>
              <button
                type="button"
                onClick={handleOpenPnlCardFromBar}
                className="inline-flex items-center gap-1 rounded-full bg-white px-3 py-1.5 text-[11px] font-bold text-black transition hover:bg-[#E4E4E7]"
              >
                <Award className="h-3.5 w-3.5" /> 战报卡
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => onOpenAuth('signin')}
                className="rounded-full px-3 py-1.5 text-xs font-semibold text-[#E4E4E7] transition hover:bg-[#1A1A1F] hover:text-white"
              >
                登录
              </button>
              <button
                type="button"
                onClick={() => onOpenAuth('signup')}
                className="rounded-full bg-white px-4 py-1.5 text-xs font-bold text-black transition hover:bg-[#E4E4E7]"
              >
                注册
              </button>
            </div>
          )}
        </div>
      </header>

      {/* Instant Order / Copy / Flash Feedback Toast */}
      {actionToast && (
        <div
          className={`fixed top-14 right-4 z-50 flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-bold shadow-2xl ${
            actionToast.ok
              ? 'border-[#86D99F]/60 bg-[#132019] text-[#86D99F]'
              : 'border-[#F26682]/60 bg-[#231418] text-[#F26682]'
          }`}
        >
          <Zap className="h-3.5 w-3.5 shrink-0" />
          <span>{actionToast.text}</span>
        </div>
      )}

      {/* ================= MAIN SHELL: LEFT DOCK + CENTER WORKSPACE ================= */}
      <div className="flex flex-1 overflow-hidden">
        <GmgnLeftDock
          markets={allMarkets}
          callouts={calloutsQuery.data ?? []}
          activeSymbol={activeSymbol}
          collapsed={dockCollapsed}
          onToggleCollapse={() => setDockCollapsed(true)}
          onSelectSymbol={handleOpenSymbol}
          onQuickBuy={(sym, lots) =>
            void handlePlaceOrder({
              symbol: sym,
              side: 'LONG',
              lots,
              zeroOvernight: true,
              preset: 'P1',
            })
          }
          onOpenCallouts={() => setActiveTab('callouts')}
        />

        <main className="min-w-0 flex-1 overflow-y-auto p-3">
          {activeTab === 'trenches' && (
            <>
              {!isAuthenticated && (
                <HomepageAuthHero
                  markets={allMarkets}
                  onSelectSymbol={handleOpenSymbol}
                  onSuccess={() => {
                    void queryClient.invalidateQueries();
                  }}
                />
              )}
              <TrenchesView
                board={trenchesQuery.data}
                category={category}
                onCategoryChange={setCategory}
                onOpenSymbol={handleOpenSymbol}
                onQuickOrder={(sym, side, lots, preset) =>
                  void handlePlaceOrder({ symbol: sym, side, lots, zeroOvernight: true, preset })
                }
              />
            </>
          )}

          {activeTab === 'markets' && (
            <HotMarketsView
              markets={filteredMarkets}
              category={category}
              onCategoryChange={setCategory}
              onOpenSymbol={handleOpenSymbol}
              onQuickOrder={(sym, side, lots, preset) =>
                void handlePlaceOrder({ symbol: sym, side, lots, zeroOvernight: true, preset })
              }
            />
          )}

          {activeTab === 'terminal' && (
            <BattleTerminalView
              terminal={terminalQuery.data}
              paperAccount={paperAccount}
              loading={terminalQuery.isLoading}
              timeframe={terminalTf}
              onTimeframeChange={setTerminalTf}
              onPlaceOrder={handlePlaceOrder}
              onClosePosition={handleClosePosition}
              onQuickCopyTrader={handleQuickCopyTrader}
              onCreateCallout={handleCreateCallout}
              onShareTradePnl={setShareTrade}
            />
          )}

          {activeTab === 'flash' && (
            <FlashPredictView
              symbol={flashSymbol}
              onSymbolChange={setFlashSymbol}
              state={flashQuery.data}
              onPlaceBet={handlePlaceFlashBet}
            />
          )}

          {activeTab === 'replay' && (
            <BarReplayView
              markets={allMarkets}
              symbol={replaySymbol}
              timeframe={replayTf}
              dataset={replayQuery.data}
              loading={replayQuery.isLoading}
              onSymbolChange={setReplaySymbol}
              onTimeframeChange={setReplayTf}
            />
          )}

          {activeTab === 'callouts' && (
            <CalloutsView
              callouts={calloutsQuery.data ?? []}
              markets={allMarkets}
              openPositions={openPositions}
              onCreateCallout={handleCreateCallout}
              onFollowCalloutOrder={async (sym, side, lots) =>
                handlePlaceOrder({ symbol: sym, side, lots, zeroOvernight: true, preset: 'P1' })
              }
              onOpenSymbol={handleOpenSymbol}
            />
          )}

          {activeTab === 'copytrade' &&
            (!isAuthenticated ? (
              <ProtectedSectionPrompt
                title="登录查看并管理您的智能跟单"
                description="登录后即可一键跟随高胜率交易员，自定义固定手数、止盈止损与零过夜风控。"
                onLogin={() => onOpenAuth('signin')}
                onSignup={() => onOpenAuth('signup')}
              />
            ) : (
            <CopyTradeView
              tasks={copyTasksQuery.data ?? []}
              traders={tradersQuery.data ?? []}
              onCreateTask={async (payload) => {
                try {
                  const t = await arenaApi.createCopyTask(conn, payload);
                  pushToast(`✅ 已启动跟单任务 ${t.targetHandle}`, true);
                  await queryClient.invalidateQueries({ queryKey: ['arena-copy-tasks'] });
                } catch (err) {
                  pushToast(err instanceof Error ? err.message : '创建跟单失败', false);
                }
              }}
              onToggleTask={async (id, active) => {
                await arenaApi.toggleCopyTask(conn, id, active);
                pushToast(active ? '▶ 跟单已恢复运行' : '⏸ 跟单已暂停', true);
                await queryClient.invalidateQueries({ queryKey: ['arena-copy-tasks'] });
              }}
              onDeleteTask={async (id) => {
                await arenaApi.deleteCopyTask(conn, id);
                pushToast('🗑 已删除跟单任务', true);
                await queryClient.invalidateQueries({ queryKey: ['arena-copy-tasks'] });
              }}
            />
            ))}

          {(activeTab === 'portfolio' || activeTab === 'rewards') &&
            (!isAuthenticated ? (
              <ProtectedSectionPrompt
                title="登录查看您的资产与历史账单"
                description="查看实时净值、在途持仓、平仓盈亏分析与交易赛季排名。"
                onLogin={() => onOpenAuth('signin')}
                onSignup={() => onOpenAuth('signup')}
              />
            ) : (
            <PaperPortfolioView
              mode={activeTab}
              account={paperAccount}
              openPositions={openPositions}
              closedTrades={closedTradesQuery.data ?? []}
              traders={tradersQuery.data ?? []}
              onSwitchMode={async (accountMode, resetBalance) => {
                await arenaApi.switchAccountMode(conn, accountMode, resetBalance);
                pushToast(
                  resetBalance
                    ? `🔄 账户已重置为 $100,000 (${accountMode})`
                    : `⚡ 已切换至 ${accountMode} 账户模式`,
                  true,
                );
                await refreshPaperQueries();
              }}
              onClosePosition={handleClosePosition}
              onOpenSymbol={handleOpenSymbol}
              onSharePnl={setShareTrade}
            />
            ))}

          {/* Unified Pure-Obsidian Strategy Monitor */}
          {activeTab === 'monitor' &&
            (!isAuthenticated ? (
              <ProtectedSectionPrompt
                title="登录访问多策略实盘监控中心"
                description="登录后即可实时查看所有运行中的实盘策略净值、回撤曲线、相关性矩阵与逐笔 K 线复盘。"
                onLogin={() => onOpenAuth('signin')}
                onSignup={() => onOpenAuth('signup')}
              />
            ) : (
            <div className="space-y-3">
              <div className="gm-panel flex flex-wrap items-center justify-between gap-2 rounded-xl px-4 py-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <Radio className="h-4 w-4 text-[#86D99F]" />
                  <h2 className="text-sm font-extrabold text-[#F0F5F5]">
                    Trading X · 多策略实盘监控中心
                  </h2>
                  {isRealMt5Mode && (
                    <span className="gm-pill-green font-mono-num inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[10.5px] font-extrabold">
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          healthQuery.data?.mt5Connected ? 'bg-[#86D99F] animate-pulse' : 'bg-[#F2C366]'
                        }`}
                      />
                      实盘实时同步
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setPoolModalOpen(true)}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#2B2D36] bg-[#18191E] px-2.5 py-1 text-xs font-bold text-[#E4E4E7] transition hover:border-white hover:text-white"
                  >
                    <Plus className="h-3.5 w-3.5" /> 账户池 ({strategies.length})
                  </button>
                  <div className="flex items-center gap-1 rounded-lg bg-[#0C0C0F] p-1 text-xs">
                  <button
                    type="button"
                    onClick={() => setMonitorSubTab('list')}
                    className={`rounded px-2.5 py-1 font-bold ${
                      monitorSubTab === 'list' ? 'bg-[#252830] text-[#86D99F]' : 'text-[#757E80]'
                    }`}
                  >
                    策略榜单 ({strategies.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setMonitorSubTab('compare')}
                    className={`inline-flex items-center gap-1 rounded px-2.5 py-1 font-bold ${
                      monitorSubTab === 'compare' ? 'bg-[#252830] text-[#86D99F]' : 'text-[#757E80]'
                    }`}
                  >
                    <GitCompare className="h-3 w-3" /> 曲线对比 &amp; 相关性
                  </button>
                  <button
                    type="button"
                    onClick={() => setMonitorSubTab('detail')}
                    className={`inline-flex items-center gap-1 rounded px-2.5 py-1 font-bold ${
                      monitorSubTab === 'detail' ? 'bg-[#252830] text-[#86D99F]' : 'text-[#757E80]'
                    }`}
                  >
                    <CandlestickChart className="h-3 w-3" /> MQ K线复盘
                  </button>
                </div>
                </div>
              </div>

              <PortfolioKpiBar overview={overviewQuery.data} />

              {monitorSubTab === 'list' && (
                <StrategyLeaderboard
                  strategies={strategies}
                  selectedForCompare={compareIds}
                  onToggleCompare={(id) =>
                    setCompareIds((prev) =>
                      prev.includes(id)
                        ? prev.filter((x) => x !== id)
                        : prev.length >= 12
                          ? [...prev.slice(1), id]
                          : [...prev, id],
                    )
                  }
                  onOpenStrategy={(id) => {
                    const f = strategies.find((s) => s.strategyId === id);
                    setSelectedStrategyId(id);
                    if (f?.timeframe) setStrategyCandleTf(f.timeframe);
                    setMonitorSubTab('detail');
                  }}
                  onJumpToCompare={() => setMonitorSubTab('compare')}
                />
              )}

              {monitorSubTab === 'compare' && (
                <MultiStrategyComparePanel
                  data={compareQuery.data}
                  allStrategies={strategies}
                  selectedIds={compareIds}
                  onToggleId={(id) =>
                    setCompareIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
                  }
                  onSelectTopN={(n) =>
                    setCompareIds(
                      [...strategies]
                        .sort((a, b) => b.returnPct - a.returnPct)
                        .slice(0, n)
                        .map((s) => s.strategyId),
                    )
                  }
                />
              )}

              {monitorSubTab === 'detail' && (
                <StrategyDetailView
                  allStrategies={strategies}
                  detail={strategyDetailQuery.data}
                  deals={strategyDealsQuery.data}
                  candles={strategyCandlesQuery.data}
                  candlesLoading={strategyCandlesQuery.isLoading}
                  timeframe={strategyCandleTf}
                  onTimeframeChange={setStrategyCandleTf}
                  onSelectStrategy={(id) => setSelectedStrategyId(id)}
                  onBack={() => setMonitorSubTab('list')}
                />
              )}
            </div>
            ))}
        </main>
      </div>

      <ArenaPromoBanner onJoin={() => (isAuthenticated ? setActiveTab('rewards') : onOpenAuth('signup'))} />

      <GmgnBottomBar
        activeTab={activeTab}
        onNavigate={setActiveTab}
        markets={allMarkets}
        onSelectSymbol={handleOpenSymbol}
        paperAccount={paperAccount}
        signalRStatus={signalRStatus}
        latencyMs={latencyMs}
        onOpenPnlShare={() => (isAuthenticated ? handleOpenPnlCardFromBar() : onOpenAuth('signin'))}
      />

      <PnlShareCardModal trade={shareTrade} onClose={() => setShareTrade(null)} />
      <AuthModal
        open={authModalOpen}
        initialMode={authModalMode}
        onClose={onCloseAuth}
        onSuccess={() => {
          void queryClient.invalidateQueries();
        }}
      />
      <Mt5PoolModal
        open={poolModalOpen}
        accounts={mt5PoolQuery.data ?? []}
        loading={mt5PoolQuery.isFetching}
        defaultServer=""
        isNativeManagerMode={healthQuery.data?.mode === 'Live'}
        onClose={() => setPoolModalOpen(false)}
        onRefresh={() => {
          void queryClient.invalidateQueries({ queryKey: ['mt5-pool'] });
          void queryClient.invalidateQueries({ queryKey: ['strategies'] });
          void queryClient.invalidateQueries({ queryKey: ['overview'] });
        }}
        onAddAccount={async (req) => {
          try {
            await quantApi.addMt5PoolAccount(conn, req);
            pushToast(`已添加账号 ${req.login}，正在同步实盘数据`, true);
            await Promise.all([
              queryClient.invalidateQueries({ queryKey: ['mt5-pool'] }),
              queryClient.invalidateQueries({ queryKey: ['strategies'] }),
              queryClient.invalidateQueries({ queryKey: ['overview'] }),
            ]);
          } catch (err) {
            pushToast(err instanceof Error ? err.message : '添加账号失败', false);
          }
        }}
        onRemoveAccount={async (login) => {
          try {
            await quantApi.removeMt5PoolAccount(conn, login);
            pushToast(`已移除账号 ${login}`, true);
            await Promise.all([
              queryClient.invalidateQueries({ queryKey: ['mt5-pool'] }),
              queryClient.invalidateQueries({ queryKey: ['strategies'] }),
              queryClient.invalidateQueries({ queryKey: ['overview'] }),
            ]);
          } catch (err) {
            pushToast(err instanceof Error ? err.message : '移除账号失败', false);
          }
        }}
      />
    </div>
  );
};
