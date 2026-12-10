import React, { useEffect, useRef, useState } from 'react';
import * as echarts from 'echarts';
import {
  AlertTriangle,
  ArrowLeft,
  Crosshair,
  Download,
  ShieldCheck,
} from 'lucide-react';
import type {
  MqDealDto,
  MqTradeRoundTripDto,
  StrategyCandlesResponseDto,
  StrategyDetailDto,
  StrategySummaryDto,
} from '../types/quant';
import { exportTradesCsv } from '../lib/api';
import { fmtHoldDuration, fmtPct, fmtPrice, fmtUsd, fmtUtcTimestamp } from '../lib/format';
import { KlineTradeReplayChart } from './KlineTradeReplayChart';

interface StrategyDetailViewProps {
  allStrategies: StrategySummaryDto[];
  detail: StrategyDetailDto | undefined;
  deals: MqDealDto[] | undefined;
  candles: StrategyCandlesResponseDto | undefined;
  candlesLoading: boolean;
  timeframe: string;
  onTimeframeChange: (tf: string) => void;
  onSelectStrategy: (id: string) => void;
  onBack: () => void;
}

export const StrategyDetailView: React.FC<StrategyDetailViewProps> = ({
  allStrategies,
  detail,
  deals,
  candles,
  candlesLoading,
  timeframe,
  onTimeframeChange,
  onSelectStrategy,
  onBack,
}) => {
  const [focusedTrade, setFocusedTrade] = useState<MqTradeRoundTripDto | null>(null);
  const [ledgerTab, setLedgerTab] = useState<'trades' | 'deals' | 'positions'>('trades');
  const eqChartRef = useRef<HTMLDivElement | null>(null);

  // Reset focused trade whenever strategy changes
  useEffect(() => {
    setFocusedTrade(null);
  }, [detail?.summary.strategyId]);

  useEffect(() => {
    if (!eqChartRef.current || !detail || detail.equityCurve.length === 0) return;
    const chart = echarts.init(eqChartRef.current);

    chart.setOption({
      backgroundColor: 'transparent',
      tooltip: {
        trigger: 'axis',
        backgroundColor: '#0c1220',
        borderColor: '#24324a',
        textStyle: { color: '#e2e8f0', fontSize: 12 },
      },
      legend: {
        top: 0,
        textStyle: { color: '#94a3b8', fontSize: 11 },
      },
      grid: { left: 66, right: 54, top: 34, bottom: 26 },
      xAxis: {
        type: 'time',
        axisLine: { lineStyle: { color: '#24324a' } },
        axisLabel: { color: '#94a3b8', fontSize: 10 },
      },
      yAxis: [
        {
          type: 'value',
          scale: true,
          name: '账户净值 ($)',
          nameTextStyle: { color: '#64748b', fontSize: 10 },
          splitLine: { lineStyle: { color: '#182234' } },
          axisLabel: { color: '#94a3b8', fontSize: 10 },
        },
        {
          type: 'value',
          max: 0,
          name: '回撤 (%)',
          nameTextStyle: { color: '#64748b', fontSize: 10 },
          splitLine: { show: false },
          axisLabel: { color: '#fb7185', fontSize: 10, formatter: '{value}%' },
        },
      ],
      series: [
        {
          name: '实时净值 Equity',
          type: 'line',
          yAxisIndex: 0,
          showSymbol: false,
          lineStyle: { width: 2.2, color: '#06b6d4' },
          areaStyle: {
            color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
              { offset: 0, color: 'rgba(6, 182, 212, 0.25)' },
              { offset: 1, color: 'rgba(6, 182, 212, 0.01)' },
            ]),
          },
          data: detail.equityCurve.map((p) => [p.timeUnix * 1000, p.equity]),
        },
        {
          name: '水下回撤 %',
          type: 'line',
          yAxisIndex: 1,
          showSymbol: false,
          lineStyle: { width: 1.2, color: '#f43f5e' },
          areaStyle: { color: 'rgba(244, 63, 94, 0.14)' },
          data: detail.equityCurve.map((p) => [p.timeUnix * 1000, p.drawdownPct]),
        },
      ],
    });

    const onResize = () => chart.resize();
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      chart.dispose();
    };
  }, [detail]);

  if (!detail) {
    return (
      <div className="rounded-xl border border-slate-800 bg-[#0f1522] p-10 text-center text-sm text-slate-400">
        正在加载策略明细与 MQ 订单报表...
      </div>
    );
  }

  const s = detail.summary;

  return (
    <div className="space-y-4">
      {/* Top Strategy Switcher & Metadata Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800/90 bg-[#0f1522]/90 px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/70 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:border-cyan-500"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            返回列表
          </button>

          <select
            value={s.strategyId}
            onChange={(e) => onSelectStrategy(e.target.value)}
            className="rounded-lg border border-slate-700 bg-[#090d16] px-3 py-1.5 text-xs font-semibold text-white focus:border-cyan-500 focus:outline-none"
          >
            {allStrategies.map((item) => (
              <option key={item.strategyId} value={item.strategyId}>
                {item.name} ({item.primarySymbol} · {fmtPct(item.returnPct)})
              </option>
            ))}
          </select>

          <div className="font-mono-num flex flex-wrap items-center gap-2 text-xs text-slate-400">
            <span className="rounded bg-slate-800 px-2 py-0.5 text-slate-200">Login {s.accountLogin}</span>
            <span className="rounded bg-slate-800 px-2 py-0.5 text-slate-200">Group {s.accountGroup}</span>
            <span className="rounded bg-slate-800 px-2 py-0.5 text-cyan-300">Magic {s.magicNumber}</span>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {s.zeroOvernightCompliant ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-3 py-1 text-xs font-medium text-emerald-300">
              <ShieldCheck className="h-3.5 w-3.5" /> 零过夜合规 (Swap $0.00)
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-3 py-1 text-xs font-medium text-amber-300">
              <AlertTriangle className="h-3.5 w-3.5" /> 检测到过夜仓息 {fmtUsd(s.totalSwap)}
            </span>
          )}
        </div>
      </div>

      {/* Strategy Authoritative MQ Performance Cards */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-8">
        {[
          { label: '当前净值', val: fmtUsd(s.equity), sub: `余额 ${fmtUsd(s.balance)}`, cls: 'text-white' },
          {
            label: '累计收益',
            val: fmtPct(s.returnPct),
            sub: fmtUsd(s.netProfit, true),
            cls: s.returnPct >= 0 ? 'text-emerald-400' : 'text-rose-400',
          },
          {
            label: '今日盈亏',
            val: fmtUsd(s.todayPnl, true),
            sub: `浮盈 ${fmtUsd(s.floatingPnl, true)}`,
            cls: s.todayPnl >= 0 ? 'text-emerald-400' : 'text-rose-400',
          },
          {
            label: '最大回撤',
            val: `-${s.maxDrawdownPct.toFixed(2)}%`,
            sub: `-${fmtUsd(s.maxDrawdownUsd)}`,
            cls: 'text-rose-400',
          },
          {
            label: '胜率 / PF',
            val: `${s.winRatePct.toFixed(1)}%`,
            sub: `PF ${s.profitFactor.toFixed(2)}`,
            cls: 'text-cyan-300',
          },
          {
            label: 'Sharpe / Sortino',
            val: s.sharpeRatio.toFixed(2),
            sub: `Sortino ${s.sortinoRatio.toFixed(2)}`,
            cls: 'text-indigo-300',
          },
          {
            label: '均盈 / 均亏',
            val: fmtUsd(detail.avgWinUsd, true),
            sub: `均亏 ${fmtUsd(detail.avgLossUsd)}`,
            cls: 'text-emerald-300',
          },
          {
            label: '平均持仓 / 连胜负',
            val: fmtHoldDuration(detail.avgHoldMinutes),
            sub: `连胜 ${detail.maxConsecutiveWins} / 连亏 ${detail.maxConsecutiveLosses}`,
            cls: 'text-slate-200',
          },
        ].map((card) => (
          <div
            key={card.label}
            className="rounded-xl border border-slate-800/80 bg-[#0f1522]/90 px-3 py-2.5"
          >
            <div className="text-[10px] font-medium uppercase tracking-wider text-slate-400">
              {card.label}
            </div>
            <div className={`font-mono-num mt-1 text-base font-bold ${card.cls}`}>{card.val}</div>
            <div className="font-mono-num mt-0.5 text-[11px] text-slate-400">{card.sub}</div>
          </div>
        ))}
      </div>

      {/* Main Interactive K-Line Chart with MQ Order Overlays */}
      <KlineTradeReplayChart
        candlesData={candles}
        loading={candlesLoading}
        timeframe={timeframe}
        onTimeframeChange={onTimeframeChange}
        focusedTrade={focusedTrade}
        onClearFocus={() => setFocusedTrade(null)}
      />

      {/* Middle Row: Equity & Drawdown + Monthly Returns Grid */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <div className="rounded-xl border border-slate-800/90 bg-[#0f1522]/90 p-4 xl:col-span-2">
          <h3 className="mb-2 text-sm font-semibold text-white">策略成长曲线与水下回撤 (MQ 实盘结算)</h3>
          <div ref={eqChartRef} className="h-[250px] w-full" />
        </div>

        <div className="rounded-xl border border-slate-800/90 bg-[#0f1522]/90 p-4">
          <h3 className="mb-3 text-sm font-semibold text-white">月度收益热力明细</h3>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {detail.monthlyReturns.map((m) => {
              const pos = m.returnPct >= 0;
              return (
                <div
                  key={`${m.year}-${m.month}`}
                  className={`rounded-lg border p-2.5 ${
                    pos
                      ? 'border-emerald-500/30 bg-emerald-500/10'
                      : 'border-rose-500/30 bg-rose-500/10'
                  }`}
                >
                  <div className="font-mono-num text-[11px] text-slate-300">
                    {m.year}-{String(m.month).padStart(2, '0')}
                  </div>
                  <div
                    className={`font-mono-num mt-0.5 text-sm font-bold ${
                      pos ? 'text-emerald-300' : 'text-rose-300'
                    }`}
                  >
                    {fmtPct(m.returnPct)}
                  </div>
                  <div className="font-mono-num mt-0.5 text-[10px] text-slate-400">
                    {fmtUsd(m.netProfitUsd, true)} · {m.tradeCount}笔
                  </div>
                </div>
              );
            })}
          </div>
          <div className="font-mono-num mt-3 flex justify-between border-t border-slate-800 pt-2.5 text-[11px] text-slate-400">
            <span>累计毛利 {fmtUsd(detail.grossProfitUsd)}</span>
            <span>累计手续费 {fmtUsd(s.totalCommission)}</span>
          </div>
        </div>
      </div>

      {/* Bottom: Synchronized Authoritative MQ Order & Report Ledger */}
      <div className="rounded-xl border border-slate-800/90 bg-[#0f1522]/90 shadow-lg">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 px-4 py-3">
          <div className="flex items-center gap-1 rounded-lg border border-slate-800 bg-[#090d16] p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setLedgerTab('trades')}
              className={`rounded-md px-3 py-1.5 font-medium transition ${
                ledgerTab === 'trades'
                  ? 'bg-cyan-500/20 text-cyan-300'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              MQ 平仓回合报表 ({detail.recentTrades.length})
            </button>
            <button
              type="button"
              onClick={() => setLedgerTab('deals')}
              className={`rounded-md px-3 py-1.5 font-medium transition ${
                ledgerTab === 'deals'
                  ? 'bg-cyan-500/20 text-cyan-300'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              原始 MQ Deals 流水 ({deals?.length ?? 0})
            </button>
            <button
              type="button"
              onClick={() => setLedgerTab('positions')}
              className={`rounded-md px-3 py-1.5 font-medium transition ${
                ledgerTab === 'positions'
                  ? 'bg-cyan-500/20 text-cyan-300'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              当前持仓 ({detail.openPositions.length})
            </button>
          </div>

          <div className="flex items-center gap-3">
            <span className="text-[11px] text-slate-400">
              点击任意平仓记录，上方 K线图自动缩放聚焦到对应开/平仓位
            </span>
            <button
              type="button"
              onClick={() => exportTradesCsv(s.name, detail.recentTrades)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/80 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-cyan-500 hover:text-cyan-200"
            >
              <Download className="h-3.5 w-3.5" />
              导出 MQ CSV 报表
            </button>
          </div>
        </div>

        <div className="max-h-[380px] overflow-auto">
          {ledgerTab === 'trades' && (
            <table className="w-full min-w-[1060px] border-collapse text-left text-xs">
              <thead className="sticky top-0 bg-[#0b101b] text-[11px] uppercase text-slate-400">
                <tr className="border-b border-slate-800">
                  <th className="px-3 py-2.5">PositionID</th>
                  <th className="px-2.5 py-2.5">方向 / 手数</th>
                  <th className="px-2.5 py-2.5">开仓时间 (UTC)</th>
                  <th className="px-2.5 py-2.5 text-right">开仓价</th>
                  <th className="px-2.5 py-2.5">平仓时间 (UTC)</th>
                  <th className="px-2.5 py-2.5 text-right">平仓价</th>
                  <th className="px-2.5 py-2.5 text-right">持仓时长</th>
                  <th className="px-2.5 py-2.5 text-right">毛利</th>
                  <th className="px-2.5 py-2.5 text-right">佣金 / 仓息</th>
                  <th className="px-2.5 py-2.5 text-right">净盈亏 (MQ)</th>
                  <th className="px-2.5 py-2.5">平仓原因</th>
                  <th className="px-3 py-2.5 text-right">定位</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 font-mono-num">
                {detail.recentTrades.map((t) => {
                  const isFocused = focusedTrade?.positionId === t.positionId;
                  const win = t.netProfit >= 0;
                  return (
                    <tr
                      key={`${t.positionId}-${t.exitDealTicket}`}
                      onClick={() => setFocusedTrade(t)}
                      className={`cursor-pointer transition ${
                        isFocused ? 'bg-amber-500/15' : 'hover:bg-slate-800/45'
                      }`}
                    >
                      <td className="px-3 py-2 text-slate-300">#{t.positionId}</td>
                      <td className="px-2.5 py-2">
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                            t.side === 'LONG'
                              ? 'bg-emerald-500/15 text-emerald-300'
                              : 'bg-rose-500/15 text-rose-300'
                          }`}
                        >
                          {t.side}
                        </span>{' '}
                        <span className="text-slate-300">{t.lots.toFixed(2)}</span>
                      </td>
                      <td className="px-2.5 py-2 text-slate-300">{fmtUtcTimestamp(t.entryTimeUnix)}</td>
                      <td className="px-2.5 py-2 text-right text-slate-200">{fmtPrice(t.entryPrice, t.symbol)}</td>
                      <td className="px-2.5 py-2 text-slate-300">{fmtUtcTimestamp(t.exitTimeUnix)}</td>
                      <td className="px-2.5 py-2 text-right text-slate-200">{fmtPrice(t.exitPrice, t.symbol)}</td>
                      <td className="px-2.5 py-2 text-right text-slate-400">{fmtHoldDuration(t.holdMinutes)}</td>
                      <td className="px-2.5 py-2 text-right text-slate-300">{fmtUsd(t.grossProfit, true)}</td>
                      <td className="px-2.5 py-2 text-right text-slate-400">
                        {fmtUsd(t.commission)} /{' '}
                        <span className={Math.abs(t.swap) > 0 ? 'text-amber-300' : ''}>{fmtUsd(t.swap)}</span>
                      </td>
                      <td
                        className={`px-2.5 py-2 text-right font-bold ${
                          win ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {fmtUsd(t.netProfit, true)}
                      </td>
                      <td className="px-2.5 py-2 font-sans text-[11px] text-slate-400">{t.exitReason}</td>
                      <td className="px-3 py-2 text-right">
                        <span className="inline-flex items-center gap-1 text-[11px] text-cyan-400">
                          <Crosshair className="h-3 w-3" /> 复盘
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}

          {ledgerTab === 'deals' && (
            <table className="w-full min-w-[980px] border-collapse text-left text-xs">
              <thead className="sticky top-0 bg-[#0b101b] text-[11px] uppercase text-slate-400">
                <tr className="border-b border-slate-800">
                  <th className="px-3 py-2.5">Deal Ticket</th>
                  <th className="px-2.5 py-2.5">Pos ID</th>
                  <th className="px-2.5 py-2.5">时间 (UTC)</th>
                  <th className="px-2.5 py-2.5">品种</th>
                  <th className="px-2.5 py-2.5">方向 / Entry</th>
                  <th className="px-2.5 py-2.5 text-right">手数</th>
                  <th className="px-2.5 py-2.5 text-right">成交价</th>
                  <th className="px-2.5 py-2.5 text-right">Profit</th>
                  <th className="px-2.5 py-2.5 text-right">Commission</th>
                  <th className="px-2.5 py-2.5 text-right">Swap</th>
                  <th className="px-3 py-2.5">Comment</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 font-mono-num">
                {(deals ?? []).map((d) => (
                  <tr key={d.ticket} className="hover:bg-slate-800/40">
                    <td className="px-3 py-2 text-slate-300">#{d.ticket}</td>
                    <td className="px-2.5 py-2 text-slate-400">{d.positionId || '—'}</td>
                    <td className="px-2.5 py-2 text-slate-300">{fmtUtcTimestamp(d.timeUnix)}</td>
                    <td className="px-2.5 py-2 text-slate-200">{d.symbol || 'BALANCE'}</td>
                    <td className="px-2.5 py-2">
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-200">
                        {d.side} · {d.entryType}
                      </span>
                    </td>
                    <td className="px-2.5 py-2 text-right text-slate-300">{d.lots.toFixed(2)}</td>
                    <td className="px-2.5 py-2 text-right text-slate-200">{fmtPrice(d.price, d.symbol)}</td>
                    <td
                      className={`px-2.5 py-2 text-right ${
                        d.profit >= 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {fmtUsd(d.profit, true)}
                    </td>
                    <td className="px-2.5 py-2 text-right text-slate-400">{fmtUsd(d.commission)}</td>
                    <td className="px-2.5 py-2 text-right text-slate-400">{fmtUsd(d.swap)}</td>
                    <td className="px-3 py-2 font-sans text-[11px] text-slate-400">{d.comment}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {ledgerTab === 'positions' && (
            <table className="w-full min-w-[880px] border-collapse text-left text-xs">
              <thead className="sticky top-0 bg-[#0b101b] text-[11px] uppercase text-slate-400">
                <tr className="border-b border-slate-800">
                  <th className="px-3 py-2.5">PositionID</th>
                  <th className="px-2.5 py-2.5">品种</th>
                  <th className="px-2.5 py-2.5">方向 / 手数</th>
                  <th className="px-2.5 py-2.5">开仓时间</th>
                  <th className="px-2.5 py-2.5 text-right">开仓价</th>
                  <th className="px-2.5 py-2.5 text-right">现价</th>
                  <th className="px-2.5 py-2.5 text-right">SL / TP</th>
                  <th className="px-2.5 py-2.5 text-right">Swap</th>
                  <th className="px-3 py-2.5 text-right">浮动盈亏</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 font-mono-num">
                {detail.openPositions.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="px-4 py-8 text-center font-sans text-slate-400">
                      当前策略无在途持仓（空仓状态）
                    </td>
                  </tr>
                ) : (
                  detail.openPositions.map((p) => (
                    <tr key={p.positionId} className="hover:bg-slate-800/40">
                      <td className="px-3 py-2 text-slate-300">#{p.positionId}</td>
                      <td className="px-2.5 py-2 font-semibold text-white">{p.symbol}</td>
                      <td className="px-2.5 py-2">
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                            p.side === 'LONG'
                              ? 'bg-emerald-500/15 text-emerald-300'
                              : 'bg-rose-500/15 text-rose-300'
                          }`}
                        >
                          {p.side}
                        </span>{' '}
                        {p.lots.toFixed(2)}
                      </td>
                      <td className="px-2.5 py-2 text-slate-300">{fmtUtcTimestamp(p.openTimeUnix)}</td>
                      <td className="px-2.5 py-2 text-right text-slate-200">{fmtPrice(p.priceOpen, p.symbol)}</td>
                      <td className="px-2.5 py-2 text-right text-cyan-300">{fmtPrice(p.priceCurrent, p.symbol)}</td>
                      <td className="px-2.5 py-2 text-right text-slate-400">
                        {fmtPrice(p.stopLoss, p.symbol)} / {fmtPrice(p.takeProfit, p.symbol)}
                      </td>
                      <td className="px-2.5 py-2 text-right text-slate-400">{fmtUsd(p.swap)}</td>
                      <td
                        className={`px-3 py-2 text-right font-bold ${
                          p.floatingProfit >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {fmtUsd(p.floatingProfit, true)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
};
