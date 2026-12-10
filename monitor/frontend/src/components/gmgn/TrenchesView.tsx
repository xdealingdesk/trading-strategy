import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Eye,
  Flame,
  Search,
  ShieldCheck,
  Sparkles,
  TrendingDown,
  TrendingUp,
  Zap,
} from 'lucide-react';
import type { TrenchCardDto, TrenchesBoardDto } from '../../types/arena';
import { fmtCompactUsd, fmtPct, fmtPrice } from '../../lib/format';

interface TrenchesViewProps {
  board: TrenchesBoardDto | undefined;
  category: string;
  onCategoryChange: (cat: string) => void;
  onOpenSymbol: (symbol: string) => void;
  onQuickOrder: (symbol: string, side: 'LONG' | 'SHORT', lots: number, preset: string) => void;
}

const CATEGORIES = [
  { id: 'ALL', label: '全市场' },
  { id: 'METALS', label: '贵金属 XAU' },
  { id: 'INDICES', label: '美股指数' },
  { id: 'FOREX', label: '主要外汇' },
  { id: 'ENERGY', label: '原油大宗' },
  { id: 'CRYPTO', label: '加密CFD' },
];

const PRESET_LOTS: Record<string, number> = { P1: 0.25, P2: 0.6, P3: 1.5 };

function fmtAge(sec: number): string {
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h`;
}

export const TrenchesView: React.FC<TrenchesViewProps> = ({
  board,
  category,
  onCategoryChange,
  onOpenSymbol,
  onQuickOrder,
}) => {
  const [preset, setPreset] = useState<'P1' | 'P2' | 'P3'>('P1');
  const [customLots, setCustomLots] = useState('0.5');
  const [colSearch, setColSearch] = useState({ setup: '', breakout: '', live: '' });

  const lots = Math.max(0.01, Math.min(20, parseFloat(customLots) || PRESET_LOTS[preset]));

  const handlePreset = (p: 'P1' | 'P2' | 'P3') => {
    setPreset(p);
    setCustomLots(String(PRESET_LOTS[p]));
  };

  const columns = useMemo(
    () => [
      {
        key: 'setup' as const,
        title: '新 · 酝酿信号',
        badge: 'SETUP',
        accent: '#54ADFF',
        items: (board?.setup ?? []).filter((c) => {
          const q = colSearch.setup.trim().toLowerCase();
          return !q || c.symbol.toLowerCase().includes(q) || c.setupTitle.toLowerCase().includes(q);
        }),
      },
      {
        key: 'breakout' as const,
        title: '满 · 逼近突破',
        badge: '80%+ 临门',
        accent: '#F2C366',
        items: (board?.breakout ?? []).filter((c) => {
          const q = colSearch.breakout.trim().toLowerCase();
          return !q || c.symbol.toLowerCase().includes(q) || c.setupTitle.toLowerCase().includes(q);
        }),
      },
      {
        key: 'live' as const,
        title: '开 · 主浪启动',
        badge: 'LIVE 爆发',
        accent: '#86D99F',
        items: (board?.live ?? []).filter((c) => {
          const q = colSearch.live.trim().toLowerCase();
          return !q || c.symbol.toLowerCase().includes(q) || c.setupTitle.toLowerCase().includes(q);
        }),
      },
    ],
    [board, colSearch],
  );

  const renderCard = (card: TrenchCardDto) => {
    const isLong = card.directionBias !== 'SHORT';
    const pctPos = card.changePct >= 0;

    return (
      <div
        key={card.cardId}
        onClick={() => onOpenSymbol(card.symbol)}
        className="gm-card group cursor-pointer rounded-lg p-2.5 transition"
      >
        {/* Top Row: Emblem + Ticker + Price */}
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-start gap-2.5 min-w-0">
            <div
              className={`relative flex h-10 w-10 shrink-0 flex-col items-center justify-center rounded-lg border font-mono-num text-[11px] font-extrabold ${
                isLong
                  ? 'border-[#86D99F]/40 bg-[#86D99F]/10 text-[#86D99F]'
                  : 'border-[#F26682]/40 bg-[#F26682]/10 text-[#F26682]'
              }`}
            >
              <span>{card.symbol.slice(0, 3)}</span>
              <span className="text-[8px] opacity-80">{card.symbol.slice(3, 6) || 'CFD'}</span>
              <span
                className={`absolute -right-1 -bottom-1 flex h-4 w-4 items-center justify-center rounded-full border border-[#17181B] ${
                  isLong ? 'bg-[#86D99F] text-[#0C0C0F]' : 'bg-[#F26682] text-[#0C0C0F]'
                }`}
              >
                {isLong ? <TrendingUp className="h-2.5 w-2.5" /> : <TrendingDown className="h-2.5 w-2.5" />}
              </span>
            </div>

            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-mono-num text-xs font-extrabold text-[#F0F5F5] group-hover:text-[#86D99F]">
                  {card.symbol}
                </span>
                <span className="rounded bg-[#23252C] px-1.5 py-0.2 text-[9.5px] font-semibold text-[#C4CCCC]">
                  {card.catalystTag}
                </span>
                <span className="font-mono-num text-[10px] font-bold text-[#86D99F]">
                  {fmtAge(card.ageSeconds)}
                </span>
              </div>
              <div className="mt-0.5 truncate text-[11px] font-medium text-[#C4CCCC]">
                {card.setupTitle}
              </div>
              <div className="font-mono-num mt-0.5 flex items-center gap-2 text-[10px] text-[#757E80]">
                <span className="inline-flex items-center gap-0.5 text-[#54ADFF]">
                  <Bot className="h-3 w-3" /> {card.primaryEaName}
                </span>
                <span className="inline-flex items-center gap-0.5">
                  <Eye className="h-2.5 w-2.5" /> {card.viewers}
                </span>
              </div>
            </div>
          </div>

          <div className="font-mono-num shrink-0 text-right">
            <div className="text-xs font-bold text-[#F0F5F5]">{fmtPrice(card.price, card.symbol)}</div>
            <div className={`text-[10.5px] font-bold ${pctPos ? 'text-[#86D99F]' : 'text-[#F26682]'}`}>
              {fmtPct(card.changePct)}
            </div>
            <div className="text-[9.5px] text-[#757E80]">V {fmtCompactUsd(card.volUsd)}</div>
          </div>
        </div>

        {/* Progress Bar (Exact GMGN Bonding Curve -> Breakout Progress Bar) */}
        <div className="mt-2 flex items-center gap-2">
          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[#0C0C0F]">
            <div
              className="h-full rounded-full transition-all duration-500"
              style={{
                width: `${card.progressPct}%`,
                backgroundColor:
                  card.column === 'LIVE'
                    ? '#86D99F'
                    : card.column === 'BREAKOUT'
                      ? '#F2C366'
                      : '#158FFF',
              }}
            />
          </div>
          <span className="font-mono-num text-[10px] font-bold text-[#C4CCCC]">
            {Math.round(card.progressPct)}%
          </span>
        </div>

        {/* Bottom 5-Pill CFD Security Strip + Instant Lightning Order Buttons */}
        <div className="mt-2 flex items-center justify-between gap-1.5 border-t border-[#22242B] pt-2">
          <div className="font-mono-num flex flex-wrap items-center gap-1 text-[9.5px]">
            <span
              className={`rounded px-1 py-0.5 ${
                card.audit.spreadHealthy ? 'gm-pill-green' : 'gm-pill-red'
              }`}
            >
              点差 {card.audit.spreadPts}
            </span>
            <span
              className={`rounded px-1 py-0.5 ${
                card.audit.smartMoneyNetLots >= 0 ? 'gm-pill-green' : 'gm-pill-red'
              }`}
            >
              聪明钱 {card.smartMoneyCount}
            </span>
            <span
              className={`rounded px-1 py-0.5 ${
                card.audit.macroSafe ? 'gm-pill-blue' : 'gm-pill-yellow'
              }`}
            >
              {card.audit.macroSafe ? '无雷区' : <AlertTriangle className="inline h-2.5 w-2.5" />}
            </span>
            <span className="gm-pill-green inline-flex items-center gap-0.5 rounded px-1 py-0.5">
              <ShieldCheck className="h-2.5 w-2.5" />0息
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onQuickOrder(card.symbol, 'LONG', lots, preset);
              }}
              className="inline-flex items-center gap-0.5 rounded bg-[#86D99F]/18 px-2 py-1 text-[10.5px] font-extrabold text-[#86D99F] transition hover:bg-[#86D99F] hover:text-[#0C0C0F]"
            >
              <Zap className="h-3 w-3" />多
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onQuickOrder(card.symbol, 'SHORT', lots, preset);
              }}
              className="inline-flex items-center gap-0.5 rounded bg-[#F26682]/18 px-2 py-1 text-[10.5px] font-extrabold text-[#F26682] transition hover:bg-[#F26682] hover:text-[#0C0C0F]"
            >
              <Zap className="h-3 w-3" />空
            </button>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="flex h-full flex-col gap-3">
      {/* Sub-header Toolbar (Exact GMGN Trenches Bar) */}
      <div className="gm-panel flex flex-wrap items-center justify-between gap-2.5 rounded-xl px-3.5 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 pr-2">
            <Flame className="h-4 w-4 text-[#86D99F]" />
            <h2 className="text-sm font-extrabold text-[#F0F5F5]">CFD 战壕 · 实时异动三列雷达</h2>
          </div>

          <div className="flex flex-wrap items-center gap-1">
            {CATEGORIES.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => onCategoryChange(c.id)}
                className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold transition ${
                  category === c.id
                    ? 'bg-[#282A32] text-[#F0F5F5] ring-1 ring-[#86D99F]/40'
                    : 'bg-[#111214] text-[#757E80] hover:text-[#C4CCCC]'
                }`}
              >
                {c.label}
              </button>
            ))}
          </div>
        </div>

        {/* Global Quick-Buy Lot + P1/P2/P3 Preset Strip */}
        <div className="flex items-center gap-2 text-xs">
          <span className="text-[11px] text-[#757E80]">闪电下单手数:</span>
          <div className="flex items-center gap-1 rounded-lg border border-[#2A2D36] bg-[#0C0C0F] px-2 py-1">
            <Zap className="h-3.5 w-3.5 text-[#86D99F]" />
            <input
              type="text"
              value={customLots}
              onChange={(e) => setCustomLots(e.target.value)}
              className="font-mono-num w-11 bg-transparent text-right text-xs font-bold text-[#F0F5F5] focus:outline-none"
            />
            <span className="text-[10px] text-[#757E80]">Lot</span>
          </div>

          <div className="flex items-center rounded-lg border border-[#2A2D36] bg-[#0C0C0F] p-0.5">
            {(['P1', 'P2', 'P3'] as const).map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => handlePreset(p)}
                className={`font-mono-num rounded px-2 py-0.5 text-[11px] font-bold transition ${
                  preset === p ? 'bg-[#86D99F] text-[#0C0C0F]' : 'text-[#757E80] hover:text-[#F0F5F5]'
                }`}
              >
                {p}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* 3-Column Live Signal Funnel */}
      <div className="grid flex-1 grid-cols-1 gap-3 lg:grid-cols-3">
        {columns.map((col) => (
          <div
            key={col.key}
            className="gm-panel flex flex-col overflow-hidden rounded-xl"
          >
            {/* Column Header */}
            <div className="flex items-center justify-between gap-2 border-b border-[#23252C] bg-[#131418] px-3 py-2">
              <div className="flex items-center gap-2">
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: col.accent, boxShadow: `0 0 8px ${col.accent}` }}
                />
                <span className="text-xs font-extrabold text-[#F0F5F5]">{col.title}</span>
                <span
                  className="rounded px-1.5 py-0.5 font-mono-num text-[9.5px] font-bold"
                  style={{ backgroundColor: `${col.accent}22`, color: col.accent }}
                >
                  {col.badge}
                </span>
              </div>

              <div className="relative w-32">
                <Search className="pointer-events-none absolute top-1/2 left-2 h-3 w-3 -translate-y-1/2 text-[#757E80]" />
                <input
                  type="text"
                  value={colSearch[col.key]}
                  onChange={(e) => setColSearch((prev) => ({ ...prev, [col.key]: e.target.value }))}
                  placeholder="过滤品种..."
                  className="w-full rounded border border-[#252830] bg-[#0C0C0F] py-0.5 pr-2 pl-6 text-[10.5px] text-[#F0F5F5] placeholder-[#5D6466] focus:border-[#86D99F] focus:outline-none"
                />
              </div>
            </div>

            {/* Cards Stack */}
            <div className="flex-1 space-y-2 overflow-y-auto p-2.5">
              {col.items.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-12 text-xs text-[#757E80]">
                  <Sparkles className="mb-1.5 h-5 w-5 opacity-40" />
                  暂无匹配机会
                </div>
              ) : (
                col.items.map(renderCard)
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
