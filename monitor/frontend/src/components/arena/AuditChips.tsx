import React from 'react';
import { Bot } from 'lucide-react';
import { fmtLots, fmtUsd, pnlClass } from '../../lib/format';
import { TONE_PILL, type Tone } from '../../lib/marketMeta';
import type { CfdAuditDto } from '../../types/arena';
import { sessionText, spreadText, spreadTitle, strategyPositionText } from './auditText';

export type AuditChipKey = 'spread' | 'session' | 'strategies' | 'netLots' | 'crowding' | 'adr' | 'swap';

const ALL_CHIPS: readonly AuditChipKey[] = ['spread', 'session', 'strategies', 'netLots', 'crowding', 'adr', 'swap'];

const CHIP = 'inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold whitespace-nowrap';

function finite(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

interface AuditChipsProps {
  audit: CfdAuditDto | null | undefined;
  /** Which chips to show (in the fixed order below). Default: all. */
  include?: readonly AuditChipKey[];
  className?: string;
}

/**
 * Trading-environment facts of a symbol, straight from CfdAuditDto. Each chip states what the server
 * computed; nothing here is a safety rating or a recommendation.
 */
export const AuditChips: React.FC<AuditChipsProps> = ({ audit, include = ALL_CHIPS, className = '' }) => {
  if (!audit) return null;
  const show = (key: AuditChipKey) => include.includes(key);

  const chip = (key: AuditChipKey, tone: Tone, title: string, content: React.ReactNode) => (
    <span key={key} title={title} className={`${CHIP} ${TONE_PILL[tone]}`}>
      {content}
    </span>
  );

  const chips: React.ReactNode[] = [];

  if (show('spread')) {
    chips.push(
      chip(
        'spread',
        audit.spreadHealthy ? 'ok' : 'warn',
        spreadTitle(audit.spreadHealthy),
        <>
          点差 <span className="font-mono-num">{spreadText(audit.spreadPts)}</span>
        </>,
      ),
    );
  }

  const session = show('session') ? sessionText(audit.sessionQuality) : null;
  if (session) {
    chips.push(chip('session', 'neutral', '按当前时间推算的交易时段', <>{session}</>));
  }

  const strategies = show('strategies') ? strategyPositionText(audit.eaResonanceLabel) : null;
  if (strategies) {
    chips.push(
      chip(
        'strategies',
        audit.eaResonancePositive ? 'ok' : 'neutral',
        '已发布策略在该品种上的持仓情况（绿色 = 有策略持仓且方向一致）',
        <>
          <Bot className="h-3 w-3" aria-hidden="true" />
          {strategies}
        </>,
      ),
    );
  }

  if (show('netLots') && finite(audit.smartMoneyNetLots)) {
    const v = audit.smartMoneyNetLots;
    chips.push(
      chip(
        'netLots',
        'neutral',
        '已发布策略在该品种上的净手数（多头手数减空头手数）',
        <>
          策略净头寸
          <span className={`font-mono-num ${pnlClass(v)}`}>
            {v > 0 ? '+' : v < 0 ? '-' : ''}
            {fmtLots(Math.abs(v))} 手
          </span>
        </>,
      ),
    );
  }

  if (show('crowding') && finite(audit.longCrowdingPct)) {
    chips.push(
      chip(
        'crowding',
        'neutral',
        '模拟盘用户与已发布策略的未平仓手数中多头所占比例；没有未平仓时显示 50%',
        <>
          多头占比 <span className="font-mono-num">{audit.longCrowdingPct.toFixed(0)}%</span>
        </>,
      ),
    );
  }

  if (show('adr')) {
    const adr = finite(audit.adrUsedPct) && audit.adrUsedPct > 0 ? audit.adrUsedPct : null;
    chips.push(
      chip(
        'adr',
        adr !== null && adr >= 100 ? 'warn' : 'neutral',
        '今日波动区间相当于此前平均日波幅（ADR）的百分比；历史 K 线不足时显示 —',
        <>
          ADR 已走 <span className="font-mono-num">{adr === null ? '—' : `${adr.toFixed(0)}%`}</span>
        </>,
      ),
    );
  }

  if (show('swap')) {
    chips.push(
      chip(
        'swap',
        'neutral',
        '未开启零过夜的持仓每晚按此计收隔夜利息，单位：美元 / 手 / 晚（+ 为收入，- 为支出）',
        <>
          隔夜利息/手 多
          <span className={`font-mono-num ${pnlClass(audit.overnightSwapLong)}`}>{fmtUsd(audit.overnightSwapLong, true)}</span>
          空
          <span className={`font-mono-num ${pnlClass(audit.overnightSwapShort)}`}>{fmtUsd(audit.overnightSwapShort, true)}</span>
        </>,
      ),
    );
  }

  if (chips.length === 0) return null;
  return <div className={`flex flex-wrap items-center gap-1 ${className}`}>{chips}</div>;
};
