import React, { useMemo, useState } from 'react';
import { ListOrdered } from 'lucide-react';
import { useArenaConfig, useLeaderboard, usePaperAccount } from '../../hooks/useArenaData';
import { fmtNum, fmtPct, fmtUsd, pnlClass } from '../../lib/format';
import { accountModeName, accountModeSummary } from '../../lib/marketMeta';
import type { LeaderboardEntryDto } from '../../types/arena';
import { EmptyState, ErrorNotice, LoadingBlock } from '../ui/QueryState';
import { AccountKindBadge } from './copytrade/AccountKindBadge';

const LIMIT = 50;

/**
 * The server also sends rank, traderId (null without a public profile) and isSelf, which
 * src/types/arena.ts does not declare yet. Optional, so an older server still renders.
 */
type LeaderboardRow = LeaderboardEntryDto & { rank?: number; traderId?: string | null; isSelf?: boolean };

const sameMode = (a: string, b: string) => a.toUpperCase() === b.toUpperCase();

const TH = 'px-2 py-2 font-semibold whitespace-nowrap';

/**
 * 排行榜: real ranking of the ranked paper-account modes (GET /api/arena/leaderboard). Paper results only;
 * no prizes, no invented rows. Visible to everyone.
 */
export const LeaderboardView: React.FC = () => {
  const configQuery = useArenaConfig();
  const account = usePaperAccount().data; // undefined while signed out
  const rankedModes = useMemo(
    () => (configQuery.data?.accountModes ?? []).filter((m) => m.ranked),
    [configQuery.data],
  );
  const [picked, setPicked] = useState<string | null>(null);

  // Default: the user's own mode when it is ranked, otherwise the first ranked mode.
  const ownMode = account ? rankedModes.find((m) => sameMode(m.mode, account.accountMode))?.mode : undefined;
  const mode = rankedModes.find((m) => m.mode === picked)?.mode ?? ownMode ?? rankedModes[0]?.mode ?? null;
  const boardQuery = useLeaderboard(mode, LIMIT);
  const rows = (boardQuery.data ?? []) as LeaderboardRow[];
  const viewingOwnMode = Boolean(account && mode && sameMode(account.accountMode, mode));

  let body: React.ReactNode;
  if (!configQuery.data) {
    body = configQuery.isError ? (
      <ErrorNotice
        error={configQuery.error}
        title="排行榜配置加载失败"
        onRetry={() => void configQuery.refetch()}
        className="m-3"
      />
    ) : (
      <LoadingBlock label="正在加载排行榜…" />
    );
  } else if (!mode) {
    body = <EmptyState title="暂无计入排名的账户模式" description="平台当前没有开启排名的模拟账户模式。" />;
  } else if (!boardQuery.data) {
    body = boardQuery.isError ? (
      <ErrorNotice
        error={boardQuery.error}
        title="排行榜加载失败"
        onRetry={() => void boardQuery.refetch()}
        className="m-3"
      />
    ) : (
      <LoadingBlock label="正在加载排行榜…" />
    );
  } else if (rows.length === 0) {
    body = (
      <EmptyState
        title="该模式暂无上榜账户"
        description="计入排名的模拟账户满足上榜条件（如最少平仓笔数）后会出现在这里。"
      />
    );
  } else {
    body = (
      <>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] text-left text-xs">
            <thead>
              <tr className="border-b border-[#22242A] bg-[#111214] text-[10.5px] text-[#757E80]">
                <th className={`${TH} pl-4`}>名次</th>
                <th className={TH}>交易员</th>
                <th className={TH}>类型</th>
                <th className={`${TH} text-right`}>收益率</th>
                <th className={`${TH} text-right`}>净盈亏</th>
                <th className={`${TH} text-right`}>交易笔数</th>
                <th className={`${TH} text-right`}>胜率</th>
                <th className={`${TH} pr-4 text-right`}>最大回撤</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1C1E23]">
              {rows.map((r, i) => {
                // The list arrives sorted; the server's own rank wins when it is sent.
                const rank = typeof r.rank === 'number' && r.rank > 0 ? r.rank : i + 1;
                const drawdown = -Math.abs(r.maxDrawdownPct);
                return (
                  <tr
                    key={`${i}-${r.handle}`}
                    className={r.isSelf ? 'bg-[#86D99F]/[0.07]' : 'hover:bg-[#18191D]'}
                    aria-current={r.isSelf ? 'true' : undefined}
                  >
                    <td
                      className={`font-mono-num py-2 pr-2 pl-4 font-extrabold ${
                        rank <= 3 ? 'text-[#F2C366]' : 'text-[#757E80]'
                      }`}
                    >
                      {rank}
                    </td>
                    <td className="px-2 py-2">
                      <span className="font-bold text-[#F0F5F5]">{r.handle}</span>
                      {r.isSelf && (
                        <span className="tx-pill-green ml-1.5 rounded px-1.5 py-0.5 text-[10px] font-bold">我</span>
                      )}
                    </td>
                    <td className="px-2 py-2">
                      <AccountKindBadge kind={r.accountKind} />
                    </td>
                    <td className={`font-mono-num px-2 py-2 text-right font-extrabold ${pnlClass(r.returnPct)}`}>
                      {fmtPct(r.returnPct)}
                    </td>
                    <td className={`font-mono-num px-2 py-2 text-right ${pnlClass(r.netPnl)}`}>{fmtUsd(r.netPnl, true)}</td>
                    <td className="font-mono-num px-2 py-2 text-right text-[#C4CCCC]">{fmtNum(r.trades)}</td>
                    <td className="font-mono-num px-2 py-2 text-right text-[#C4CCCC]">
                      {r.trades > 0 ? fmtPct(r.winRatePct, false) : '—'}
                    </td>
                    <td className={`font-mono-num py-2 pr-4 pl-2 text-right ${pnlClass(drawdown)}`}>{fmtPct(drawdown)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="border-t border-[#22242A] px-4 py-2 text-[10.5px] text-[#757E80]">
          {rows.length >= LIMIT ? `显示前 ${LIMIT} 名` : `共 ${rows.length} 个上榜账户`} · 每分钟刷新
        </p>
      </>
    );
  }

  return (
    <div className="space-y-3">
      <header className="tx-panel flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <ListOrdered className="h-5 w-5 shrink-0 text-[#F2C366]" />
          <div className="min-w-0">
            <h2 className="text-sm font-extrabold text-[#F0F5F5]">模拟盘排行榜</h2>
            <p className="text-[11px] leading-relaxed text-[#757E80]">
              按账户收益率（净值相对初始资金）排序，仅统计计入排名的账户模式。
            </p>
          </div>
        </div>
        {rankedModes.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="排行榜账户模式">
            {rankedModes.map((m) => {
              const active = mode === m.mode;
              return (
                <button
                  key={m.mode}
                  type="button"
                  onClick={() => setPicked(m.mode)}
                  aria-pressed={active}
                  title={accountModeSummary(m)}
                  className={`rounded-lg border px-2.5 py-1 text-[11px] font-bold transition ${
                    active
                      ? 'border-[#86D99F] bg-[#86D99F]/15 text-[#86D99F]'
                      : 'border-[#252830] bg-[#0C0C0F] text-[#757E80] hover:text-[#F0F5F5]'
                  }`}
                >
                  {accountModeName(m.mode)} <span className="font-mono-num">{m.leverage}x</span>
                </button>
              );
            })}
          </div>
        )}
      </header>

      <p
        role="note"
        className="rounded-lg border border-[#F2C366]/30 bg-[#221C10] px-3 py-2 text-[11px] font-semibold text-[#F2C366]"
      >
        模拟盘成绩，不代表实盘表现，不构成投资建议。
      </p>

      {viewingOwnMode && account && (
        <p className="text-[11px] text-[#C4CCCC]">
          {account.rankPosition > 0 ? (
            <>
              你在该模式排名第 <b className="font-mono-num text-[#F2C366]">{fmtNum(account.rankPosition)}</b> 名。
            </>
          ) : (
            '你的账户在该模式暂未上榜。'
          )}
        </p>
      )}

      <section className="tx-panel overflow-hidden rounded-xl" aria-label="排行榜">
        {boardQuery.data && boardQuery.isError && (
          <ErrorNotice
            compact
            error={boardQuery.error}
            title="排行榜刷新失败，以下为上次获取的数据"
            onRetry={() => void boardQuery.refetch()}
            className="mx-3 mt-3"
          />
        )}
        {body}
      </section>
    </div>
  );
};
