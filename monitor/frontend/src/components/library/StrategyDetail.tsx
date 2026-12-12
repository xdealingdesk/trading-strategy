import React from 'react';
import { ArrowLeft, BookOpen, Copy, ShieldAlert, TriangleAlert, WifiOff } from 'lucide-react';
import { useAuth } from '../../auth/AuthContext';
import { useFeatures, useSymbolDigits } from '../../hooks/useArenaData';
import { useLibraryStrategy } from '../../hooks/useLibraryData';
import { fmtHoldDuration, fmtNum, fmtPct, fmtPrice, fmtUsd, pnlClass } from '../../lib/format';
import { ApiError } from '../../lib/http';
import {
  LIBRARY_DISCLAIMER,
  drawdownClass,
  fmtDrawdownPct,
  fmtIsoAgo,
  fmtIsoLocal,
  fmtProfitFactor,
  isoToMs,
  positionSideLabel,
  signalActionMeta,
} from '../../lib/libraryMeta';
import { exitReasonLabel } from '../../lib/orderRules';
import { accountKindMeta } from '../../lib/marketMeta';
import { strategyCopyOf, strategyDisplayName } from '../../lib/strategyCatalog';
import type {
  LibraryPositionDto,
  LibrarySignalDto,
  LibraryStrategyDetailDto,
  LibraryTradeDto,
} from '../../types/library';
import { useWorkspace } from '../../workspace/WorkspaceContext';
import { EmptyState, ErrorNotice, LoadingBlock } from '../ui/QueryState';
import { BacktestTable } from './LibraryBacktests';
import { BiasLabel, EntryCheck, FamilyBadge, OnlineBadge, RiskBadge, SimulationBadge, StageMeter } from './LibraryBadges';
import { LibraryEquityChart } from './LibraryEquityChart';

const TH = 'px-2 py-1.5 font-medium whitespace-nowrap';
const TD = 'px-2 py-1.5 whitespace-nowrap';

const sideText = (side: string) =>
  side.toUpperCase() === 'LONG' ? (
    <span className="font-bold text-[#86D99F]">多</span>
  ) : side.toUpperCase() === 'SHORT' ? (
    <span className="font-bold text-[#F26682]">空</span>
  ) : (
    <span>{side || '—'}</span>
  );

const Stat: React.FC<{ label: string; value: string; className?: string; sub?: string }> = ({
  label,
  value,
  className = 'text-[#F0F5F5]',
  sub,
}) => (
  <div className="rounded-lg bg-[#111214] px-3 py-2">
    <div className="text-[10.5px] text-[#757E80]">{label}</div>
    <div className={`font-mono-num mt-0.5 text-[15px] font-extrabold ${className}`}>{value}</div>
    {sub && <div className="mt-0.5 text-[10px] text-[#5D6466]">{sub}</div>}
  </div>
);

const Panel: React.FC<{ title: string; extra?: React.ReactNode; children: React.ReactNode }> = ({ title, extra, children }) => (
  <section className="tx-panel rounded-xl p-3">
    <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
      <h3 className="text-xs font-extrabold text-[#F0F5F5]">{title}</h3>
      {extra}
    </div>
    {children}
  </section>
);

const PositionsTable: React.FC<{ positions: LibraryPositionDto[]; digits: number | undefined }> = ({ positions, digits }) =>
  positions.length === 0 ? (
    <p className="py-3 text-center text-[11px] text-[#757E80]">当前没有持仓。</p>
  ) : (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[640px] text-[11px]">
        <thead>
          <tr className="border-b border-[#22242A] text-left text-[10.5px] text-[#757E80]">
            <th className={TH}>订单号</th>
            <th className={TH}>方向</th>
            <th className={`${TH} text-right`}>手数</th>
            <th className={`${TH} text-right`}>开仓价</th>
            <th className={`${TH} text-right`}>止损</th>
            <th className={`${TH} text-right`}>止盈</th>
            <th className={TH}>开仓时间</th>
            <th className={`${TH} text-right`}>浮动盈亏</th>
          </tr>
        </thead>
        <tbody className="font-mono-num text-[#C4CCCC]">
          {positions.map((p) => (
            <tr key={p.ticket} className="border-b border-[#1C1E23] last:border-0">
              <td className={TD}>{p.ticket}</td>
              <td className={`${TD} font-sans`}>{sideText(p.side)}</td>
              <td className={`${TD} text-right`}>{p.lots.toFixed(2)}</td>
              <td className={`${TD} text-right`}>{fmtPrice(p.price, digits)}</td>
              <td className={`${TD} text-right`}>{p.sl ? fmtPrice(p.sl, digits) : '—'}</td>
              <td className={`${TD} text-right`}>{p.tp ? fmtPrice(p.tp, digits) : '—'}</td>
              <td className={TD}>{fmtIsoLocal(p.openedUtc)}</td>
              <td className={`${TD} text-right font-bold ${pnlClass(p.pnl)}`}>{fmtUsd(p.pnl, true)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

const SignalsTable: React.FC<{ signals: LibrarySignalDto[]; digits: number | undefined }> = ({ signals, digits }) =>
  signals.length === 0 ? (
    <p className="py-3 text-center text-[11px] text-[#757E80]">暂无信号记录。</p>
  ) : (
    <div className="max-h-[360px] overflow-auto">
      <table className="w-full min-w-[680px] text-[11px]">
        <thead className="sticky top-0 bg-[#15161A]">
          <tr className="border-b border-[#22242A] text-left text-[10.5px] text-[#757E80]">
            <th className={TH}>时间</th>
            <th className={TH}>动作</th>
            <th className={TH}>成交来源</th>
            <th className={`${TH} text-right`}>价格</th>
            <th className={`${TH} text-right`}>手数</th>
            <th className={`${TH} text-right`}>止损</th>
            <th className={`${TH} text-right`}>止盈</th>
            <th className={TH}>订单号</th>
            <th className={TH}>原因（策略原文）</th>
          </tr>
        </thead>
        <tbody className="font-mono-num text-[#C4CCCC]">
          {signals.map((sig) => {
            const action = signalActionMeta(sig.action);
            return (
              <tr key={sig.seq} className="border-b border-[#1C1E23] last:border-0">
                <td className={TD}>{fmtIsoLocal(sig.utc, true)}</td>
                <td className={`${TD} font-sans font-bold ${action.text}`}>{action.label}</td>
                <td className={`${TD} font-sans`}>{accountKindMeta(sig.accountKind).label}</td>
                <td className={`${TD} text-right`}>{fmtPrice(sig.price, digits)}</td>
                <td className={`${TD} text-right`}>{sig.lots.toFixed(2)}</td>
                <td className={`${TD} text-right`}>{sig.sl ? fmtPrice(sig.sl, digits) : '—'}</td>
                <td className={`${TD} text-right`}>{sig.tp ? fmtPrice(sig.tp, digits) : '—'}</td>
                <td className={TD}>{sig.ticket ?? '—'}</td>
                <td className="max-w-[260px] truncate px-2 py-1.5 font-sans text-[10.5px] text-[#8E98A8]" title={sig.reason} lang="en">
                  {sig.reason || '—'}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );

function holdMinutes(t: LibraryTradeDto): number {
  const a = isoToMs(t.entryUtc);
  const b = isoToMs(t.exitUtc);
  return a !== null && b !== null && b >= a ? (b - a) / 60_000 : -1;
}

const TradesTable: React.FC<{ trades: LibraryTradeDto[]; digits: number | undefined }> = ({ trades, digits }) =>
  trades.length === 0 ? (
    <p className="py-3 text-center text-[11px] text-[#757E80]">暂无已平仓交易。</p>
  ) : (
    <div className="max-h-[420px] overflow-auto">
      <table className="w-full min-w-[900px] text-[11px]">
        <thead className="sticky top-0 bg-[#15161A]">
          <tr className="border-b border-[#22242A] text-left text-[10.5px] text-[#757E80]">
            <th className={TH}>平仓时间</th>
            <th className={TH}>方向</th>
            <th className={TH}>成交来源</th>
            <th className={`${TH} text-right`}>手数</th>
            <th className={`${TH} text-right`}>开仓价</th>
            <th className={`${TH} text-right`}>平仓价</th>
            <th className={`${TH} text-right`}>持仓时长</th>
            <th className={`${TH} text-right`}>毛盈亏</th>
            <th className={`${TH} text-right`}>手续费</th>
            <th className={`${TH} text-right`}>隔夜利息</th>
            <th className={`${TH} text-right`}>净盈亏</th>
            <th className={TH}>平仓原因</th>
          </tr>
        </thead>
        <tbody className="font-mono-num text-[#C4CCCC]">
          {trades.map((t) => (
            <tr key={`${t.ticket}-${t.exitUtc}`} className="border-b border-[#1C1E23] last:border-0">
              <td className={TD} title={`开仓 ${fmtIsoLocal(t.entryUtc, true)}`}>
                {fmtIsoLocal(t.exitUtc)}
              </td>
              <td className={`${TD} font-sans`}>{sideText(t.side)}</td>
              <td className={`${TD} font-sans`}>{accountKindMeta(t.accountKind).label}</td>
              <td className={`${TD} text-right`}>{t.lots.toFixed(2)}</td>
              <td className={`${TD} text-right`}>{fmtPrice(t.entryPrice, digits)}</td>
              <td className={`${TD} text-right`}>{fmtPrice(t.exitPrice, digits)}</td>
              <td className={`${TD} text-right`}>{fmtHoldDuration(holdMinutes(t))}</td>
              <td className={`${TD} text-right ${pnlClass(t.gross)}`}>{fmtUsd(t.gross, true)}</td>
              <td className={`${TD} text-right`}>{fmtUsd(t.commission, true)}</td>
              <td className={`${TD} text-right`}>{fmtUsd(t.swap, true)}</td>
              <td className={`${TD} text-right font-bold ${pnlClass(t.net)}`}>{fmtUsd(t.net, true)}</td>
              <td className={`${TD} font-sans`} title={t.reason}>
                {exitReasonLabel(t.reason)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

interface StrategyDetailProps {
  magic: number;
  nowMs: number;
  onBack: () => void;
}

/** Detail of one library instance (polled every ~10 s while the tab is visible). */
export const StrategyDetail: React.FC<StrategyDetailProps> = ({ magic, nowMs, onBack }) => {
  const query = useLibraryStrategy(magic);
  const { openAuth } = useAuth();

  const back = (
    <button
      type="button"
      onClick={onBack}
      className="inline-flex items-center gap-1 rounded-lg border border-[#252830] bg-[#15161A] px-2.5 py-1 text-[11px] font-bold text-[#C4CCCC] transition hover:text-white"
    >
      <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
      返回策略库
    </button>
  );

  if (query.isPending) {
    return (
      <div className="space-y-3">
        {back}
        <LoadingBlock label="正在加载策略详情…" />
      </div>
    );
  }

  if (!query.data) {
    const notFound = query.error instanceof ApiError && query.error.isNotFound;
    return (
      <div className="space-y-3">
        {back}
        {notFound ? (
          <EmptyState title="未找到该策略" description={`策略库中没有编号为 ${magic} 的策略，它可能已下线。`} />
        ) : (
          <ErrorNotice
            error={query.error}
            title="策略详情加载失败"
            onRetry={() => void query.refetch()}
            onSignIn={query.error instanceof ApiError && query.error.isUnauthorized ? () => openAuth('signin') : undefined}
          />
        )}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {back}
      <DetailBody detail={query.data} nowMs={nowMs} refreshFailed={query.isError} />
    </div>
  );
};

const DetailBody: React.FC<{ detail: LibraryStrategyDetailDto; nowMs: number; refreshFailed: boolean }> = ({
  detail,
  nowMs,
  refreshFailed,
}) => {
  const s = detail.strategy;
  const copy = strategyCopyOf(s.strategyId);
  const name = strategyDisplayName(s.strategyId, s.name);
  const digits = useSymbolDigits()(s.symbol);
  const features = useFeatures();
  const { isAuthenticated, authConfigured, openAuth } = useAuth();
  const { openCopyTrade } = useWorkspace();
  const risk = (s.riskClass ?? '').toUpperCase();
  const side = positionSideLabel(s.position?.side);
  const action = s.lastSignal ? signalActionMeta(s.lastSignal.action) : null;

  const canCopy = features.copyTrade && Boolean(s.traderId) && s.copyable !== false;
  const copyHint = !features.copyTrade
    ? '模拟跟单功能当前未开启'
    : !s.traderId
      ? '服务端未提供该策略的跟单编号'
      : s.copyable === false
        ? s.copyBlockedReason || `${s.symbol} 暂未纳入模拟盘可交易品种列表`
        : '用您的模拟账户（虚拟资金）跟随该策略之后的开平仓';
  const startCopy = () => {
    if (!canCopy) return;
    openCopyTrade(s.traderId);
    // The copy-trade page needs an account: ask for sign-in right away; the choice is kept until then.
    if (!isAuthenticated && authConfigured) openAuth('signin');
  };

  return (
    <>
      {refreshFailed && (
        <p role="status" className="rounded-lg bg-[#221C10] px-3 py-1.5 text-[11px] text-[#F2C366]">
          刷新失败，显示的是上一次加载的数据。
        </p>
      )}

      {/* ---------- header ---------- */}
      <section className="tx-panel rounded-xl p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <h2 className="text-lg font-black text-[#F0F5F5]">{name}</h2>
              {copy && s.name && <span className="text-[11px] text-[#757E80]">{s.name}</span>}
            </div>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-[#8E98A8]">
              <span className="font-mono-num font-bold text-[#C4CCCC]">{s.symbol}</span>
              <span>{s.timeframe}</span>
              <span className="font-mono-num text-[#5D6466]">编号 {s.magic}</span>
              <span className="text-[#5D6466]">· 最后更新 {fmtIsoAgo(s.updatedUtc, nowMs)}</span>
            </div>
            <div className="flex flex-wrap items-center gap-1">
              <FamilyBadge family={s.family} />
              <RiskBadge risk={s.riskClass} explain />
              <SimulationBadge isSimulated={s.isSimulated} runMode={s.runMode} accountKind={s.accountKind} />
              <OnlineBadge online={s.online} updatedUtc={s.updatedUtc} nowMs={nowMs} />
            </div>
          </div>
          <div className="flex flex-col items-end gap-1">
            <button
              type="button"
              onClick={startCopy}
              disabled={!canCopy}
              aria-describedby={`library-copy-hint-${s.magic}`}
              className="inline-flex items-center gap-1.5 rounded-full bg-[#86D99F] px-4 py-1.5 text-xs font-extrabold text-[#0C0C0F] transition hover:bg-[#9BE3B1] disabled:cursor-not-allowed disabled:bg-[#2A2C33] disabled:text-[#757E80]"
            >
              <Copy className="h-3.5 w-3.5" aria-hidden />
              模拟跟单
            </button>
            <span id={`library-copy-hint-${s.magic}`} className="max-w-[220px] text-right text-[10px] leading-snug text-[#5D6466]">
              {copyHint}
            </span>
          </div>
        </div>

        <EntryCheck strategy={s} detailed />
        {!s.online && (
          <p className="mt-3 flex items-center gap-1.5 rounded-lg bg-[#1C1E23] px-3 py-1.5 text-[11px] text-[#A3ABAD]">
            <WifiOff className="h-3.5 w-3.5 shrink-0" aria-hidden />
            该策略的遥测数据已超时未更新（离线），以下为最后一次收到的数据。
          </p>
        )}
        {s.halted && (
          <p className="mt-3 flex items-center gap-1.5 rounded-lg bg-[#F26682]/10 px-3 py-1.5 text-[11px] font-semibold text-[#F26682]">
            <TriangleAlert className="h-3.5 w-3.5 shrink-0" aria-hidden />
            已熔断：策略停止开新仓{s.haltReason ? `（${s.haltReason}）` : ''}。
          </p>
        )}
        {(risk === 'EXTREME' || risk === 'HIGH') && copy?.riskNote && (
          <p
            className={`mt-3 flex items-start gap-1.5 rounded-lg px-3 py-2 text-[11.5px] leading-relaxed ${
              risk === 'EXTREME'
                ? 'border border-[#F26682]/40 bg-[#F26682]/10 font-semibold text-[#F26682]'
                : 'bg-[#F29966]/10 text-[#F29966]'
            }`}
          >
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            <span>{copy.riskNote}</span>
          </p>
        )}

        <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-3">
          <div className="md:col-span-1">
            <StageMeter stage={s.stage} score={s.score} online={s.online} />
          </div>
          <div className="space-y-0.5 text-[11px] text-[#8E98A8] md:col-span-2">
            <div className="flex flex-wrap gap-x-4 gap-y-0.5">
              <span>
                倾向 <BiasLabel bias={s.bias} />
              </span>
              {s.triggerPrice !== null && s.triggerPrice !== undefined && (
                <span>
                  触发价 <span className="font-mono-num font-bold text-[#C4CCCC]">{fmtPrice(s.triggerPrice, digits)}</span>
                </span>
              )}
              <span>
                持仓 <span className={`font-bold ${side.text}`}>{side.label}</span>
                {(s.position?.layers ?? 0) > 0 && (
                  <span className="font-mono-num text-[#C4CCCC]">
                    {' '}
                    {fmtNum(s.position.layers)} 层 · {s.position.lots.toFixed(2)} 手
                    {s.position.avgPrice ? ` · 均价 ${fmtPrice(s.position.avgPrice, digits)}` : ''}
                  </span>
                )}
              </span>
            </div>
            {s.lastSignal && action && (
              <div>
                最近信号 <span className={`font-bold ${action.text}`}>{action.label}</span>{' '}
                <span className="font-mono-num text-[#C4CCCC]">@ {fmtPrice(s.lastSignal.price, digits)}</span>{' '}
                <span className="text-[#5D6466]">· {fmtIsoAgo(s.lastSignal.utc, nowMs)}</span>
              </div>
            )}
            {s.note && (
              <p className="text-[10.5px] text-[#5D6466]" lang="en" title="策略程序输出的实时状态（英文原文）">
                {s.note}
              </p>
            )}
          </div>
        </div>
      </section>

      {/* ---------- performance ---------- */}
      <section className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        <Stat label="策略净值" value={fmtUsd(s.equity)} sub={`分配资金 ${fmtUsd(s.allocatedCapital)}`} />
        <Stat label="累计收益率" value={fmtPct(s.returnPct)} className={pnlClass(s.returnPct)} sub={`已实现 ${fmtUsd(s.realizedPnl, true)}`} />
        <Stat
          label="今日盈亏"
          value={fmtUsd(s.todayPnl, true)}
          className={pnlClass(s.todayPnl)}
          sub={`今日 ${fmtNum(s.todayTrades)} 笔`}
        />
        <Stat
          label="浮动盈亏"
          value={fmtUsd(s.position?.floatingPnl ?? 0, true)}
          className={pnlClass(s.position?.floatingPnl)}
        />
        <Stat
          label="胜率 / 盈亏比"
          value={`${s.totalTrades > 0 ? fmtPct(s.winRatePct, false) : '—'} / ${fmtProfitFactor(s.profitFactor, s.totalTrades, s.hasGrossLoss, s.hasGrossProfit)}`}
          sub={`共 ${fmtNum(s.totalTrades)} 笔已平仓`}
        />
        <Stat
          label="最大回撤"
          value={fmtDrawdownPct(s.maxDrawdownPct)}
          className={drawdownClass(s.maxDrawdownPct)}
          sub={`当前回撤 ${fmtDrawdownPct(s.drawdownPct)}`}
        />
      </section>
      <p className="text-[10.5px] leading-relaxed text-[#5D6466]">{LIBRARY_DISCLAIMER}</p>

      <div className="grid grid-cols-1 gap-3 xl:grid-cols-5">
        <div className="space-y-3 xl:col-span-3">
          <Panel title="平仓余额曲线" extra={<span className="text-[10px] text-[#5D6466]">分配资金 + 已平仓交易的累计净盈亏</span>}>
            <LibraryEquityChart dataKey={String(s.magic)} points={detail.equityCurve ?? []} allocatedCapital={s.allocatedCapital} />
          </Panel>
          <Panel title={`当前持仓（${(detail.positions ?? []).length}）`}>
            <PositionsTable positions={detail.positions ?? []} digits={digits} />
          </Panel>
        </div>

        {/* ---------- rules ---------- */}
        <section className="tx-panel space-y-2 rounded-xl p-3 xl:col-span-2">
          <h3 className="flex items-center gap-1.5 text-xs font-extrabold text-[#F0F5F5]">
            <BookOpen className="h-3.5 w-3.5 text-[#8E98A8]" aria-hidden />
            策略规则
          </h3>
          {copy ? (
            <div className="space-y-2 text-[11.5px] leading-relaxed">
              <p className="text-[#C4CCCC]">{copy.summary}</p>
              <dl className="space-y-2">
              {(
                [
                  ['入场', copy.entry],
                  ['止损', copy.stop],
                  ['出场', copy.exit],
                  ['思路来源', copy.origin],
                ] as const
              ).map(([label, text]) => (
                <div key={label} className="grid grid-cols-[64px_1fr] gap-2">
                  <dt className="text-[#757E80]">{label}</dt>
                  <dd className="text-[#C4CCCC]">{text}</dd>
                </div>
              ))}
              {copy.riskNote && risk !== 'EXTREME' && risk !== 'HIGH' && (
                <div className="grid grid-cols-[64px_1fr] gap-2">
                  <dt className="text-[#757E80]">风险提示</dt>
                  <dd className="text-[#F2C366]">{copy.riskNote}</dd>
                </div>
              )}
              </dl>
              <p className="text-[10px] text-[#5D6466]">「思路来源」仅说明策略思路的出处，不代表来源方认可或背书。</p>
            </div>
          ) : (
            <p className="text-[11px] text-[#757E80]">暂无该策略的中文规则说明。</p>
          )}
        </section>
      </div>

      <Panel title={`最近信号（${(detail.signals ?? []).length}）`} extra={<span className="text-[10px] text-[#5D6466]">最新在前</span>}>
        <SignalsTable signals={detail.signals ?? []} digits={digits} />
      </Panel>

      <Panel title={`已平仓交易（${(detail.trades ?? []).length}）`} extra={<span className="text-[10px] text-[#5D6466]">最新在前 · 含手续费与隔夜利息</span>}>
        <TradesTable trades={detail.trades ?? []} digits={digits} />
      </Panel>

      <BacktestTable backtests={s.backtests ?? []} />
    </>
  );
};
