import React from 'react';
import { TriangleAlert, WifiOff } from 'lucide-react';
import { biasMeta, fmtIsoAgo, riskMeta, stageMeta } from '../../lib/libraryMeta';
import { familyLabel } from '../../lib/strategyCatalog';
import type { LibraryStrategyDto } from '../../types/library';

const PILL = 'inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10px] leading-none font-extrabold';

/** Risk class pill; EXTREME is solid red and carries its explanation as tooltip (and inline when `explain`). */
export const RiskBadge: React.FC<{ risk: string; explain?: boolean }> = ({ risk, explain = false }) => {
  const meta = riskMeta(risk);
  const extreme = (risk ?? '').toUpperCase() === 'EXTREME';
  return (
    <span className="inline-flex min-w-0 flex-wrap items-center gap-1.5">
      <span className={`${PILL} ${meta.pill}`} title={meta.description}>
        {extreme && <TriangleAlert className="h-3 w-3" aria-hidden />}
        {meta.label}
      </span>
      {explain && extreme && <span className="text-[10.5px] leading-snug text-[#F26682]">{meta.description}</span>}
    </span>
  );
};

/**
 * SHADOW instances: real signals, virtual fills. LIVE on a demo / contest / test account: real orders, play money.
 * LIVE on an account the server has not verified as real money: UNVERIFIED. None of them is ever labelled as real
 * money; the server sets isSimulated = false only for LIVE on a verified real-money account.
 */
export const SimulationBadge: React.FC<{ isSimulated: boolean; runMode: string; accountKind?: string }> = ({ isSimulated, runMode, accountKind }) => {
  const live = (runMode ?? '').toUpperCase() === 'LIVE';
  const kind = (accountKind ?? '').toUpperCase();
  if (kind === 'UNVERIFIED' || kind === 'UNKNOWN' || (live && !kind)) {
    return (
      <span
        className={`${PILL} tx-pill-yellow`}
        title="服务端尚未确认这是真实资金账户（未登记为实盘账户或券商信息不全），按非真实资金展示。"
      >
        账户性质待核实
      </span>
    );
  }
  if (isSimulated && live) {
    return (
      <span className={`${PILL} tx-pill-yellow`} title="策略向指定测试、Demo 或竞赛账户下单，使用券商成交回报。">
        测试账户 · 券商委托
      </span>
    );
  }
  if (isSimulated) {
    return (
      <span
        className={`${PILL} tx-pill-yellow`}
        title="影子盘：策略信号真实，按实时买卖价虚拟成交（含手续费与隔夜利息），不下真实订单，非真实资金"
      >
        影子盘 · 模拟
      </span>
    );
  }
  return (
    <span className={`${PILL} bg-[#23252B] text-[#C4CCCC]`} title="策略在真实资金账户上下单">
      {live ? '实盘运行' : runMode || '运行模式未知'}
    </span>
  );
};

export const OnlineBadge: React.FC<{ online: boolean; updatedUtc: string; nowMs: number }> = ({ online, updatedUtc, nowMs }) =>
  online ? (
    <span className={`${PILL} tx-pill-green`} title={`最后更新 ${fmtIsoAgo(updatedUtc, nowMs)}`}>
      <span className="h-1.5 w-1.5 rounded-full bg-[#86D99F]" aria-hidden />
      心跳在线
    </span>
  ) : (
    <span className={`${PILL} bg-[#2A2C33] text-[#A3ABAD]`} title={`遥测数据超时未更新，最后更新 ${fmtIsoAgo(updatedUtc, nowMs)}`}>
      <WifiOff className="h-3 w-3" aria-hidden />
      离线
    </span>
  );

export const FamilyBadge: React.FC<{ family: string }> = ({ family }) => (
  <span className={`${PILL} bg-[#1F2128] text-[#AEB6C2]`}>{familyLabel(family)}</span>
);

export const ENTRY_CHECKS: Record<string, string> = {
  CHECKS_PASSED: '基础入场检查通过',
  STALE: '等待有效心跳',
  UNKNOWN: '入场条件未完整上报',
  HALTED: '回撤熔断',
  DAILY_LOSS: '日亏限开',
  ALGO_DISABLED: '自动交易权限关闭',
  OUTSIDE_WINDOW: '入场时段外',
  STALE_QUOTE: '等待新报价',
};

export const EntryCheck: React.FC<{ strategy: LibraryStrategyDto; detailed?: boolean }> = ({ strategy, detailed }) => {
  const check = strategy.execution;
  const status = check?.status ?? 'UNKNOWN';
  const flag = (v: boolean | null | undefined, yes: string, no: string) => v == null ? '未上报' : v ? yes : no;
  const tests = [
    ['行情', flag(check?.quotesFresh, '新鲜', '陈旧')],
    ['策略框架时段', flag(check?.entryWindowOpen, '允许', '窗口外')],
    ['日亏限制', flag(check?.dayBlocked, '已触发', '未触发')],
  ];
  if (strategy.runMode === 'LIVE') {
    tests.push(['终端权限', flag(check?.terminalAlgoAllowed, '开启', '关闭')], ['EA 权限', flag(check?.eaAlgoAllowed, '开启', '关闭')]);
  }
  const label = ENTRY_CHECKS[status] ?? ENTRY_CHECKS.UNKNOWN;
  return detailed ? (
    <section className="mt-3 border-t border-[#23252C] pt-3" aria-label="EA 入场条件">
      <h3 className="text-[11px] font-bold text-[#C4CCCC]">EA 入场条件 · {label}</h3>
      <dl className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-[#A3ABAD]">
        {tests.map(([name, value]) => <div className="flex gap-1" key={name}><dt>{name}</dt><dd>{value}</dd></div>)}
        {check?.coreVersion && <div className="flex gap-1"><dt>TxCore</dt><dd>{check.coreVersion}</dd></div>}
      </dl>
    </section>
  ) : (
    <span className={`${PILL} ${['HALTED', 'DAILY_LOSS', 'ALGO_DISABLED'].includes(status) ? 'tx-pill-yellow' : 'bg-[#23252B] text-[#C4CCCC]'}`}>{label}</span>
  );
};

export const BiasLabel: React.FC<{ bias: string }> = ({ bias }) => {
  const meta = biasMeta(bias);
  return <span className={`font-bold ${meta.text}`}>{meta.label}</span>;
};

/** Stage label with the score (0..100, how close the next entry is) as a progress meter. */
export const StageMeter: React.FC<{ stage: string; score: number; online: boolean; compact?: boolean }> = ({
  stage,
  score,
  online,
  compact = false,
}) => {
  const meta = stageMeta(stage);
  const value = Number.isFinite(score) ? Math.min(100, Math.max(0, Math.round(score))) : 0;
  return (
    <div className="min-w-0">
      <div className="flex items-center justify-between gap-2 text-[10.5px]">
        <span className={`font-bold ${online ? meta.text : 'text-[#757E80]'}`}>
          {online ? meta.label : `离线前：${meta.label}`}
        </span>
        <span className="font-mono-num text-[#8E98A8]" title="接近下一次入场的程度（0–100，由策略自身计算）">
          接近度 {value}
        </span>
      </div>
      <div
        className={`mt-1 overflow-hidden rounded-full bg-[#23252B] ${compact ? 'h-1' : 'h-1.5'}`}
        role="meter"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={value}
        aria-label={`${meta.label}，接近度 ${value}`}
      >
        <div className={`h-full rounded-full ${online ? meta.bar : 'bg-[#4A4F57]'}`} style={{ width: `${value}%` }} />
      </div>
    </div>
  );
};
