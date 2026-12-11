import React from 'react';
import { Link2 } from 'lucide-react';
import type { CalloutPostDto } from '../../types/arena';
import { safeAvatarColor, traderBadgeLabel } from './calloutFormat';

/** Initials avatar of a callout author. */
export const CalloutAvatar: React.FC<{
  callout: Pick<CalloutPostDto, 'initials' | 'avatarColor' | 'handle'>;
  size?: 'sm' | 'md';
}> = ({ callout, size = 'md' }) => (
  <span
    aria-hidden="true"
    style={{ backgroundColor: safeAvatarColor(callout.avatarColor) }}
    className={`flex shrink-0 items-center justify-center rounded-full font-extrabold text-[#0C0C0F] ${
      size === 'sm' ? 'h-5 w-5 text-[9px]' : 'h-9 w-9 text-xs'
    }`}
  >
    {(callout.initials || callout.handle || '?').slice(0, 2)}
  </span>
);

/** Author badge (我 / 排行榜第 1 / 模拟盘用户 …), or nothing when the server sends none. */
export const TraderBadge: React.FC<{ badge: string | null | undefined }> = ({ badge }) => {
  const label = traderBadgeLabel(badge);
  if (!label) return null;
  return (
    <span className="shrink-0 rounded bg-[#23252C] px-1.5 py-0.5 text-[9.5px] font-bold text-[#C4CCCC]">{label}</span>
  );
};

/**
 * verifiedPosition = the post is bound to an open PAPER position of its author. It says nothing about real
 * money or a real account, and the label must never claim more.
 */
export const BoundPositionPill: React.FC<{ className?: string }> = ({ className = '' }) => (
  <span
    title="发布时绑定了作者本人的一笔未平仓模拟持仓（虚拟资金），卡片显示该持仓的开仓价、手数与实时浮动盈亏"
    className={`tx-pill-green inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold whitespace-nowrap ${className}`}
  >
    <Link2 className="h-3 w-3" aria-hidden="true" />
    已绑定模拟持仓
  </span>
);
