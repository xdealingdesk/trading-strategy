import React, { useMemo, useState } from 'react';
import { Activity, CandlestickChart, Database, GitCompare, LayoutList } from 'lucide-react';
import { useAuth } from '../../auth/AuthContext';
import { useMonitorHealth, useStrategies } from '../../hooks/useMonitorData';
import { TONE_PILL } from '../../lib/marketMeta';
import type { StrategySummaryDto } from '../../types/quant';
import { EmptyState, ErrorNotice, LoadingBlock } from '../ui/QueryState';
import { useToast } from '../ui/ToastProvider';
import { MultiStrategyComparePanel } from './MultiStrategyComparePanel';
import { DEFAULT_CANDLE_TF, MAX_COMPARE, monitorDataMeta, supportedTimeframe, topByReturn } from './monitorFormat';
import { Mt5PoolModal } from './Mt5PoolModal';
import { PortfolioKpiBar } from './PortfolioKpiBar';
import { StrategyDetailView } from './StrategyDetailView';
import { StrategyLeaderboard } from './StrategyLeaderboard';

type SubTab = 'list' | 'compare' | 'detail';

const EMPTY: StrategySummaryDto[] = [];

const SUB_TABS: { id: SubTab; label: string; icon: React.ReactNode }[] = [
  { id: 'list', label: '策略列表', icon: <LayoutList className="h-3 w-3" aria-hidden="true" /> },
  { id: 'compare', label: '曲线对比', icon: <GitCompare className="h-3 w-3" aria-hidden="true" /> },
  { id: 'detail', label: '成交复盘', icon: <CandlestickChart className="h-3 w-3" aria-hidden="true" /> },
];

/**
 * Strategy monitor: list, comparison and per-strategy replay of the strategy accounts visible to the user.
 * Owns the selection state; the strategy list and server health are fetched once here and passed down.
 */
export const MonitorWorkspace: React.FC = () => {
  const { isAdmin } = useAuth();
  const toast = useToast();
  const strategiesQuery = useStrategies();
  const healthQuery = useMonitorHealth();
  const strategies = strategiesQuery.data ?? EMPTY;

  const [subTab, setSubTab] = useState<SubTab>('list');
  const [selectedId, setSelectedId] = useState('');
  // null = not chosen yet: defaults to the top 4 by return once the list has loaded.
  const [compareIds, setCompareIds] = useState<string[] | null>(null);
  // null = use the strategy's own timeframe.
  const [candleTf, setCandleTf] = useState<string | null>(null);
  const [poolOpen, setPoolOpen] = useState(false);

  if (compareIds === null && strategies.length > 0) setCompareIds(topByReturn(strategies, 4));

  // Strategies can disappear (pool change, unpublished): selections only refer to listed strategies.
  // The list is pushed every few seconds; the JSON key keeps activeCompare's identity stable meanwhile, so
  // the comparison charts are not re-fed on every push.
  const validIds = useMemo(() => new Set(strategies.map((s) => s.strategyId)), [strategies]);
  const activeCompareKey = JSON.stringify((compareIds ?? []).filter((id) => validIds.has(id)));
  const activeCompare = useMemo(() => JSON.parse(activeCompareKey) as string[], [activeCompareKey]);
  const activeId = validIds.has(selectedId) ? selectedId : (strategies[0]?.strategyId ?? '');
  const activeStrategy = strategies.find((s) => s.strategyId === activeId);
  const timeframe = candleTf ?? supportedTimeframe(activeStrategy?.timeframe) ?? DEFAULT_CANDLE_TF;

  const toggleCompare = (id: string) => {
    if (activeCompare.includes(id)) {
      setCompareIds(activeCompare.filter((x) => x !== id));
    } else if (activeCompare.length >= MAX_COMPARE) {
      toast.info(`最多同时对比 ${MAX_COMPARE} 个策略，请先移除一个`);
    } else {
      setCompareIds([...activeCompare, id]);
    }
  };
  const selectStrategy = (id: string) => {
    setSelectedId(id);
    setCandleTf(null);
  };
  const openStrategy = (id: string) => {
    selectStrategy(id);
    setSubTab('detail');
  };

  const dataMeta = monitorDataMeta(healthQuery.data);
  const showDataBanner = healthQuery.data !== undefined && (dataMeta.tone === 'warn' || dataMeta.tone === 'danger');

  let body: React.ReactNode;
  if (!strategiesQuery.data) {
    body = strategiesQuery.isError ? (
      <ErrorNotice title="策略列表加载失败" error={strategiesQuery.error} onRetry={() => void strategiesQuery.refetch()} />
    ) : (
      <LoadingBlock label="正在加载策略列表…" />
    );
  } else if (strategies.length === 0) {
    body = isAdmin ? (
      <EmptyState
        title="还没有策略账户"
        description="账户池中还没有可监控的策略账户。"
        action={
          <button
            type="button"
            onClick={() => setPoolOpen(true)}
            className="rounded-lg border border-[#2A2D36] px-3 py-1.5 text-xs font-bold text-[#C4CCCC] hover:border-[#86D99F] hover:text-[#86D99F]"
          >
            打开账户池
          </button>
        }
      />
    ) : (
      <EmptyState title="暂无可查看的策略" description="当前没有向你开放的策略账户。" />
    );
  } else if (subTab === 'list') {
    body = (
      <StrategyLeaderboard
        strategies={strategies}
        compareIds={activeCompare}
        onToggleCompare={toggleCompare}
        onOpenStrategy={openStrategy}
        onJumpToCompare={() => setSubTab('compare')}
      />
    );
  } else if (subTab === 'compare') {
    body = (
      <MultiStrategyComparePanel
        strategies={strategies}
        selectedIds={activeCompare}
        onToggle={toggleCompare}
        onSetSelection={(ids) => setCompareIds(ids.slice(0, MAX_COMPARE))}
      />
    );
  } else {
    body = (
      <StrategyDetailView
        key={activeId}
        strategyId={activeId}
        strategies={strategies}
        timeframe={timeframe}
        onTimeframeChange={setCandleTf}
        onSelectStrategy={selectStrategy}
        onBack={() => setSubTab('list')}
      />
    );
  }

  return (
    <div className="space-y-3">
      <div className="tx-panel flex flex-wrap items-center justify-between gap-2 rounded-xl px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <Activity className="h-4 w-4 text-[#86D99F]" aria-hidden="true" />
          <h2 className="text-sm font-extrabold text-[#F0F5F5]">策略监控</h2>
          {healthQuery.data ? (
            <span title={dataMeta.description} className={`rounded-full px-2.5 py-0.5 text-[10.5px] font-bold ${TONE_PILL[dataMeta.tone]}`}>
              {dataMeta.label}
            </span>
          ) : healthQuery.isError ? (
            <span className={`rounded-full px-2.5 py-0.5 text-[10.5px] font-bold ${TONE_PILL.neutral}`}>数据状态未知</span>
          ) : null}
          <span className="hidden text-[11px] text-[#757E80] sm:inline">策略账户的净值、回撤、成交与持仓</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {isAdmin && (
            <button
              type="button"
              onClick={() => setPoolOpen(true)}
              className="inline-flex items-center gap-1 rounded-lg border border-[#2B2D36] bg-[#18191E] px-2.5 py-1 text-xs font-bold text-[#E4E4E7] transition hover:border-[#86D99F] hover:text-[#F0F5F5]"
            >
              <Database className="h-3.5 w-3.5" aria-hidden="true" /> 账户池
            </button>
          )}
          <div className="flex items-center gap-1 rounded-lg bg-[#0C0C0F] p-1 text-xs" role="group" aria-label="策略监控视图">
            {SUB_TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                aria-pressed={subTab === t.id}
                onClick={() => setSubTab(t.id)}
                className={`inline-flex items-center gap-1 rounded px-2.5 py-1 font-bold transition ${
                  subTab === t.id ? 'bg-[#252830] text-[#86D99F]' : 'text-[#757E80] hover:text-[#F0F5F5]'
                }`}
              >
                {t.icon}
                {t.label}
                {t.id === 'list' && strategiesQuery.data ? ` (${strategies.length})` : ''}
              </button>
            ))}
          </div>
        </div>
      </div>

      {showDataBanner && (
        <div
          role="status"
          className={`rounded-xl border px-4 py-2 text-xs ${
            dataMeta.tone === 'danger' ? 'border-[#F26682]/40 bg-[#1F1216] text-[#F26682]' : 'border-[#F2C366]/30 bg-[#1F1A12] text-[#F2C366]'
          }`}
        >
          {dataMeta.description}
        </div>
      )}
      {healthQuery.isError && !healthQuery.data && (
        <ErrorNotice compact title="无法获取服务端数据状态" error={healthQuery.error} onRetry={() => void healthQuery.refetch()} />
      )}

      <PortfolioKpiBar strategies={strategies} />

      {strategiesQuery.data && strategiesQuery.isError && (
        <ErrorNotice
          compact
          title="策略列表自动刷新失败，当前显示的是上次成功加载的数据"
          error={strategiesQuery.error}
          onRetry={() => void strategiesQuery.refetch()}
        />
      )}

      {body}

      {isAdmin && poolOpen && <Mt5PoolModal health={healthQuery.data} onClose={() => setPoolOpen(false)} />}
    </div>
  );
};
