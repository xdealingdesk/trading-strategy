import React from 'react';
import { fmtCompactUsd, fmtLots, fmtPrice, fmtUsd, fmtUtcTimestamp, pnlClass } from '../../../lib/format';
import type { ArenaActivityItemDto } from '../../../types/arena';
import { EmptyState } from '../../ui/QueryState';
import { activityActionMeta, traderBadgeLabel } from './terminalUtils';

const TH = 'px-2 py-2 font-semibold';

/** Fills on the symbol that may be shown with an identity (published strategies, public users) plus the viewer's own. */
export const ActivityTable: React.FC<{ items: ArenaActivityItemDto[]; digits: number | undefined }> = ({ items, digits }) => {
  if (items.length === 0) {
    return (
      <EmptyState
        title="暂无成交"
        description="这里显示已发布策略、公开资料用户在该品种的成交，以及你自己的成交。"
      />
    );
  }

  return (
    <table className="w-full min-w-[760px] border-collapse text-left text-[11px]">
      <thead className="sticky top-0 bg-[#111214] text-[10px] text-[#757E80]">
        <tr className="border-b border-[#22242A]">
          <th className="px-3 py-2 font-semibold">时间（UTC）</th>
          <th className={TH}>方向</th>
          <th className={`${TH} text-right`}>成交价</th>
          <th className={`${TH} text-right`}>手数</th>
          <th className={`${TH} text-right`} title="成交的名义金额（美元）">名义金额</th>
          <th className={`${TH} text-right`} title="该笔成交按当时点差计算的成本（美元）">点差成本</th>
          <th className={`${TH} text-right`}>已实现盈亏</th>
          <th className="px-3 py-2 font-semibold">交易者</th>
        </tr>
      </thead>
      <tbody className="font-mono-num divide-y divide-[#1C1E24]">
        {items.map((a) => {
          const action = activityActionMeta(a.action);
          return (
            <tr key={a.activityId} className="hover:bg-[#1B1D22]">
              <td className="px-3 py-1.5 text-[#757E80]">{fmtUtcTimestamp(a.timeUnix).slice(5)}</td>
              <td className={`px-2 py-1.5 font-sans font-bold ${action.className}`}>{action.label}</td>
              <td className="px-2 py-1.5 text-right text-[#F0F5F5]">{fmtPrice(a.price, digits)}</td>
              <td className="px-2 py-1.5 text-right text-[#C4CCCC]">{fmtLots(a.lots)}</td>
              <td className="px-2 py-1.5 text-right text-[#C4CCCC]">{fmtCompactUsd(a.notionalUsd)}</td>
              <td className="px-2 py-1.5 text-right text-[#757E80]">{fmtUsd(a.spreadCostUsd)}</td>
              <td className={`px-2 py-1.5 text-right ${pnlClass(a.realizedPnlUsd)}`}>
                {a.realizedPnlUsd === null ? '—' : fmtUsd(a.realizedPnlUsd, true)}
              </td>
              <td className="px-3 py-1.5 font-sans">
                <div className="flex items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: a.avatarColor || '#757E80' }}
                  />
                  <span className="truncate font-semibold text-[#F0F5F5]">{a.traderHandle || '—'}</span>
                  {a.traderBadge && (
                    <span className="shrink-0 rounded bg-[#23252C] px-1 text-[9px] text-[#C4CCCC]">
                      {traderBadgeLabel(a.traderBadge)}
                    </span>
                  )}
                </div>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
};
