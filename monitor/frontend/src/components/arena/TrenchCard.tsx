import React from 'react';
import { Bot, Eye } from 'lucide-react';
import { fmtCompactUsd, fmtNum, fmtPct, fmtPrice, pnlClass } from '../../lib/format';
import type { CfdMarketTickerDto, TrenchCardDto } from '../../types/arena';
import { useWorkspace } from '../../workspace/WorkspaceContext';
import { MarketQuoteBadges } from '../ui/MarketBadges';
import { AuditChips } from './AuditChips';
import { PLATFORM_FLOW_TITLE } from './auditText';
import { QuickOrderButtons } from './QuickOrderControls';
import type { QuickOrderSettings } from './useQuickOrderSettings';

/** 'signal' = pre-trade signal of a strategy (setup / breakout); 'position' = strategies holding the symbol (live). */
export type TrenchCardVariant = 'signal' | 'position';

interface TrenchCardProps {
  card: TrenchCardDto;
  variant: TrenchCardVariant;
  /** Live ticker of the card's symbol (quote state, digits, lot spec); undefined while loading. */
  market: CfdMarketTickerDto | undefined;
  settings: QuickOrderSettings;
  /** Colour of the card's column. */
  accent: string;
}

function biasMeta(bias: string | null | undefined): { label: string; className: string } {
  switch ((bias ?? '').toUpperCase()) {
    case 'LONG':
      return { label: '偏多', className: 'tx-pill-green' };
    case 'SHORT':
      return { label: '偏空', className: 'tx-pill-red' };
    default:
      return { label: '中性', className: 'bg-[#23252B] text-[#C4CCCC]' };
  }
}

/** Server codes get a Chinese label; strategy families are shown as sent. */
function catalystLabel(tag: string): string {
  return tag === 'EA_POSITION' ? '策略持仓' : tag;
}

/** "45 秒" / "12 分钟" / "3 小时" / "2 天". */
function fmtDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '—';
  if (seconds < 60) return `${Math.floor(seconds)} 秒`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分钟`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)} 小时`;
  return `${Math.floor(seconds / 86_400)} 天`;
}

/** One card of the radar board. Clicking the card opens the symbol in the trading terminal. */
export const TrenchCard: React.FC<TrenchCardProps> = ({ card, variant, market, settings, accent }) => {
  const { openSymbol } = useWorkspace();
  const bias = biasMeta(card.directionBias);
  const isSignal = variant === 'signal';
  const score = isSignal && Number.isFinite(card.progressPct) ? Math.min(100, Math.max(0, card.progressPct)) : null;
  // Position cards: age = holding time of the oldest strategy position (0 = unknown).
  const age = isSignal || card.ageSeconds > 0 ? fmtDuration(card.ageSeconds) : '—';

  return (
    <article onClick={() => openSymbol(card.symbol)} className="tx-card cursor-pointer rounded-lg p-2.5 transition">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                openSymbol(card.symbol);
              }}
              title="在交易终端中打开"
              className="font-mono-num text-xs font-extrabold text-[#F0F5F5] hover:text-[#86D99F]"
            >
              {card.symbol}
            </button>
            <span
              title={isSignal ? '信号的方向倾向' : '已发布策略在该品种上的净持仓方向'}
              className={`rounded px-1.5 py-0.5 text-[9.5px] font-bold ${bias.className}`}
            >
              {bias.label}
            </span>
            {card.catalystTag && (
              <span
                title={isSignal ? '策略类别' : '来源：已发布策略的持仓'}
                className="rounded bg-[#23252C] px-1.5 py-0.5 text-[9.5px] font-semibold text-[#C4CCCC]"
              >
                {catalystLabel(card.catalystTag)}
              </span>
            )}
          </div>
          <div className="mt-0.5 truncate text-[10.5px] text-[#757E80]">
            {card.displayName}
            <span title={isSignal ? '信号产生至今的时长' : '最早一笔策略持仓已持有的时长'}>
              {isSignal ? ' · 已出现 ' : ' · 持仓 '}
              {age}
            </span>
          </div>
        </div>
        <div className="font-mono-num shrink-0 text-right">
          <div className="text-xs font-bold text-[#F0F5F5]">{fmtPrice(card.price, market?.digits)}</div>
          <div title="近 1 小时涨跌幅" className={`text-[10.5px] font-bold ${pnlClass(card.changePct)}`}>
            <span className="font-sans text-[9.5px] font-normal text-[#757E80]">1h </span>
            {fmtPct(card.changePct)}
          </div>
        </div>
      </div>

      {isSignal ? (
        // Strategy notes are shown exactly as the strategy wrote them (often English).
        card.setupTitle && (
          <p title={card.setupTitle} className="mt-1.5 line-clamp-2 text-[10.5px] leading-snug break-words text-[#C4CCCC]">
            {card.setupTitle}
          </p>
        )
      ) : (
        <p className="mt-1.5 text-[10.5px] text-[#C4CCCC]">{fmtNum(card.smartMoneyCount)} 个已发布策略持有该品种仓位</p>
      )}

      {score !== null && (
        <div className="mt-2 flex items-center gap-2" title="信号评分（0–100，由服务端给出）">
          <span className="text-[10px] text-[#757E80]">评分</span>
          <div
            role="meter"
            aria-label="信号评分"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(score)}
            className="h-1.5 flex-1 overflow-hidden rounded-full bg-[#0C0C0F]"
          >
            <div className="h-full rounded-full" style={{ width: `${score}%`, backgroundColor: accent }} />
          </div>
          <span className="font-mono-num text-[10px] font-bold text-[#C4CCCC]">{Math.round(score)}</span>
        </div>
      )}

      {/* Real counters: shown as they are, 0 included. */}
      <div className="font-mono-num mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[10px] text-[#757E80]">
        {card.primaryEaName && (
          <span
            title={isSignal ? '发出该信号的策略' : '在该品种上持仓手数最多的已发布策略'}
            className="inline-flex min-w-0 items-center gap-0.5 text-[#54ADFF]"
          >
            <Bot className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span className="truncate">{card.primaryEaName}</span>
          </span>
        )}
        <span title="正在查看该品种的用户数" className="inline-flex items-center gap-0.5">
          <Eye className="h-3 w-3" aria-hidden="true" />
          {fmtNum(card.viewers)}
        </span>
        {isSignal && <span title="当前持有该品种仓位的已发布策略数">持仓策略 {fmtNum(card.smartMoneyCount)}</span>}
        <span title={PLATFORM_FLOW_TITLE}>
          24h 成交 {fmtNum(card.txCount)} 笔 · {fmtCompactUsd(card.volUsd)}
        </span>
      </div>

      {market && <MarketQuoteBadges market={market} className="mt-1.5" />}
      <AuditChips audit={card.audit} include={['spread', 'strategies', 'swap']} className="mt-1.5" />

      <div className="mt-2 border-t border-[#22242B] pt-2">
        <QuickOrderButtons symbol={card.symbol} market={market} settings={settings} />
      </div>
    </article>
  );
};
