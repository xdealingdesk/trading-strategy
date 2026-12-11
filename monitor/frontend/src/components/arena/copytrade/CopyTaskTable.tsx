import React, { useState } from 'react';
import { Pause, Play, Trash2 } from 'lucide-react';
import { useTradeActions } from '../../../hooks/useTradeActions';
import { useZeroOvernight } from '../../../hooks/useZeroOvernight';
import { fmtNum, fmtUsd, pnlClass } from '../../../lib/format';
import { dateFromUnix, fmtLocalDateTime, fmtLocalShort, fmtUtcDateTime } from '../portfolio/timeFormat';
import { exitText, riskCapText, sizingText, type CopyTaskView } from './copyTaskMeta';

const ICON_BTN =
  'inline-flex items-center justify-center rounded p-1.5 transition disabled:cursor-not-allowed disabled:opacity-40';

/**
 * The user's copy tasks. Pause / resume / delete go through useTradeActions (delete asks for confirmation
 * there). Pausing stops new copies; positions already opened by a task keep their exit settings.
 */
export const CopyTaskTable: React.FC<{ tasks: CopyTaskView[] }> = ({ tasks }) => {
  const { toggleCopyTask, deleteCopyTask } = useTradeActions();
  const zeroOvernight = useZeroOvernight();
  const [busyId, setBusyId] = useState<string | null>(null);

  const run = async (taskId: string, action: () => Promise<boolean>) => {
    setBusyId(taskId);
    await action();
    setBusyId(null);
  };

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[720px] text-left text-xs">
        <thead>
          <tr className="border-b border-[#22242A] bg-[#111214] text-[10.5px] whitespace-nowrap text-[#757E80]">
            <th className="px-3 py-2 font-semibold">状态 / 跟随对象</th>
            <th className="px-2 py-2 font-semibold">仓位方式</th>
            <th className="px-2 py-2 font-semibold">离场方式</th>
            <th className="px-2 py-2 font-semibold">零过夜</th>
            <th className="px-2 py-2 text-right font-semibold">已跟单</th>
            <th className="px-2 py-2 text-right font-semibold">跟单净盈亏</th>
            <th className="px-3 py-2 text-right font-semibold">操作</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[#1E2027]">
          {tasks.map((t) => {
            const busy = busyId === t.taskId;
            const created = new Date(t.createdAtUtc);
            const riskCap = riskCapText(t);
            const skipped = typeof t.skippedCount === 'number' && t.skippedCount > 0 ? t.skippedCount : 0;
            const skipAt = dateFromUnix(t.lastSkipUnix);
            const skipTitle = t.lastSkipReason
              ? `最近一次跳过${skipAt ? `（${fmtLocalDateTime(skipAt)}）` : ''}：${t.lastSkipReason}`
              : undefined;
            return (
              <tr key={t.taskId} className="align-top hover:bg-[#1B1D22]">
                <td className="px-3 py-2.5">
                  <div className="flex items-start gap-2">
                    <span
                      aria-hidden="true"
                      className={`mt-1 h-2 w-2 shrink-0 rounded-full ${t.active ? 'bg-[#86D99F]' : 'bg-[#5D6466]'}`}
                    />
                    <div className="min-w-0">
                      <div className="truncate font-bold text-[#F0F5F5]">{t.targetHandle}</div>
                      <div
                        className="text-[10px] whitespace-nowrap text-[#757E80]"
                        title={`创建于 ${fmtLocalDateTime(created)}（本地）· ${fmtUtcDateTime(created)} UTC`}
                      >
                        <span className={t.active ? 'text-[#86D99F]' : 'text-[#C4CCCC]'}>
                          {t.active ? '运行中' : '已暂停'}
                        </span>{' '}
                        · 创建于 {fmtLocalShort(created)}
                      </div>
                      {skipTitle && (
                        // Server text (why the last leader trade could not be copied), shown verbatim.
                        <div className="mt-0.5 max-w-[240px] truncate text-[10px] text-[#F2C366]" title={skipTitle}>
                          最近跳过：{t.lastSkipReason}
                        </div>
                      )}
                    </div>
                  </div>
                </td>
                <td className="px-2 py-2.5 text-[#C4CCCC]">
                  <div className="font-mono-num whitespace-nowrap">{sizingText(t)}</div>
                  {riskCap && <div className="text-[10px] whitespace-nowrap text-[#757E80]">{riskCap}</div>}
                </td>
                <td className="px-2 py-2.5 text-[11px] text-[#C4CCCC]">{exitText(t)}</td>
                <td className="px-2 py-2.5 whitespace-nowrap">
                  {t.forceZeroOvernight ? (
                    <span
                      title={zeroOvernight.explain}
                      className="rounded bg-[#86D99F]/12 px-1.5 py-0.5 text-[10px] font-bold text-[#86D99F]"
                    >
                      {zeroOvernight.known ? `${zeroOvernight.cutoffLabel} 平仓` : '已开启'}
                    </span>
                  ) : (
                    <span title={zeroOvernight.explain} className="text-[10px] text-[#757E80]">
                      未开启
                    </span>
                  )}
                </td>
                <td className="font-mono-num px-2 py-2.5 text-right whitespace-nowrap">
                  <div className="text-[#F0F5F5]">{fmtNum(t.copiedTradesCount)} 笔</div>
                  {skipped > 0 && (
                    <div className="font-sans text-[10px] text-[#F2C366]" title="对方开仓但未能复制的笔数（如保证金不足、休市）">
                      跳过 {fmtNum(skipped)} 笔
                    </div>
                  )}
                </td>
                <td className={`font-mono-num px-2 py-2.5 text-right font-extrabold ${pnlClass(t.copiedNetPnlUsd)}`}>
                  {fmtUsd(t.copiedNetPnlUsd, true)}
                </td>
                <td className="px-3 py-2.5 text-right">
                  <div className="inline-flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void run(t.taskId, () => toggleCopyTask(t.taskId, !t.active))}
                      disabled={busy}
                      title={t.active ? '暂停：不再复制新的开仓，已跟单的持仓按原设置离场' : '恢复跟单'}
                      aria-label={`${t.active ? '暂停' : '恢复'}跟单 ${t.targetHandle}`}
                      className={`${ICON_BTN} bg-[#23252C] text-[#C4CCCC] hover:bg-[#323642] hover:text-white`}
                    >
                      {t.active ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5 text-[#86D99F]" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => void run(t.taskId, () => deleteCopyTask(t))}
                      disabled={busy}
                      title="删除跟单任务"
                      aria-label={`删除跟单任务 ${t.targetHandle}`}
                      className={`${ICON_BTN} bg-[#F26682]/15 text-[#F26682] hover:bg-[#F26682] hover:text-[#0C0C0F]`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};
