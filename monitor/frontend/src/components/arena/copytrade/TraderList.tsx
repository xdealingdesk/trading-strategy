import React from 'react';
import { Check, UserPlus } from 'lucide-react';
import { fmtNum, fmtPct, pnlClass } from '../../../lib/format';
import type { SmartTraderProfileDto } from '../../../types/arena';
import { AccountKindBadge } from './AccountKindBadge';
import { isSelfTrader } from './copyTaskMeta';

/** Avatar colours come from the server; anything that is not a plain hex colour is replaced. */
const HEX_COLOR = /^#[0-9a-f]{3,8}$/i;

interface TraderListProps {
  traders: SmartTraderProfileDto[];
  selectedId: string | null;
  /** Trader ids the user already has a copy task for (the server allows one task per trader). */
  followingIds: ReadonlySet<string>;
  onSelect: (traderId: string) => void;
}

/** Copyable traders: published strategy accounts and paper users with a public profile. Every figure is real. */
export const TraderList: React.FC<TraderListProps> = ({ traders, selectedId, followingIds, onSelect }) => (
  <ul className="grid grid-cols-1 gap-2.5 p-3 md:grid-cols-2">
    {traders.map((trader) => (
      <TraderCard
        key={trader.traderId}
        trader={trader}
        selected={trader.traderId === selectedId}
        following={followingIds.has(trader.traderId)}
        onSelect={onSelect}
      />
    ))}
  </ul>
);

const Stat: React.FC<{ label: string; value: string; className?: string }> = ({ label, value, className = '' }) => (
  <div className="min-w-0">
    <dt className="font-sans text-[#757E80]">{label}</dt>
    <dd className={`truncate font-bold ${className || 'text-[#F0F5F5]'}`}>{value}</dd>
  </div>
);

const TraderCard: React.FC<{
  trader: SmartTraderProfileDto;
  selected: boolean;
  following: boolean;
  onSelect: (traderId: string) => void;
}> = ({ trader, selected, following, onSelect }) => {
  const self = isSelfTrader(trader);
  const hasTrades = trader.totalTrades > 0;
  const drawdown = -Math.abs(trader.maxDrawdownPct);
  const avatar = HEX_COLOR.test(trader.avatarColor ?? '') ? trader.avatarColor : '#3A3F4B';

  return (
    <li
      className={`rounded-xl border p-3 transition ${
        selected ? 'border-[#86D99F] bg-[#19201D]' : 'border-[#23252C] bg-[#17181B]'
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            aria-hidden="true"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-xs font-extrabold text-[#0C0C0F]"
            style={{ backgroundColor: avatar }}
          >
            {trader.initials || '?'}
          </span>
          <div className="min-w-0">
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="truncate text-xs font-extrabold text-[#F0F5F5]" title={trader.displayName || trader.handle}>
                {trader.handle}
              </span>
              <AccountKindBadge kind={trader.accountKind} />
            </div>
            <div className="truncate text-[10.5px] text-[#757E80]">
              主要品种 <span className="font-mono-num text-[#C4CCCC]">{trader.primarySymbol || '—'}</span> ·{' '}
              {fmtNum(trader.followersCount)} 人跟单
            </div>
          </div>
        </div>
        <div className="font-mono-num shrink-0 text-right">
          <div className={`text-sm font-extrabold ${pnlClass(trader.return30dPct)}`}>{fmtPct(trader.return30dPct)}</div>
          <div className="font-sans text-[10px] text-[#757E80]">近 30 日收益</div>
        </div>
      </div>

      <dl className="font-mono-num mt-2.5 grid grid-cols-4 gap-1 border-t border-[#22242A] pt-2 text-[10.5px]">
        <Stat label="交易笔数" value={fmtNum(trader.totalTrades)} />
        <Stat label="胜率" value={hasTrades ? fmtPct(trader.winRatePct, false) : '—'} />
        <Stat label="盈亏比" value={hasTrades ? fmtNum(trader.profitFactor, 2) : '—'} />
        <Stat label="最大回撤" value={fmtPct(drawdown)} className={pnlClass(drawdown)} />
      </dl>

      <div className="mt-2 flex items-center justify-between gap-2">
        <span
          className="text-[10px] text-[#757E80]"
          title="根据该账户已有成交的累计隔夜利息是否为 0 判断（服务端统计）；没有成交时无法判断"
        >
          {!hasTrades ? '暂无成交，未判定隔夜' : trader.zeroOvernightCompliant ? '未产生隔夜利息' : '产生过隔夜利息'}
        </span>
        {self ? (
          <span className="text-[10.5px] font-semibold text-[#757E80]">这是你的账户</span>
        ) : trader.copyable === false ? (
          <span
            title={trader.copyBlockedReason ?? '该策略交易品种暂未纳入模拟盘，暂不支持跟单'}
            className="rounded bg-[#23252C] px-2 py-0.5 text-[10px] font-semibold text-[#757E80]"
          >
            暂不可跟单
          </span>
        ) : following ? (
          <span className="tx-pill-green inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10.5px] font-bold">
            <Check className="h-3 w-3" /> 已在跟单
          </span>
        ) : (
          <button
            type="button"
            onClick={() => onSelect(trader.traderId)}
            aria-pressed={selected}
            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-bold transition ${
              selected
                ? 'bg-[#86D99F] text-[#0C0C0F]'
                : 'border border-[#86D99F]/50 text-[#86D99F] hover:bg-[#86D99F]/10'
            }`}
          >
            <UserPlus className="h-3 w-3" /> {selected ? '已选择' : '跟单'}
          </button>
        )}
      </div>
    </li>
  );
};
