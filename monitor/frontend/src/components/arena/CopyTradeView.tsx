import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Copy, ListChecks, Users } from 'lucide-react';
import { useAuth } from '../../auth/AuthContext';
import { useCopyTasks, useTraders } from '../../hooks/useArenaData';
import { useWorkspace } from '../../workspace/WorkspaceContext';
import { EmptyState, ErrorNotice, LoadingBlock } from '../ui/QueryState';
import { CopyTaskForm } from './copytrade/CopyTaskForm';
import { CopyTaskTable } from './copytrade/CopyTaskTable';
import type { CopyTaskView } from './copytrade/copyTaskMeta';
import { TraderList } from './copytrade/TraderList';

/**
 * 模拟跟单: follow a published strategy account or a public paper user with the user's own PAPER account.
 * Copies are virtual-money paper trades at the current quote, also when the leader is a live strategy.
 * Rendered by App only for signed-in users and only while features.copyTrade is on.
 */
export const CopyTradeView: React.FC = () => {
  const { openAuth } = useAuth();
  const { copyTarget, clearCopyTarget } = useWorkspace();
  const tradersQuery = useTraders();
  const tasksQuery = useCopyTasks();

  const traders = useMemo(() => tradersQuery.data ?? [], [tradersQuery.data]);
  const tasks = useMemo<CopyTaskView[]>(() => tasksQuery.data ?? [], [tasksQuery.data]);
  const followingIds = useMemo(() => new Set(tasks.map((t) => t.targetTraderId)), [tasks]);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [missingTargetId, setMissingTargetId] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);

  const revealForm = useCallback(() => {
    const form = formRef.current;
    if (!form) return;
    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    form.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'nearest' });
    form.querySelector('select')?.focus({ preventScroll: true });
  }, []);

  // A "跟单" button elsewhere (terminal, strategy library) asked for this trader: preselect it once, then
  // release the request. An id that is not in the list is reported, never replaced by a guess.
  const tradersLoaded = tradersQuery.data !== undefined;
  useEffect(() => {
    if (!copyTarget || !tradersLoaded) return;
    if (traders.some((t) => t.traderId === copyTarget)) {
      setSelectedId(copyTarget);
      setMissingTargetId(null);
      window.requestAnimationFrame(revealForm);
    } else {
      setMissingTargetId(copyTarget);
    }
    clearCopyTarget();
  }, [copyTarget, tradersLoaded, traders, clearCopyTarget, revealForm]);

  // From a trader card: the form may be off screen (narrow layouts), so bring it into view.
  const selectFromCard = useCallback(
    (traderId: string) => {
      setSelectedId(traderId);
      setMissingTargetId(null);
      window.requestAnimationFrame(revealForm);
    },
    [revealForm],
  );

  // From the form's own select; null clears the choice (e.g. after a task was created).
  const selectInForm = useCallback((traderId: string | null) => {
    setSelectedId(traderId);
    if (traderId) setMissingTargetId(null);
  }, []);

  // Data first: a failed background refetch keeps the last list on screen (with a notice).
  const tradersState = tradersLoaded ? 'ready' : tradersQuery.isError ? 'error' : 'loading';

  return (
    <div className="space-y-3">
      <header className="tx-panel flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <Copy className="h-5 w-5 shrink-0 text-[#86D99F]" />
          <div className="min-w-0">
            <h2 className="text-sm font-extrabold text-[#F0F5F5]">模拟跟单</h2>
            <p className="text-[11px] leading-relaxed text-[#757E80]">
              被跟随的策略或用户开仓时，系统按你的设置在你的模拟账户中按当前报价下单。跟随实盘策略时，你的跟单同样是模拟成交。
            </p>
          </div>
        </div>
        <span className="tx-pill-yellow shrink-0 rounded px-2 py-0.5 text-[10.5px] font-bold">模拟盘 · 虚拟资金</span>
      </header>

      <div className="grid grid-cols-1 gap-3 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0 space-y-3">
          <section className="tx-panel overflow-hidden rounded-xl" aria-labelledby="copy-tasks-title">
            <div className="flex items-center gap-2 border-b border-[#22242A] px-4 py-2.5">
              <ListChecks className="h-4 w-4 text-[#86D99F]" />
              <h3 id="copy-tasks-title" className="text-sm font-extrabold text-[#F0F5F5]">
                我的跟单任务{tasksQuery.data ? ` (${tasks.length})` : ''}
              </h3>
            </div>
            {tasksQuery.isError && (
              <ErrorNotice
                compact={Boolean(tasksQuery.data)}
                error={tasksQuery.error}
                title={tasksQuery.data ? '跟单任务刷新失败，以下为上次获取的数据' : '跟单任务加载失败'}
                onRetry={() => void tasksQuery.refetch()}
                onSignIn={() => openAuth('signin')}
                className="m-3"
              />
            )}
            {!tasksQuery.data ? (
              !tasksQuery.isError && <LoadingBlock label="正在加载跟单任务…" />
            ) : tasks.length === 0 ? (
              <EmptyState
                title="还没有跟单任务"
                description="从下方列表选择交易员，设置手数、亏损上限与离场方式后创建。跟单只在你的模拟账户中执行。"
              />
            ) : (
              <CopyTaskTable tasks={tasks} />
            )}
          </section>

          <section className="tx-panel overflow-hidden rounded-xl" aria-labelledby="copy-traders-title">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#22242A] px-4 py-2.5">
              <div className="flex items-center gap-2">
                <Users className="h-4 w-4 text-[#F2C366]" />
                <h3 id="copy-traders-title" className="text-sm font-extrabold text-[#F0F5F5]">
                  可跟单的交易员{tradersLoaded ? ` (${traders.length})` : ''}
                </h3>
              </div>
              <span className="text-[10.5px] text-[#757E80]">平台发布的策略账户与公开资料的模拟盘用户 · 数据由服务端统计</span>
            </div>
            {tradersQuery.isError && (
              <ErrorNotice
                compact={tradersLoaded}
                error={tradersQuery.error}
                title={tradersLoaded ? '交易员列表刷新失败，以下为上次获取的数据' : '交易员列表加载失败'}
                onRetry={() => void tradersQuery.refetch()}
                className="m-3"
              />
            )}
            {!tradersLoaded ? (
              !tradersQuery.isError && <LoadingBlock label="正在加载交易员…" />
            ) : traders.length === 0 ? (
              <EmptyState
                title="暂无可跟单的交易员"
                description="策略账户发布后、或有用户公开模拟盘资料后，会出现在这里。"
              />
            ) : (
              <TraderList
                traders={traders}
                selectedId={selectedId}
                followingIds={followingIds}
                onSelect={selectFromCard}
              />
            )}
          </section>
        </div>

        <CopyTaskForm
          traders={traders}
          tradersState={tradersState}
          tasks={tasks}
          selectedId={selectedId}
          onSelect={selectInForm}
          missingTargetId={missingTargetId}
          onDismissMissing={() => setMissingTargetId(null)}
          formRef={formRef}
        />
      </div>
    </div>
  );
};
