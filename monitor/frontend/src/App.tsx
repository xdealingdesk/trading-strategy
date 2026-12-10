import React, { useCallback, useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  CandlestickChart,
  GitCompare,
  LayoutGrid,
  Radio,
  Settings,
  WifiOff,
} from 'lucide-react';
import {
  loadConnectionConfig,
  saveConnectionConfig,
  type ConnectionConfig,
} from './lib/connection';
import { quantApi } from './lib/api';
import { useLiveMonitor } from './hooks/useLiveMonitor';
import type { LiveSnapshotBroadcastDto } from './types/quant';
import { PortfolioKpiBar } from './components/PortfolioKpiBar';
import { StrategyLeaderboard } from './components/StrategyLeaderboard';
import { MultiStrategyComparePanel } from './components/MultiStrategyComparePanel';
import { StrategyDetailView } from './components/StrategyDetailView';
import { ConnectionModal } from './components/ConnectionModal';

type ActiveTab = 'overview' | 'compare' | 'detail';

export const App: React.FC = () => {
  const queryClient = useQueryClient();
  const [conn, setConn] = useState<ConnectionConfig>(() => loadConnectionConfig());
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<ActiveTab>('overview');
  const [selectedStrategyId, setSelectedStrategyId] = useState<string>('gr-s1-supertrend-m30');
  const [compareIds, setCompareIds] = useState<string[]>([
    'gr-s1-supertrend-m30',
    'gr-s2-xhs-ai-h1',
    'gr-s3-gold-london-orb',
    'gr-s5-nas-momentum-m15',
  ]);
  const [candleTimeframe, setCandleTimeframe] = useState<string>('M30');

  const healthQuery = useQuery({
    queryKey: ['health', conn.apiBaseUrl, conn.apiKey],
    queryFn: () => quantApi.getHealth(conn),
    refetchInterval: 15_000,
  });

  const overviewQuery = useQuery({
    queryKey: ['overview', conn.apiBaseUrl, conn.apiKey],
    queryFn: () => quantApi.getOverview(conn),
    refetchInterval: 10_000,
  });

  const strategiesQuery = useQuery({
    queryKey: ['strategies', conn.apiBaseUrl, conn.apiKey],
    queryFn: () => quantApi.getStrategies(conn),
    refetchInterval: 10_000,
  });

  // Auto-sync default selected strategy & compare list when live strategies load
  useEffect(() => {
    const list = strategiesQuery.data;
    if (!list || list.length === 0) return;
    if (!list.some((s) => s.strategyId === selectedStrategyId)) {
      setSelectedStrategyId(list[0].strategyId);
    }
    if (!compareIds.some((id) => list.some((s) => s.strategyId === id))) {
      setCompareIds(list.slice(0, Math.min(4, list.length)).map((s) => s.strategyId));
    }
  }, [strategiesQuery.data, selectedStrategyId, compareIds]);

  // Real-time SignalR push updates query cache directly (zero extra HTTP polling jitter!)
  const handleLiveSnapshot = useCallback(
    (snapshot: LiveSnapshotBroadcastDto) => {
      queryClient.setQueryData(['overview', conn.apiBaseUrl, conn.apiKey], snapshot.overview);
      queryClient.setQueryData(['strategies', conn.apiBaseUrl, conn.apiKey], snapshot.strategies);
    },
    [queryClient, conn.apiBaseUrl, conn.apiKey],
  );

  const { status: signalRStatus } = useLiveMonitor(conn, handleLiveSnapshot);

  const compareQuery = useQuery({
    queryKey: ['compare', conn.apiBaseUrl, conn.apiKey, compareIds.join(',')],
    queryFn: () => quantApi.compareStrategies(conn, compareIds),
    enabled: activeTab === 'compare' && compareIds.length > 0,
  });

  const detailQuery = useQuery({
    queryKey: ['detail', conn.apiBaseUrl, conn.apiKey, selectedStrategyId],
    queryFn: () => quantApi.getStrategyDetail(conn, selectedStrategyId),
    enabled: activeTab === 'detail' && Boolean(selectedStrategyId),
    refetchInterval: 5_000,
  });

  const dealsQuery = useQuery({
    queryKey: ['deals', conn.apiBaseUrl, conn.apiKey, selectedStrategyId],
    queryFn: () => quantApi.getStrategyDeals(conn, selectedStrategyId, 500),
    enabled: activeTab === 'detail' && Boolean(selectedStrategyId),
  });

  const candlesQuery = useQuery({
    queryKey: ['candles', conn.apiBaseUrl, conn.apiKey, selectedStrategyId, candleTimeframe],
    queryFn: () => quantApi.getStrategyCandles(conn, selectedStrategyId, candleTimeframe, 360),
    enabled: activeTab === 'detail' && Boolean(selectedStrategyId),
    refetchInterval: 10_000,
  });

  const strategies = strategiesQuery.data ?? [];

  const handleToggleCompare = (id: string) => {
    setCompareIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= 12) return [...prev.slice(1), id];
      return [...prev, id];
    });
  };

  const handleOpenStrategy = (id: string) => {
    const found = strategies.find((s) => s.strategyId === id);
    setSelectedStrategyId(id);
    if (found?.timeframe) {
      setCandleTimeframe(found.timeframe);
    }
    setActiveTab('detail');
  };

  const handleSelectTopN = (n: number) => {
    const top = [...strategies]
      .sort((a, b) => b.returnPct - a.returnPct)
      .slice(0, n)
      .map((s) => s.strategyId);
    setCompareIds(top);
  };

  const handleSaveConn = (next: ConnectionConfig) => {
    saveConnectionConfig(next);
    setConn(next);
    void queryClient.invalidateQueries();
  };

  const health = healthQuery.data;
  const apiError = overviewQuery.error || strategiesQuery.error;

  return (
    <div className="min-h-screen pb-10">
      {/* Top Glass Header */}
      <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-[#080b12]/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-[1620px] flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-cyan-500 to-indigo-600 shadow-lg shadow-cyan-500/20">
              <Activity className="h-5 w-5 text-white" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-sm font-bold tracking-tight text-white sm:text-base">
                  QuantMonitor · MT5 多策略量化监控系统
                </h1>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider ${
                    health?.mode === 'Live'
                      ? 'bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/40'
                      : 'bg-indigo-500/15 text-indigo-300 ring-1 ring-indigo-500/40'
                  }`}
                >
                  {health?.mode === 'Live' ? 'MT5 MANAGER LIVE' : 'DEMO SIMULATION'}
                </span>
              </div>
              <p className="text-[11px] text-slate-400">
                .NET 10 LTS + Native MT5 Manager API (只读) · TradingView Lightweight Charts v5 + Apache ECharts
              </p>
            </div>
          </div>

          {/* Primary Navigation Tabs */}
          <nav className="flex items-center rounded-xl border border-slate-800 bg-[#0d1320] p-1 text-xs">
            <button
              type="button"
              onClick={() => setActiveTab('overview')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium transition ${
                activeTab === 'overview'
                  ? 'bg-cyan-500/20 text-cyan-200'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <LayoutGrid className="h-3.5 w-3.5" />
              全策略榜单 ({strategies.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('compare')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium transition ${
                activeTab === 'compare'
                  ? 'bg-cyan-500/20 text-cyan-200'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <GitCompare className="h-3.5 w-3.5" />
              曲线对比 &amp; 相关性
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('detail')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium transition ${
                activeTab === 'detail'
                  ? 'bg-cyan-500/20 text-cyan-200'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <CandlestickChart className="h-3.5 w-3.5" />
              K线订单复盘 &amp; MQ报表
            </button>
          </nav>

          {/* Live SignalR Telemetry + Settings */}
          <div className="flex items-center gap-2.5">
            <div
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium ${
                signalRStatus === 'live'
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                  : 'border-amber-500/30 bg-amber-500/10 text-amber-300'
              }`}
            >
              {signalRStatus === 'live' ? (
                <>
                  <Radio className="h-3.5 w-3.5 animate-pulse text-emerald-400" />
                  <span>SignalR 实时推送中</span>
                </>
              ) : (
                <>
                  <WifiOff className="h-3.5 w-3.5" />
                  <span>{signalRStatus === 'connecting' ? '连接推送中...' : '轮询回退模式'}</span>
                </>
              )}
            </div>

            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-[#0f1522] px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-cyan-500 hover:text-cyan-200"
            >
              <Settings className="h-3.5 w-3.5" />
              连接设置
            </button>
          </div>
        </div>
      </header>

      {/* Main Content Container */}
      <main className="mx-auto max-w-[1620px] space-y-5 px-4 pt-5 sm:px-6">
        {apiError && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-500/40 bg-rose-950/30 px-4 py-3 text-xs text-rose-200">
            <span>
              无法连接后端 API ({apiError instanceof Error ? apiError.message : '网络错误'})。请点击右上角「连接设置」填入你的 .NET 10 后端地址与 API Key。
            </span>
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="rounded-lg bg-rose-500/20 px-3 py-1 font-semibold text-rose-100 hover:bg-rose-500/30"
            >
              打开连接设置
            </button>
          </div>
        )}

        <PortfolioKpiBar overview={overviewQuery.data} />

        {activeTab === 'overview' && (
          <StrategyLeaderboard
            strategies={strategies}
            selectedForCompare={compareIds}
            onToggleCompare={handleToggleCompare}
            onOpenStrategy={handleOpenStrategy}
            onJumpToCompare={() => setActiveTab('compare')}
          />
        )}

        {activeTab === 'compare' && (
          <MultiStrategyComparePanel
            data={compareQuery.data}
            allStrategies={strategies}
            selectedIds={compareIds}
            onToggleId={handleToggleCompare}
            onSelectTopN={handleSelectTopN}
          />
        )}

        {activeTab === 'detail' && (
          <StrategyDetailView
            allStrategies={strategies}
            detail={detailQuery.data}
            deals={dealsQuery.data}
            candles={candlesQuery.data}
            candlesLoading={candlesQuery.isLoading}
            timeframe={candleTimeframe}
            onTimeframeChange={setCandleTimeframe}
            onSelectStrategy={handleOpenStrategy}
            onBack={() => setActiveTab('overview')}
          />
        )}
      </main>

      <ConnectionModal
        open={settingsOpen}
        config={conn}
        onClose={() => setSettingsOpen(false)}
        onSave={handleSaveConn}
      />
    </div>
  );
};
