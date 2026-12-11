import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CandlestickSeries,
  ColorType,
  createChart,
  createSeriesMarkers,
  CrosshairMode,
  HistogramSeries,
  LineStyle,
  type IChartApi,
  type SeriesMarker,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts';
import {
  FastForward,
  Pause,
  Play,
  RotateCcw,
  Shuffle,
  SkipForward,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import type { BarReplayDatasetDto, CfdMarketTickerDto } from '../../types/arena';
import { fmtPct, fmtPrice, fmtUsd } from '../../lib/format';

interface BarReplayViewProps {
  markets: CfdMarketTickerDto[];
  symbol: string;
  timeframe: string;
  dataset: BarReplayDatasetDto | undefined;
  loading: boolean;
  onSymbolChange: (sym: string) => void;
  onTimeframeChange: (tf: string) => void;
}

interface ReplayPosition {
  side: 'LONG' | 'SHORT';
  lots: number;
  entryPrice: number;
  entryTime: number;
  stopLoss: number;
  takeProfit: number;
}

interface ReplayTrade {
  id: number;
  side: 'LONG' | 'SHORT';
  lots: number;
  entryPrice: number;
  exitPrice: number;
  entryTime: number;
  exitTime: number;
  netPnl: number;
  reason: string;
}

const SPEEDS = [
  { label: '1x', ms: 1000 },
  { label: '2x', ms: 500 },
  { label: '5x', ms: 200 },
  { label: '10x', ms: 90 },
];

export const BarReplayView: React.FC<BarReplayViewProps> = ({
  markets,
  symbol,
  timeframe,
  dataset,
  loading,
  onSymbolChange,
  onTimeframeChange,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);

  const [cursor, setCursor] = useState<number>(120);
  const [playing, setPlaying] = useState<boolean>(false);
  const [speedIdx, setSpeedIdx] = useState<number>(1);
  const [lots, setLots] = useState<number>(0.5);
  const [slDistPts, setSlDistPts] = useState<number>(60);
  const [tpDistPts, setTpDistPts] = useState<number>(110);

  const [balance, setBalance] = useState<number>(100_000);
  const [openPos, setOpenPos] = useState<ReplayPosition | null>(null);
  const [trades, setTrades] = useState<ReplayTrade[]>([]);

  const totalBars = dataset?.bars.length ?? 0;

  // Reset replay session cleanly when dataset changes
  useEffect(() => {
    if (!dataset || dataset.bars.length === 0) return;
    setPlaying(false);
    setCursor(Math.min(120, Math.max(40, Math.floor(dataset.bars.length * 0.35))));
    setBalance(100_000);
    setOpenPos(null);
    setTrades([]);
  }, [dataset?.symbol, dataset?.timeframe, dataset?.bars.length]);

  const visibleBars = useMemo(
    () => (dataset ? dataset.bars.slice(0, Math.min(cursor, dataset.bars.length)) : []),
    [dataset, cursor],
  );
  const currentBar = visibleBars.length > 0 ? visibleBars[visibleBars.length - 1] : null;

  const closePositionAt = useCallback(
    (pos: ReplayPosition, exitPrice: number, exitTime: number, reason: string) => {
      if (!dataset) return;
      const dir = pos.side === 'LONG' ? 1 : -1;
      const gross = (exitPrice - pos.entryPrice) * dir * dataset.contractSize * pos.lots;
      const comm = -7.0 * pos.lots; // round-trip ECN commission
      const net = Math.round((gross + comm) * 100) / 100;
      setBalance((b) => Math.round((b + net) * 100) / 100);
      setTrades((prev) => [
        {
          id: prev.length + 1,
          side: pos.side,
          lots: pos.lots,
          entryPrice: pos.entryPrice,
          exitPrice,
          entryTime: pos.entryTime,
          exitTime,
          netPnl: net,
          reason,
        },
        ...prev,
      ]);
      setOpenPos(null);
    },
    [dataset],
  );

  // Step forward 1 candle & check realistic wick SL / TP execution!
  const stepOneBar = useCallback(() => {
    if (!dataset || cursor >= dataset.bars.length) {
      setPlaying(false);
      return;
    }

    const nextIdx = cursor;
    const nextBar = dataset.bars[nextIdx];
    setCursor(nextIdx + 1);

    if (openPos && nextBar) {
      if (openPos.side === 'LONG') {
        if (openPos.stopLoss > 0 && nextBar.low <= openPos.stopLoss) {
          closePositionAt(openPos, openPos.stopLoss, nextBar.time, 'SL 触及止损');
        } else if (openPos.takeProfit > 0 && nextBar.high >= openPos.takeProfit) {
          closePositionAt(openPos, openPos.takeProfit, nextBar.time, 'TP 触及止盈');
        }
      } else {
        if (openPos.stopLoss > 0 && nextBar.high >= openPos.stopLoss) {
          closePositionAt(openPos, openPos.stopLoss, nextBar.time, 'SL 触及止损');
        } else if (openPos.takeProfit > 0 && nextBar.low <= openPos.takeProfit) {
          closePositionAt(openPos, openPos.takeProfit, nextBar.time, 'TP 触及止盈');
        }
      }
    }
  }, [dataset, cursor, openPos, closePositionAt]);

  useEffect(() => {
    if (!playing) return;
    const id = window.setInterval(stepOneBar, SPEEDS[speedIdx].ms);
    return () => window.clearInterval(id);
  }, [playing, speedIdx, stepOneBar]);

  // Render replay chart cleanly
  useEffect(() => {
    const container = containerRef.current;
    if (!container || !dataset || visibleBars.length === 0) return;

    const chart = createChart(container, {
      layout: {
        background: { type: ColorType.Solid, color: '#0C0C0F' },
        textColor: '#757E80',
        fontFamily: "'JetBrains Mono', monospace",
        fontSize: 11,
      },
      grid: {
        vertLines: { color: '#16181E' },
        horzLines: { color: '#16181E' },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: '#86D99F', width: 1, style: LineStyle.Dashed },
        horzLine: { color: '#86D99F', width: 1, style: LineStyle.Dashed },
      },
      rightPriceScale: { borderColor: '#22242A' },
      timeScale: { borderColor: '#22242A', timeVisible: true, secondsVisible: false },
      width: container.clientWidth,
      height: 440,
    });
    chartRef.current = chart;

    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: '#86D99F',
      downColor: '#F26682',
      borderUpColor: '#86D99F',
      borderDownColor: '#F26682',
      wickUpColor: '#86D99F',
      wickDownColor: '#F26682',
      priceFormat: { type: 'price', precision: dataset.digits, minMove: dataset.tickSize },
    });

    candleSeries.setData(
      visibleBars.map((b) => ({
        time: b.time as UTCTimestamp,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
      })),
    );

    const volSeries = chart.addSeries(HistogramSeries, {
      priceFormat: { type: 'volume' },
      priceScaleId: '',
    });
    volSeries.priceScale().applyOptions({ scaleMargins: { top: 0.85, bottom: 0 } });
    volSeries.setData(
      visibleBars.map((b) => ({
        time: b.time as UTCTimestamp,
        value: b.volume,
        color: b.close >= b.open ? 'rgba(134, 217, 159, 0.22)' : 'rgba(242, 102, 130, 0.22)',
      })),
    );

    // Markers for Replay Trades
    const markers: SeriesMarker<Time>[] = [];
    for (const t of trades) {
      markers.push({
        time: t.entryTime as UTCTimestamp,
        position: t.side === 'LONG' ? 'belowBar' : 'aboveBar',
        color: t.side === 'LONG' ? '#86D99F' : '#F26682',
        shape: t.side === 'LONG' ? 'arrowUp' : 'arrowDown',
        text: `${t.side === 'LONG' ? '多' : '空'} ${t.lots}`,
      });
      markers.push({
        time: t.exitTime as UTCTimestamp,
        position: t.side === 'LONG' ? 'aboveBar' : 'belowBar',
        color: t.netPnl >= 0 ? '#86D99F' : '#F26682',
        shape: 'circle',
        text: `${t.netPnl >= 0 ? '+$' : '-$'}${Math.abs(Math.round(t.netPnl))}`,
      });
    }
    if (openPos) {
      markers.push({
        time: openPos.entryTime as UTCTimestamp,
        position: openPos.side === 'LONG' ? 'belowBar' : 'aboveBar',
        color: '#54ADFF',
        shape: openPos.side === 'LONG' ? 'arrowUp' : 'arrowDown',
        text: `持仓 ${openPos.lots}L`,
      });
      candleSeries.createPriceLine({
        price: openPos.entryPrice,
        color: '#54ADFF',
        lineWidth: 2,
        lineStyle: LineStyle.Solid,
        axisLabelVisible: true,
        title: `${openPos.side} ${openPos.lots}L`,
      });
      if (openPos.stopLoss > 0) {
        candleSeries.createPriceLine({
          price: openPos.stopLoss,
          color: '#F26682',
          lineWidth: 1,
          lineStyle: LineStyle.Dotted,
          axisLabelVisible: true,
          title: 'SL',
        });
      }
      if (openPos.takeProfit > 0) {
        candleSeries.createPriceLine({
          price: openPos.takeProfit,
          color: '#86D99F',
          lineWidth: 1,
          lineStyle: LineStyle.Dotted,
          axisLabelVisible: true,
          title: 'TP',
        });
      }
    }
    markers.sort((a, b) => Number(a.time) - Number(b.time));
    if (markers.length > 0) {
      createSeriesMarkers(candleSeries, markers);
    }

    chart.timeScale().scrollToRealTime();

    const ro = new ResizeObserver((entries) => {
      for (const e of entries) chart.applyOptions({ width: e.contentRect.width });
    });
    ro.observe(container);

    return () => {
      ro.disconnect();
      chart.remove();
      chartRef.current = null;
    };
  }, [dataset, visibleBars, openPos, trades]);

  const handleOpenReplayOrder = (side: 'LONG' | 'SHORT') => {
    if (!dataset || !currentBar) return;
    if (openPos) {
      closePositionAt(openPos, currentBar.close, currentBar.time, '反手平仓');
    }
    const halfSpread = (dataset.spreadPts * dataset.tickSize) * 0.5;
    const entry = side === 'LONG' ? currentBar.close + halfSpread : currentBar.close - halfSpread;
    const slDelta = slDistPts * dataset.tickSize * (dataset.digits >= 4 ? 10 : 10);
    const tpDelta = tpDistPts * dataset.tickSize * (dataset.digits >= 4 ? 10 : 10);

    setOpenPos({
      side,
      lots,
      entryPrice: Number(entry.toFixed(dataset.digits)),
      entryTime: currentBar.time,
      stopLoss: Number((side === 'LONG' ? entry - slDelta : entry + slDelta).toFixed(dataset.digits)),
      takeProfit: Number((side === 'LONG' ? entry + tpDelta : entry - tpDelta).toFixed(dataset.digits)),
    });
  };

  const handleRandomBlindDrill = () => {
    if (!dataset || dataset.bars.length < 100) return;
    setPlaying(false);
    const minIdx = 60;
    const maxIdx = Math.max(minIdx + 10, dataset.bars.length - 80);
    const randomStart = minIdx + Math.floor(Math.random() * (maxIdx - minIdx));
    setCursor(randomStart);
    setBalance(100_000);
    setOpenPos(null);
    setTrades([]);
  };

  const floatingPnl =
    openPos && currentBar && dataset
      ? Math.round(
          (currentBar.close - openPos.entryPrice) *
            (openPos.side === 'LONG' ? 1 : -1) *
            dataset.contractSize *
            openPos.lots *
            100,
        ) / 100
      : 0;

  const equity = Math.round((balance + floatingPnl) * 100) / 100;
  const retPct = ((equity - 100_000) / 100_000) * 100;
  const winCount = trades.filter((t) => t.netPnl > 0).length;
  const winRate = trades.length > 0 ? (winCount * 100) / trades.length : 0;

  return (
    <div className="space-y-3">
      {/* Top Replay Control Deck */}
      <div className="gm-panel flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <FastForward className="h-4 w-4 text-[#86D99F]" />
          <h2 className="text-sm font-extrabold text-[#F0F5F5]">
            周末历史 K 线回放练盘（Bar Replay · 隐藏未来行情盲测）
          </h2>

          <select
            value={symbol}
            onChange={(e) => onSymbolChange(e.target.value)}
            className="font-mono-num rounded-lg border border-[#2A2D36] bg-[#0C0C0F] px-2.5 py-1 text-xs font-bold text-[#F0F5F5]"
          >
            {markets.map((m) => (
              <option key={m.symbol} value={m.symbol}>
                {m.symbol} · {m.contractUnitLabel}
              </option>
            ))}
          </select>

          <div className="flex items-center rounded-lg border border-[#252830] bg-[#0C0C0F] p-0.5">
            {['M5', 'M15', 'M30', 'H1'].map((tf) => (
              <button
                key={tf}
                type="button"
                onClick={() => onTimeframeChange(tf)}
                className={`font-mono-num rounded px-2 py-0.5 text-[11px] font-bold ${
                  timeframe === tf ? 'bg-[#282A32] text-[#86D99F]' : 'text-[#757E80]'
                }`}
              >
                {tf}
              </button>
            ))}
          </div>
        </div>

        {/* Playback Controls */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setPlaying((p) => !p)}
            className={`inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-extrabold transition ${
              playing
                ? 'bg-[#F2C366] text-[#0C0C0F]'
                : 'bg-[#86D99F] text-[#0C0C0F] hover:bg-[#9ee5b4]'
            }`}
          >
            {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
            {playing ? '暂停播放' : '自动播放'}
          </button>

          <button
            type="button"
            onClick={stepOneBar}
            className="inline-flex items-center gap-1 rounded-lg border border-[#2A2D36] bg-[#1C1E23] px-2.5 py-1.5 text-xs font-bold text-[#F0F5F5] hover:border-[#86D99F]"
          >
            <SkipForward className="h-3.5 w-3.5 text-[#86D99F]" /> +1 根K线
          </button>

          <div className="flex items-center rounded-lg border border-[#252830] bg-[#0C0C0F] p-0.5">
            {SPEEDS.map((sp, i) => (
              <button
                key={sp.label}
                type="button"
                onClick={() => setSpeedIdx(i)}
                className={`font-mono-num rounded px-2 py-1 text-[10.5px] font-bold ${
                  speedIdx === i ? 'bg-[#282A32] text-[#F2C366]' : 'text-[#757E80]'
                }`}
              >
                {sp.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={handleRandomBlindDrill}
            className="inline-flex items-center gap-1 rounded-lg border border-[#F2C366]/40 bg-[#F2C366]/12 px-2.5 py-1.5 text-xs font-bold text-[#F2C366] hover:bg-[#F2C366]/25"
          >
            <Shuffle className="h-3.5 w-3.5" /> 随机盲测
          </button>
        </div>
      </div>

      {/* Main Split: Replay Canvas + Practice Order Panel */}
      <div className="grid grid-cols-1 gap-3 xl:grid-cols-[minmax(0,1fr)_330px]">
        <div className="min-w-0 space-y-3">
          <div className="gm-panel overflow-hidden rounded-xl">
            <div className="font-mono-num flex items-center justify-between border-b border-[#22242A] bg-[#131418] px-3.5 py-2 text-xs">
              <div className="flex items-center gap-3">
                <span className="font-extrabold text-[#F0F5F5]">{symbol}</span>
                <span className="text-[#757E80]">
                  回放进度 <b className="text-[#86D99F]">{cursor}</b> / {totalBars} 根 K 线
                </span>
                {dataset && (
                  <span className="text-[#757E80]">
                    合约 {dataset.contractUnitLabel} · 点值 ${dataset.pipValuePerLotUsd}/pt
                  </span>
                )}
              </div>
              {currentBar && (
                <span className="font-bold text-[#F0F5F5]">
                  当前收盘 {fmtPrice(currentBar.close, symbol)}
                </span>
              )}
            </div>

            <div className="relative bg-[#0C0C0F] p-1">
              {loading && (
                <div className="absolute inset-0 z-10 flex items-center justify-center bg-[#0C0C0F]/80 text-xs text-[#86D99F]">
                  正在加载历史回放 K 线...
                </div>
              )}
              <div ref={containerRef} className="h-[440px] w-full" />
            </div>
          </div>

          {/* Replay Trade Log */}
          <div className="gm-panel overflow-hidden rounded-xl">
            <div className="border-b border-[#22242A] px-4 py-2 text-xs font-extrabold text-[#F0F5F5]">
              本次回放练盘记录 ({trades.length} 笔 · 胜率 {winRate.toFixed(1)}%)
            </div>
            <div className="max-h-[210px] overflow-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead className="sticky top-0 bg-[#111214] text-[10.5px] uppercase text-[#757E80]">
                  <tr className="border-b border-[#22242A]">
                    <th className="px-3 py-2">#</th>
                    <th className="px-2 py-2">方向 / 手数</th>
                    <th className="px-2 py-2 text-right">开仓 → 平仓</th>
                    <th className="px-2 py-2">触发原因</th>
                    <th className="px-3 py-2 text-right">净盈亏</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1E2027] font-mono-num">
                  {trades.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-4 py-6 text-center font-sans text-xs text-[#757E80]">
                        在右侧点击「回放做多 / 回放做空」，再点「+1 根K线」或「自动播放」观察止盈止损触发！
                      </td>
                    </tr>
                  ) : (
                    trades.map((t) => (
                      <tr key={t.id} className="hover:bg-[#1C1E23]">
                        <td className="px-3 py-1.5 text-[#757E80]">#{t.id}</td>
                        <td className="px-2 py-1.5">
                          <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${t.side === 'LONG' ? 'gm-pill-green' : 'gm-pill-red'}`}>
                            {t.side} {t.lots}L
                          </span>
                        </td>
                        <td className="px-2 py-1.5 text-right text-[#F0F5F5]">
                          {fmtPrice(t.entryPrice, symbol)} → {fmtPrice(t.exitPrice, symbol)}
                        </td>
                        <td className="px-2 py-1.5 font-sans text-[11px] text-[#C4CCCC]">{t.reason}</td>
                        <td className={`px-3 py-1.5 text-right font-extrabold ${t.netPnl >= 0 ? 'text-[#86D99F]' : 'text-[#F26682]'}`}>
                          {fmtUsd(t.netPnl, true)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* Right: Replay Practice Trading Box */}
        <div className="gm-panel h-fit space-y-3.5 rounded-xl p-4">
          <div className="flex items-center justify-between border-b border-[#22242A] pb-2.5">
            <h3 className="text-sm font-extrabold text-[#F0F5F5]">练盘独立模拟账户</h3>
            <button
              type="button"
              onClick={handleRandomBlindDrill}
              className="inline-flex items-center gap-1 text-[11px] text-[#757E80] hover:text-[#F0F5F5]"
            >
              <RotateCcw className="h-3 w-3" /> 重置
            </button>
          </div>

          <div className="font-mono-num grid grid-cols-2 gap-2">
            <div className="rounded-lg bg-[#0C0C0F] p-2.5">
              <div className="text-[10px] text-[#757E80]">练盘净值</div>
              <div className="text-base font-extrabold text-[#F0F5F5]">{fmtUsd(equity)}</div>
            </div>
            <div className="rounded-lg bg-[#0C0C0F] p-2.5">
              <div className="text-[10px] text-[#757E80]">累计收益率</div>
              <div className={`text-base font-extrabold ${retPct >= 0 ? 'text-[#86D99F]' : 'text-[#F26682]'}`}>
                {fmtPct(retPct)}
              </div>
            </div>
          </div>

          {/* Lots & SL/TP Controls */}
          <div className="space-y-2.5 text-xs">
            <div>
              <label className="mb-1 block text-[11px] text-[#C4CCCC]">练盘手数 (Lots)</label>
              <div className="grid grid-cols-4 gap-1.5">
                {[0.1, 0.5, 1.0, 2.0].map((v) => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => setLots(v)}
                    className={`font-mono-num rounded-lg border py-1.5 font-bold ${
                      lots === v
                        ? 'border-[#86D99F] bg-[#86D99F]/15 text-[#86D99F]'
                        : 'border-[#252830] bg-[#0C0C0F] text-[#C4CCCC]'
                    }`}
                  >
                    {v}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="mb-1 block text-[10.5px] text-[#F26682]">自动止损距离 (Pips)</label>
                <input
                  type="number"
                  value={slDistPts}
                  onChange={(e) => setSlDistPts(Math.max(5, Number(e.target.value) || 50))}
                  className="font-mono-num w-full rounded-lg border border-[#2A2D36] bg-[#0C0C0F] px-2.5 py-1.5 text-xs font-bold text-[#F26682]"
                />
              </div>
              <div>
                <label className="mb-1 block text-[10.5px] text-[#86D99F]">自动止盈距离 (Pips)</label>
                <input
                  type="number"
                  value={tpDistPts}
                  onChange={(e) => setTpDistPts(Math.max(5, Number(e.target.value) || 100))}
                  className="font-mono-num w-full rounded-lg border border-[#2A2D36] bg-[#0C0C0F] px-2.5 py-1.5 text-xs font-bold text-[#86D99F]"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2 pt-1">
              <button
                type="button"
                onClick={() => handleOpenReplayOrder('LONG')}
                className="inline-flex items-center justify-center gap-1 rounded-lg bg-[#86D99F] py-2.5 text-xs font-extrabold text-[#0C0C0F] hover:bg-[#9ee5b4]"
              >
                <TrendingUp className="h-4 w-4" /> 回放做多
              </button>
              <button
                type="button"
                onClick={() => handleOpenReplayOrder('SHORT')}
                className="inline-flex items-center justify-center gap-1 rounded-lg bg-[#F26682] py-2.5 text-xs font-extrabold text-[#0C0C0F] hover:bg-[#f68097]"
              >
                <TrendingDown className="h-4 w-4" /> 回放做空
              </button>
            </div>
          </div>

          {/* Active Replay Position Card */}
          {openPos && currentBar && (
            <div className="rounded-xl border border-[#2A2D36] bg-[#0C0C0F] p-3 text-xs">
              <div className="flex items-center justify-between">
                <span className={`font-mono-num rounded px-1.5 py-0.5 text-[10px] font-bold ${openPos.side === 'LONG' ? 'gm-pill-green' : 'gm-pill-red'}`}>
                  持仓 {openPos.side} {openPos.lots}L
                </span>
                <span className={`font-mono-num text-sm font-extrabold ${floatingPnl >= 0 ? 'text-[#86D99F]' : 'text-[#F26682]'}`}>
                  {fmtUsd(floatingPnl, true)}
                </span>
              </div>
              <div className="font-mono-num mt-1.5 text-[10.5px] text-[#757E80]">
                开仓 {fmtPrice(openPos.entryPrice, symbol)} · SL {fmtPrice(openPos.stopLoss, symbol)} · TP {fmtPrice(openPos.takeProfit, symbol)}
              </div>
              <button
                type="button"
                onClick={() => closePositionAt(openPos, currentBar.close, currentBar.time, '手动平仓')}
                className="mt-2.5 w-full rounded-lg bg-[#F2C366] py-1.5 text-xs font-extrabold text-[#0C0C0F] hover:bg-[#f5d083]"
              >
                按当前 K 线收盘平仓
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
