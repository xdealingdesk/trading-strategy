import React, { useId, useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { useArenaConfig } from '../../../hooks/useArenaData';
import { useZeroOvernight } from '../../../hooks/useZeroOvernight';
import { priceDistancePoints, usdPerPoint } from '../../../lib/contract';
import { fmtNum, fmtPoints, fmtPrice, fmtUsd, pnlClass } from '../../../lib/format';
import { formatLots, lotSpecOf } from '../../../lib/lots';
import type { CfdMarketTickerDto } from '../../../types/arena';
import { fmtSignedLots } from './terminalUtils';

const Cell: React.FC<{ label: string; title?: string; wide?: boolean; children: React.ReactNode }> = ({
  label,
  title,
  wide = false,
  children,
}) => (
  <div className={`rounded-lg bg-[#0C0C0F] p-2 ${wide ? 'col-span-2' : ''}`} title={title}>
    <div className="text-[10px] text-[#757E80]">{label}</div>
    <div className="mt-0.5 font-bold break-words text-[#F0F5F5]">{children}</div>
  </div>
);

const SpecRow: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div className="flex justify-between gap-2">
    <span className="font-sans">{label}</span>
    <span className="text-right text-[#F0F5F5]">{children}</span>
  </div>
);

/**
 * Trading conditions of the symbol, bound to the server's CfdAuditDto (every field computed from live
 * state) and to the platform configuration. No static badges: what is not reported is not shown.
 */
export const AuditPanel: React.FC<{ market: CfdMarketTickerDto }> = ({ market: m }) => {
  const [specsOpen, setSpecsOpen] = useState(false);
  const specsId = useId();
  const config = useArenaConfig().data;
  const zero = useZeroOvernight();
  const a = m.audit;
  const spec = lotSpecOf(m);
  const perPoint = usdPerPoint(m);
  const atrPoints = m.atr14 > 0 ? priceDistancePoints(m, m.atr14, 0) : null;
  const longPct = Number.isFinite(a.longCrowdingPct) ? Math.min(100, Math.max(0, a.longCrowdingPct)) : null;
  const crowded = longPct !== null && (longPct >= 75 || longPct <= 25);
  const tickText =
    m.tickSize > 0 ? (Number.isInteger(m.digits) && m.digits >= 0 && m.digits <= 8 ? m.tickSize.toFixed(m.digits) : String(m.tickSize)) : '—';

  return (
    <section className="tx-panel rounded-xl p-3" aria-label="交易环境">
      <h3 className="mb-2 text-xs font-bold text-[#F0F5F5]">交易环境</h3>

      <div className="font-mono-num grid grid-cols-2 gap-1.5 text-[11px]">
        <Cell label="当前点差" title="1 点 = 最小价格变动；是否正常由服务端按该品种的典型点差判断">
          <span className={a.spreadHealthy ? '' : 'text-[#F26682]'}>{fmtPoints(a.spreadPts)}</span>{' '}
          <span
            className={`rounded px-1 font-sans text-[9.5px] ${a.spreadHealthy ? 'tx-pill-green' : 'tx-pill-red'}`}
          >
            {a.spreadHealthy ? '正常' : '偏宽'}
          </span>
        </Cell>
        <Cell label="交易时段" title="服务端按当前时间判断的交易时段">
          <span className="font-sans">{a.sessionQuality || '—'}</span>
        </Cell>
        <Cell label="平台多空持仓" title="平台内（模拟盘用户与已发布策略）未平仓手数中多头与空头的占比">
          <span className={crowded ? 'text-[#F2C366]' : ''}>
            {longPct === null ? '—' : `多 ${fmtNum(longPct, 0)}% / 空 ${fmtNum(100 - longPct, 0)}%`}
          </span>
        </Cell>
        <Cell label="策略持仓" title="已发布策略当前在该品种的持仓情况；全部同向时显示为绿色">
          <span className={`font-sans ${a.eaResonancePositive ? 'text-[#86D99F]' : 'text-[#C4CCCC]'}`}>
            {a.eaResonanceLabel || '—'}
          </span>
        </Cell>
        <Cell label="策略净持仓" title="已发布策略账户在该品种的净持仓（多头手数 − 空头手数）">
          <span className={pnlClass(a.smartMoneyNetLots)}>{fmtSignedLots(a.smartMoneyNetLots)}</span>
        </Cell>
        <Cell label="日内波幅" title="今日波幅相对此前平均日波幅（ADR）的比例；K 线不足时不显示">
          <span className={a.adrUsedPct > 100 ? 'text-[#F2C366]' : ''}>
            {a.adrUsedPct > 0 ? `${fmtNum(a.adrUsedPct, 0)}% ADR` : '—'}
          </span>
        </Cell>
        <Cell
          wide
          label="隔夜利息（每手每晚）"
          title={`未开启零过夜的持仓${zero.known ? `在${zero.rolloverLabel}` : '每晚'}计收；正数为收入，负数为支出`}
        >
          <span className="font-sans text-[#757E80]">多 </span>
          <span className={pnlClass(a.overnightSwapLong)}>{fmtUsd(a.overnightSwapLong, true)}</span>
          <span className="font-sans text-[#757E80]"> · 空 </span>
          <span className={pnlClass(a.overnightSwapShort)}>{fmtUsd(a.overnightSwapShort, true)}</span>
        </Cell>
      </div>

      <button
        type="button"
        onClick={() => setSpecsOpen((v) => !v)}
        aria-expanded={specsOpen}
        aria-controls={specsId}
        className="mt-2.5 flex w-full items-center justify-between border-t border-[#22242A] pt-2 text-[11px] font-semibold text-[#C4CCCC] hover:text-white"
      >
        <span>合约规格与风控参数</span>
        {specsOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
      </button>
      {specsOpen && (
        <div id={specsId} className="font-mono-num mt-2 space-y-1 text-[10.5px] text-[#757E80]">
          <SpecRow label="合约单位">{m.contractUnitLabel || '—'}</SpecRow>
          <SpecRow label="合约大小">{fmtNum(m.contractSize, Number.isInteger(m.contractSize) ? 0 : 2)}</SpecRow>
          <SpecRow label="最小变动（1 点）">{tickText}</SpecRow>
          <SpecRow label="每点价值">{perPoint === null ? '—' : `${fmtUsd(perPoint)} / 手`}</SpecRow>
          <SpecRow label="手数范围">
            {formatLots(spec.minLot, spec)} – {formatLots(spec.maxLot, spec)}（步长 {formatLots(spec.lotStep, spec)}）
          </SpecRow>
          <SpecRow label="日内高 / 低">
            {fmtPrice(m.dayHigh, m.digits)} / {fmtPrice(m.dayLow, m.digits)}
          </SpecRow>
          <SpecRow label="ATR(14)">{fmtPoints(atrPoints)}</SpecRow>
          <SpecRow label="强平线">
            {config ? `保证金水平 ≤ ${fmtNum(config.stopOutMarginLevelPct, 0)}%` : '—'}
          </SpecRow>
          <SpecRow label="同时持仓上限">{config ? `${fmtNum(config.maxOpenPositions)} 笔` : '—'}</SpecRow>
          <SpecRow label="手续费">
            {config ? `${fmtUsd(config.commissionPerLotPerSideUsd)} / 手 / 边（开仓、平仓各一次）` : '—'}
          </SpecRow>
        </div>
      )}
    </section>
  );
};
