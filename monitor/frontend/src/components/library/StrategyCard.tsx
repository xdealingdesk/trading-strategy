import React from 'react';
import { ChevronRight, ShieldAlert } from 'lucide-react';
import { fmtNum, fmtPct, fmtUsd, pnlClass } from '../../lib/format';
import { drawdownClass, fmtDrawdownPct, fmtProfitFactor, positionSideLabel } from '../../lib/libraryMeta';
import { strategyCopyOf, strategyDisplayName } from '../../lib/strategyCatalog';
import type { LibraryStrategyDto } from '../../types/library';
import { BacktestSummary } from './LibraryBacktests';
import { BiasLabel, EntryCheck, FamilyBadge, OnlineBadge, RiskBadge, SimulationBadge, StageMeter } from './LibraryBadges';

const Metric: React.FC<{ label: string; value: string; className?: string; title?: string }> = ({
  label,
  value,
  className = 'text-[#F0F5F5]',
  title,
}) => (
  <div className="min-w-0" title={title ?? value}>
    <div className="truncate text-[10px] text-[#757E80]">{label}</div>
    <div className={`font-mono-num text-[11px] font-bold tracking-tight whitespace-nowrap ${className}`}>{value}</div>
  </div>
);

interface StrategyCardProps {
  strategy: LibraryStrategyDto;
  nowMs: number;
  onOpen: (magic: number) => void;
}

/** One library instance (one magic) in the list. */
export const StrategyCard: React.FC<StrategyCardProps> = ({ strategy: s, nowMs, onOpen }) => {
  const copy = strategyCopyOf(s.strategyId);
  const name = strategyDisplayName(s.strategyId, s.name);
  const side = positionSideLabel(s.position?.side);
  const holding = (s.position?.layers ?? 0) > 0 || (s.position?.lots ?? 0) > 0;
  const extreme = (s.riskClass ?? '').toUpperCase() === 'EXTREME';

  return (
    <article
      className={`tx-card flex flex-col gap-2.5 rounded-xl p-3 transition ${s.online ? '' : 'opacity-75'} ${
        extreme ? 'border-l-2 border-l-[#F26682]' : ''
      }`}
    >
      <button
        type="button"
        onClick={() => onOpen(s.magic)}
        className="group flex min-w-0 items-start justify-between gap-2 text-left"
        aria-label={`查看 ${name} 详情`}
      >
        <div className="min-w-0">
          <h3 className="truncate text-[13px] font-extrabold text-[#F0F5F5] group-hover:text-white">{name}</h3>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[10.5px] text-[#8E98A8]">
            <span className="font-mono-num font-bold text-[#C4CCCC]">{s.symbol}</span>
            <span>· {s.timeframe}</span>
            <span className="font-mono-num text-[#5D6466]">#{s.magic}</span>
            {copy && s.name && <span className="truncate text-[#5D6466]">· {s.name}</span>}
          </div>
        </div>
        <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-[#5D6466] group-hover:text-[#C4CCCC]" aria-hidden />
      </button>

      <div className="flex flex-wrap items-center gap-1">
        <FamilyBadge family={s.family} />
        <RiskBadge risk={s.riskClass} />
        <SimulationBadge isSimulated={s.isSimulated} runMode={s.runMode} accountKind={s.accountKind} />
        <OnlineBadge online={s.online} updatedUtc={s.updatedUtc} nowMs={nowMs} />
        <EntryCheck strategy={s} />
      </div>

      {extreme && (
        <p className="flex items-start gap-1 rounded-md bg-[#F26682]/10 px-2 py-1 text-[10.5px] leading-snug text-[#F26682]">
          <ShieldAlert className="mt-px h-3 w-3 shrink-0" aria-hidden />
          <span>{copy?.riskNote ?? '马丁 / 网格类加仓策略：单边行情中可能亏掉分配资金的大部分。'}</span>
        </p>
      )}

      {copy?.summary && <p className="text-[11px] leading-snug text-[#AEB6C2]">{copy.summary}</p>}

      <StageMeter stage={s.stage} score={s.score} online={s.online} compact />

      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10.5px] text-[#8E98A8]">
        <span>
          倾向 <BiasLabel bias={s.bias} />
        </span>
        <span>
          持仓 <span className={`font-bold ${side.text}`}>{side.label}</span>
          {holding && (
            <span className="font-mono-num text-[#C4CCCC]">
              {' '}
              {fmtNum(s.position.layers)} 层 · {s.position.lots.toFixed(2)} 手
            </span>
          )}
        </span>
        {s.halted && <span className="font-bold text-[#F26682]">已熔断{s.haltReason ? `：${s.haltReason}` : ''}</span>}
      </div>

      {s.note && (
        <p className="truncate text-[10px] text-[#5D6466]" title={s.note} lang="en">
          {s.note}
        </p>
      )}

      <div className="grid grid-cols-2 gap-x-2.5 gap-y-1.5 border-t border-[#23252C] pt-2 sm:grid-cols-4">
        <Metric label="策略净值" value={fmtUsd(s.equity)} title={`分配资金 ${fmtUsd(s.allocatedCapital)}`} />
        <Metric label="累计收益率" value={fmtPct(s.returnPct)} className={pnlClass(s.returnPct)} />
        <Metric
          label="今日盈亏"
          value={fmtUsd(s.todayPnl, true)}
          className={pnlClass(s.todayPnl)}
          title={`今日 ${fmtNum(s.todayTrades)} 笔`}
        />
        <Metric label="交易笔数" value={fmtNum(s.totalTrades)} />
        <Metric label="胜率" value={s.totalTrades > 0 ? fmtPct(s.winRatePct, false) : '—'} />
        <Metric label="盈亏比" value={fmtProfitFactor(s.profitFactor, s.totalTrades, s.hasGrossLoss, s.hasGrossProfit)} />
        <Metric label="最大回撤" value={fmtDrawdownPct(s.maxDrawdownPct)} className={drawdownClass(s.maxDrawdownPct)} />
        <Metric label="浮动盈亏" value={fmtUsd(s.position?.floatingPnl ?? 0, true)} className={pnlClass(s.position?.floatingPnl)} />
      </div>

      <div className="border-t border-[#23252C] pt-2">
        <BacktestSummary backtests={s.backtests ?? []} />
      </div>
    </article>
  );
};
