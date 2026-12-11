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
        backgroundColor: '#1A1B1F',
        borderColor: '#2E323C',
        textStyle: { color: '#F0F5F5', fontSize: 12 },
      },
      legend: { top: 0, textStyle: { color: '#C4CCCC', fontSize: 11 } },
      grid: { left: 66, right: 54, top: 34, bottom: 26 },
      xAxis: {
        type: 'time',
        axisLine: { lineStyle: { color: '#262932' } },
        axisLabel: { color: '#757E80', fontSize: 10 },
      },
      yAxis: [
        {
          type: 'value',
          scale: true,
          name: '净值 ($)',
          nameTextStyle: { color: '#757E80', fontSize: 10 },
          splitLine: { lineStyle: { color: '#1E2027' } },
          axisLabel: { color: '#757E80', fontSize: 10 },
        },
        {
          type: 'value',
          max: 0,
          name: '回撤 (%)',
          nameTextStyle: { color: '#757E80', fontSize: 10 },
          splitLine: { show: false },
          axisLabel: { color: '#F26682', fontSize: 10, formatter: '{value}%' },
        },
      ],
      series: [
        {
          name: '实时净值 Equity',
          type: 'line',
          yAxisIndex: 0,
          showSymbol: false,
          lineStyle: { width: 2.2, color: '#86D99F' },
          areaStyle: {
            color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
              { offset: 0, color: 'rgba(134, 217, 159, 0.24)' },
              { offset: 1, color: 'rgba(134, 217, 159, 0.01)' },
            ]),
          },
          data: detail.equityCurve.map((p) => [p.timeUnix * 1000, p.equity]),
        },
        {
          name: '水下回撤 %',
          type: 'line',
          yAxisIndex: 1,
          showSymbol: false,
          lineStyle: { width: 1.2, color: '#F26682' },
          areaStyle: { color: 'rgba(242, 102, 130, 0.14)' },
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
      <div className="gm-panel rounded-xl p-10 text-center text-xs text-[#757E80]">
        正在加载策略明细与 MQ 订单报表...
      </div>
    );
  }

  const s = detail.summary;

  return (
    <div className="space-y-3">
      <div className="gm-panel flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1 rounded-lg border border-[#2A2D36] bg-[#1C1E23] px-2.5 py-1.5 text-xs font-bold text-[#F0F5F5] hover:border-[#86D99F]"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            返回列表
          </button>

          <select
            value={s.strategyId}
            onChange={(e) => onSelectStrategy(e.target.value)}
            className="rounded-lg border border-[#2A2D36] bg-[#0C0C0F] px-3 py-1.5 text-xs font-bold text-[#F0F5F5] focus:border-[#86D99F] focus:outline-none"
          >
            {allStrategies.map((item) => (
              <option key={item.strategyId} value={item.strategyId}>
                {item.name} ({item.primarySymbol} · {fmtPct(item.returnPct)})
              </option>
            ))}
          </select>

          <div className="font-mono-num flex flex-wrap items-center gap-1.5 text-[11px] text-[#757E80]">
            <span className="rounded bg-[#23252C] px-2 py-0.5 text-[#C4CCCC]">Login {s.accountLogin}</span>
            <span className="rounded bg-[#23252C] px-2 py-0.5 text-[#C4CCCC]">Group {s.accountGroup}</span>
            <span className="gm-pill-green rounded px-2 py-0.5 font-bold">Magic {s.magicNumber}</span>
          </div>
        </div>

        <div>
          {s.zeroOvernightCompliant ? (
            <span className="gm-pill-green inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-bold">
              <ShieldCheck className="h-3.5 w-3.5" /> 零过夜合规 (Swap $0.00)
            </span>
          ) : (
            <span className="gm-pill-yellow inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-bold">
              <AlertTriangle className="h-3.5 w-3.5" /> 检测到过夜仓息 {fmtUsd(s.totalSwap)}
            </span>
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4 xl:grid-cols-8">
        {[
          { label: '当前净值', val: fmtUsd(s.equity), sub: `余额 ${fmtUsd(s.balance)}`, cls: 'text-[#F0F5F5]' },
          { label: '累计收益', val: fmtPct(s.returnPct), sub: fmtUsd(s.netProfit, true), cls: s.returnPct >= 0 ? 'text-[#86D99F]' : 'text-[#F26682]' },
          { label: '今日盈亏', val: fmtUsd(s.todayPnl, true), sub: `浮盈 ${fmtUsd(s.floatingPnl, true)}`, cls: s.todayPnl >= 0 ? 'text-[#86D99F]' : 'text-[#F26682]' },
          { label: '最大回撤', val: `-${s.maxDrawdownPct.toFixed(2)}%`, sub: `-${fmtUsd(s.maxDrawdownUsd)}`, cls: 'text-[#F26682]' },
          { label: '胜率 / PF', val: `${s.winRatePct.toFixed(1)}%`, sub: `PF ${s.profitFactor.toFixed(2)}`, cls: 'text-[#86D99F]' },
          { label: 'Sharpe / Sortino', val: s.sharpeRatio.toFixed(2), sub: `Sortino ${s.sortinoRatio.toFixed(2)}`, cls: 'text-[#F2C366]' },
          { label: '均盈 / 均亏', val: fmtUsd(detail.avgWinUsd, true), sub: `均亏 ${fmtUsd(detail.avgLossUsd)}`, cls: 'text-[#86D99F]' },
          { label: '持仓 / 连胜负', val: fmtHoldDuration(detail.avgHoldMinutes), sub: `连胜 ${detail.maxConsecutiveWins} / 连亏 ${detail.maxConsecutiveLosses}`, cls: 'text-[#C4CCCC]' },
        ].map((card) => (
          <div key={card.label} className="gm-panel rounded-xl px-3 py-2.5">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-[#757E80]">{card.label}</div>
            <div className={`font-mono-num mt-1 text-base font-extrabold ${card.cls}`}>{card.val}</div>
            <div className="font-mono-num mt-0.5 text-[10.5px] text-[#757E80]">{card.sub}</div>
          </div>
        ))}
      </div>

      <KlineTradeReplayChart
        candlesData={candles}
        loading={candlesLoading}
        timeframe={timeframe}
        onTimeframeChange={onTimeframeChange}
        focusedTrade={focusedTrade}
        onClearFocus={() => setFocusedTrade(null)}
      />

      <div className="grid grid-cols-1 gap-3 xl:grid-cols-3">
        <div className="gm-panel rounded-xl p-3.5 xl:col-span-2">
          <h3 className="mb-2 text-sm font-extrabold text-[#F0F5F5]">策略成长曲线与水下回撤 (MQ 实盘结算)</h3>
          <div ref={eqChartRef} className="h-[240px] w-full" />
        </div>

        <div className="gm-panel rounded-xl p-3.5">
          <h3 className="mb-2.5 text-sm font-extrabold text-[#F0F5F5]">月度收益热力明细</h3>
          {detail.monthlyReturns.length === 0 ? (
            <div className="flex h-[200px] items-center justify-center rounded-lg border border-dashed border-[#262932] bg-[#0C0C0F] px-4 text-center text-xs text-[#757E80]">
              真实 MT5 账号暂无历史平仓月报 · 账户实盘成交后将自动按月汇总真实盈亏
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {detail.monthlyReturns.map((m) => {
                const pos = m.returnPct >= 0;
                return (
                  <div
                    key={`${m.year}-${m.month}`}
                    className={`rounded-lg border p-2 ${
                      pos ? 'border-[#86D99F]/30 bg-[#121D18]' : 'border-[#F26682]/30 bg-[#1F1216]'
                    }`}
                  >
                    <div className="font-mono-num text-[10.5px] text-[#C4CCCC]">
                      {m.year}-{String(m.month).padStart(2, '0')}
                    </div>
                    <div className={`font-mono-num mt-0.5 text-sm font-extrabold ${pos ? 'text-[#86D99F]' : 'text-[#F26682]'}`}>
                      {fmtPct(m.returnPct)}
                    </div>
                    <div className="font-mono-num mt-0.5 text-[10px] text-[#757E80]">
                      {fmtUsd(m.netProfitUsd, true)} · {m.tradeCount}笔
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <div className="gm-panel overflow-hidden rounded-xl">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#22242A] bg-[#131418] px-3.5 py-2.5">
          <div className="flex items-center gap-1 rounded-lg border border-[#252830] bg-[#0C0C0F] p-0.5 text-xs">
            {[
              { id: 'trades', label: `MQ 平仓回合 (${detail.recentTrades.length})` },
              { id: 'deals', label: `原始 MQ Deals (${deals?.length ?? 0})` },
              { id: 'positions', label: `当前持仓 (${detail.openPositions.length})` },
            ].map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setLedgerTab(t.id as typeof ledgerTab)}
                className={`rounded px-2.5 py-1 font-bold transition ${
                  ledgerTab === t.id ? 'bg-[#252830] text-[#86D99F]' : 'text-[#757E80] hover:text-[#F0F5F5]'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => exportTradesCsv(s.name, detail.recentTrades)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#2A2D36] bg-[#1C1E23] px-3 py-1 text-xs font-bold text-[#F0F5F5] hover:border-[#86D99F] hover:text-[#86D99F]"
          >
            <Download className="h-3.5 w-3.5" /> 导出 MQ CSV
          </button>
        </div>

        <div className="max-h-[340px] overflow-auto">
          {ledgerTab === 'trades' && (
            <table className="w-full min-w-[1020px] border-collapse text-left text-xs">
              <thead className="sticky top-0 bg-[#111214] text-[10.5px] uppercase text-[#757E80]">
                <tr className="border-b border-[#22242A]">
                  <th className="px-3 py-2">PositionID</th>
                  <th className="px-2.5 py-2">方向 / 手数</th>
                  <th className="px-2.5 py-2">开仓时间</th>
                  <th className="px-2.5 py-2 text-right">开仓价</th>
                  <th className="px-2.5 py-2">平仓时间</th>
                  <th className="px-2.5 py-2 text-right">平仓价</th>
                  <th className="px-2.5 py-2 text-right">时长</th>
                  <th className="px-2.5 py-2 text-right">毛利</th>
                  <th className="px-2.5 py-2 text-right">佣金 / 仓息</th>
                  <th className="px-2.5 py-2 text-right">净盈亏</th>
                  <th className="px-3 py-2 text-right">定位</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E2027] font-mono-num">
                {detail.recentTrades.length === 0 ? (
                  <tr>
                    <td colSpan={11} className="px-4 py-8 text-center font-sans text-xs text-[#757E80]">
                      该真实 MT5 账号暂无历史平仓记录（可切换至「原始 MQ Deals」查看初始入金记录；实盘开平仓后 5 秒内自动同步）
                    </td>
                  </tr>
                ) : (
                  detail.recentTrades.map((t) => (
                  <tr
                    key={`${t.positionId}-${t.exitDealTicket}`}
                    onClick={() => setFocusedTrade(t)}
                    className={`cursor-pointer transition ${focusedTrade?.positionId === t.positionId ? 'bg-[#F2C366]/15' : 'hover:bg-[#1C1E23]'}`}
                  >
                    <td className="px-3 py-2 text-[#C4CCCC]">#{t.positionId}</td>
                    <td className="px-2.5 py-2">
                      <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${t.side === 'LONG' ? 'gm-pill-green' : 'gm-pill-red'}`}>
                        {t.side} {t.lots.toFixed(2)}
                      </span>
                    </td>
                    <td className="px-2.5 py-2 text-[#C4CCCC]">{fmtUtcTimestamp(t.entryTimeUnix)}</td>
                    <td className="px-2.5 py-2 text-right text-[#F0F5F5]">{fmtPrice(t.entryPrice, t.symbol)}</td>
                    <td className="px-2.5 py-2 text-[#C4CCCC]">{fmtUtcTimestamp(t.exitTimeUnix)}</td>
                    <td className="px-2.5 py-2 text-right text-[#F0F5F5]">{fmtPrice(t.exitPrice, t.symbol)}</td>
                    <td className="px-2.5 py-2 text-right text-[#757E80]">{fmtHoldDuration(t.holdMinutes)}</td>
                    <td className="px-2.5 py-2 text-right text-[#C4CCCC]">{fmtUsd(t.grossProfit, true)}</td>
                    <td className="px-2.5 py-2 text-right text-[#757E80]">
                      {fmtUsd(t.commission)} / {fmtUsd(t.swap)}
                    </td>
                    <td className={`px-2.5 py-2 text-right font-extrabold ${t.netProfit >= 0 ? 'text-[#86D99F]' : 'text-[#F26682]'}`}>
                      {fmtUsd(t.netProfit, true)}
                    </td>
                    <td className="px-3 py-2 text-right font-sans">
                      <span className="inline-flex items-center gap-1 text-[11px] font-bold text-[#86D99F]">
                        <Crosshair className="h-3 w-3" /> 复盘
                      </span>
                    </td>
                  </tr>
                  ))
                )}
              </tbody>
            </table>
          )}

          {ledgerTab === 'deals' && (
            <table className="w-full min-w-[920px] border-collapse text-left text-xs">
              <thead className="sticky top-0 bg-[#111214] text-[10.5px] uppercase text-[#757E80]">
                <tr className="border-b border-[#22242A]">
                  <th className="px-3 py-2">Deal</th>
                  <th className="px-2.5 py-2">Pos ID</th>
                  <th className="px-2.5 py-2">时间</th>
                  <th className="px-2.5 py-2">品种</th>
                  <th className="px-2.5 py-2">方向 / Entry</th>
                  <th className="px-2.5 py-2 text-right">手数</th>
                  <th className="px-2.5 py-2 text-right">成交价</th>
                  <th className="px-2.5 py-2 text-right">Profit</th>
                  <th className="px-2.5 py-2 text-right">Comm / Swap</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E2027] font-mono-num">
                {(deals ?? []).map((d) => (
                  <tr key={d.ticket} className="hover:bg-[#1C1E23]">
                    <td className="px-3 py-2 text-[#C4CCCC]">#{d.ticket}</td>
                    <td className="px-2.5 py-2 text-[#757E80]">{d.positionId || '—'}</td>
                    <td className="px-2.5 py-2 text-[#C4CCCC]">{fmtUtcTimestamp(d.timeUnix)}</td>
                    <td className="px-2.5 py-2 text-[#F0F5F5]">{d.symbol || 'BALANCE'}</td>
                    <td className="px-2.5 py-2 text-[#C4CCCC]">{d.side} · {d.entryType}</td>
                    <td className="px-2.5 py-2 text-right text-[#C4CCCC]">{d.lots.toFixed(2)}</td>
                    <td className="px-2.5 py-2 text-right text-[#F0F5F5]">{fmtPrice(d.price, d.symbol)}</td>
                    <td className={`px-2.5 py-2 text-right font-bold ${d.profit >= 0 ? 'text-[#86D99F]' : 'text-[#F26682]'}`}>
                      {fmtUsd(d.profit, true)}
                    </td>
                    <td className="px-2.5 py-2 text-right text-[#757E80]">
                      {fmtUsd(d.commission)} / {fmtUsd(d.swap)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {ledgerTab === 'positions' && (
            <table className="w-full min-w-[820px] border-collapse text-left text-xs">
              <thead className="sticky top-0 bg-[#111214] text-[10.5px] uppercase text-[#757E80]">
                <tr className="border-b border-[#22242A]">
                  <th className="px-3 py-2">Pos ID</th>
                  <th className="px-2.5 py-2">品种</th>
                  <th className="px-2.5 py-2">方向 / 手数</th>
                  <th className="px-2.5 py-2 text-right">开仓 → 现价</th>
                  <th className="px-2.5 py-2 text-right">SL / TP</th>
                  <th className="px-3 py-2 text-right">浮动盈亏</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E2027] font-mono-num">
                {detail.openPositions.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center font-sans text-[#757E80]">
                      当前策略无在途持仓
                    </td>
                  </tr>
                ) : (
                  detail.openPositions.map((p) => (
                    <tr key={p.positionId} className="hover:bg-[#1C1E23]">
                      <td className="px-3 py-2 text-[#C4CCCC]">#{p.positionId}</td>
                      <td className="px-2.5 py-2 font-bold text-[#F0F5F5]">{p.symbol}</td>
                      <td className="px-2.5 py-2">
                        <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${p.side === 'LONG' ? 'gm-pill-green' : 'gm-pill-red'}`}>
                          {p.side} {p.lots.toFixed(2)}
                        </span>
                      </td>
                      <td className="px-2.5 py-2 text-right text-[#F0F5F5]">
                        {fmtPrice(p.priceOpen, p.symbol)} → {fmtPrice(p.priceCurrent, p.symbol)}
                      </td>
                      <td className="px-2.5 py-2 text-right text-[#757E80]">
                        {fmtPrice(p.stopLoss, p.symbol)} / {fmtPrice(p.takeProfit, p.symbol)}
                      </td>
                      <td className={`px-3 py-2 text-right font-extrabold ${p.floatingProfit >= 0 ? 'text-[#86D99F]' : 'text-[#F26682]'}`}>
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
