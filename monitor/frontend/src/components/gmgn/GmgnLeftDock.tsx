import React, { useMemo, useState } from 'react';
import {
  ChevronLeft,
  Flame,
  Megaphone,
  ShieldCheck,
  Sparkles,
  Zap,
} from 'lucide-react';
import type { CalloutPostDto, CfdMarketTickerDto } from '../../types/arena';
import { fmtCompactUsd, fmtPct, fmtPrice, fmtUsd } from '../../lib/format';

interface GmgnLeftDockProps {
  markets: CfdMarketTickerDto[];
  callouts: CalloutPostDto[];
  activeSymbol: string;
  collapsed: boolean;
  onToggleCollapse: () => void;
  onSelectSymbol: (symbol: string) => void;
  onQuickBuy: (symbol: string, lots: number) => void;
  onOpenCallouts: () => void;
}

export const GmgnLeftDock: React.FC<GmgnLeftDockProps> = ({
  markets,
  callouts,
  activeSymbol,
  collapsed,
  onToggleCollapse,
  onSelectSymbol,
  onQuickBuy,
  onOpenCallouts,
}) => {
  const [radarTab, setRadarTab] = useState<'featured' | 'hot' | 'smart' | 'ea'>('featured');
  const [calloutTab, setCalloutTab] = useState<'hot' | 'all'>('hot');
  const [quickLots, setQuickLots] = useState('0.5');

  const sortedMarkets = useMemo(() => {
    const copy = [...markets];
    if (radarTab === 'hot') return copy.sort((a, b) => b.vol24hUsd - a.vol24hUsd);
    if (radarTab === 'smart') return copy.sort((a, b) => Math.abs(b.audit.smartMoneyNetLots) - Math.abs(a.audit.smartMoneyNetLots));
    if (radarTab === 'ea') return copy.sort((a, b) => Number(b.audit.eaResonancePositive) - Number(a.audit.eaResonancePositive));
    return copy;
  }, [markets, radarTab]);

  const displayedCallouts = useMemo(() => {
    const copy = [...callouts];
    if (calloutTab === 'hot') return copy.sort((a, b) => b.likes - a.likes).slice(0, 6);
    return copy.slice(0, 6);
  }, [callouts, calloutTab]);

  if (collapsed) {
    return null;
  }

  const parsedLots = Math.max(0.01, Math.min(20, parseFloat(quickLots) || 0.5));

  return (
    <aside className="hidden w-[258px] shrink-0 flex-col border-r border-[#22242A] bg-[#15161A] xl:flex">
      {/* Upper Panel: Mini CFD Radar */}
      <div className="flex flex-1 flex-col overflow-hidden border-b border-[#22242A]">
        <div className="flex items-center justify-between border-b border-[#22242A] px-2.5 py-2">
          <div className="flex items-center gap-1 text-[11px] font-medium">
            {[
              { id: 'featured', label: '精选' },
              { id: 'hot', label: '热门' },
              { id: 'smart', label: '聪明钱' },
              { id: 'ea', label: 'EA' },
            ].map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setRadarTab(t.id as typeof radarTab)}
                className={`rounded px-1.5 py-0.5 transition ${
                  radarTab === t.id
                    ? 'bg-[#23252C] font-semibold text-[#F0F5F5]'
                    : 'text-[#757E80] hover:text-[#C4CCCC]'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={onToggleCollapse}
            title="收起左侧栏"
            className="rounded p-0.5 text-[#757E80] hover:bg-[#23252C] hover:text-[#F0F5F5]"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Quick Lot Bar (GMGN SOL 0 P1 exact vibe) */}
        <div className="flex items-center justify-between gap-1.5 border-b border-[#1E2026] bg-[#111214] px-2.5 py-1.5 text-[11px]">
          <span className="text-[#757E80]">闪电手数</span>
          <div className="flex items-center gap-1 rounded border border-[#272A32] bg-[#0C0C0F] px-1.5 py-0.5">
            <Zap className="h-3 w-3 text-[#86D99F]" />
            <input
              type="text"
              value={quickLots}
              onChange={(e) => setQuickLots(e.target.value)}
              className="font-mono-num w-10 bg-transparent text-right text-[11px] text-[#F0F5F5] focus:outline-none"
            />
            <span className="text-[10px] text-[#757E80]">Lot</span>
          </div>
          <span className="rounded bg-[#86D99F]/15 px-1.5 py-0.5 font-mono-num text-[10px] font-bold text-[#86D99F]">
            P1
          </span>
        </div>

        {/* Compact Market Cards */}
        <div className="flex-1 space-y-1.5 overflow-y-auto p-2">
          {sortedMarkets.map((m) => {
            const isSelected = m.symbol === activeSymbol;
            const pos = m.change24hPct >= 0;
            return (
              <div
                key={m.symbol}
                onClick={() => onSelectSymbol(m.symbol)}
                className={`group cursor-pointer rounded-lg border p-2 transition ${
                  isSelected
                    ? 'border-[#86D99F]/60 bg-[#1B1F24]'
                    : 'border-[#23252C] bg-[#17181B] hover:border-[#323642] hover:bg-[#1C1E23]'
                }`}
              >
                <div className="flex items-start justify-between gap-1.5">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="font-mono-num text-xs font-bold text-[#F0F5F5] group-hover:text-[#86D99F]">
                        {m.symbol}
                      </span>
                      <span className="rounded bg-[#23252C] px-1 py-0.2 text-[9px] text-[#C4CCCC]">
                        {m.category}
                      </span>
                    </div>
                    <div className="truncate text-[10px] text-[#757E80]">
                      V {fmtCompactUsd(m.vol24hUsd)} · 👁 {m.onlineViewers}
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="font-mono-num text-xs font-bold text-[#F0F5F5]">
                      {fmtPrice(m.mid, m.symbol)}
                    </div>
                    <div
                      className={`font-mono-num text-[10px] font-semibold ${
                        pos ? 'text-[#86D99F]' : 'text-[#F26682]'
                      }`}
                    >
                      {fmtPct(m.change24hPct)}
                    </div>
                  </div>
                </div>

                {/* GMGN 5-pill mini risk strip + quick buy */}
                <div className="mt-1.5 flex items-center justify-between gap-1 border-t border-[#22242B] pt-1.5">
                  <div className="font-mono-num flex items-center gap-1 text-[9.5px]">
                    <span className={m.audit.spreadHealthy ? 'text-[#86D99F]' : 'text-[#F26682]'}>
                      点差{m.spreadPts}
                    </span>
                    <span className="text-[#5D6466]">·</span>
                    <span className={m.audit.smartMoneyNetLots >= 0 ? 'text-[#86D99F]' : 'text-[#F26682]'}>
                      SM{m.audit.smartMoneyNetLots >= 0 ? '+' : ''}
                      {m.audit.smartMoneyNetLots}
                    </span>
                    <span className="text-[#5D6466]">·</span>
                    <span className="text-[#F2C366]">ADR{m.audit.adrUsedPct}%</span>
                  </div>

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onQuickBuy(m.symbol, parsedLots);
                    }}
                    title={`闪电模拟做多 ${m.symbol} ${parsedLots} 手`}
                    className="inline-flex items-center gap-0.5 rounded bg-[#86D99F]/15 px-1.5 py-0.5 text-[10px] font-bold text-[#86D99F] transition hover:bg-[#86D99F] hover:text-[#0C0C0F]"
                  >
                    <Zap className="h-2.5 w-2.5" />买
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Lower Panel: Verified Callout Stream (喊单) */}
      <div className="flex h-[290px] flex-col overflow-hidden">
        <div className="flex items-center justify-between border-b border-[#22242A] px-2.5 py-2">
          <div className="flex items-center gap-1.5">
            <Megaphone className="h-3.5 w-3.5 text-[#F2C366]" />
            <span className="text-xs font-bold text-[#F0F5F5]">喊单</span>
            <div className="ml-1 flex items-center gap-1 text-[10px]">
              <button
                type="button"
                onClick={() => setCalloutTab('hot')}
                className={`rounded px-1.5 py-0.5 ${
                  calloutTab === 'hot' ? 'bg-[#23252C] text-[#F0F5F5]' : 'text-[#757E80]'
                }`}
              >
                热门
              </button>
              <button
                type="button"
                onClick={() => setCalloutTab('all')}
                className={`rounded px-1.5 py-0.5 ${
                  calloutTab === 'all' ? 'bg-[#23252C] text-[#F0F5F5]' : 'text-[#757E80]'
                }`}
              >
                全部
              </button>
            </div>
          </div>
          <button
            type="button"
            onClick={onOpenCallouts}
            className="text-[10px] text-[#54ADFF] hover:underline"
          >
            广场 →
          </button>
        </div>

        <div className="flex-1 space-y-2 overflow-y-auto p-2">
          {displayedCallouts.map((c) => {
            const win = c.currentPnlUsd >= 0;
            return (
              <div
                key={c.calloutId}
                onClick={() => onSelectSymbol(c.symbol)}
                className="cursor-pointer rounded-lg border border-[#23252C] bg-[#17181B] p-2 text-[11px] transition hover:border-[#343844]"
              >
                <div className="flex items-center justify-between gap-1">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span
                      className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[9px] font-bold text-[#0C0C0F]"
                      style={{ backgroundColor: c.avatarColor }}
                    >
                      {c.initials}
                    </span>
                    <span className="truncate font-semibold text-[#F0F5F5]">{c.handle}</span>
                    {c.badge === 'EA' && <Sparkles className="h-3 w-3 shrink-0 text-[#86D99F]" />}
                    {c.badge === 'TOP1' && <Flame className="h-3 w-3 shrink-0 text-[#F2C366]" />}
                  </div>
                  <span className="font-mono-num shrink-0 text-[9px] text-[#757E80]">
                    {c.likes}赞
                  </span>
                </div>

                <p className="mt-1 line-clamp-2 text-[11px] leading-snug text-[#C4CCCC]">
                  {c.content}
                </p>

                <div className="font-mono-num mt-1.5 flex items-center justify-between rounded bg-[#0C0C0F] px-1.5 py-1 text-[10px]">
                  <span className="flex items-center gap-1">
                    <ShieldCheck className="h-3 w-3 text-[#86D99F]" />
                    <span className="font-bold text-[#F0F5F5]">{c.symbol}</span>
                    <span className={c.side === 'LONG' ? 'text-[#86D99F]' : 'text-[#F26682]'}>
                      {c.side}
                    </span>
                  </span>
                  <span className={win ? 'font-bold text-[#86D99F]' : 'font-bold text-[#F26682]'}>
                    {fmtUsd(c.currentPnlUsd, true)}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </aside>
  );
};
