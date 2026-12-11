import React, { useId, useState } from 'react';
import { Send } from 'lucide-react';
import { useAuth } from '../../../auth/AuthContext';
import { useTradeActions } from '../../../hooks/useTradeActions';
import { fmtAgo, fmtLots, fmtNum, fmtPrice, fmtUsd, pnlClass } from '../../../lib/format';
import { sideLabel, type OrderSide } from '../../../lib/orderRules';
import type { CalloutPostDto, PaperPositionDto } from '../../../types/arena';
import { EmptyState } from '../../ui/QueryState';
import { traderBadgeLabel } from './terminalUtils';

interface CalloutsPanelProps {
  symbol: string;
  callouts: CalloutPostDto[];
  /** The viewer's open positions on this symbol, offered for binding. */
  positions: PaperPositionDto[];
  digits: number | undefined;
}

/** Client-side cap only; the server enforces its own limit and its rejection text is shown in a toast. */
const MAX_CONTENT = 500;

/** Callouts on the symbol plus a short composer. Mount with key={symbol} so a draft never moves to another symbol. */
export const CalloutsPanel: React.FC<CalloutsPanelProps> = ({ symbol, callouts, positions, digits }) => (
  <div className="space-y-2.5 p-3">
    <CalloutComposer symbol={symbol} positions={positions} digits={digits} />
    {callouts.length === 0 ? (
      <EmptyState title="暂无观点" description={`还没有人发布 ${symbol} 的观点。`} />
    ) : (
      <ul className="space-y-2">
        {callouts.map((c) => (
          <CalloutItem key={c.calloutId} callout={c} digits={digits} />
        ))}
      </ul>
    )}
  </div>
);

const CalloutComposer: React.FC<{ symbol: string; positions: PaperPositionDto[]; digits: number | undefined }> = ({
  symbol,
  positions,
  digits,
}) => {
  const { isAuthenticated, requireAuth } = useAuth();
  const { createCallout } = useTradeActions();
  const contentId = useId();
  const positionFieldId = useId();
  const [content, setContent] = useState('');
  const [sideChoice, setSideChoice] = useState<OrderSide>('LONG');
  const [positionId, setPositionId] = useState('');
  const [busy, setBusy] = useState(false);

  // A bound position decides the side: the server rejects a callout whose side differs from its position.
  // A position that was closed in the meantime simply drops out of the list (no stale binding).
  const bound = isAuthenticated ? (positions.find((p) => p.positionId === positionId) ?? null) : null;
  const side: OrderSide = bound ? (bound.side === 'SHORT' ? 'SHORT' : 'LONG') : sideChoice;
  const text = content.trim();

  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!requireAuth() || !text || busy) return;
    setBusy(true);
    const ok = await createCallout({ symbol, side, content: text, ...(bound ? { positionId: bound.positionId } : {}) });
    setBusy(false);
    if (ok) setContent('');
  };

  return (
    <form onSubmit={(e) => void submit(e)} className="rounded-lg border border-[#23252C] bg-[#111214] p-2.5">
      <label htmlFor={contentId} className="mb-1 block text-[11px] font-semibold text-[#757E80]">
        发布对 {symbol} 的观点
      </label>
      <textarea
        id={contentId}
        value={content}
        onChange={(e) => setContent(e.target.value)}
        maxLength={MAX_CONTENT}
        rows={2}
        placeholder={isAuthenticated ? '写下你的判断与理由' : '登录后可发布观点'}
        className="w-full resize-y rounded-lg border border-[#2A2D36] bg-[#0C0C0F] px-2.5 py-1.5 text-xs text-[#F0F5F5] placeholder-[#5D6466] focus:border-[#86D99F] focus:outline-none"
      />
      <div className="mt-1.5 flex flex-wrap items-center gap-2">
        <div role="group" aria-label="观点方向" className="flex rounded-md bg-[#0C0C0F] p-0.5 text-[11px] font-bold">
          {(['LONG', 'SHORT'] as const).map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={side === s}
              disabled={Boolean(bound)}
              onClick={() => setSideChoice(s)}
              className={`rounded px-2 py-0.5 transition disabled:cursor-not-allowed ${
                side === s
                  ? s === 'LONG'
                    ? 'bg-[#86D99F] text-[#0C0C0F]'
                    : 'bg-[#F26682] text-[#0C0C0F]'
                  : 'text-[#757E80] hover:text-[#F0F5F5]'
              }`}
            >
              {sideLabel(s)}
            </button>
          ))}
        </div>

        {isAuthenticated && positions.length > 0 && (
          <div className="flex items-center gap-1.5">
            <label htmlFor={positionFieldId} className="text-[11px] text-[#757E80]">
              绑定持仓
            </label>
            <select
              id={positionFieldId}
              value={bound ? bound.positionId : ''}
              onChange={(e) => setPositionId(e.target.value)}
              className="font-mono-num rounded-md border border-[#2A2D36] bg-[#0C0C0F] px-1.5 py-1 text-[11px] text-[#F0F5F5] focus:border-[#86D99F] focus:outline-none"
            >
              <option value="">不绑定</option>
              {positions.map((p) => (
                <option key={p.positionId} value={p.positionId}>
                  {sideLabel(p.side)} {fmtLots(p.lots)} 手 @ {fmtPrice(p.entryPrice, digits)}
                </option>
              ))}
            </select>
          </div>
        )}

        <button
          type="submit"
          disabled={busy || (isAuthenticated && !text)}
          className="ml-auto inline-flex items-center gap-1 rounded-lg bg-[#86D99F] px-3 py-1.5 text-xs font-extrabold text-[#0C0C0F] transition hover:bg-[#9DE5B3] disabled:cursor-not-allowed disabled:opacity-45"
        >
          <Send className="h-3.5 w-3.5" />
          {!isAuthenticated ? '登录后发布' : busy ? '发布中…' : '发布'}
        </button>
      </div>
      <p className="mt-1.5 text-[10px] leading-relaxed text-[#5D6466]">
        {bound
          ? '已绑定模拟持仓：方向与该持仓一致，观点会附带该持仓的浮动盈亏。'
          : '未绑定持仓时，以发布时的市场价格作为参考价。'}
      </p>
    </form>
  );
};

const CalloutItem: React.FC<{ callout: CalloutPostDto; digits: number | undefined }> = ({ callout: c, digits }) => (
  <li className="rounded-lg border border-[#23252C] bg-[#17181B] p-2.5 text-xs">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex min-w-0 items-center gap-1.5">
        <span
          aria-hidden="true"
          className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[9px] font-bold text-[#0C0C0F]"
          style={{ backgroundColor: c.avatarColor || '#757E80' }}
        >
          {c.initials}
        </span>
        <span className="truncate font-bold text-[#F0F5F5]">{c.handle}</span>
        {c.badge && (
          <span className="shrink-0 rounded bg-[#23252C] px-1 text-[9px] text-[#C4CCCC]">{traderBadgeLabel(c.badge)}</span>
        )}
        <span className="shrink-0 text-[10px] text-[#5D6466]">{fmtAgo(c.createdUnix)}</span>
      </div>
      <div className="font-mono-num flex items-center gap-1.5 text-[11px]">
        <span className={`font-sans font-bold ${c.side === 'SHORT' ? 'text-[#F26682]' : 'text-[#86D99F]'}`}>
          {sideLabel(c.side)}
        </span>
        {c.verifiedPosition && <span className="text-[#C4CCCC]">{fmtLots(c.lots)} 手</span>}
        <span className="text-[#757E80]">@ {fmtPrice(c.entryPrice, digits)}</span>
        {c.verifiedPosition && (
          <span className={`font-bold ${pnlClass(c.currentPnlUsd)}`} title="所绑定模拟持仓的浮动盈亏">
            {fmtUsd(c.currentPnlUsd, true)}
          </span>
        )}
      </div>
    </div>
    <p className="mt-1.5 break-words whitespace-pre-wrap text-[#C4CCCC]">{c.content}</p>
    <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[10px] text-[#757E80]">
      {c.verifiedPosition ? (
        <span className="tx-pill-blue rounded px-1.5 py-0.5 font-semibold" title="发布时作者确实持有该方向的模拟持仓">
          绑定模拟持仓
        </span>
      ) : (
        <span title="未绑定持仓，参考价为发布时的市场价格">参考价为发布时市价</span>
      )}
      <span>赞 {fmtNum(c.likes)}</span>
      <span>浏览 {fmtNum(c.views)}</span>
    </div>
  </li>
);
