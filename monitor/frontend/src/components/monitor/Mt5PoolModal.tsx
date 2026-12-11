import React, { useEffect, useId, useRef, useState } from 'react';
import { Database, RefreshCw, Trash2, X } from 'lucide-react';
import { useAuth } from '../../auth/AuthContext';
import { useMt5Pool, usePoolActions } from '../../hooks/useMonitorData';
import { fmtUsd } from '../../lib/format';
import { TONE_PILL } from '../../lib/marketMeta';
import type { MonitorHealthDto } from '../../types/quant';
import { EmptyState, ErrorNotice, LoadingBlock } from '../ui/QueryState';
import { isDemoMode, isManagerMode, poolAccountHasFigures, poolTradeModeMeta } from './monitorFormat';
import { Mt5PoolAddForm } from './Mt5PoolAddForm';

interface Mt5PoolModalProps {
  health: MonitorHealthDto | undefined;
  onClose: () => void;
}

/**
 * Administration of the MT5 account pool (admin only; the server enforces it as well). Removal asks for
 * confirmation inside usePoolActions().removeAccount.
 */
export const Mt5PoolModal: React.FC<Mt5PoolModalProps> = ({ health, onClose }) => {
  const { isAdmin } = useAuth();
  const titleId = useId();
  const pool = useMt5Pool(isAdmin, true);
  const { addAccount, removeAccount, refresh } = usePoolActions();
  const [removing, setRemoving] = useState<number | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const removingRef = useRef(false);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    dialogRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      // While a removal is pending, Escape belongs to its confirmation dialog.
      if (e.key === 'Escape' && !removingRef.current) onCloseRef.current();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  if (!isAdmin) return null;

  const manager = isManagerMode(health);
  const demo = isDemoMode(health);
  const accounts = pool.data ?? [];

  const remove = async (login: number, name: string) => {
    removingRef.current = true;
    setRemoving(login);
    try {
      await removeAccount(login, name);
    } finally {
      removingRef.current = false;
      setRemoving(null);
    }
  };
  const reload = async () => {
    setRefreshing(true);
    try {
      await refresh();
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="tx-panel flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-[#2A2D36] bg-[#111214] shadow-2xl focus:outline-none"
      >
        <div className="flex items-center justify-between border-b border-[#22242A] bg-[#0C0C0F] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Database className="h-4 w-4 text-[#86D99F]" aria-hidden="true" />
            <div>
              <h3 id={titleId} className="text-sm font-extrabold text-[#F0F5F5]">
                策略账户池
              </h3>
              <p className="text-[11px] text-[#757E80]">仅管理员可见 · 服务端以只读方式同步这些 MT5 账户</p>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void reload()}
              aria-label="刷新账户池"
              title="刷新账户池"
              className="rounded-lg border border-[#262932] bg-[#15161A] p-1.5 text-[#C4CCCC] hover:border-[#86D99F] hover:text-[#F0F5F5]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing || pool.isFetching ? 'animate-spin text-[#86D99F]' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭"
              className="rounded-lg border border-[#262932] bg-[#15161A] p-1.5 text-[#C4CCCC] hover:border-[#F26682] hover:text-[#F0F5F5]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="space-y-4 overflow-y-auto p-5">
          {manager && (
            <p className="rounded-xl border border-[#24242A] bg-[#121215] p-3 text-xs leading-relaxed text-[#C4CCCC]">
              服务端通过 MT5 管理端接口自动发现策略账户，账户池由服务端维护，此处不能手动添加或移除。
            </p>
          )}
          {demo && (
            <p className="rounded-xl border border-[#F2C366]/30 bg-[#1F1A12] p-3 text-xs leading-relaxed text-[#F2C366]">
              服务端当前运行在演示模式：账户池中的账户不会被同步，策略监控显示的是模拟数据。这里的修改只会在服务端切换到
              MT5 同步模式后生效。
            </p>
          )}

          <section aria-label="账户列表">
            <div className="mb-2 flex items-center justify-between text-xs">
              <span className="font-bold text-[#C4CCCC]">账户（{accounts.length}）</span>
              <span className="text-[10.5px] text-[#757E80]">每 4 秒自动刷新</span>
            </div>
            {!pool.data ? (
              pool.isError ? (
                <ErrorNotice title="账户池加载失败" error={pool.error} onRetry={() => void pool.refetch()} />
              ) : (
                <LoadingBlock label="正在加载账户池…" />
              )
            ) : accounts.length === 0 ? (
              <EmptyState title="账户池为空" description={manager ? '服务端尚未发现策略账户。' : '使用下方表单添加只读策略账户。'} />
            ) : (
              <div className="overflow-x-auto rounded-xl border border-[#22242A] bg-[#0C0C0F]">
                {pool.isError && (
                  <ErrorNotice
                    compact
                    className="m-2"
                    title="账户池自动刷新失败，当前显示的是上次成功加载的数据"
                    error={pool.error}
                    onRetry={() => void pool.refetch()}
                  />
                )}
                <table className="w-full min-w-[760px] border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-[#1E2027] text-[10px] text-[#757E80]">
                      <th scope="col" className="px-3 py-2 font-semibold">账号 / 类型</th>
                      <th scope="col" className="px-2.5 py-2 font-semibold">名称 / 分组</th>
                      <th scope="col" className="px-2.5 py-2 font-semibold">服务器 / 杠杆</th>
                      <th scope="col" className="px-2.5 py-2 text-right font-semibold">余额 / 净值</th>
                      <th scope="col" className="px-2.5 py-2 text-right font-semibold">成交 / 持仓</th>
                      <th scope="col" className="px-3 py-2 text-right font-semibold">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1A1C22]">
                    {accounts.map((acc) => {
                      const mode = poolTradeModeMeta(acc.tradeMode);
                      const figures = poolAccountHasFigures(acc.tradeMode);
                      return (
                        <tr key={acc.login} className="align-top hover:bg-[#15161A]">
                          <td className="px-3 py-2">
                            <div className="flex items-center gap-1.5">
                              <span
                                className={`h-2 w-2 rounded-full ${acc.connected ? 'bg-[#86D99F]' : 'bg-[#F2C366]'}`}
                                title={acc.connected ? '已连接' : '未连接'}
                                aria-hidden="true"
                              />
                              <span className="sr-only">{acc.connected ? '已连接' : '未连接'}</span>
                              <span className="font-mono-num font-bold text-[#F0F5F5]">{acc.login}</span>
                            </div>
                            <span title={mode.description} className={`mt-1 inline-block rounded px-1.5 text-[10px] font-bold ${TONE_PILL[mode.tone]}`}>
                              {mode.label}
                            </span>
                          </td>
                          <td className="px-2.5 py-2">
                            <div className="max-w-[200px] truncate font-semibold text-[#F0F5F5]">{acc.name || '—'}</div>
                            <div className="font-mono-num max-w-[200px] truncate text-[10px] text-[#757E80]">{acc.group || '—'}</div>
                            {acc.error && <div className="mt-0.5 max-w-[260px] text-[10px] text-[#F2C366]">{acc.error}</div>}
                          </td>
                          <td className="font-mono-num px-2.5 py-2 text-[#C4CCCC]">
                            <div className="max-w-[180px] truncate">{acc.server || '—'}</div>
                            <div className="text-[10px] text-[#757E80]">
                              {acc.timeframe || '—'} · {figures && acc.leverage > 0 ? `1:${acc.leverage}` : '杠杆 —'}
                            </div>
                          </td>
                          <td className="font-mono-num px-2.5 py-2 text-right">
                            <div className="font-bold text-[#F0F5F5]">{figures ? fmtUsd(acc.balance) : '—'}</div>
                            <div className="text-[10px] text-[#757E80]">净值 {figures ? fmtUsd(acc.equity) : '—'}</div>
                          </td>
                          <td className="font-mono-num px-2.5 py-2 text-right text-[#C4CCCC]">
                            <div>{figures ? `${acc.dealsCount} 笔成交` : '—'}</div>
                            <div className="text-[10px] text-[#757E80]">{figures ? `${acc.openPositionsCount} 笔持仓` : ''}</div>
                          </td>
                          <td className="px-3 py-2 text-right">
                            {manager ? (
                              <span className="text-[10px] text-[#757E80]">服务端维护</span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => void remove(acc.login, acc.name)}
                                disabled={removing !== null}
                                aria-label={`移除账号 ${acc.login}`}
                                title="从账户池移除"
                                className="rounded-md border border-[#2A2D36] bg-[#18191E] p-1.5 text-[#757E80] transition hover:border-[#F26682] hover:text-[#F26682] disabled:opacity-40"
                              >
                                <Trash2 className={`h-3.5 w-3.5 ${removing === acc.login ? 'animate-pulse text-[#F26682]' : ''}`} />
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {!manager && <Mt5PoolAddForm accounts={accounts} onAdd={addAccount} />}
        </div>
      </div>
    </div>
  );
};
