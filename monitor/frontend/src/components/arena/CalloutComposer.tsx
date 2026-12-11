import React, { useId, useState } from 'react';
import { Send } from 'lucide-react';
import { useAuth } from '../../auth/AuthContext';
import { useAllMarkets, useOpenPositions } from '../../hooks/useArenaData';
import { useTradeActions } from '../../hooks/useTradeActions';
import { fmtLots, fmtPrice, fmtUsd } from '../../lib/format';
import { sideLabel, type OrderSide } from '../../lib/orderRules';
import { useWorkspace } from '../../workspace/WorkspaceContext';
import { ErrorNotice } from '../ui/QueryState';
import { CALLOUT_MAX_LENGTH, normalizeCalloutText } from './calloutFormat';

const FIELD =
  'w-full rounded-lg border border-[#2A2D36] bg-[#0C0C0F] px-2.5 py-2 text-xs text-[#F0F5F5] focus:border-[#86D99F] focus:outline-none disabled:cursor-not-allowed disabled:opacity-60';

const SIDES: readonly OrderSide[] = ['LONG', 'SHORT'];

/**
 * Publishes a callout (requires sign-in). It can optionally be bound to one of the author's OPEN paper positions
 * on the same symbol: the server then shows it as "已绑定模拟持仓" with that position's live result. The server
 * only accepts a position of the same symbol and side, so binding a position also sets the side.
 */
export const CalloutComposer: React.FC = () => {
  const { isAuthenticated, requireAuth, openAuth } = useAuth();
  const { activeSymbol } = useWorkspace();
  const { createCallout } = useTradeActions();
  const marketsQuery = useAllMarkets();
  const positionsQuery = useOpenPositions();
  const symbolFieldId = useId();
  const positionFieldId = useId();
  const contentFieldId = useId();
  const counterId = useId();

  const [symbolChoice, setSymbolChoice] = useState<string | null>(null);
  const [sideChoice, setSideChoice] = useState<OrderSide>('LONG');
  const [content, setContent] = useState('');
  const [positionId, setPositionId] = useState<string | null>(null);
  const [posting, setPosting] = useState(false);

  const markets = marketsQuery.data ?? [];
  // No hard-coded default instrument: the user's pick, else the terminal's symbol, else the first listed market.
  const preferred = symbolChoice ?? activeSymbol;
  const market = markets.find((m) => m.symbol === preferred) ?? markets[0];
  const symbol = market?.symbol ?? '';
  const positions = (positionsQuery.data ?? []).filter((p) => p.symbol === symbol);
  // A bound position that was closed in the meantime silently drops out of the selection.
  const bound = positionId ? (positions.find((p) => p.positionId === positionId) ?? null) : null;
  const side: OrderSide = bound ? (bound.side === 'SHORT' ? 'SHORT' : 'LONG') : sideChoice;

  const text = normalizeCalloutText(content);
  const length = text.length;
  const tooLong = length > CALLOUT_MAX_LENGTH;
  const canSubmit = !posting && Boolean(symbol) && length > 0 && !tooLong;

  const changeSymbol = (next: string) => {
    setSymbolChoice(next);
    setPositionId(null);
  };

  const changeSide = (next: OrderSide) => {
    setSideChoice(next);
    if (bound && next !== side) setPositionId(null);
  };

  const bindPosition = (id: string) => {
    const p = positions.find((x) => x.positionId === id);
    setPositionId(p ? p.positionId : null);
    if (p) setSideChoice(p.side === 'SHORT' ? 'SHORT' : 'LONG');
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAuthenticated) {
      requireAuth();
      return;
    }
    if (!canSubmit) return;
    setPosting(true);
    try {
      const ok = await createCallout({
        symbol,
        side,
        content: text,
        ...(bound ? { positionId: bound.positionId } : {}),
      });
      if (ok) {
        setContent('');
        setPositionId(null);
      }
    } finally {
      setPosting(false);
    }
  };

  let bindingHint: React.ReactNode;
  if (!isAuthenticated) {
    bindingHint = '登录后可以绑定你在该品种上的未平仓模拟持仓。';
  } else if (!positionsQuery.data && !positionsQuery.isError) {
    bindingHint = '持仓加载中…';
  } else if (positionsQuery.isError && !positionsQuery.data) {
    bindingHint = (
      <ErrorNotice
        compact
        error={positionsQuery.error}
        onRetry={() => void positionsQuery.refetch()}
        onSignIn={() => openAuth('signin')}
        title="持仓加载失败"
      />
    );
  } else if (positions.length === 0) {
    bindingHint = `你在 ${symbol || '该品种'} 上没有未平仓的模拟持仓。不绑定也可以发布，卡片不会显示「已绑定模拟持仓」。`;
  } else if (bound) {
    bindingHint = '卡片将显示「已绑定模拟持仓」，以及该持仓的开仓价、手数和实时浮动盈亏。';
  } else {
    bindingHint = '可选：绑定后卡片会显示「已绑定模拟持仓」和该持仓的实时浮动盈亏。';
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="tx-panel h-fit rounded-xl p-4" aria-label="发布观点">
      <div className="flex items-center gap-2 border-b border-[#22242A] pb-3">
        <Send className="h-4 w-4 text-[#86D99F]" aria-hidden="true" />
        <h3 className="text-sm font-extrabold text-[#F0F5F5]">发布观点</h3>
        <span className="ml-auto text-[10px] text-[#757E80]">公开可见 · 不构成投资建议</span>
      </div>

      <div className="mt-3.5 space-y-3 text-xs">
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label htmlFor={symbolFieldId} className="mb-1 block text-[11px] text-[#757E80]">
              品种
            </label>
            <select
              id={symbolFieldId}
              value={symbol}
              onChange={(e) => changeSymbol(e.target.value)}
              disabled={markets.length === 0}
              className={`${FIELD} font-mono-num font-bold`}
            >
              {markets.length === 0 && <option value="">{marketsQuery.isLoading ? '行情加载中…' : '暂无品种'}</option>}
              {markets.map((m) => (
                <option key={m.symbol} value={m.symbol}>
                  {m.symbol}
                </option>
              ))}
            </select>
          </div>
          <div>
            <span className="mb-1 block text-[11px] text-[#757E80]">观点方向</span>
            <div className="grid grid-cols-2 gap-1 rounded-lg bg-[#0C0C0F] p-1" role="group" aria-label="观点方向">
              {SIDES.map((s) => (
                <button
                  key={s}
                  type="button"
                  aria-pressed={side === s}
                  onClick={() => changeSide(s)}
                  className={`rounded py-1 font-bold transition ${
                    side === s
                      ? s === 'LONG'
                        ? 'bg-[#86D99F] text-[#0C0C0F]'
                        : 'bg-[#F26682] text-[#0C0C0F]'
                      : 'text-[#757E80] hover:text-[#C4CCCC]'
                  }`}
                >
                  {sideLabel(s)}
                </button>
              ))}
            </div>
          </div>
        </div>
        {marketsQuery.isError && !marketsQuery.data && (
          <ErrorNotice compact error={marketsQuery.error} onRetry={() => void marketsQuery.refetch()} title="品种列表加载失败" />
        )}

        <div>
          <label htmlFor={positionFieldId} className="mb-1 block text-[11px] text-[#757E80]">
            绑定模拟持仓（可选）
          </label>
          <select
            id={positionFieldId}
            value={bound?.positionId ?? ''}
            onChange={(e) => bindPosition(e.target.value)}
            disabled={!isAuthenticated || positions.length === 0}
            className={FIELD}
          >
            <option value="">不绑定</option>
            {positions.map((p) => (
              <option key={p.positionId} value={p.positionId}>
                {sideLabel(p.side)} {fmtLots(p.lots)} 手 @ {fmtPrice(p.entryPrice, market?.digits)} · 浮动 {fmtUsd(p.floatingPnl, true)}
              </option>
            ))}
          </select>
          <div className="mt-1 text-[10.5px] leading-relaxed text-[#757E80]">{bindingHint}</div>
        </div>

        <div>
          <div className="mb-1 flex items-center justify-between">
            <label htmlFor={contentFieldId} className="text-[11px] text-[#757E80]">
              交易逻辑
            </label>
            <span id={counterId} className={`font-mono-num text-[10px] ${tooLong ? 'font-bold text-[#F26682]' : 'text-[#5D6466]'}`}>
              {length}/{CALLOUT_MAX_LENGTH}
            </span>
          </div>
          <textarea
            id={contentFieldId}
            rows={5}
            value={content}
            onChange={(e) => setContent(e.target.value)}
            aria-describedby={counterId}
            aria-invalid={tooLong ? true : undefined}
            placeholder="写下你的入场理由、关键价位和风险控制，例如：回踩日内支撑后做多，跌破前低离场。"
            className={`${FIELD} resize-y leading-relaxed ${tooLong ? 'border-[#F26682]/70' : ''}`}
          />
          {tooLong && (
            <p role="alert" className="mt-1 text-[10.5px] font-semibold text-[#F26682]">
              超出 {length - CALLOUT_MAX_LENGTH} 字，请删减后再发布。
            </p>
          )}
        </div>

        <button
          type="submit"
          disabled={isAuthenticated && !canSubmit}
          className="w-full rounded-lg bg-[#86D99F] py-2.5 text-xs font-extrabold text-[#0C0C0F] transition hover:bg-[#9ee5b4] disabled:cursor-not-allowed disabled:opacity-50"
        >
          {!isAuthenticated ? '登录后发布' : posting ? '发布中…' : bound ? '发布并绑定该持仓' : '发布观点'}
        </button>
      </div>
    </form>
  );
};
