import React, { useMemo, useState } from 'react';
import { Eye, Heart, Megaphone } from 'lucide-react';
import { useCallouts } from '../../hooks/useArenaData';
import { useTradeActions } from '../../hooks/useTradeActions';
import { fmtAgo, fmtNum, fmtUsd, pnlClass } from '../../lib/format';
import { sideLabel } from '../../lib/orderRules';
import { useWorkspace } from '../../workspace/WorkspaceContext';
import { EmptyState, ErrorNotice, LoadingBlock } from '../ui/QueryState';
import { boundPositionResult } from './calloutFormat';
import { BoundPositionPill, CalloutAvatar, TraderBadge } from './CalloutParts';

type CalloutTab = 'latest' | 'liked';

const MAX_ITEMS = 6;

/** Latest callouts in the left dock. Only mounted when features.callouts is on. */
export const DockCallouts: React.FC = () => {
  const { navigate, openSymbol } = useWorkspace();
  const { toggleCalloutLike } = useTradeActions();
  const query = useCallouts('ALL');
  const [tab, setTab] = useState<CalloutTab>('latest');

  const items = useMemo(() => {
    const list = query.data ?? [];
    // The server sends newest first; "最多赞" re-sorts by the real like counter.
    return (tab === 'liked' ? [...list].sort((a, b) => b.likes - a.likes) : list).slice(0, MAX_ITEMS);
  }, [query.data, tab]);

  let body: React.ReactNode;
  if (!query.data) {
    body = query.isError ? (
      <ErrorNotice compact error={query.error} onRetry={() => void query.refetch()} title="观点加载失败" />
    ) : (
      <LoadingBlock label="观点加载中…" className="py-6" />
    );
  } else if (items.length === 0) {
    body = <EmptyState title="还没有观点" description="用户发布的交易观点会显示在这里。" className="py-6" />;
  } else {
    body = items.map((c) => {
      const result = boundPositionResult(c);
      return (
        <div
          key={c.calloutId}
          onClick={() => openSymbol(c.symbol)}
          className="cursor-pointer rounded-lg border border-[#23252C] bg-[#17181B] p-2 text-[11px] transition hover:border-[#343844]"
        >
          <div className="flex items-center justify-between gap-1">
            <div className="flex min-w-0 items-center gap-1.5">
              <CalloutAvatar callout={c} size="sm" />
              <span className="truncate font-semibold text-[#F0F5F5]">{c.handle}</span>
              <TraderBadge badge={c.badge} />
            </div>
            <span className="shrink-0 text-[9.5px] text-[#757E80]">{fmtAgo(c.createdUnix)}</span>
          </div>

          <p className="mt-1 line-clamp-2 leading-snug break-words text-[#C4CCCC]">{c.content}</p>

          <div className="mt-1.5 flex flex-wrap items-center justify-between gap-1">
            <span className="flex items-center gap-1 text-[10px]">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  openSymbol(c.symbol);
                }}
                className="font-mono-num font-bold text-[#F0F5F5] hover:text-[#86D99F]"
              >
                {c.symbol}
              </button>
              <span className={c.side === 'SHORT' ? 'text-[#F26682]' : 'text-[#86D99F]'}>{sideLabel(c.side)}</span>
            </span>
            {c.verifiedPosition && <BoundPositionPill />}
          </div>

          <div className="font-mono-num mt-1 flex items-center justify-between text-[10px] text-[#757E80]">
            <span className="flex items-center gap-2">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  void toggleCalloutLike(c.calloutId);
                }}
                aria-pressed={Boolean(c.likedByMe)}
                title={c.likedByMe ? '取消点赞' : '点赞'}
                className={`inline-flex items-center gap-0.5 rounded px-1 py-0.5 transition ${
                  c.likedByMe ? 'text-[#F26682]' : 'hover:text-[#F0F5F5]'
                }`}
              >
                <Heart className={`h-3 w-3 ${c.likedByMe ? 'fill-current' : ''}`} aria-hidden="true" /> {fmtNum(c.likes)}
              </button>
              <span className="inline-flex items-center gap-0.5" title="浏览数">
                <Eye className="h-3 w-3" aria-hidden="true" /> {fmtNum(c.views)}
              </span>
            </span>
            {result && (
              <span title="绑定的模拟持仓当前浮动盈亏" className={`font-bold ${pnlClass(result.pnlUsd)}`}>
                {fmtUsd(result.pnlUsd, true)}
              </span>
            )}
          </div>
        </div>
      );
    });
  }

  return (
    <section aria-label="最新观点" className="flex h-[300px] shrink-0 flex-col overflow-hidden border-t border-[#22242A]">
      <div className="flex items-center justify-between border-b border-[#22242A] px-2.5 py-2">
        <div className="flex items-center gap-1.5">
          <Megaphone className="h-3.5 w-3.5 text-[#F2C366]" aria-hidden="true" />
          <span className="text-xs font-bold text-[#F0F5F5]">观点</span>
          <div className="ml-1 flex items-center gap-1 text-[10px]" role="group" aria-label="观点排序">
            {(
              [
                ['latest', '最新'],
                ['liked', '最多赞'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={tab === id}
                onClick={() => setTab(id)}
                className={`rounded px-1.5 py-0.5 ${tab === id ? 'bg-[#23252C] text-[#F0F5F5]' : 'text-[#757E80] hover:text-[#C4CCCC]'}`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <button type="button" onClick={() => navigate('callouts')} className="text-[10px] text-[#54ADFF] hover:underline">
          更多 →
        </button>
      </div>

      <div className="flex-1 space-y-2 overflow-y-auto p-2">{body}</div>
    </section>
  );
};
