import React from 'react';
import { ChevronRight } from 'lucide-react';
import { findAccountMode, useArenaConfig } from '../../../hooks/useArenaData';
import { fmtNum, fmtPct, fmtUsd, pnlClass } from '../../../lib/format';
import type { PaperAccountDto } from '../../../types/arena';
import { useWorkspace } from '../../../workspace/WorkspaceContext';

interface Tile {
  label: string;
  value: string;
  valueClass?: string;
  sub?: React.ReactNode;
  /** Explanation of how the figure is defined. */
  hint?: string;
}

const NEUTRAL = 'text-[#F0F5F5]';

/**
 * Key figures of the paper account, exactly as the server reports them (GET /api/paper/account).
 * Figures without data are shown as "—" (e.g. win rate before the first closed trade).
 */
export const AccountSummary: React.FC<{ account: PaperAccountDto }> = ({ account }) => {
  const { data: config } = useArenaConfig();
  const { navigate } = useWorkspace();
  const mode = findAccountMode(config, account.accountMode);

  const stopOut = config?.stopOutMarginLevelPct;
  const stopOutKnown = typeof stopOut === 'number' && Number.isFinite(stopOut) && stopOut > 0;
  // The server reports margin level 0 while nothing is open: there is no level then.
  const level = account.usedMargin > 0 ? account.marginLevelPct : null;
  const levelClass =
    level === null || !stopOutKnown
      ? NEUTRAL
      : level <= stopOut
        ? 'text-[#F26682]'
        : level < stopOut * 2
          ? 'text-[#F2C366]'
          : 'text-[#86D99F]';

  const closed = account.closedTradesCount > 0;
  const drawdown = -Math.abs(account.maxDrawdownPct);
  // Shown as their effect on the account: a cost is negative, a swap credit positive.
  const commission = -Math.abs(account.totalCommissionPaid);
  const swap = -account.totalSwapPaid;
  const sinceStart = account.equity - account.initialCapital;

  const tiles: Tile[] = [
    { label: '净值', value: fmtUsd(account.equity), sub: `余额 ${fmtUsd(account.balance)}`, hint: '余额 + 浮动盈亏' },
    {
      label: '浮动盈亏',
      value: fmtUsd(account.floatingPnl, true),
      valueClass: pnlClass(account.floatingPnl),
      sub: `${fmtNum(account.openPositionsCount)} 笔持仓`,
    },
    {
      label: '今日盈亏',
      value: fmtUsd(account.todayPnl, true),
      valueClass: pnlClass(account.todayPnl),
      sub: <span className={pnlClass(account.todayReturnPct)}>{fmtPct(account.todayReturnPct)}</span>,
      hint: '按 UTC 自然日统计',
    },
    {
      label: '累计收益',
      value: fmtPct(account.cumulativeReturnPct),
      valueClass: pnlClass(account.cumulativeReturnPct),
      sub: (
        <>
          <span className={pnlClass(sinceStart)}>{fmtUsd(sinceStart, true)}</span> · 初始 {fmtUsd(account.initialCapital)}
        </>
      ),
      hint: '净值相对初始资金',
    },
    {
      label: '已用保证金',
      value: fmtUsd(account.usedMargin),
      sub: `可用 ${fmtUsd(account.freeMargin)}`,
    },
    {
      label: '保证金水平',
      value: level === null ? '—' : `${fmtNum(level, 0)}%`,
      valueClass: levelClass,
      sub: level === null ? '无持仓占用' : `强平线 ${stopOutKnown ? `${fmtNum(stopOut, 0)}%` : '—'}`,
      hint: stopOutKnown
        ? `净值 ÷ 已用保证金。低于 ${fmtNum(stopOut, 0)}% 时服务端会强制平仓。`
        : '净值 ÷ 已用保证金。强平线以平台配置为准。',
    },
    {
      label: '最大回撤',
      value: fmtPct(drawdown),
      valueClass: pnlClass(drawdown),
      hint: '净值从历史高点回落的最大幅度',
    },
    {
      label: '胜率',
      value: closed ? fmtPct(account.winRatePct, false) : '—',
      sub: `${fmtNum(account.closedTradesCount)} 笔已平仓`,
    },
    {
      label: '盈亏比',
      value: closed ? fmtNum(account.profitFactor, 2) : '—',
      sub: '总盈利 ÷ 总亏损',
    },
    {
      label: '累计手续费',
      value: fmtUsd(commission),
      valueClass: pnlClass(commission),
      sub: '开仓、平仓各收一次',
    },
    {
      label: '累计隔夜利息',
      value: fmtUsd(swap, true),
      valueClass: pnlClass(swap),
      sub: '负数为支出，正数为收入',
    },
    {
      label: '积分',
      value: fmtNum(account.arenaPoints),
      sub:
        account.rankPosition > 0 ? (
          <button
            type="button"
            onClick={() => navigate('leaderboard')}
            className="inline-flex items-center font-bold text-[#F2C366] hover:underline"
          >
            排行榜第 {fmtNum(account.rankPosition)} 名 <ChevronRight className="h-3 w-3" />
          </button>
        ) : mode && !mode.ranked ? (
          '当前模式不计排名'
        ) : (
          '暂未上榜'
        ),
    },
  ];

  return (
    <div className="grid grid-cols-2 gap-2.5 md:grid-cols-3 xl:grid-cols-6">
      {tiles.map((t) => (
        <div key={t.label} className="tx-panel min-w-0 rounded-xl p-3" title={t.hint}>
          <div className="text-[10.5px] font-semibold text-[#757E80]">{t.label}</div>
          <div className={`font-mono-num mt-1 truncate text-base font-extrabold ${t.valueClass ?? NEUTRAL}`}>{t.value}</div>
          {t.sub !== undefined && <div className="font-mono-num mt-0.5 truncate text-[10.5px] text-[#757E80]">{t.sub}</div>}
        </div>
      ))}
    </div>
  );
};
