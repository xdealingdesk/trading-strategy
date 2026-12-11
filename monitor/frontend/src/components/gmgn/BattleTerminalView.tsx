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
  type ISeriesApi,
  type SeriesMarker,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts';
import {
  AlertTriangle,
  Award,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Eye,
  Flame,
  Megaphone,
  Send,
  ShieldCheck,
  Sparkles,
  Zap,
} from 'lucide-react';
import type {
  BattleTerminalResponseDto,
  PaperAccountDto,
  PaperClosedTradeDto,
  PaperPositionDto,
  SmartMoneyAvatarMarkerDto,
} from '../../types/arena';
import { fmtCompactUsd, fmtHoldDuration, fmtPct, fmtPrice, fmtUsd, fmtUtcTimestamp } from '../../lib/format';

interface BattleTerminalViewProps {
  terminal: BattleTerminalResponseDto | undefined;
  paperAccount: PaperAccountDto | undefined;
  loading: boolean;
  timeframe: string;
  onTimeframeChange: (tf: string) => void;
  onPlaceOrder: (payload: {
    symbol: string;
    side: 'LONG' | 'SHORT';
    lots: number;
    stopLoss?: number | null;
    takeProfit?: number | null;
    zeroOvernight: boolean;
    preset: string;
  }) => Promise<void>;
  onClosePosition: (positionId: string, closePercent: number) => Promise<void>;
  onQuickCopyTrader: (traderId: string) => Promise<void>;
  onCreateCallout: (symbol: string, side: string, content: string, positionId?: string) => Promise<void>;
  onShareTradePnl: (trade: {
    symbol: string;
    side: string;
    lots: number;
    entryPrice: number;
    exitPrice: number;
    netPnl: number;
    returnPct: number;
    zeroSwap: boolean;
  }) => void;
}

interface PositionedAvatar {
  marker: SmartMoneyAvatarMarkerDto;
  x: number;
  y: number;
}

const TIMEFRAMES = ['M1', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1'];
const PRESETS = {
  P1: { label: 'P1 剥头皮', lots: 0.25, slAtr: 1.2, tpAtr: 1.8, zeroOvernight: true },
  P2: { label: 'P2 标准日内', lots: 0.6, slAtr: 1.8, tpAtr: 3.0, zeroOvernight: true },
  P3: { label: 'P3 冲榜重仓', lots: 1.5, slAtr: 2.2, tpAtr: 4.0, zeroOvernight: true },
};

function snapToBarTime(targetUnix: number, barTimes: number[]): number {
  if (barTimes.length === 0) return targetUnix;
  if (targetUnix <= barTimes[0]) return barTimes[0];
  if (targetUnix >= barTimes[barTimes.length - 1]) return barTimes[barTimes.length - 1];
  let lo = 0;
  let hi = barTimes.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (barTimes[mid] === targetUnix) return barTimes[mid];
    if (barTimes[mid] < targetUnix) lo = mid + 1;
    else hi = mid - 1;
  }
  return barTimes[Math.max(0, hi)];
}

export const BattleTerminalView: React.FC<BattleTerminalViewProps> = ({
  terminal,
  paperAccount,
  loading,
  timeframe,
  onTimeframeChange,
  onPlaceOrder,
  onClosePosition,
  onQuickCopyTrader,
  onCreateCallout,
  onShareTradePnl,
}) => {
  const chartContainerRef = useRef<HTMLDivElement | null>(null);
  const chartApiRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);

  // Layered K-line overlay toggles (GMGN avatar overlay made ergonomic!)
  const [showSmartAvatars, setShowSmartAvatars] = useState(true);
  const [showEaAvatars, setShowEaAvatars] = useState(true);
  const [showSelfOrders, setShowSelfOrders] = useState(true);
  const [positionedAvatars, setPositionedAvatars] = useState<PositionedAvatar[]>([]);
  const [hoveredAvatar, setHoveredAvatar] = useState<SmartMoneyAvatarMarkerDto | null>(null);

  // Right-hand Execution Panel State
  const [preset, setPreset] = useState<'P1' | 'P2' | 'P3'>('P2');
  const [execTab, setExecTab] = useState<'BUY' | 'SELL' | 'CLOSE'>('BUY');
  const [lotsInput, setLotsInput] = useState('0.6');
  const [slInput, setSlInput] = useState('');
  const [tpInput, setTpInput] = useState('');
  const [zeroOvernight, setZeroOvernight] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [specsOpen, setSpecsOpen] = useState(false);

  // Bottom 5-Tab Data Workbench
  const [bottomTab, setBottomTab] = useState<'activity' | 'positions' | 'traders' | 'history' | 'callouts'>('activity');
  const [calloutDraft, setCalloutDraft] = useState('');

  const barTimes = useMemo(() => (terminal?.bars ?? []).map((b) => b.time), [terminal?.bars]);

  const visibleMarkers = useMemo(() => {
    if (!terminal) return [];
    return terminal.avatarMarkers.filter((m) => {
      if (m.badge === 'SELF') return showSelfOrders;
      if (m.badge === 'EA') return showEaAvatars;
      return showSmartAvatars;
    });
  }, [terminal, showSelfOrders, showEaAvatars, showSmartAvatars]);

  const recomputeAvatarPositions = useCallback(() => {
    const chart = chartApiRef.current;
    const series = candleSeriesRef.current;
    const container = chartContainerRef.current;
    if (!chart || !series || !container || barTimes.length === 0) {
      setPositionedAvatars([]);
      return;
    }

    const width = container.clientWidth;
    const height = container.clientHeight;
    const next: PositionedAvatar[] = [];

    for (const mk of visibleMarkers) {
      const snapped = snapToBarTime(mk.timeUnix, barTimes) as UTCTimestamp;
      const x = chart.timeScale().timeToCoordinate(snapped);
      const y = series.priceToCoordinate(mk.price);
      if (x === null || y === null) continue;
      if (x < 16 || x > width - 64 || y < 14 || y > height - 34) continue;
      // Gently stagger avatars that land within 20px of an already-placed avatar
      let adjY: number = Number(y);
      for (const existing of next) {
        if (Math.abs(existing.x - Number(x)) < 20 && Math.abs(existing.y - adjY) < 20) {
          adjY = Math.max(18, adjY - 22);
        }
      }
      next.push({ marker: mk, x: Number(x), y: adjY });
    }
    setPositionedAvatars(next);
  }, [visibleMarkers, barTimes]);

  useEffect(() => {
    const container = chartContainerRef.current;
    if (!container || !terminal || terminal.bars.length === 0) return;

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
        vertLine: { color: '#86D99F', width: 1, style: LineStyle.Dashed, labelBackgroundColor: '#1E2429' },
        horzLine: { color: '#86D99F', width: 1, style: LineStyle.Dashed, labelBackgroundColor: '#1E2429' },
      },
      rightPriceScale: { borderColor: '#22242A' },
      timeScale: { borderColor: '#22242A', timeVisible: true, secondsVisible: false },
      width: container.clientWidth,
      height: 410,
    });
    chartApiRef.current = chart;

    const { digits, tickSize } = terminal.market;
    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: '#86D99F',
      downColor: '#F26682',
      borderUpColor: '#86D99F',
      borderDownColor: '#F26682',
      wickUpColor: '#86D99F',
      wickDownColor: '#F26682',
      priceFormat: { type: 'price', precision: digits, minMove: tickSize },
    });
    candleSeriesRef.current = candleSeries;

    candleSeries.setData(
      terminal.bars.map((b) => ({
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
    volSeries.priceScale().applyOptions({ scaleMargins: { top: 0.84, bottom: 0 } });
    volSeries.setData(
      terminal.bars.map((b) => ({
        time: b.time as UTCTimestamp,
        value: b.volume,
        color: b.close >= b.open ? 'rgba(134, 217, 159, 0.22)' : 'rgba(242, 102, 130, 0.22)',
      })),
    );

    // Plot user's own entry/exit markers cleanly
    if (showSelfOrders) {
      const selfMarkers: SeriesMarker<Time>[] = [];
      for (const t of terminal.userClosedTrades) {
        const isLong = t.side === 'LONG';
        selfMarkers.push({
          time: snapToBarTime(t.entryTimeUnix, barTimes) as UTCTimestamp,
          position: isLong ? 'belowBar' : 'aboveBar',
          color: '#158FFF',
          shape: isLong ? 'arrowUp' : 'arrowDown',
          text: `我 ${isLong ? '多' : '空'} ${t.lots}`,
        });
        selfMarkers.push({
          time: snapToBarTime(t.exitTimeUnix, barTimes) as UTCTimestamp,
          position: isLong ? 'aboveBar' : 'belowBar',
          color: t.netPnl >= 0 ? '#86D99F' : '#F26682',
          shape: 'circle',
          text: `${t.netPnl >= 0 ? '+$' : '-$'}${Math.abs(Math.round(t.netPnl))}`,
        });
      }
      selfMarkers.sort((a, b) => Number(a.time) - Number(b.time));
      if (selfMarkers.length > 0) {
        createSeriesMarkers(candleSeries, selfMarkers);
      }

      // Active open positions horizontal Entry / SL / TP lines
      for (const pos of terminal.userOpenPositions) {
        candleSeries.createPriceLine({
          price: pos.entryPrice,
          color: pos.side === 'LONG' ? '#86D99F' : '#F26682',
          lineWidth: 2,
          lineStyle: LineStyle.Solid,
          axisLabelVisible: true,
          title: `${pos.side} ${pos.lots}L (${fmtUsd(pos.floatingPnl, true)})`,
        });
        if (pos.stopLoss > 0) {
          candleSeries.createPriceLine({
            price: pos.stopLoss,
            color: '#F26682',
            lineWidth: 1,
            lineStyle: LineStyle.Dotted,
            axisLabelVisible: true,
            title: 'SL',
          });
        }
        if (pos.takeProfit > 0) {
          candleSeries.createPriceLine({
            price: pos.takeProfit,
            color: '#86D99F',
            lineWidth: 1,
            lineStyle: LineStyle.Dotted,
            axisLabelVisible: true,
            title: 'TP',
          });
        }
      }
    }

    chart.timeScale().fitContent();
    window.requestAnimationFrame(recomputeAvatarPositions);

    const onRangeChange = () => recomputeAvatarPositions();
    chart.timeScale().subscribeVisibleLogicalRangeChange(onRangeChange);

    const ro = new ResizeObserver((entries) => {
      for (const e of entries) {
        chart.applyOptions({ width: e.contentRect.width });
      }
      recomputeAvatarPositions();
    });
    ro.observe(container);

    return () => {
      ro.disconnect();
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(onRangeChange);
      chart.remove();
      chartApiRef.current = null;
      candleSeriesRef.current = null;
    };
  }, [terminal, barTimes, showSelfOrders, recomputeAvatarPositions]);

  useEffect(() => {
    recomputeAvatarPositions();
  }, [visibleMarkers, recomputeAvatarPositions]);

  const applyPreset = (p: 'P1' | 'P2' | 'P3') => {
    setPreset(p);
    const cfg = PRESETS[p];
    setLotsInput(String(cfg.lots));
    setZeroOvernight(cfg.zeroOvernight);
    if (terminal) {
      const m = terminal.market;
      const isBuy = execTab !== 'SELL';
      const base = isBuy ? m.ask : m.bid;
      const sl = isBuy ? base - m.atr14 * cfg.slAtr : base + m.atr14 * cfg.slAtr;
      const tp = isBuy ? base + m.atr14 * cfg.tpAtr : base - m.atr14 * cfg.tpAtr;
      setSlInput(sl.toFixed(m.digits));
      setTpInput(tp.toFixed(m.digits));
    }
  };

  const handleSubmitOrder = async () => {
    if (!terminal || submitting) return;
    const lots = Math.max(0.01, Math.min(50, parseFloat(lotsInput) || 0.5));
    setSubmitting(true);
    try {
      await onPlaceOrder({
        symbol: terminal.market.symbol,
        side: execTab === 'SELL' ? 'SHORT' : 'LONG',
        lots,
        stopLoss: slInput ? parseFloat(slInput) : null,
        takeProfit: tpInput ? parseFloat(tpInput) : null,
        zeroOvernight,
        preset,
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleFocusClosedTrade = (t: PaperClosedTradeDto) => {
    const chart = chartApiRef.current;
    if (!chart || barTimes.length < 5) return;
    const e1 = snapToBarTime(t.entryTimeUnix, barTimes);
    const e2 = snapToBarTime(t.exitTimeUnix, barTimes);
    const step = Math.max(300, barTimes[1] - barTimes[0]);
    const pad = Math.max(step * 15, (e2 - e1) * 0.8);
    const from = Math.max(barTimes[0], e1 - pad) as UTCTimestamp;
    const to = Math.min(barTimes[barTimes.length - 1], e2 + pad) as UTCTimestamp;
    if (to > from) {
      chart.timeScale().setVisibleRange({ from, to });
    }
  };

  if (!terminal) {
    return (
      <div className="gm-panel flex h-[540px] items-center justify-center rounded-xl text-xs text-[#757E80]">
        正在接入伦敦实时行情与终端数据...
      </div>
    );
  }

  const m = terminal.market;
  const audit = m.audit;
  const parsedLots = Math.max(0.01, parseFloat(lotsInput) || 0.5);
  const leverage = paperAccount?.leverage ?? 100;
  const estMargin = (m.mid * m.contractSize * parsedLots) / leverage;
  const estSpreadCost = m.spreadPts * m.tickSize * m.contractSize * parsedLots;
  const activeSymbolPos: PaperPositionDto | undefined = terminal.userOpenPositions[0];

  return (
    <div className="grid grid-cols-1 gap-3 lg:grid-cols-[1fr_316px]">
      {/* ================= LEFT/CENTER: HEADER + K-LINE + BOTTOM WORKBENCH ================= */}
      <div className="flex min-w-0 flex-col gap-3">
        {/* Symbol Header Bar (Exact GMGN Token Header Strip) */}
        <div className="gm-panel flex flex-wrap items-center justify-between gap-3 rounded-xl px-3.5 py-2.5">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-[#86D99F]/40 bg-[#86D99F]/12 font-mono-num text-xs font-extrabold text-[#86D99F]">
              {m.symbol.slice(0, 3)}
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono-num text-base font-extrabold text-[#F0F5F5]">{m.symbol}</span>
                <span className="text-xs text-[#757E80]">{m.displayName}</span>
                <span className="gm-pill-blue rounded px-1.5 py-0.5 text-[10px] font-semibold">
                  {audit.sessionQuality}
                </span>
                <span className="gm-pill-green inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold">
                  <ShieldCheck className="h-3 w-3" /> 零过夜支持
                </span>
              </div>
              <div className="font-mono-num mt-0.5 flex flex-wrap items-center gap-3 text-[11px] text-[#757E80]">
                <span>合约 <b className="text-[#F0F5F5]">{m.contractUnitLabel}</b></span>
                <span>点值 <b className="text-[#F2C366]">${m.pipValuePerLotUsd.toFixed(2)}/pt</b></span>
                <span>点差 <b className="text-[#86D99F]">{m.spreadPts} pts</b></span>
                <span>1手保证金(100x) <b className="text-[#F0F5F5]">${Math.round(m.marginPerLot100xUsd).toLocaleString()}</b></span>
                <span>报价源 <b className="text-[#86D99F]">{m.quoteSource === 'LONDON_MT5' ? '伦敦MT5直连' : m.quoteSource === 'LIVE_FEED' ? '全球实时报价' : '伦敦ECN引擎'}</b></span>
              </div>
            </div>
          </div>

          <div className="font-mono-num flex items-center gap-4">
            <div className="text-right">
              <div className="text-[10px] text-[#757E80]">卖价 BID / 买价 ASK</div>
              <div className="text-lg font-extrabold text-[#F0F5F5]">
                {fmtPrice(m.bid, m.symbol)}{' '}
                <span className="text-xs font-normal text-[#757E80]">/</span>{' '}
                <span className="text-[#86D99F]">{fmtPrice(m.ask, m.symbol)}</span>
              </div>
            </div>
            <div
              className={`rounded-lg px-2.5 py-1.5 text-right ${
                m.change24hPct >= 0 ? 'gm-pill-green' : 'gm-pill-red'
              }`}
            >
              <div className="text-[9.5px] opacity-80">24H</div>
              <div className="text-sm font-extrabold">{fmtPct(m.change24hPct)}</div>
            </div>
          </div>
        </div>

        {/* K-Line Chart Area with Layered Smart Money & EA Circular Avatars */}
        <div className="gm-panel overflow-hidden rounded-xl">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#22242A] bg-[#131418] px-3 py-2">
            <div className="flex items-center gap-1">
              {TIMEFRAMES.map((tf) => (
                <button
                  key={tf}
                  type="button"
                  onClick={() => onTimeframeChange(tf)}
                  className={`font-mono-num rounded px-2 py-0.5 text-[11px] font-bold transition ${
                    timeframe === tf
                      ? 'bg-[#282A32] text-[#86D99F]'
                      : 'text-[#757E80] hover:text-[#F0F5F5]'
                  }`}
                >
                  {tf}
                </button>
              ))}
            </div>

            {/* Layered Overlay Switches (Solves clutter while keeping GMGN magic!) */}
            <div className="flex flex-wrap items-center gap-1.5 text-[10.5px]">
              <button
                type="button"
                onClick={() => setShowSelfOrders((v) => !v)}
                className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-semibold transition ${
                  showSelfOrders ? 'gm-pill-blue' : 'bg-[#1A1B1F] text-[#757E80]'
                }`}
              >
                <Eye className="h-3 w-3" /> 我的模拟单
              </button>
              <button
                type="button"
                onClick={() => setShowEaAvatars((v) => !v)}
                className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-semibold transition ${
                  showEaAvatars ? 'gm-pill-green' : 'bg-[#1A1B1F] text-[#757E80]'
                }`}
              >
                <Sparkles className="h-3 w-3" /> 官方 EA 头像
              </button>
              <button
                type="button"
                onClick={() => setShowSmartAvatars((v) => !v)}
                className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-semibold transition ${
                  showSmartAvatars ? 'gm-pill-yellow' : 'bg-[#1A1B1F] text-[#757E80]'
                }`}
              >
                <Flame className="h-3 w-3" /> 顶级席位头像 ({positionedAvatars.length})
              </button>
            </div>
          </div>

          {/* Chart Canvas + Overlaid Circular Avatars */}
          <div className="relative bg-[#0C0C0F]">
            {loading && (
              <div className="absolute inset-0 z-20 flex items-center justify-center bg-[#0C0C0F]/75 text-xs text-[#86D99F]">
                加载 K 线与聪明钱落点...
              </div>
            )}

            <div ref={chartContainerRef} className="h-[410px] w-full" />

            {/* Overlaid GMGN Circular Trader / EA Avatar Badges */}
            <div className="pointer-events-none absolute inset-0 z-10 overflow-hidden">
              {positionedAvatars.map(({ marker, x, y }) => {
                const isBuy = marker.side === 'BUY';
                const ring = isBuy ? '#86D99F' : marker.side === 'SELL' ? '#F26682' : '#F2C366';
                return (
                  <button
                    key={marker.markerId}
                    type="button"
                    onMouseEnter={() => setHoveredAvatar(marker)}
                    onMouseLeave={() => setHoveredAvatar((cur) => (cur?.markerId === marker.markerId ? null : cur))}
                    onClick={() => setHoveredAvatar(marker)}
                    style={{
                      left: `${x}px`,
                      top: `${y}px`,
                      transform: 'translate(-50%, -50%)',
                      borderColor: ring,
                      backgroundColor: marker.avatarColor,
                    }}
                    className="pointer-events-auto absolute flex h-[22px] w-[22px] items-center justify-center rounded-full border-2 text-[8.5px] font-extrabold text-[#0C0C0F] shadow-lg shadow-black/70 transition hover:z-30 hover:scale-125"
                    title={`${marker.handle}: ${marker.note}`}
                  >
                    {marker.initials}
                  </button>
                );
              })}
            </div>

            {/* Interactive Trader Hover Popover Card */}
            {hoveredAvatar && (
              <div className="absolute top-3 left-3 z-30 w-64 rounded-xl border border-[#323642] bg-[#1A1B1F]/95 p-3 text-xs shadow-2xl backdrop-blur">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span
                      className="flex h-7 w-7 items-center justify-center rounded-full text-[10px] font-extrabold text-[#0C0C0F]"
                      style={{ backgroundColor: hoveredAvatar.avatarColor }}
                    >
                      {hoveredAvatar.initials}
                    </span>
                    <div>
                      <div className="font-bold text-[#F0F5F5]">{hoveredAvatar.handle}</div>
                      <div className="text-[10px] text-[#757E80]">
                        标签 {hoveredAvatar.badge} · 胜率 {hoveredAvatar.winRatePct.toFixed(1)}%
                      </div>
                    </div>
                  </div>
                  <span
                    className={`rounded px-1.5 py-0.5 font-mono-num text-[10px] font-bold ${
                      hoveredAvatar.side === 'BUY' ? 'gm-pill-green' : 'gm-pill-red'
                    }`}
                  >
                    {hoveredAvatar.side === 'BUY' ? '做多' : '做空'} {hoveredAvatar.lots}L
                  </span>
                </div>

                <div className="font-mono-num mt-2 flex justify-between text-[11px] text-[#C4CCCC]">
                  <span>成交价 {fmtPrice(hoveredAvatar.price, m.symbol)}</span>
                  <span className={hoveredAvatar.pnlUsd >= 0 ? 'text-[#86D99F]' : 'text-[#F26682]'}>
                    {hoveredAvatar.pnlUsd !== 0 ? fmtUsd(hoveredAvatar.pnlUsd, true) : '实盘持仓中'}
                  </span>
                </div>

                {hoveredAvatar.badge !== 'SELF' && (
                  <button
                    type="button"
                    onClick={() => void onQuickCopyTrader(hoveredAvatar.traderId)}
                    className="mt-2.5 flex w-full items-center justify-center gap-1 rounded-lg bg-[#86D99F] py-1 text-[11px] font-extrabold text-[#0C0C0F] hover:bg-[#9ee5b4]"
                  >
                    <Copy className="h-3 w-3" /> 一键模拟跟单此高手
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Bottom 5-Tab GMGN Data Workbench */}
        <div className="gm-panel overflow-hidden rounded-xl">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#22242A] bg-[#131418] px-3 py-2 text-xs">
            <div className="flex flex-wrap items-center gap-1">
              {[
                { id: 'activity', label: `实时成交 (${terminal.recentActivity.length})` },
                { id: 'positions', label: `我的持仓 (${terminal.userOpenPositions.length})` },
                { id: 'traders', label: `顶级席位 & EA (${terminal.topTradersOnSymbol.length})` },
                { id: 'history', label: `历史报表 (${terminal.userClosedTrades.length})` },
                { id: 'callouts', label: `实仓观点 (${terminal.symbolCallouts.length})` },
              ].map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setBottomTab(t.id as typeof bottomTab)}
                  className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition ${
                    bottomTab === t.id
                      ? 'bg-[#252830] text-[#F0F5F5]'
                      : 'text-[#757E80] hover:text-[#C4CCCC]'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setBottomTab('callouts')}
              className="inline-flex items-center gap-1 rounded-md bg-[#F2C366]/15 px-2.5 py-1 text-[11px] font-bold text-[#F2C366] hover:bg-[#F2C366]/25"
            >
              <Megaphone className="h-3 w-3" /> 绑定仓位喊单
            </button>
          </div>

          <div className="max-h-[300px] overflow-auto">
            {bottomTab === 'activity' && (
              <table className="w-full min-w-[720px] border-collapse text-left text-[11px]">
                <thead className="sticky top-0 bg-[#111214] text-[10px] uppercase text-[#757E80]">
                  <tr className="border-b border-[#22242A]">
                    <th className="px-3 py-2">时间 (UTC)</th>
                    <th className="px-2 py-2">类型</th>
                    <th className="px-2 py-2 text-right">成交价</th>
                    <th className="px-2 py-2 text-right">手数</th>
                    <th className="px-2 py-2 text-right">名义金额</th>
                    <th className="px-2 py-2 text-right">点差成本</th>
                    <th className="px-3 py-2">交易员 / EA</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1C1E24] font-mono-num">
                  {terminal.recentActivity.map((a) => {
                    const isBuy = a.action === 'LONG' || a.action === 'CLOSE_SHORT';
                    return (
                      <tr key={a.activityId} className="hover:bg-[#1B1D22]">
                        <td className="px-3 py-1.5 text-[#757E80]">{fmtUtcTimestamp(a.timeUnix).slice(5)}</td>
                        <td className="px-2 py-1.5">
                          <span className={`font-bold ${isBuy ? 'text-[#86D99F]' : 'text-[#F26682]'}`}>
                            {a.action}
                          </span>
                        </td>
                        <td className="px-2 py-1.5 text-right text-[#F0F5F5]">{fmtPrice(a.price, m.symbol)}</td>
                        <td className="px-2 py-1.5 text-right text-[#C4CCCC]">{a.lots.toFixed(2)}</td>
                        <td className="px-2 py-1.5 text-right text-[#C4CCCC]">{fmtCompactUsd(a.notionalUsd)}</td>
                        <td className="px-2 py-1.5 text-right text-[#757E80]">{fmtUsd(a.spreadCostUsd)}</td>
                        <td className="px-3 py-1.5 font-sans">
                          <div className="flex items-center gap-1.5">
                            <span
                              className="h-2 w-2 rounded-full"
                              style={{ backgroundColor: a.avatarColor }}
                            />
                            <span className="font-semibold text-[#F0F5F5]">{a.traderHandle}</span>
                            <span className="rounded bg-[#23252C] px-1 text-[9px] text-[#C4CCCC]">
                              {a.traderBadge}
                            </span>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}

            {bottomTab === 'positions' && (
              <table className="w-full min-w-[780px] border-collapse text-left text-[11px]">
                <thead className="sticky top-0 bg-[#111214] text-[10px] uppercase text-[#757E80]">
                  <tr className="border-b border-[#22242A]">
                    <th className="px-3 py-2">仓位 / 来源</th>
                    <th className="px-2 py-2">方向/手数</th>
                    <th className="px-2 py-2 text-right">开仓价 / 现价</th>
                    <th className="px-2 py-2 text-right">SL / TP</th>
                    <th className="px-2 py-2 text-right">保证金</th>
                    <th className="px-2 py-2 text-right">浮盈 (ROM%)</th>
                    <th className="px-3 py-2 text-right">快捷操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1C1E24] font-mono-num">
                  {terminal.userOpenPositions.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-8 text-center font-sans text-xs text-[#757E80]">
                        当前品种暂无模拟持仓，请在右侧面板一键做多或做空体验真实 ECN 撮合。
                      </td>
                    </tr>
                  ) : (
                    terminal.userOpenPositions.map((p) => (
                      <tr key={p.positionId} className="hover:bg-[#1B1D22]">
                        <td className="px-3 py-2 font-sans">
                          <div className="font-mono-num font-bold text-[#F0F5F5]">{p.positionId}</div>
                          <div className="text-[10px] text-[#757E80]">{p.sourceTag} · {p.zeroOvernight ? '🛡️零过夜' : '常规'}</div>
                        </td>
                        <td className="px-2 py-2">
                          <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${p.side === 'LONG' ? 'gm-pill-green' : 'gm-pill-red'}`}>
                            {p.side} {p.lots.toFixed(2)}L
                          </span>
                        </td>
                        <td className="px-2 py-2 text-right text-[#F0F5F5]">
                          {fmtPrice(p.entryPrice, p.symbol)} → <span className="text-[#54ADFF]">{fmtPrice(p.currentPrice, p.symbol)}</span>
                        </td>
                        <td className="px-2 py-2 text-right text-[#757E80]">
                          {fmtPrice(p.stopLoss, p.symbol)} / {fmtPrice(p.takeProfit, p.symbol)}
                        </td>
                        <td className="px-2 py-2 text-right text-[#C4CCCC]">{fmtUsd(p.usedMargin)}</td>
                        <td className={`px-2 py-2 text-right font-bold ${p.floatingPnl >= 0 ? 'text-[#86D99F]' : 'text-[#F26682]'}`}>
                          {fmtUsd(p.floatingPnl, true)} ({fmtPct(p.returnOnMarginPct)})
                        </td>
                        <td className="px-3 py-2 text-right font-sans">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => void onClosePosition(p.positionId, 50)}
                              className="rounded bg-[#23252C] px-2 py-0.5 text-[10px] font-bold text-[#F2C366] hover:bg-[#323642]"
                            >
                              平50%
                            </button>
                            <button
                              type="button"
                              onClick={() => void onClosePosition(p.positionId, 100)}
                              className="rounded bg-[#F26682]/20 px-2 py-0.5 text-[10px] font-bold text-[#F26682] hover:bg-[#F26682] hover:text-[#0C0C0F]"
                            >
                              全平
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                onShareTradePnl({
                                  symbol: p.symbol,
                                  side: p.side,
                                  lots: p.lots,
                                  entryPrice: p.entryPrice,
                                  exitPrice: p.currentPrice,
                                  netPnl: p.floatingPnl,
                                  returnPct: p.returnOnMarginPct,
                                  zeroSwap: p.zeroOvernight,
                                })
                              }
                              className="rounded bg-[#F2C366]/15 p-1 text-[#F2C366] hover:bg-[#F2C366]/30"
                              title="生成炫耀 PnL 战报卡"
                            >
                              <Award className="h-3 w-3" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            )}

            {bottomTab === 'traders' && (
              <table className="w-full min-w-[780px] border-collapse text-left text-[11px]">
                <thead className="sticky top-0 bg-[#111214] text-[10px] uppercase text-[#757E80]">
                  <tr className="border-b border-[#22242A]">
                    <th className="px-3 py-2">聪明钱 / 官方 EA</th>
                    <th className="px-2 py-2 text-right">30日收益</th>
                    <th className="px-2 py-2 text-right">胜率 / PF</th>
                    <th className="px-2 py-2 text-right">已实现盈亏</th>
                    <th className="px-2 py-2 text-right">最大回撤</th>
                    <th className="px-2 py-2 text-right">粉丝数</th>
                    <th className="px-3 py-2 text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1C1E24] font-mono-num">
                  {terminal.topTradersOnSymbol.map((t) => (
                    <tr key={t.traderId} className="hover:bg-[#1B1D22]">
                      <td className="px-3 py-2 font-sans">
                        <div className="flex items-center gap-2">
                          <span
                            className="flex h-6 w-6 items-center justify-center rounded-full text-[9px] font-extrabold text-[#0C0C0F]"
                            style={{ backgroundColor: t.avatarColor }}
                          >
                            {t.initials}
                          </span>
                          <div>
                            <div className="font-bold text-[#F0F5F5]">{t.handle}</div>
                            <div className="text-[10px] text-[#757E80]">
                              {t.displayName} · {t.zeroOvernightCompliant ? '🛡️零过夜' : '波段'}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="px-2 py-2 text-right font-bold text-[#86D99F]">{fmtPct(t.return30dPct)}</td>
                      <td className="px-2 py-2 text-right text-[#F0F5F5]">
                        {t.winRatePct.toFixed(1)}% / <span className="text-[#54ADFF]">{t.profitFactor.toFixed(2)}</span>
                      </td>
                      <td className="px-2 py-2 text-right text-[#86D99F]">{fmtUsd(t.realizedPnlUsd, true)}</td>
                      <td className="px-2 py-2 text-right text-[#F26682]">-{t.maxDrawdownPct.toFixed(1)}%</td>
                      <td className="px-2 py-2 text-right text-[#C4CCCC]">{t.followersCount.toLocaleString()}</td>
                      <td className="px-3 py-2 text-right font-sans">
                        <button
                          type="button"
                          onClick={() => void onQuickCopyTrader(t.traderId)}
                          className="inline-flex items-center gap-1 rounded bg-[#86D99F]/15 px-2.5 py-1 text-[10.5px] font-bold text-[#86D99F] hover:bg-[#86D99F] hover:text-[#0C0C0F]"
                        >
                          <Copy className="h-3 w-3" /> 模拟跟单
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            {bottomTab === 'history' && (
              <table className="w-full min-w-[780px] border-collapse text-left text-[11px]">
                <thead className="sticky top-0 bg-[#111214] text-[10px] uppercase text-[#757E80]">
                  <tr className="border-b border-[#22242A]">
                    <th className="px-3 py-2">订单号 (点击定位K线)</th>
                    <th className="px-2 py-2">方向/手数</th>
                    <th className="px-2 py-2 text-right">开仓 → 平仓</th>
                    <th className="px-2 py-2 text-right">时长</th>
                    <th className="px-2 py-2 text-right">佣金 / 仓息</th>
                    <th className="px-2 py-2 text-right">净盈亏</th>
                    <th className="px-3 py-2 text-right">战报</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1C1E24] font-mono-num">
                  {terminal.userClosedTrades.map((t) => (
                    <tr
                      key={t.tradeId}
                      onClick={() => handleFocusClosedTrade(t)}
                      className="cursor-pointer hover:bg-[#1B1D22]"
                    >
                      <td className="px-3 py-2 text-[#C4CCCC]">
                        {t.tradeId} <span className="text-[10px] text-[#757E80]">({t.exitReason})</span>
                      </td>
                      <td className="px-2 py-2">
                        <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${t.side === 'LONG' ? 'gm-pill-green' : 'gm-pill-red'}`}>
                          {t.side} {t.lots}
                        </span>
                      </td>
                      <td className="px-2 py-2 text-right text-[#F0F5F5]">
                        {fmtPrice(t.entryPrice, t.symbol)} → {fmtPrice(t.exitPrice, t.symbol)}
                      </td>
                      <td className="px-2 py-2 text-right text-[#757E80]">{fmtHoldDuration(t.holdMinutes)}</td>
                      <td className="px-2 py-2 text-right text-[#757E80]">
                        {fmtUsd(t.commission)} / {fmtUsd(t.swap)}
                      </td>
                      <td className={`px-2 py-2 text-right font-bold ${t.netPnl >= 0 ? 'text-[#86D99F]' : 'text-[#F26682]'}`}>
                        {fmtUsd(t.netPnl, true)}
                      </td>
                      <td
                        className="px-3 py-2 text-right"
                        onClick={(e) => {
                          e.stopPropagation();
                          onShareTradePnl({
                            symbol: t.symbol,
                            side: t.side,
                            lots: t.lots,
                            entryPrice: t.entryPrice,
                            exitPrice: t.exitPrice,
                            netPnl: t.netPnl,
                            returnPct: t.returnPct,
                            zeroSwap: Math.abs(t.swap) < 0.01,
                          });
                        }}
                      >
                        <button
                          type="button"
                          className="rounded bg-[#F2C366]/15 px-2 py-0.5 font-sans text-[10px] font-bold text-[#F2C366] hover:bg-[#F2C366]/30"
                        >
                          晒单
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            {bottomTab === 'callouts' && (
              <div className="space-y-2.5 p-3">
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={calloutDraft}
                    onChange={(e) => setCalloutDraft(e.target.value)}
                    placeholder={`发布 ${m.symbol} 实盘模拟观点（自动绑定你的真实模拟持仓快照）...`}
                    className="flex-1 rounded-lg border border-[#2A2D36] bg-[#0C0C0F] px-3 py-1.5 text-xs text-[#F0F5F5] focus:border-[#86D99F] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={async () => {
                      if (!calloutDraft.trim()) return;
                      await onCreateCallout(
                        m.symbol,
                        activeSymbolPos?.side ?? (execTab === 'SELL' ? 'SHORT' : 'LONG'),
                        calloutDraft,
                        activeSymbolPos?.positionId,
                      );
                      setCalloutDraft('');
                    }}
                    className="inline-flex items-center gap-1 rounded-lg bg-[#86D99F] px-3 py-1.5 text-xs font-extrabold text-[#0C0C0F] hover:bg-[#9ee5b4]"
                  >
                    <Send className="h-3.5 w-3.5" /> 发喊单
                  </button>
                </div>

                {terminal.symbolCallouts.map((c) => (
                  <div key={c.calloutId} className="rounded-lg border border-[#23252C] bg-[#17181B] p-2.5 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-[#F0F5F5]">{c.handle}</span>
                      <span className={`font-mono-num text-[11px] font-bold ${c.currentPnlUsd >= 0 ? 'text-[#86D99F]' : 'text-[#F26682]'}`}>
                        {c.side} {c.lots}L @ {fmtPrice(c.entryPrice, c.symbol)} ({fmtUsd(c.currentPnlUsd, true)})
                      </span>
                    </div>
                    <p className="mt-1 text-[#C4CCCC]">{c.content}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ================= RIGHT: GMGN EXECUTION + 10-CELL CFD AUDIT PANEL ================= */}
      <div className="flex flex-col gap-3">
        {/* Momentum & Smart Money Flow Card */}
        <div className="gm-panel rounded-xl p-3">
          <div className="grid grid-cols-4 gap-1.5 text-center font-mono-num">
            {[
              { label: '5m', val: m.change5mPct },
              { label: '1h', val: m.change1hPct },
              { label: '6h', val: m.change6hPct },
              { label: '24h', val: m.change24hPct },
            ].map((cell) => (
              <div key={cell.label} className="rounded-lg bg-[#0C0C0F] py-1.5">
                <div className="text-[10px] text-[#757E80]">{cell.label}</div>
                <div className={`text-xs font-bold ${cell.val >= 0 ? 'text-[#86D99F]' : 'text-[#F26682]'}`}>
                  {fmtPct(cell.val)}
                </div>
              </div>
            ))}
          </div>

          <div className="font-mono-num mt-2.5 grid grid-cols-4 gap-1 border-t border-[#22242A] pt-2 text-[10.5px]">
            <div>
              <div className="text-[#757E80]">24h 模拟额</div>
              <div className="font-bold text-[#F0F5F5]">{fmtCompactUsd(m.vol24hUsd)}</div>
            </div>
            <div>
              <div className="text-[#757E80]">多单笔数</div>
              <div className="font-bold text-[#86D99F]">{m.buys24h}</div>
            </div>
            <div>
              <div className="text-[#757E80]">空单笔数</div>
              <div className="font-bold text-[#F26682]">{m.sells24h}</div>
            </div>
            <div className="text-right">
              <div className="text-[#757E80]">机构净流</div>
              <div className={`font-bold ${audit.smartMoneyNetLots >= 0 ? 'text-[#86D99F]' : 'text-[#F26682]'}`}>
                {audit.smartMoneyNetLots >= 0 ? '+' : ''}
                {audit.smartMoneyNetLots}L
              </div>
            </div>
          </div>
        </div>

        {/* GMGN Quick Buy / Sell / Partial-Close Execution Panel */}
        <div className="gm-panel rounded-xl p-3">
          {/* P1 / P2 / P3 Preset Selector */}
          <div className="mb-2.5 flex items-center justify-between">
            <div className="flex items-center gap-1 rounded-lg bg-[#0C0C0F] p-0.5">
              {(['P1', 'P2', 'P3'] as const).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => applyPreset(p)}
                  className={`font-mono-num rounded-md px-2.5 py-1 text-[11px] font-bold transition ${
                    preset === p
                      ? 'bg-[#282A32] text-[#86D99F]'
                      : 'text-[#757E80] hover:text-[#F0F5F5]'
                  }`}
                >
                  {p}
                </button>
              ))}
            </div>
            <span className="font-mono-num text-[10.5px] text-[#757E80]">
              可用 {fmtCompactUsd(paperAccount?.freeMargin ?? 100_000)} · {leverage}x
            </span>
          </div>

          {/* Buy / Sell / Close Tabs */}
          <div className="grid grid-cols-3 gap-1 rounded-lg bg-[#0C0C0F] p-1 text-xs font-bold">
            <button
              type="button"
              onClick={() => setExecTab('BUY')}
              className={`rounded-md py-1.5 transition ${
                execTab === 'BUY' ? 'bg-[#86D99F] text-[#0C0C0F]' : 'text-[#757E80] hover:text-[#F0F5F5]'
              }`}
            >
              做多 BUY
            </button>
            <button
              type="button"
              onClick={() => setExecTab('SELL')}
              className={`rounded-md py-1.5 transition ${
                execTab === 'SELL' ? 'bg-[#F26682] text-[#0C0C0F]' : 'text-[#757E80] hover:text-[#F0F5F5]'
              }`}
            >
              做空 SELL
            </button>
            <button
              type="button"
              onClick={() => setExecTab('CLOSE')}
              className={`rounded-md py-1.5 transition ${
                execTab === 'CLOSE' ? 'bg-[#F2C366] text-[#0C0C0F]' : 'text-[#757E80] hover:text-[#F0F5F5]'
              }`}
            >
              平仓 ({terminal.userOpenPositions.length})
            </button>
          </div>

          {execTab !== 'CLOSE' ? (
            <div className="mt-3 space-y-2.5">
              {/* Lot Input + Quick Chips */}
              <div>
                <div className="mb-1 flex justify-between text-[11px] text-[#757E80]">
                  <span>开仓手数 (Lots)</span>
                  <span className="font-mono-num text-[#C4CCCC]">
                    成交价 {fmtPrice(execTab === 'BUY' ? m.ask : m.bid, m.symbol)}
                  </span>
                </div>
                <div className="flex items-center rounded-lg border border-[#2A2D36] bg-[#0C0C0F] px-3 py-2">
                  <input
                    type="text"
                    value={lotsInput}
                    onChange={(e) => setLotsInput(e.target.value)}
                    className="font-mono-num w-full bg-transparent text-sm font-bold text-[#F0F5F5] focus:outline-none"
                  />
                  <span className="font-mono-num text-xs text-[#757E80]">LOTS</span>
                </div>
                <div className="mt-1.5 grid grid-cols-4 gap-1.5">
                  {['0.1', '0.5', '1.0', '2.0'].map((chip) => (
                    <button
                      key={chip}
                      type="button"
                      onClick={() => setLotsInput(chip)}
                      className={`font-mono-num rounded-md border py-1 text-[11px] font-bold transition ${
                        lotsInput === chip
                          ? 'border-[#86D99F]/60 bg-[#86D99F]/15 text-[#86D99F]'
                          : 'border-[#252830] bg-[#111214] text-[#C4CCCC] hover:border-[#3A3E4A]'
                      }`}
                    >
                      {chip}
                    </button>
                  ))}
                </div>
              </div>

              {/* Optional SL / TP */}
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block text-[10px] text-[#757E80]">止损 SL (可选)</label>
                  <input
                    type="text"
                    value={slInput}
                    onChange={(e) => setSlInput(e.target.value)}
                    placeholder="自动 / 留空"
                    className="font-mono-num w-full rounded-lg border border-[#262932] bg-[#0C0C0F] px-2.5 py-1.5 text-xs text-[#F26682] focus:border-[#F26682] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[10px] text-[#757E80]">止盈 TP (可选)</label>
                  <input
                    type="text"
                    value={tpInput}
                    onChange={(e) => setTpInput(e.target.value)}
                    placeholder="自动 / 留空"
                    className="font-mono-num w-full rounded-lg border border-[#262932] bg-[#0C0C0F] px-2.5 py-1.5 text-xs text-[#86D99F] focus:border-[#86D99F] focus:outline-none"
                  />
                </div>
              </div>

              {/* Zero-Overnight Protection Toggle (Killer CFD Feature) */}
              <button
                type="button"
                onClick={() => setZeroOvernight((v) => !v)}
                className={`flex w-full items-center justify-between rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition ${
                  zeroOvernight
                    ? 'border-[#86D99F]/45 bg-[#86D99F]/10 text-[#86D99F]'
                    : 'border-[#2A2D36] bg-[#111214] text-[#757E80]'
                }`}
              >
                <span className="inline-flex items-center gap-1.5">
                  <ShieldCheck className="h-3.5 w-3.5" />
                  零过夜护盾 (21:30 UTC 自动免息平仓)
                </span>
                <span className="font-mono-num text-[10px]">{zeroOvernight ? 'ON' : 'OFF'}</span>
              </button>

              {/* Full-Width GMGN Execution CTA */}
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleSubmitOrder()}
                className={`flex w-full items-center justify-center gap-1.5 rounded-lg py-2.5 text-xs font-extrabold text-[#0C0C0F] transition disabled:opacity-50 ${
                  execTab === 'BUY'
                    ? 'bg-[#86D99F] hover:bg-[#9de5b3]'
                    : 'bg-[#F26682] hover:bg-[#f68097]'
                }`}
              >
                <Zap className="h-4 w-4" />
                {submitting
                  ? 'ECN 模拟撮合中...'
                  : `${execTab === 'BUY' ? '极速模拟做多' : '极速模拟做空'} ${m.symbol} (${parsedLots} Lot)`}
              </button>

              {/* CFD Contract & Margin Calculator Row */}
              <div className="font-mono-num space-y-1 border-t border-[#22242A] pt-2 text-[10.5px] text-[#757E80]">
                <div className="flex justify-between">
                  <span>合约总量 / 点值</span>
                  <span className="text-[#F0F5F5]">
                    {(parsedLots * m.contractSize).toLocaleString()} · ${(parsedLots * m.pipValuePerLotUsd).toFixed(2)}/pt
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>所需保证金 ({leverage}x)</span>
                  <span className="font-bold text-[#F2C366]">{fmtUsd(estMargin)}</span>
                </div>
                <div className="flex justify-between">
                  <span>预估点差 / 佣金</span>
                  <span className="text-[#86D99F]">
                    {fmtUsd(estSpreadCost)} · {fmtUsd(3.5 * parsedLots)}
                  </span>
                </div>
              </div>
            </div>
          ) : (
            /* Partial Close Panel (GMGN 10% / 25% / 50% / 100% exact interaction) */
            <div className="mt-3 space-y-2.5">
              {!activeSymbolPos ? (
                <div className="rounded-lg bg-[#0C0C0F] p-4 text-center text-xs text-[#757E80]">
                  当前在 {m.symbol} 无持仓可平
                </div>
              ) : (
                <>
                  <div className="rounded-lg border border-[#252830] bg-[#0C0C0F] p-2.5 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-[#F0F5F5]">
                        {activeSymbolPos.side} {activeSymbolPos.lots.toFixed(2)} Lots
                      </span>
                      <span
                        className={`font-mono-num font-extrabold ${
                          activeSymbolPos.floatingPnl >= 0 ? 'text-[#86D99F]' : 'text-[#F26682]'
                        }`}
                      >
                        {fmtUsd(activeSymbolPos.floatingPnl, true)}
                      </span>
                    </div>
                    <div className="font-mono-num mt-1 text-[10.5px] text-[#757E80]">
                      开仓 {fmtPrice(activeSymbolPos.entryPrice, m.symbol)} → 现价{' '}
                      {fmtPrice(activeSymbolPos.currentPrice, m.symbol)}
                    </div>
                  </div>

                  <div className="grid grid-cols-4 gap-1.5">
                    {[10, 25, 50, 100].map((pct) => (
                      <button
                        key={pct}
                        type="button"
                        onClick={() => void onClosePosition(activeSymbolPos.positionId, pct)}
                        className="font-mono-num rounded-lg border border-[#F26682]/40 bg-[#F26682]/14 py-2 text-xs font-extrabold text-[#F26682] transition hover:bg-[#F26682] hover:text-[#0C0C0F]"
                      >
                        {pct}%
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}
        </div>

        {/* 10-Cell CFD Trading Environment & Risk Audit Matrix (Exact GMGN Audit Grid Mapping) */}
        <div className="gm-panel rounded-xl p-3">
          <div className="mb-2 flex items-center justify-between text-xs">
            <span className="font-bold text-[#F0F5F5]">CFD 交易环境与风控安检</span>
            <span className="gm-pill-green rounded px-1.5 py-0.5 text-[10px] font-bold">伦敦直连</span>
          </div>

          <div className="font-mono-num grid grid-cols-2 gap-1.5 text-[11px]">
            <div className="rounded-lg bg-[#0C0C0F] p-2">
              <div className="text-[10px] text-[#757E80]">实时点差</div>
              <div className={audit.spreadHealthy ? 'font-bold text-[#86D99F]' : 'font-bold text-[#F26682]'}>
                {audit.spreadPts} pts {audit.spreadHealthy ? '✓' : '⚠️'}
              </div>
            </div>
            <div className="rounded-lg bg-[#0C0C0F] p-2">
              <div className="text-[10px] text-[#757E80]">多空拥挤度</div>
              <div className={audit.longCrowdingPct > 75 ? 'font-bold text-[#F26682]' : 'font-bold text-[#F0F5F5]'}>
                多头 {audit.longCrowdingPct}%
              </div>
            </div>
            <div className="rounded-lg bg-[#0C0C0F] p-2">
              <div className="text-[10px] text-[#757E80]">官方 EA 共振</div>
              <div className="truncate font-sans font-bold text-[#86D99F]">{audit.eaResonanceLabel}</div>
            </div>
            <div className="rounded-lg bg-[#0C0C0F] p-2">
              <div className="text-[10px] text-[#757E80]">日内波幅 ADR</div>
              <div className={audit.adrUsedPct > 110 ? 'font-bold text-[#F26682]' : 'font-bold text-[#F2C366]'}>
                已走 {audit.adrUsedPct}%
              </div>
            </div>
            <div className="rounded-lg bg-[#0C0C0F] p-2">
              <div className="text-[10px] text-[#757E80]">宏观数据雷区</div>
              <div className={`truncate font-sans font-bold ${audit.macroSafe ? 'text-[#86D99F]' : 'text-[#F2C366]'}`}>
                {audit.macroSafe ? '✓ ' : ''}
                {audit.macroRiskLabel}
              </div>
            </div>
            <div className="rounded-lg bg-[#0C0C0F] p-2">
              <div className="text-[10px] text-[#757E80]">过夜仓息 (1 Lot)</div>
              <div className="font-bold text-[#F2C366]">
                多 {audit.overnightSwapLong} / 空 {audit.overnightSwapShort}
              </div>
            </div>
          </div>

          {/* 3 Iconic Bottom Green Verification Shields (Maps Mint/Blacklist/LP Burn) */}
          <div className="mt-2.5 grid grid-cols-3 gap-1.5 border-t border-[#22242A] pt-2.5 text-center text-[10px] font-bold">
            <div className="gm-pill-green flex items-center justify-center gap-1 rounded py-1">
              <CheckCircle2 className="h-3 w-3" /> 伦敦报价
            </div>
            <div className="gm-pill-green flex items-center justify-center gap-1 rounded py-1">
              <CheckCircle2 className="h-3 w-3" /> 真实滑点
            </div>
            <div className="gm-pill-green flex items-center justify-center gap-1 rounded py-1">
              <ShieldCheck className="h-3 w-3" /> 零过夜
            </div>
          </div>

          {/* Collapsible Contract Specs */}
          <button
            type="button"
            onClick={() => setSpecsOpen((v) => !v)}
            className="mt-2.5 flex w-full items-center justify-between border-t border-[#22242A] pt-2 text-[11px] font-semibold text-[#C4CCCC] hover:text-white"
          >
            <span>合约规格与保证金参数</span>
            {specsOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </button>
          {specsOpen && (
            <div className="font-mono-num mt-2 space-y-1 text-[10.5px] text-[#757E80]">
              <div className="flex justify-between">
                <span>标准合约大小</span>
                <span className="text-[#F0F5F5]">{m.contractSize.toLocaleString()}</span>
              </div>
              <div className="flex justify-between">
                <span>最小跳动 Tick</span>
                <span className="text-[#F0F5F5]">{m.tickSize}</span>
              </div>
              <div className="flex justify-between">
                <span>今日高 / 低</span>
                <span className="text-[#F0F5F5]">
                  {fmtPrice(m.dayHigh, m.symbol)} / {fmtPrice(m.dayLow, m.symbol)}
                </span>
              </div>
              <div className="flex justify-between">
                <span>强平线 Stop-Out</span>
                <span className="text-[#F26682]">50% 保证金水平</span>
              </div>
              {!audit.macroSafe && (
                <div className="mt-1 flex items-center gap-1 rounded bg-[#F2C366]/10 px-2 py-1 font-sans text-[#F2C366]">
                  <AlertTriangle className="h-3 w-3 shrink-0" />
                  高危数据前建议减小手数或收紧止损
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
