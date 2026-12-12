import React, { useRef, useState } from 'react';
import { AlertTriangle, ArrowLeft, RefreshCw, ShieldCheck } from 'lucide-react';
import { useAuth } from '../../auth/AuthContext';
import { useStrategyDetail } from '../../hooks/useMonitorData';
import { fmtHoldDuration, fmtNum, fmtPct, fmtUsd, pnlClass } from '../../lib/format';
import { TONE_PILL } from '../../lib/marketMeta';
import type { MqTradeRoundTripDto, StrategyDetailDto, StrategySummaryDto } from '../../types/quant';
import { ErrorNotice, LoadingBlock } from '../ui/QueryState';
import { KlineTradeReplayChart } from './KlineTradeReplayChart';
import {
  fmtClock,
  fmtProfitFactor,
  fmtRatio,
  fmtWinRate,
  isBrokerTestGroup,
  profitFactorClass,
  strategyStatusMeta,
  tradeKey,
} from './monitorFormat';
import { StrategyEquityPanel } from './StrategyEquityPanel';
import { StrategyLedger } from './StrategyLedger';

interface StrategyDetailViewProps {
  strategyId: string;
  strategies: StrategySummaryDto[];
  timeframe: string;
  onTimeframeChange: (tf: string) => void;
  onSelectStrategy: (id: string) => void;
  onBack: () => void;
}

interface MetricCard {
  label: string;
  value: string;
  valueClass: string;
  sub: React.ReactNode;
}

function metricCards(detail: StrategyDetailDto): MetricCard[] {
  const s = detail.summary;
  const trades = s.totalTrades;
  return [
    { label: '净值', value: fmtUsd(s.equity), valueClass: 'text-[#F0F5F5]', sub: `余额 ${fmtUsd(s.balance)}` },
    {
      label: '累计收益',
      value: fmtPct(s.returnPct),
      valueClass: pnlClass(s.returnPct),
      sub: <span className={pnlClass(s.netProfit)}>{fmtUsd(s.netProfit, true)}</span>,
    },
    {
      label: '今日盈亏 (UTC)',
      value: s.todayPnlAvailable === false ? '—' : fmtUsd(s.todayPnl, true),
      valueClass: s.todayPnlAvailable === false ? 'text-[#757E80]' : pnlClass(s.todayPnl),
      sub: (
        <>
          {s.todayPnlAvailable === false ? (
            <span title="存在隔夜持仓且缺少今日日初净值基准，暂不估算今日盈亏">缺日初基准 · </span>
          ) : null}
          浮动 <span className={pnlClass(s.floatingPnl)}>{fmtUsd(s.floatingPnl, true)}</span>
        </>
      ),
    },
    {
      label: '最大回撤',
      value: s.maxDrawdownPct > 0 ? `-${fmtNum(s.maxDrawdownPct, 2)}%` : '0.00%',
      valueClass: s.maxDrawdownPct > 0 ? 'text-[#F26682]' : 'text-[#C4CCCC]',
      sub: s.maxDrawdownUsd > 0 ? `-${fmtUsd(s.maxDrawdownUsd)}` : fmtUsd(0),
    },
    {
      label: '胜率 / 盈亏比',
      value: fmtWinRate(s.winRatePct, trades),
      valueClass: 'text-[#F0F5F5]',
      sub: (
        <>
          盈亏比 <span className={profitFactorClass(s.profitFactor, trades)}>{fmtProfitFactor(s.profitFactor, trades)}</span> ·{' '}
          {trades} 笔
        </>
      ),
    },
    {
      label: '夏普 / 索提诺',
      value: fmtRatio(s.sharpeRatio, trades),
      valueClass: trades > 0 ? pnlClass(s.sharpeRatio) : 'text-[#C4CCCC]',
      sub: `索提诺 ${fmtRatio(s.sortinoRatio, trades)}`,
    },
    {
      label: '单笔平均盈利 / 亏损',
      value: trades > 0 ? fmtUsd(detail.avgWinUsd, true) : '—',
      valueClass: trades > 0 ? pnlClass(detail.avgWinUsd) : 'text-[#C4CCCC]',
      sub: (
        <>
          平均亏损 <span className={pnlClass(detail.avgLossUsd)}>{trades > 0 ? fmtUsd(detail.avgLossUsd, true) : '—'}</span>
        </>
      ),
    },
    {
      label: '最佳 / 最差单笔',
      value: trades > 0 ? fmtUsd(detail.bestTradeUsd, true) : '—',
      valueClass: trades > 0 ? pnlClass(detail.bestTradeUsd) : 'text-[#C4CCCC]',
      sub: (
        <>
          最差 <span className={pnlClass(detail.worstTradeUsd)}>{trades > 0 ? fmtUsd(detail.worstTradeUsd, true) : '—'}</span>
        </>
      ),
    },
    {
      label: '平均持仓 / 连续盈亏',
      value: trades > 0 ? fmtHoldDuration(detail.avgHoldMinutes) : '—',
      valueClass: 'text-[#C4CCCC]',
      sub: `最多连盈 ${detail.maxConsecutiveWins} · 连亏 ${detail.maxConsecutiveLosses}`,
    },
    {
      label: '手续费 / 隔夜利息',
      value: fmtUsd(s.totalCommission),
      valueClass: 'text-[#C4CCCC]',
      sub: (
        <>
          隔夜利息 <span className={pnlClass(s.totalSwap)}>{fmtUsd(s.totalSwap, true)}</span>
        </>
      ),
    },
  ];
}

/**
 * One strategy account: metrics, candle replay with its trades, equity curve, ledger. Rendered with
 * key={strategyId}, so switching strategy starts with fresh local state. The detail query refreshes every
 * 10 s; refreshes keep the focused trade, the ledger tab and the chart views.
 */
export const StrategyDetailView: React.FC<StrategyDetailViewProps> = ({
  strategyId,
  strategies,
  timeframe,
  onTimeframeChange,
  onSelectStrategy,
  onBack,
}) => {
  const { isAdmin } = useAuth();
  const detailQuery = useStrategyDetail(strategyId);
  const detail = detailQuery.data;
  const [focusedTrade, setFocusedTrade] = useState<MqTradeRoundTripDto | null>(null);
  const chartAnchorRef = useRef<HTMLDivElement | null>(null);

  const summary = detail?.summary ?? strategies.find((s) => s.strategyId === strategyId);
  const status = summary ? strategyStatusMeta(summary.status) : null;
  const listed = strategies.some((s) => s.strategyId === strategyId);

  const focusTrade = (trade: MqTradeRoundTripDto) => {
    setFocusedTrade(trade);
    chartAnchorRef.current?.scrollIntoView({ block: 'nearest' });
  };

  return (
    <div className="space-y-3">
      <div className="tx-panel flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-2.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1 rounded-lg border border-[#2A2D36] bg-[#1C1E23] px-2.5 py-1.5 text-xs font-bold text-[#F0F5F5] hover:border-[#86D99F]"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> 返回列表
          </button>
          <label className="sr-only" htmlFor="tx-strategy-select">
            选择策略
          </label>
          <select
            id="tx-strategy-select"
            value={strategyId}
            onChange={(e) => onSelectStrategy(e.target.value)}
            className="max-w-[320px] rounded-lg border border-[#2A2D36] bg-[#0C0C0F] px-3 py-1.5 text-xs font-bold text-[#F0F5F5] focus:border-[#86D99F] focus:outline-none"
          >
            {!listed && <option value={strategyId}>{summary?.name ?? '当前策略'}</option>}
            {strategies.map((s) => (
              <option key={s.strategyId} value={s.strategyId}>
                {s.name} · {s.primarySymbol} · {fmtPct(s.returnPct)}
              </option>
            ))}
          </select>
          {summary && (
            <div className="font-mono-num flex flex-wrap items-center gap-1.5 text-[10.5px]">
              {status && (
                <span title={status.description} className={`rounded px-2 py-0.5 font-sans font-bold ${TONE_PILL[status.tone]}`}>
                  {status.label}
                </span>
              )}
              <span className="rounded bg-[#23252C] px-2 py-0.5 text-[#C4CCCC]">
                {summary.primarySymbol} · {summary.timeframe}
              </span>
              {summary.tag && <span className="rounded bg-[#23252C] px-2 py-0.5 text-[#C4CCCC]">{summary.tag}</span>}
              {isBrokerTestGroup(summary.accountGroup) && <span className="tx-pill-yellow rounded px-2 py-0.5">券商测试组</span>}
              {isAdmin && (
                <>
                  <span className="rounded bg-[#23252C] px-2 py-0.5 text-[#C4CCCC]">账号 {summary.accountLogin}</span>
                  {summary.accountGroup && (
                    <span className="rounded bg-[#23252C] px-2 py-0.5 text-[#C4CCCC]">分组 {summary.accountGroup}</span>
                  )}
                  {summary.magicNumber > 0 && (
                    <span className="rounded bg-[#23252C] px-2 py-0.5 text-[#C4CCCC]">Magic {summary.magicNumber}</span>
                  )}
                </>
              )}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {summary &&
            (summary.zeroOvernightCompliant ? (
              <span className="tx-pill-green inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-bold">
                <ShieldCheck className="h-3.5 w-3.5" /> 未产生隔夜利息
              </span>
            ) : (
              <span className="tx-pill-yellow inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-bold">
                <AlertTriangle className="h-3.5 w-3.5" /> 隔夜利息 {fmtUsd(summary.totalSwap, true)}
              </span>
            ))}
          {detail && (
            <span className="inline-flex items-center gap-1 text-[10.5px] text-[#757E80]" title="策略明细每 10 秒自动刷新">
              <RefreshCw className={`h-3 w-3 ${detailQuery.isFetching ? 'animate-spin' : ''}`} />
              更新于 {fmtClock(detailQuery.dataUpdatedAt)}
            </span>
          )}
        </div>
      </div>

      {!detail ? (
        detailQuery.isError ? (
          <ErrorNotice title="策略明细加载失败" error={detailQuery.error} onRetry={() => void detailQuery.refetch()} />
        ) : (
          <LoadingBlock label="正在加载策略明细…" />
        )
      ) : (
        <>
          {detailQuery.isError && (
            <ErrorNotice
              compact
              title="策略明细自动刷新失败，当前显示的是上次成功加载的数据"
              error={detailQuery.error}
              onRetry={() => void detailQuery.refetch()}
            />
          )}
          <div className="grid grid-cols-2 gap-2.5 md:grid-cols-5">
            {metricCards(detail).map((card) => (
              <div key={card.label} className="tx-panel rounded-xl px-3 py-2.5">
                <div className="text-[10px] font-semibold tracking-wider text-[#757E80]">{card.label}</div>
                <div className={`font-mono-num mt-1 text-base font-extrabold ${card.valueClass}`}>{card.value}</div>
                <div className="font-mono-num mt-0.5 text-[10.5px] text-[#757E80]">{card.sub}</div>
              </div>
            ))}
          </div>
        </>
      )}

      <div ref={chartAnchorRef} className="scroll-mt-16">
        <KlineTradeReplayChart
          strategyId={strategyId}
          timeframe={timeframe}
          onTimeframeChange={onTimeframeChange}
          focusedTrade={focusedTrade}
          onClearFocus={() => setFocusedTrade(null)}
        />
      </div>

      {detail && (
        <>
          <StrategyEquityPanel equityCurve={detail.equityCurve} monthlyReturns={detail.monthlyReturns} />
          <StrategyLedger
            strategyId={strategyId}
            strategyName={detail.summary.name}
            trades={detail.recentTrades}
            positions={detail.openPositions}
            focusedKey={focusedTrade ? tradeKey(focusedTrade) : null}
            onFocusTrade={focusTrade}
          />
        </>
      )}
    </div>
  );
};
