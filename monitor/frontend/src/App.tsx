import React, { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import { Award, ChevronRight, LogOut, RefreshCw, Search } from 'lucide-react';
import { AuthProvider, useAuth } from './auth/AuthContext';
import { ArenaBottomBar } from './components/arena/ArenaBottomBar';
import { ArenaLeftDock } from './components/arena/ArenaLeftDock';
import { BarReplayView } from './components/arena/BarReplayView';
import { BattleTerminalView } from './components/arena/BattleTerminalView';
import { CalloutsView } from './components/arena/CalloutsView';
import { CopyTradeView } from './components/arena/CopyTradeView';
import { FlashPredictView } from './components/arena/FlashPredictView';
import { HotMarketsView } from './components/arena/HotMarketsView';
import { LeaderboardView } from './components/arena/LeaderboardView';
import { PaperPortfolioView } from './components/arena/PaperPortfolioView';
import { PnlShareCardModal } from './components/arena/PnlShareCardModal';
import { TrenchesView } from './components/arena/TrenchesView';
import {
  AuthModal,
  HomepageAuthHero,
  PasswordRecoveryModal,
  ProtectedSectionPrompt,
} from './components/auth/AuthPanel';
import { StrategyLibraryView } from './components/library/StrategyLibraryView';
import { FeedStatusBanner } from './components/shell/FeedStatusBanner';
import { EnvironmentNotice, PaperBadge, RiskAcknowledgement, RiskFooter } from './components/shell/RiskDisclosure';
import { ConfirmProvider } from './components/ui/ConfirmProvider';
import { ErrorBoundary } from './components/ui/ErrorBoundary';
import { LoadingBlock } from './components/ui/QueryState';
import { ToastProvider, useToast } from './components/ui/ToastProvider';
import { useAllMarkets, useArenaConfig, useFeatures, usePaperAccount } from './hooks/useArenaData';
import { useLiveHub } from './hooks/useLiveHub';
import { useFeedExtras } from './lib/feedStore';
import { fmtCompactUsd, fmtPct, pnlClass } from './lib/format';
import { errorMessage } from './lib/http';
import { accountModeName } from './lib/marketMeta';
import { WorkspaceProvider, useWorkspace, type ArenaTab } from './workspace/WorkspaceContext';

// The strategy monitor pulls in ECharts: load it only when the tab is opened.
const MonitorWorkspace = lazy(() =>
  import('./components/monitor/MonitorWorkspace').then((m) => ({ default: m.MonitorWorkspace })),
);

export const App: React.FC = () => (
  <ToastProvider>
    <ConfirmProvider>
      <AuthProvider>
        <WorkspaceProvider>
          <Shell />
        </WorkspaceProvider>
      </AuthProvider>
    </ConfirmProvider>
  </ToastProvider>
);

interface NavItem {
  id: ArenaTab;
  label: string;
  visible: boolean;
}

const TAB_TITLES: Record<ArenaTab, string> = {
  trenches: '异动雷达',
  markets: 'CFD 行情',
  terminal: '交易终端',
  flash: '5 分钟预测',
  replay: 'K 线回放',
  callouts: '观点广场',
  copytrade: '模拟跟单',
  library: '策略库',
  monitor: '策略监控',
  portfolio: '模拟资产',
  leaderboard: '排行榜',
};

/** Server alerts older than this are no longer shown in the header. */
const SURGE_MAX_AGE_MS = 15 * 60_000;

const Shell: React.FC = () => {
  useLiveHub();

  const { ready, isAuthenticated, user, signOut, openAuth, serverRejectedSession, authConfigured } = useAuth();
  const { activeTab, navigate, openSymbol, openShareCard } = useWorkspace();
  const features = useFeatures();
  const configQuery = useArenaConfig();
  const marketsQuery = useAllMarkets();
  const paperAccount = usePaperAccount().data;
  const { surge } = useFeedExtras();
  const toast = useToast();

  const [dockCollapsed, setDockCollapsed] = useState(false);
  const [globalSearch, setGlobalSearch] = useState('');

  const navItems = useMemo<NavItem[]>(
    () => [
      { id: 'trenches', label: TAB_TITLES.trenches, visible: true },
      { id: 'markets', label: TAB_TITLES.markets, visible: true },
      { id: 'terminal', label: TAB_TITLES.terminal, visible: true },
      // Feature-flagged on the server (routes answer 404 when off): hidden unless explicitly enabled.
      { id: 'flash', label: TAB_TITLES.flash, visible: features.flashPredict },
      { id: 'replay', label: TAB_TITLES.replay, visible: features.barReplay },
      { id: 'callouts', label: TAB_TITLES.callouts, visible: features.callouts },
      { id: 'copytrade', label: TAB_TITLES.copytrade, visible: features.copyTrade },
      { id: 'library', label: TAB_TITLES.library, visible: true },
      { id: 'monitor', label: TAB_TITLES.monitor, visible: true },
      { id: 'portfolio', label: TAB_TITLES.portfolio, visible: true },
      { id: 'leaderboard', label: TAB_TITLES.leaderboard, visible: true },
    ],
    [features],
  );

  // A tab whose feature is (or becomes) disabled must not stay on screen.
  const activeTabVisible = navItems.some((n) => n.id === activeTab && n.visible);
  useEffect(() => {
    if (!activeTabVisible) navigate('trenches');
  }, [activeTabVisible, navigate]);

  // "/" focuses the symbol search.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = document.activeElement;
      const typing =
        el instanceof HTMLInputElement ||
        el instanceof HTMLTextAreaElement ||
        el instanceof HTMLSelectElement ||
        (el instanceof HTMLElement && el.isContentEditable);
      if (e.key === '/' && !typing && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        document.getElementById('tradingx-global-search')?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const q = globalSearch.trim().toUpperCase();
    if (!q) return;
    const hit = (marketsQuery.data ?? []).find(
      (m) => m.symbol.toUpperCase().includes(q) || m.displayName.toUpperCase().includes(q),
    );
    if (hit) {
      openSymbol(hit.symbol);
      setGlobalSearch('');
    } else {
      toast.info(`未找到与「${globalSearch.trim()}」匹配的品种`);
    }
  };

  const handleOpenAccountCard = () => {
    if (!paperAccount) {
      toast.info('模拟账户数据尚未加载');
      return;
    }
    openShareCard({
      kind: 'ACCOUNT',
      title: accountModeName(paperAccount.accountMode),
      pnlUsd: paperAccount.equity - paperAccount.initialCapital,
      returnPct: paperAccount.cumulativeReturnPct,
      accountMode: paperAccount.accountMode,
    });
  };

  const surgeText = surge && Date.now() - surge.atMs < SURGE_MAX_AGE_MS ? surge.text : null;

  const protectedPrompt = (title: string, description: string) => (
    <ProtectedSectionPrompt title={title} description={description} />
  );

  return (
    <div className="flex min-h-screen flex-col bg-[#111214] pb-[42px] text-[#F0F5F5]">
      {/* ================= TOP BAR (48px) ================= */}
      <header className="sticky top-0 z-40 flex h-[48px] items-center justify-between gap-2 border-b border-[#22242A] bg-[#0C0C0F]/95 px-3 backdrop-blur-md">
        <div className="flex min-w-0 items-center gap-0.5 overflow-x-auto">
          <button
            type="button"
            onClick={() => navigate('trenches')}
            className="mr-1.5 flex shrink-0 items-center gap-1.5"
            aria-label="Trading X 首页"
          >
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#86D99F] font-mono-num text-xs font-black text-[#0C0C0F]">
              TX
            </span>
            <span className="hidden text-sm font-black tracking-tight text-[#F0F5F5] sm:inline">Trading X</span>
          </button>
          <PaperBadge className="mr-1.5" />

          <nav className="flex items-center gap-0.5" aria-label="主导航">
            {navItems
              .filter((n) => n.visible)
              .map((nav) => {
                const active = activeTab === nav.id;
                return (
                  <button
                    key={nav.id}
                    type="button"
                    onClick={() => navigate(nav.id)}
                    aria-current={active ? 'page' : undefined}
                    className={`relative shrink-0 rounded-md px-2 py-1.5 text-[11.5px] font-bold transition ${
                      active ? 'text-[#F0F5F5]' : 'text-[#757E80] hover:text-[#C4CCCC]'
                    }`}
                  >
                    {nav.label}
                    {active && (
                      <span className="absolute right-1.5 bottom-0 left-1.5 h-[2px] rounded-full bg-[#86D99F]" />
                    )}
                  </button>
                );
              })}
          </nav>
        </div>

        <div className="hidden items-center gap-2 xl:flex">
          {surgeText && (
            <span
              title={surge ? `服务端行情提醒 · ${new Date(surge.atMs).toLocaleTimeString()}` : undefined}
              className="hidden max-w-[240px] truncate rounded-full border border-[#2B2D36] bg-[#17181B] px-2.5 py-1 text-[10.5px] font-semibold text-[#C4CCCC] 2xl:inline-block"
            >
              {surgeText}
            </span>
          )}
          <form onSubmit={handleSearchSubmit} className="relative" role="search">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[#757E80]" />
            <input
              id="tradingx-global-search"
              type="text"
              value={globalSearch}
              onChange={(e) => setGlobalSearch(e.target.value)}
              placeholder="搜索品种代码 / 名称"
              aria-label="搜索品种"
              autoComplete="off"
              className="w-44 rounded-lg border border-[#252830] bg-[#15161A] py-1 pr-6 pl-8 text-xs text-[#F0F5F5] placeholder-[#5D6466] focus:border-[#86D99F] focus:outline-none"
            />
            <span className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 rounded border border-[#2F333D] bg-[#0C0C0F] px-1 font-mono-num text-[9px] text-[#757E80]">
              /
            </span>
          </form>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {dockCollapsed && (
            <button
              type="button"
              onClick={() => setDockCollapsed(false)}
              title="展开左侧栏"
              aria-label="展开左侧栏"
              className="hidden rounded-lg border border-[#252830] bg-[#15161A] p-1.5 text-[#C4CCCC] hover:text-white xl:inline-flex"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          )}

          {isAuthenticated && paperAccount && (
            <button
              type="button"
              onClick={() => navigate('portfolio')}
              title="模拟账户净值（虚拟资金）"
              className="font-mono-num hidden items-center gap-1.5 rounded-lg border border-[#252830] bg-[#15161A] px-2 py-1 text-[11px] transition hover:border-[#86D99F]/50 md:inline-flex"
            >
              <span className="rounded bg-[#F2C366]/15 px-1.5 text-[9px] font-extrabold text-[#F2C366]">
                模拟 {paperAccount.leverage}x
              </span>
              <span className="font-bold text-[#F0F5F5]">{fmtCompactUsd(paperAccount.equity)}</span>
              <span className={`font-bold ${pnlClass(paperAccount.cumulativeReturnPct)}`}>
                {fmtPct(paperAccount.cumulativeReturnPct)}
              </span>
            </button>
          )}

          {!ready ? (
            <span className="px-2 text-[11px] text-[#757E80]">…</span>
          ) : isAuthenticated ? (
            <div className="flex items-center gap-1.5">
              <div className="hidden items-center gap-2 rounded-full border border-[#24242A] bg-[#141417] py-1 pr-2.5 pl-1.5 text-[11px] sm:inline-flex">
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-white text-[10px] font-black text-black">
                  {(user?.email?.[0] ?? 'U').toUpperCase()}
                </span>
                <span className="max-w-[130px] truncate font-medium text-[#E4E4E7]">{user?.email ?? '已登录'}</span>
                {user && (
                  <button
                    type="button"
                    onClick={() => void signOut()}
                    title="退出登录"
                    aria-label="退出登录"
                    className="ml-0.5 rounded-full p-0.5 text-[#71717A] transition hover:text-[#F26682]"
                  >
                    <LogOut className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={handleOpenAccountCard}
                className="inline-flex items-center gap-1 rounded-full bg-white px-3 py-1.5 text-[11px] font-bold text-black transition hover:bg-[#E4E4E7]"
              >
                <Award className="h-3.5 w-3.5" /> 成绩卡
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => openAuth('signin')}
                disabled={!authConfigured}
                className="rounded-full px-3 py-1.5 text-xs font-semibold text-[#E4E4E7] transition hover:bg-[#1A1A1F] hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
              >
                登录
              </button>
              <button
                type="button"
                onClick={() => openAuth('signup')}
                disabled={!authConfigured}
                className="rounded-full bg-white px-4 py-1.5 text-xs font-bold text-black transition hover:bg-[#E4E4E7] disabled:cursor-not-allowed disabled:opacity-50"
              >
                注册
              </button>
            </div>
          )}
        </div>
      </header>

      {/* ================= STATUS NOTICES ================= */}
      <FeedStatusBanner />
      <EnvironmentNotice />
      {!authConfigured && (
        <div role="status" className="border-b border-[#F2C366]/30 bg-[#221C10] px-3 py-1 text-center text-[11px] font-semibold text-[#F2C366]">
          未配置登录服务（缺少 VITE_SUPABASE_URL / VITE_SUPABASE_PUBLISHABLE_KEY）：当前仅可浏览，无法登录与交易。
        </div>
      )}
      {serverRejectedSession && (
        <div role="alert" className="flex flex-wrap items-center justify-center gap-2 border-b border-[#F26682]/40 bg-[#231418] px-3 py-1.5 text-[11px] font-semibold text-[#F26682]">
          服务端未接受当前登录状态，账户与交易功能不可用。
          <button type="button" onClick={() => void signOut().then(() => openAuth('signin'))} className="rounded bg-[#F26682] px-2 py-0.5 font-bold text-[#0C0C0F]">
            重新登录
          </button>
        </div>
      )}
      {configQuery.isError && (
        <div role="alert" className="flex flex-wrap items-center justify-center gap-2 border-b border-[#F2C366]/30 bg-[#221C10] px-3 py-1 text-[11px] font-semibold text-[#F2C366]">
          平台配置加载失败（{errorMessage(configQuery.error)}）：手续费、账户模式、强平线等信息暂不可用。
          <button type="button" onClick={() => void configQuery.refetch()} className="inline-flex items-center gap-1 rounded border border-[#F2C366]/50 px-2 py-0.5 font-bold">
            <RefreshCw className="h-3 w-3" /> 重试
          </button>
        </div>
      )}

      {/* ================= MAIN SHELL ================= */}
      <div className="flex flex-1 overflow-hidden">
        <ErrorBoundary area="侧边栏">
          <ArenaLeftDock collapsed={dockCollapsed} onToggleCollapse={() => setDockCollapsed(true)} />
        </ErrorBoundary>

        <main className="min-w-0 flex-1 overflow-y-auto p-3">
          <ErrorBoundary area={TAB_TITLES[activeTab]} resetKeys={[activeTab]}>
            {activeTab === 'trenches' && (
              <>
                {ready && !isAuthenticated && <HomepageAuthHero />}
                <TrenchesView />
              </>
            )}

            {activeTab === 'markets' && <HotMarketsView />}

            {activeTab === 'terminal' && <BattleTerminalView />}

            {activeTab === 'flash' && features.flashPredict && <FlashPredictView />}

            {activeTab === 'replay' && features.barReplay && <BarReplayView />}

            {activeTab === 'callouts' && features.callouts && <CalloutsView />}

            {activeTab === 'copytrade' &&
              features.copyTrade &&
              (isAuthenticated ? (
                <CopyTradeView />
              ) : (
                protectedPrompt('登录后管理模拟跟单', '登录后可以用模拟账户跟随榜单上的策略或用户，并设置手数、风险上限与零过夜。')
              ))}

            {activeTab === 'portfolio' &&
              (isAuthenticated ? (
                <PaperPortfolioView />
              ) : (
                protectedPrompt('登录后查看模拟资产', '登录后可以查看模拟账户的净值、持仓、历史成交与手续费明细。')
              ))}

            {activeTab === 'leaderboard' && <LeaderboardView />}

            {activeTab === 'library' && <StrategyLibraryView />}

            {activeTab === 'monitor' &&
              (isAuthenticated ? (
                <Suspense fallback={<LoadingBlock label="正在加载策略监控…" />}>
                  <MonitorWorkspace />
                </Suspense>
              ) : (
                protectedPrompt('登录后访问策略监控', '登录后可以查看已发布策略的净值、回撤、相关性与逐笔成交复盘。')
              ))}
          </ErrorBoundary>

          <RiskFooter />
        </main>
      </div>

      <ErrorBoundary area="底部状态栏">
        <ArenaBottomBar />
      </ErrorBoundary>

      <PnlShareCardModal />
      <AuthModal />
      <PasswordRecoveryModal />
      <RiskAcknowledgement />
    </div>
  );
};
