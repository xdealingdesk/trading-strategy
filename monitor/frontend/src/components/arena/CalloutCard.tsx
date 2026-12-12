import React, { useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, Eye, Heart, Trash2, Users, Zap } from 'lucide-react';
import { useTradeActions } from '../../hooks/useTradeActions';
import { fmtAgo, fmtLots, fmtNum, fmtPct, fmtPrice, fmtUsd, fmtUtcTimestamp, pnlClass } from '../../lib/format';
import { sideLabel, type OrderSide } from '../../lib/orderRules';
import type { CalloutPostDto, CfdMarketTickerDto } from '../../types/arena';
import { useWorkspace } from '../../workspace/WorkspaceContext';
import { boundPositionResult } from './calloutFormat';
import { BoundPositionPill, CalloutAvatar, TraderBadge } from './CalloutParts';
import { QuickOrderButtons, QuickOrderSettingsBar } from './QuickOrderControls';
import { useQuickOrderSettings } from './useQuickOrderSettings';

interface CalloutCardProps {
  callout: CalloutPostDto;
  /** Live ticker of the callout's symbol (digits, lot spec, trade gate). */
  market: CfdMarketTickerDto | undefined;
}

/** "跟单下单": a market order in the user's own paper account, in the callout's direction, with a chosen size. */
const CalloutFollowOrder: React.FC<{ callout: CalloutPostDto; market: CfdMarketTickerDto | undefined }> = ({
  callout,
  market,
}) => {
  const markets = useMemo(() => (market ? [market] : []), [market]);
  const settings = useQuickOrderSettings(markets);
  const side: OrderSide = callout.side === 'SHORT' ? 'SHORT' : 'LONG';

  return (
    <div className="mt-2.5 rounded-lg border border-[#252830] bg-[#0C0C0F] p-2.5">
      <p className="text-[10.5px] leading-relaxed text-[#757E80]">
        按这条观点的方向，在你自己的模拟账户中以市价{sideLabel(side)} {callout.symbol}。手数由你决定，不会复制作者的仓位大小或止损 /
        止盈。
      </p>
      <QuickOrderSettingsBar settings={settings} lotsLabel="跟单手数" className="mt-2" />
      <QuickOrderButtons symbol={callout.symbol} market={market} settings={settings} sides={[side]} className="mt-2" />
    </div>
  );
};

/** One callout. Counters are the server's real values (0 included). */
export const CalloutCard: React.FC<CalloutCardProps> = ({ callout: c, market }) => {
  const { openSymbol } = useWorkspace();
  const { toggleCalloutLike, deleteCallout } = useTradeActions();
  const [followOpen, setFollowOpen] = useState(false);
  const [liking, setLiking] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const result = boundPositionResult(c);
  const digits = market?.digits;
  const isShort = c.side === 'SHORT';

  const onLike = async () => {
    if (liking) return;
    setLiking(true);
    await toggleCalloutLike(c.calloutId);
    setLiking(false);
  };

  const onDelete = async () => {
    if (deleting) return;
    setDeleting(true);
    await deleteCallout(c.calloutId);
    setDeleting(false);
  };

  return (
    <article className="tx-card rounded-xl p-3.5">
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <CalloutAvatar callout={c} />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="truncate text-xs font-extrabold text-[#F0F5F5]">{c.handle}</span>
              <TraderBadge badge={c.badge} />
            </div>
            <div className="flex items-center gap-2 text-[10px] text-[#757E80]">
              <span title="通过模拟跟单关注该作者的用户数" className="inline-flex items-center gap-0.5">
                <Users className="h-3 w-3" aria-hidden="true" />
                {fmtNum(c.followersCount)} 人跟单
              </span>
              <span title={`${fmtUtcTimestamp(c.createdUnix)} UTC`}>{fmtAgo(c.createdUnix)}</span>
            </div>
          </div>
        </div>
        {c.verifiedPosition && <BoundPositionPill />}
      </div>

      <p className="mt-2.5 text-xs leading-relaxed break-words whitespace-pre-wrap text-[#E2E8F0]">{c.content}</p>

      <button
        type="button"
        onClick={() => openSymbol(c.symbol)}
        title="在交易终端中打开"
        className="font-mono-num mt-3 flex w-full items-center justify-between gap-2 rounded-lg border border-[#252830] bg-[#0C0C0F] px-3 py-2 text-left text-xs transition hover:border-[#86D99F]/50"
      >
        <span className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="font-extrabold text-[#F0F5F5]">{c.symbol}</span>
          <span className={`rounded px-1.5 py-0.5 font-sans text-[10px] font-bold ${isShort ? 'tx-pill-red' : 'tx-pill-green'}`}>
            {sideLabel(c.side)}
            {c.verifiedPosition && Number.isFinite(c.lots) && c.lots > 0 ? ` ${fmtLots(c.lots)} 手` : ''}
          </span>
          <span className="text-[11px] text-[#757E80]">
            <span className="font-sans">{c.verifiedPosition ? '开仓价' : '发布时价格'}</span> {fmtPrice(c.entryPrice, digits)}
          </span>
        </span>
        {c.verifiedPosition && (
          <span
            title="绑定的模拟持仓当前浮动盈亏（含隔夜利息）；该持仓平仓后显示 —"
            className={`shrink-0 font-extrabold ${pnlClass(result?.pnlUsd)}`}
          >
            {result ? `${fmtUsd(result.pnlUsd, true)} (${fmtPct(result.returnPct)})` : '—'}
          </span>
        )}
      </button>

      <div className="mt-2.5 flex items-center justify-between text-[11px] text-[#757E80]">
        <div className="font-mono-num flex items-center gap-3">
          <button
            type="button"
            disabled={liking}
            onClick={() => void onLike()}
            aria-pressed={Boolean(c.likedByMe)}
            title={c.likedByMe ? '取消点赞' : '点赞这条观点'}
            className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition ${
              c.likedByMe
                ? 'bg-[#F26682]/15 text-[#F26682]'
                : 'hover:bg-[#23252C] hover:text-[#F0F5F5]'
            }`}
          >
            <Heart className={`h-3.5 w-3.5 ${c.likedByMe ? 'fill-current' : ''}`} aria-hidden="true" /> {fmtNum(c.likes)}
          </button>
          <span className="inline-flex items-center gap-1" title="浏览数">
            <Eye className="h-3.5 w-3.5" aria-hidden="true" /> {fmtNum(c.views)}
          </span>
          {c.canDelete && (
            <button
              type="button"
              disabled={deleting}
              onClick={() => void onDelete()}
              title="删除这条观点"
              aria-label="删除这条观点"
              className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 font-sans text-[10.5px] text-[#757E80] transition hover:bg-[#F26682]/15 hover:text-[#F26682]"
            >
              <Trash2 className="h-3 w-3" aria-hidden="true" /> 删除
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={() => setFollowOpen((v) => !v)}
          aria-expanded={followOpen}
          className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-extrabold transition ${
            isShort
              ? 'bg-[#F26682]/15 text-[#F26682] hover:bg-[#F26682]/25'
              : 'bg-[#86D99F]/15 text-[#86D99F] hover:bg-[#86D99F]/25'
          }`}
        >
          <Zap className="h-3 w-3" aria-hidden="true" />
          跟单下单
          {followOpen ? <ChevronUp className="h-3 w-3" aria-hidden="true" /> : <ChevronDown className="h-3 w-3" aria-hidden="true" />}
        </button>
      </div>

      {followOpen && <CalloutFollowOrder callout={c} market={market} />}
    </article>
  );
};
