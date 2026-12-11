import React, { useState } from 'react';
import { Eye, Heart, Megaphone, Send, ShieldCheck, Zap } from 'lucide-react';
import type { CalloutPostDto, CfdMarketTickerDto, PaperPositionDto } from '../../types/arena';
import { fmtPct, fmtPrice, fmtUsd, fmtUtcTimestamp } from '../../lib/format';

interface CalloutsViewProps {
  callouts: CalloutPostDto[];
  markets: CfdMarketTickerDto[];
  openPositions: PaperPositionDto[];
  onCreateCallout: (symbol: string, side: string, content: string, positionId?: string) => Promise<void>;
  onFollowCalloutOrder: (symbol: string, side: 'LONG' | 'SHORT', lots: number) => Promise<void>;
  onOpenSymbol: (symbol: string) => void;
}

export const CalloutsView: React.FC<CalloutsViewProps> = ({
  callouts,
  markets,
  openPositions,
  onCreateCallout,
  onFollowCalloutOrder,
  onOpenSymbol,
}) => {
  const [symbol, setSymbol] = useState('XAUUSD');
  const [side, setSide] = useState<'LONG' | 'SHORT'>('LONG');
  const [content, setContent] = useState('');
  const [filterSym, setFilterSym] = useState('ALL');
  const [posting, setPosting] = useState(false);

  const visible = callouts.filter((c) => filterSym === 'ALL' || c.symbol === filterSym);

  const handlePost = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!content.trim() || posting) return;
    setPosting(true);
    try {
      const matchedPos = openPositions.find((p) => p.symbol === symbol);
      await onCreateCallout(symbol, matchedPos?.side ?? side, content.trim(), matchedPos?.positionId);
      setContent('');
    } finally {
      setPosting(false);
    }
  };

  return (
    <div className="grid grid-cols-1 gap-3 xl:grid-cols-[minmax(0,1fr)_330px]">
      {/* Callout Feed */}
      <div className="min-w-0 space-y-3">
        <div className="gm-panel flex flex-wrap items-center justify-between gap-2 rounded-xl px-4 py-2.5">
          <div className="flex items-center gap-2">
            <Megaphone className="h-4 w-4 text-[#F2C366]" />
            <h2 className="text-sm font-extrabold text-[#F0F5F5]">
              Trading X 实仓观点广场（强制绑定真实 CFD 持仓，零嘴炮 P 图）
            </h2>
          </div>

          <div className="flex flex-wrap gap-1">
            {['ALL', ...markets.map((m) => m.symbol)].map((sym) => (
              <button
                key={sym}
                type="button"
                onClick={() => setFilterSym(sym)}
                className={`font-mono-num rounded px-2 py-0.5 text-[10.5px] font-bold transition ${
                  filterSym === sym
                    ? 'bg-[#282A32] text-[#86D99F]'
                    : 'bg-[#111214] text-[#757E80] hover:text-[#F0F5F5]'
                }`}
              >
                {sym === 'ALL' ? '全部' : sym}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
          {visible.map((c) => {
            const win = c.currentPnlUsd >= 0;
            return (
              <div key={c.calloutId} className="gm-card rounded-xl p-3.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <span
                      className="flex h-9 w-9 items-center justify-center rounded-full text-xs font-extrabold text-[#0C0C0F]"
                      style={{ backgroundColor: c.avatarColor }}
                    >
                      {c.initials}
                    </span>
                    <div>
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-extrabold text-[#F0F5F5]">{c.handle}</span>
                        <span className="rounded bg-[#23252C] px-1.5 py-0.2 text-[9.5px] font-bold text-[#F2C366]">
                          {c.badge}
                        </span>
                      </div>
                      <div className="text-[10px] text-[#757E80]">
                        {c.followersCount.toLocaleString()} 关注 · {fmtUtcTimestamp(c.createdUnix).slice(5)}
                      </div>
                    </div>
                  </div>

                  {c.verifiedPosition && (
                    <span className="gm-pill-green inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold">
                      <ShieldCheck className="h-3 w-3" /> 实仓核验
                    </span>
                  )}
                </div>

                <p className="mt-2.5 text-xs leading-relaxed text-[#E2E8F0]">{c.content}</p>

                {/* Verified Position Snapshot Pill */}
                <div
                  onClick={() => onOpenSymbol(c.symbol)}
                  className="font-mono-num mt-3 flex cursor-pointer items-center justify-between rounded-lg border border-[#252830] bg-[#0C0C0F] px-3 py-2 text-xs transition hover:border-[#86D99F]/50"
                >
                  <div className="flex items-center gap-2">
                    <span className="font-extrabold text-[#F0F5F5]">{c.symbol}</span>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                        c.side === 'LONG' ? 'gm-pill-green' : 'gm-pill-red'
                      }`}
                    >
                      {c.side} {c.lots}L
                    </span>
                    <span className="text-[11px] text-[#757E80]">@ {fmtPrice(c.entryPrice, c.symbol)}</span>
                  </div>
                  <div className={`font-extrabold ${win ? 'text-[#86D99F]' : 'text-[#F26682]'}`}>
                    {fmtUsd(c.currentPnlUsd, true)} ({fmtPct(c.currentReturnPct)})
                  </div>
                </div>

                <div className="mt-2.5 flex items-center justify-between text-[11px] text-[#757E80]">
                  <div className="flex items-center gap-3">
                    <span className="inline-flex items-center gap-1">
                      <Heart className="h-3.5 w-3.5 text-[#F26682]" /> {c.likes}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Eye className="h-3.5 w-3.5" /> {c.views}
                    </span>
                  </div>

                  <button
                    type="button"
                    onClick={() => void onFollowCalloutOrder(c.symbol, c.side === 'SHORT' ? 'SHORT' : 'LONG', 0.5)}
                    className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-extrabold transition ${
                      c.side === 'LONG'
                        ? 'bg-[#86D99F]/18 text-[#86D99F] hover:bg-[#86D99F] hover:text-[#0C0C0F]'
                        : 'bg-[#F26682]/18 text-[#F26682] hover:bg-[#F26682] hover:text-[#0C0C0F]'
                    }`}
                  >
                    <Zap className="h-3 w-3" /> 同向模拟跟 0.5 手
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Right: Publish Verified Callout Composer */}
      <form onSubmit={(e) => void handlePost(e)} className="gm-panel h-fit rounded-xl p-4">
        <div className="flex items-center gap-2 border-b border-[#22242A] pb-3">
          <Send className="h-4 w-4 text-[#86D99F]" />
          <h3 className="text-sm font-extrabold text-[#F0F5F5]">发布核验喊单</h3>
        </div>

        <div className="mt-3.5 space-y-3 text-xs">
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="mb-1 block text-[11px] text-[#757E80]">关联品种</label>
              <select
                value={symbol}
                onChange={(e) => setSymbol(e.target.value)}
                className="font-mono-num w-full rounded-lg border border-[#2A2D36] bg-[#0C0C0F] px-2.5 py-2 text-xs font-bold text-[#F0F5F5]"
              >
                {markets.map((m) => (
                  <option key={m.symbol} value={m.symbol}>
                    {m.symbol}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-[#757E80]">观点方向</label>
              <div className="grid grid-cols-2 gap-1 rounded-lg bg-[#0C0C0F] p-1">
                <button
                  type="button"
                  onClick={() => setSide('LONG')}
                  className={`rounded py-1 font-bold ${
                    side === 'LONG' ? 'bg-[#86D99F] text-[#0C0C0F]' : 'text-[#757E80]'
                  }`}
                >
                  做多
                </button>
                <button
                  type="button"
                  onClick={() => setSide('SHORT')}
                  className={`rounded py-1 font-bold ${
                    side === 'SHORT' ? 'bg-[#F26682] text-[#0C0C0F]' : 'text-[#757E80]'
                  }`}
                >
                  做空
                </button>
              </div>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-[11px] text-[#757E80]">交易逻辑与目标位</label>
            <textarea
              rows={4}
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder="例如：XAUUSD 伦敦早盘流动性扫盘完成，结合 S2 AI 信号轻仓做多，目标 +$14，21:30 零过夜平仓。"
              className="w-full rounded-lg border border-[#2A2D36] bg-[#0C0C0F] p-2.5 text-xs text-[#F0F5F5] focus:border-[#86D99F] focus:outline-none"
            />
          </div>

          <button
            type="submit"
            disabled={posting || !content.trim()}
            className="w-full rounded-lg bg-[#86D99F] py-2.5 text-xs font-extrabold text-[#0C0C0F] hover:bg-[#9ee5b4] disabled:opacity-50"
          >
            {posting ? '发布中...' : '绑定当前模拟仓并发布'}
          </button>
        </div>
      </form>
    </div>
  );
};
