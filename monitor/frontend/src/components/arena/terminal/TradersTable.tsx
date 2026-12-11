import React from 'react';
import { Copy } from 'lucide-react';
import { fmtNum, fmtPct, fmtUsd, pnlClass } from '../../../lib/format';
import { accountKindMeta, TONE_PILL } from '../../../lib/marketMeta';
import type { SmartTraderProfileDto } from '../../../types/arena';
import { EmptyState } from '../../ui/QueryState';

interface TradersTableProps {
  traders: SmartTraderProfileDto[];
  /** Opens the copy-trade form with the trader preselected; undefined when copy trading is disabled. */
  onCopy?: (traderId: string) => void;
}

const TH = 'px-2 py-2 text-right font-semibold';

/**
 * Traders on the symbol. The account kind says what the numbers are worth: a live strategy, a shadow
 * strategy (影子盘, simulated fills) or a paper user. "跟单" never creates a task here: it opens the
 * copy-trade form, where the user chooses size, risk limit and exit rules.
 */
export const TradersTable: React.FC<TradersTableProps> = ({ traders, onCopy }) => {
  if (traders.length === 0) {
    return <EmptyState title="暂无交易者" description="还没有可展示的已发布策略或公开资料用户。" />;
  }

  return (
    <table className="w-full min-w-[820px] border-collapse text-left text-[11px]">
      <thead className="sticky top-0 bg-[#111214] text-[10px] text-[#757E80]">
        <tr className="border-b border-[#22242A]">
          <th className="px-3 py-2 font-semibold">交易者 / 账户类型</th>
          <th className={TH}>近 30 日收益</th>
          <th className={TH}>胜率 / 盈亏比</th>
          <th className={TH}>已实现盈亏</th>
          <th className={TH}>最大回撤</th>
          <th className={TH}>交易笔数</th>
          <th className={TH} title="正在跟单该交易者的任务数">跟随者</th>
          <th className="px-3 py-2 text-right font-semibold">操作</th>
        </tr>
      </thead>
      <tbody className="font-mono-num divide-y divide-[#1C1E24]">
        {traders.map((t) => {
          const kind = accountKindMeta(t.accountKind);
          const drawdown = Number.isFinite(t.maxDrawdownPct) ? -Math.abs(t.maxDrawdownPct) : null;
          return (
            <tr key={t.traderId} className="hover:bg-[#1B1D22]">
              <td className="px-3 py-2 font-sans">
                <div className="flex items-center gap-2">
                  <span
                    aria-hidden="true"
                    className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[9px] font-extrabold text-[#0C0C0F]"
                    style={{ backgroundColor: t.avatarColor || '#757E80' }}
                  >
                    {t.initials}
                  </span>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-bold text-[#F0F5F5]">{t.handle}</span>
                      <span
                        title={kind.description}
                        className={`rounded px-1.5 py-0.5 text-[9.5px] font-bold ${TONE_PILL[kind.tone]}`}
                      >
                        {kind.label}
                      </span>
                    </div>
                    <div className="truncate text-[10px] text-[#757E80]">
                      {t.displayName}
                      {t.primarySymbol ? ` · 主要品种 ${t.primarySymbol}` : ''}
                    </div>
                  </div>
                </div>
              </td>
              <td className={`px-2 py-2 text-right font-bold ${pnlClass(t.return30dPct)}`}>{fmtPct(t.return30dPct)}</td>
              <td className="px-2 py-2 text-right text-[#F0F5F5]">
                {fmtNum(t.winRatePct, 1)}% / <span className="text-[#C4CCCC]">{fmtNum(t.profitFactor, 2)}</span>
              </td>
              <td className={`px-2 py-2 text-right ${pnlClass(t.realizedPnlUsd)}`}>{fmtUsd(t.realizedPnlUsd, true)}</td>
              <td className={`px-2 py-2 text-right ${pnlClass(drawdown)}`}>{fmtPct(drawdown)}</td>
              <td className="px-2 py-2 text-right text-[#C4CCCC]">{fmtNum(t.totalTrades)}</td>
              <td className="px-2 py-2 text-right text-[#C4CCCC]">{fmtNum(t.followersCount)}</td>
              <td className="px-3 py-2 text-right font-sans">
                {onCopy ? (
                  <button
                    type="button"
                    onClick={() => onCopy(t.traderId)}
                    title="打开模拟跟单设置（手数、风险上限、退出方式）"
                    className="inline-flex items-center gap-1 rounded bg-[#86D99F]/15 px-2.5 py-1 text-[10.5px] font-bold text-[#86D99F] transition hover:bg-[#86D99F] hover:text-[#0C0C0F]"
                  >
                    <Copy className="h-3 w-3" /> 跟单
                  </button>
                ) : (
                  <span className="text-[10px] text-[#5D6466]">—</span>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
};
