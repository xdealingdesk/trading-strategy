import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowUpDown, Library, RotateCcw, SlidersHorizontal, Unplug } from 'lucide-react';
import { useAuth } from '../../auth/AuthContext';
import { useLibraryStatus, useLibraryStrategies } from '../../hooks/useLibraryData';
import { ApiError } from '../../lib/http';
import { LIBRARY_DISCLAIMER, LIBRARY_RISKS, LIBRARY_STAGES, fmtIsoAgo, riskMeta, stageMeta } from '../../lib/libraryMeta';
import { FAMILY_ZH, familyLabel } from '../../lib/strategyCatalog';
import type { LibraryStrategyDto } from '../../types/library';
import { EmptyState, ErrorNotice, LoadingBlock } from '../ui/QueryState';
import { LibrarySignalTape } from './LibrarySignalTape';
import { StrategyCard } from './StrategyCard';
import { StrategyDetail } from './StrategyDetail';
import { ENTRY_CHECKS } from './LibraryBadges';
import { BacktestArchive } from './BacktestArchive';

type SortKey = 'magic' | 'return' | 'pf' | 'drawdown' | 'score';

const SORTS: { key: SortKey; label: string; /** Natural order: true = larger first. */ descending: boolean }[] = [
  { key: 'magic', label: '默认顺序', descending: false },
  { key: 'return', label: '累计收益率', descending: true },
  { key: 'pf', label: '盈亏比', descending: true },
  { key: 'drawdown', label: '最大回撤', descending: false },
  { key: 'score', label: '入场接近度', descending: true },
];

/** Sort value; missing values (and a profit factor without closed trades) become -Infinity and sort last. */
function sortValue(s: LibraryStrategyDto, key: SortKey): number {
  let v: number;
  switch (key) {
    case 'return':
      v = s.returnPct;
      break;
    case 'pf':
      v = s.totalTrades > 0 ? s.profitFactor : Number.NaN;
      break;
    case 'drawdown':
      v = Math.abs(s.maxDrawdownPct);
      break;
    case 'score':
      v = s.score;
      break;
    default:
      v = s.magic;
  }
  return typeof v === 'number' && Number.isFinite(v) ? v : Number.NEGATIVE_INFINITY;
}

interface Filters {
  family: string;
  risk: string;
  symbol: string;
  stage: string;
  funding: string;
  entry: string;
}

const NO_FILTERS: Filters = { family: '', risk: '', symbol: '', stage: '', funding: '', entry: '' };

/** "Now" for relative times, refreshed every 15 s. */
function useNowMs(intervalMs = 15_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs]);
  return now;
}

const SELECT =
  'rounded-lg border border-[#252830] bg-[#15161A] px-2 py-1 text-[11px] text-[#E4E8EB] focus:border-[#86D99F] focus:outline-none';

/**
 * 策略库: the library EAs (MT5, shadow mode) with live stage, performance and backtests; a detail view per
 * instance (magic) and a tape of the newest fills. Data is polled; polling pauses while the tab is hidden.
 */
export const StrategyLibraryView: React.FC = () => {
  const [selectedMagic, setSelectedMagic] = useState<number | null>(null);
  const [archive, setArchive] = useState(false);
  const nowMs = useNowMs();

  const openDetail = useCallback((magic: number) => {
    setSelectedMagic(magic);
    window.scrollTo({ top: 0 });
  }, []);
  const closeDetail = useCallback(() => setSelectedMagic(null), []);

  if (selectedMagic !== null) {
    return <StrategyDetail magic={selectedMagic} nowMs={nowMs} onBack={closeDetail} />;
  }
  return (
    <div className="space-y-3">
      <nav aria-label="策略库视图" className="flex items-center gap-1">
        {[{ archive: false, label: '前向运行' }, { archive: true, label: 'EA 回测档案' }].map((tab) => (
          <button type="button" key={tab.label} onClick={() => setArchive(tab.archive)} aria-pressed={archive === tab.archive}
            className={`rounded-lg px-3 py-2 text-xs font-bold ${archive === tab.archive ? 'bg-[#234334] text-[#A2ECBD]' : 'bg-[#1C1E23] text-[#A3ABAD]'}`}>
            {tab.label}
          </button>
        ))}
      </nav>
      {archive ? <BacktestArchive /> : <LibraryOverview nowMs={nowMs} onOpen={openDetail} />}
    </div>
  );
};

const LibraryOverview: React.FC<{ nowMs: number; onOpen: (magic: number) => void }> = ({ nowMs, onOpen }) => {
  const { openAuth } = useAuth();
  const statusQuery = useLibraryStatus();
  const configured = statusQuery.data?.configured === true;
  const strategiesQuery = useLibraryStrategies(configured);

  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [sortKey, setSortKey] = useState<SortKey>('magic');
  const [reversed, setReversed] = useState(false);

  const strategies = useMemo(() => strategiesQuery.data ?? [], [strategiesQuery.data]);

  const options = useMemo(() => {
    const families = new Set<string>(Object.keys(FAMILY_ZH));
    const symbols = new Set<string>();
    for (const s of strategies) {
      if (s.family) families.add(s.family.toUpperCase());
      if (s.symbol) symbols.add(s.symbol);
    }
    return {
      families: Array.from(families),
      symbols: Array.from(symbols).sort(),
    };
  }, [strategies]);

  const visible = useMemo(() => {
    const sort = SORTS.find((x) => x.key === sortKey) ?? SORTS[0];
    const direction = (sort.descending ? -1 : 1) * (reversed ? -1 : 1);
    return strategies
      .filter(
        (s) =>
          (!filters.family || (s.family ?? '').toUpperCase() === filters.family) &&
          (!filters.risk || (s.riskClass ?? '').toUpperCase() === filters.risk) &&
          (!filters.symbol || s.symbol === filters.symbol) &&
          (!filters.stage || (s.stage ?? '').toUpperCase() === filters.stage) &&
          (!filters.funding || (s.accountKind || 'UNVERIFIED') === filters.funding) &&
          (!filters.entry || (s.execution?.status ?? 'UNKNOWN') === filters.entry),
      )
      .slice()
      .sort((a, b) => {
        const va = sortValue(a, sortKey);
        const vb = sortValue(b, sortKey);
        if (va === vb) return a.magic - b.magic;
        // Infinity guards (profit factor without trades) stay last in both directions.
        if (va === Number.NEGATIVE_INFINITY) return 1;
        if (vb === Number.NEGATIVE_INFINITY) return -1;
        return (va - vb) * direction;
      });
  }, [strategies, filters, sortKey, reversed]);

  const filtered = Object.values(filters).some(Boolean);
  const setFilter = (key: keyof Filters) => (e: React.ChangeEvent<HTMLSelectElement>) =>
    setFilters((f) => ({ ...f, [key]: e.target.value }));

  const status = statusQuery.data;
  const unauthorized = (err: unknown) => (err instanceof ApiError && err.isUnauthorized ? () => openAuth('signin') : undefined);

  // ---------- page states ----------
  let body: React.ReactNode;
  if (statusQuery.isPending) {
    body = <LoadingBlock label="正在连接策略库…" />;
  } else if (!status) {
    body = (
      <ErrorNotice
        error={statusQuery.error}
        title="策略库状态加载失败"
        onRetry={() => void statusQuery.refetch()}
        onSignIn={unauthorized(statusQuery.error)}
      />
    );
  } else if (!status.configured) {
    body = (
      <EmptyState
        icon={<Unplug className="h-6 w-6" />}
        title="策略库未连接"
        description="服务端尚未接入策略库的数据源，暂时没有可显示的策略。"
      />
    );
  } else if (strategiesQuery.isPending) {
    body = <LoadingBlock label="正在加载策略…" />;
  } else if (!strategiesQuery.data) {
    body = (
      <ErrorNotice
        error={strategiesQuery.error}
        title="策略列表加载失败"
        onRetry={() => void strategiesQuery.refetch()}
        onSignIn={unauthorized(strategiesQuery.error)}
      />
    );
  } else if (strategies.length === 0) {
    body = <EmptyState icon={<Library className="h-6 w-6" />} title="策略库暂无策略" description="数据源已连接，但还没有收到任何策略的遥测数据。" />;
  } else {
    const allOffline = strategies.every((s) => !s.online);
    body = (
      <div className="space-y-3">
        {allOffline && (
          <p role="status" className="rounded-lg bg-[#1C1E23] px-3 py-1.5 text-[11px] text-[#A3ABAD]">
            全部策略离线：遥测数据已超时未更新，下方显示的是最后一次收到的数据。
          </p>
        )}
        {strategiesQuery.isError && (
          <p role="status" className="rounded-lg bg-[#221C10] px-3 py-1.5 text-[11px] text-[#F2C366]">
            刷新失败，显示的是上一次加载的数据。
          </p>
        )}

        {/* ---------- filters & sort ---------- */}
        <div className="tx-panel flex flex-wrap items-center gap-2 rounded-xl px-3 py-2">
          <SlidersHorizontal className="h-3.5 w-3.5 text-[#757E80]" aria-hidden />
          <select value={filters.funding} onChange={setFilter('funding')} aria-label="按成交来源筛选" className={SELECT}>
            <option value="">全部成交来源</option>
            <option value="SHADOW_STRATEGY">EA 虚拟成交</option>
            <option value="TEST_STRATEGY">测试资金券商成交</option>
            <option value="LIVE_STRATEGY">真实资金券商成交</option>
            <option value="UNVERIFIED">资金性质待核实</option>
          </select>
          <select value={filters.entry} onChange={setFilter('entry')} aria-label="按入场条件筛选" className={SELECT}>
            <option value="">全部入场条件</option>
            {Object.entries(ENTRY_CHECKS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
          <select value={filters.family} onChange={setFilter('family')} aria-label="按策略类型筛选" className={SELECT}>
            <option value="">全部类型</option>
            {options.families.map((f) => (
              <option key={f} value={f}>
                {familyLabel(f)}
              </option>
            ))}
          </select>
          <select value={filters.risk} onChange={setFilter('risk')} aria-label="按风险等级筛选" className={SELECT}>
            <option value="">全部风险等级</option>
            {LIBRARY_RISKS.map((r) => (
              <option key={r} value={r}>
                {riskMeta(r).label}
              </option>
            ))}
          </select>
          <select value={filters.symbol} onChange={setFilter('symbol')} aria-label="按品种筛选" className={SELECT}>
            <option value="">全部品种</option>
            {options.symbols.map((sym) => (
              <option key={sym} value={sym}>
                {sym}
              </option>
            ))}
          </select>
          <select value={filters.stage} onChange={setFilter('stage')} aria-label="按状态筛选" className={SELECT}>
            <option value="">全部状态</option>
            {LIBRARY_STAGES.map((st) => (
              <option key={st} value={st}>
                {stageMeta(st).label}
              </option>
            ))}
          </select>
          {filtered && (
            <button
              type="button"
              onClick={() => setFilters(NO_FILTERS)}
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#8E98A8] transition hover:text-white"
            >
              <RotateCcw className="h-3 w-3" aria-hidden />
              清除筛选
            </button>
          )}

          <div className="ml-auto flex items-center gap-1.5">
            <span className="text-[10.5px] text-[#757E80]">排序</span>
            <select
              value={sortKey}
              onChange={(e) => {
                setSortKey(e.target.value as SortKey);
                setReversed(false);
              }}
              aria-label="排序方式"
              className={SELECT}
            >
              {SORTS.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => setReversed((r) => !r)}
              title="切换升序 / 降序"
              aria-label="切换升序或降序"
              className="inline-flex items-center gap-1 rounded-lg border border-[#252830] bg-[#15161A] px-2 py-1 text-[11px] text-[#C4CCCC] transition hover:text-white"
            >
              <ArrowUpDown className="h-3 w-3" aria-hidden />
              {sortDirectionLabel(sortKey, reversed)}
            </button>
          </div>
        </div>

        <p className="text-[10.5px] text-[#757E80]">
          显示 {visible.length} / {strategies.length} 个策略实例
        </p>

        {visible.length === 0 ? (
          <EmptyState
            title="没有符合筛选条件的策略"
            action={
              <button
                type="button"
                onClick={() => setFilters(NO_FILTERS)}
                className="rounded-full border border-[#2E2E35] px-4 py-1.5 text-xs font-bold text-white transition hover:border-white"
              >
                清除筛选
              </button>
            }
          />
        ) : (
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 2xl:grid-cols-3">
            {visible.map((s) => (
              <StrategyCard key={s.magic} strategy={s} nowMs={nowMs} onOpen={onOpen} />
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <header className="tx-panel flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <Library className="h-5 w-5 shrink-0 text-[#86D99F]" aria-hidden />
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-sm font-extrabold text-[#F0F5F5]">
              策略库
            </h2>
            <p className="text-[11px] leading-relaxed text-[#757E80]">
              查看每个策略的运行模式、最近成交、风险指标和历史回测。
            </p>
          </div>
        </div>
        {status?.configured && (
          <div className="font-mono-num flex items-center gap-4 text-[11px]">
            <div>
              <div className="font-sans text-[10px] text-[#757E80]">策略实例</div>
              <div className="font-bold text-[#F0F5F5]">{status.strategies}</div>
            </div>
            <div>
              <div className="font-sans text-[10px] text-[#757E80]">在线</div>
              <div className={`font-bold ${status.online > 0 ? 'text-[#86D99F]' : 'text-[#A3ABAD]'}`}>
                {status.online} / {status.strategies}
              </div>
            </div>
            <div>
              <div className="font-sans text-[10px] text-[#757E80]">最后更新</div>
              <div className="font-sans font-bold text-[#C4CCCC]">{status.lastUpdateUtc ? fmtIsoAgo(status.lastUpdateUtc, nowMs) : '—'}</div>
            </div>
          </div>
        )}
      </header>

      <div className="grid grid-cols-1 gap-3 xl:grid-cols-[minmax(0,1fr)_300px]">
        <div className="min-w-0">{body}</div>
        {configured && (
          <aside className="min-w-0 xl:sticky xl:top-[60px] xl:self-start">
            <LibrarySignalTape nowMs={nowMs} onOpen={onOpen} />
          </aside>
        )}
      </div>

      <p className="text-[10.5px] leading-relaxed text-[#5D6466]">{LIBRARY_DISCLAIMER}</p>
    </div>
  );
};

function sortDirectionLabel(key: SortKey, reversed: boolean): string {
  const sort = SORTS.find((s) => s.key === key) ?? SORTS[0];
  const descending = sort.descending !== reversed;
  if (key === 'magic') return descending ? '倒序' : '正序';
  if (key === 'drawdown') return descending ? '大→小' : '小→大';
  return descending ? '高→低' : '低→高';
}
