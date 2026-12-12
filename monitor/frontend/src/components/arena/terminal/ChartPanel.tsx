import React, { useCallback, useMemo, useState } from 'react';
import { Copy, X } from 'lucide-react';
import { fmtLots, fmtNum, fmtPrice, fmtUsd, fmtUtcTimestamp, pnlClass } from '../../../lib/format';
import type { PaperPositionDto, SmartMoneyAvatarMarkerDto } from '../../../types/arena';
import type { OhlcBarDto } from '../../../types/quant';
import { EmptyState, ErrorNotice, LoadingBlock } from '../../ui/QueryState';
import { cleanOhlc, countFills, groupFillMarkers, placeFills, positionPriceLines, type PlacedFill } from './chartModel';
import { TerminalChart } from './TerminalChart';
import {
  FILL_GROUP_LABELS,
  fillSideMeta,
  TIMEFRAMES,
  traderBadgeLabel,
  type ChartFocus,
  type FillGroup,
} from './terminalUtils';

interface ChartPanelProps {
  symbol: string;
  timeframe: string;
  onTimeframeChange: (tf: string) => void;
  /** undefined = the terminal payload of this symbol / timeframe is not loaded (yet). */
  bars: readonly OhlcBarDto[] | undefined;
  fills: readonly SmartMoneyAvatarMarkerDto[] | undefined;
  /** The viewer's open positions on this symbol, drawn as entry / SL / TP lines. */
  positions: readonly PaperPositionDto[];
  digits: number | undefined;
  tickSize: number | undefined;
  /** Request error while there is no data to show. */
  error: unknown;
  onRetry: () => void;
  focus: ChartFocus | null;
  /** undefined when copy trading is disabled. */
  onCopyTrader?: (traderId: string) => void;
}

const GROUPS: FillGroup[] = ['self', 'strategy', 'others'];
const GROUP_STYLE: Record<FillGroup, { on: string; dot: string; title: string }> = {
  self: { on: 'tx-pill-blue', dot: 'bg-[#54ADFF]', title: '你自己的模拟盘成交，以及当前持仓的开仓 / 止损 / 止盈线' },
  strategy: { on: 'tx-pill-green', dot: 'bg-[#86D99F]', title: '已发布策略账户的成交（账户类型见“交易者”列表）' },
  others: { on: 'tx-pill-yellow', dot: 'bg-[#F2C366]', title: '公开资料的模拟盘用户的成交' },
};
const EMPTY_BARS: OhlcBarDto[] = [];
const MAX_LISTED_FILLS = 8;

export const ChartPanel: React.FC<ChartPanelProps> = ({
  symbol,
  timeframe,
  onTimeframeChange,
  bars,
  fills,
  positions,
  digits,
  tickSize,
  error,
  onRetry,
  focus,
  onCopyTrader,
}) => {
  const [overlays, setOverlays] = useState<Record<FillGroup, boolean>>({ self: true, strategy: true, others: true });
  const [pinned, setPinned] = useState<{ key: string; time: number } | null>(null);
  const dataKey = `${symbol}|${timeframe}`;

  const cleanBars = useMemo(() => (bars ? cleanOhlc(bars) : EMPTY_BARS), [bars]);
  const barTimes = useMemo(() => cleanBars.map((b) => b.time), [cleanBars]);
  const placed = useMemo(() => placeFills(fills ?? [], barTimes), [fills, barTimes]);
  const counts = useMemo(() => countFills(placed), [placed]);
  const visible = useMemo(() => placed.filter((p) => overlays[p.group]), [placed, overlays]);
  const markers = useMemo(() => groupFillMarkers(visible), [visible]);
  const priceLines = useMemo(() => (overlays.self ? positionPriceLines(positions) : []), [positions, overlays.self]);

  const handleBarClick = useCallback(
    (time: number | null) => setPinned(time === null ? null : { key: dataKey, time }),
    [dataKey],
  );
  // A selection belongs to one data set: a new symbol / timeframe drops it.
  const pinnedFills = pinned && pinned.key === dataKey ? visible.filter((p) => p.barTime === pinned.time) : [];

  return (
    <section className="tx-panel overflow-hidden rounded-xl" aria-label={`${symbol} K 线图`}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#22242A] bg-[#131418] px-3 py-2">
        <div role="group" aria-label="K 线周期" className="flex flex-wrap items-center gap-1">
          {TIMEFRAMES.map((tf) => (
            <button
              key={tf}
              type="button"
              aria-pressed={timeframe === tf}
              onClick={() => onTimeframeChange(tf)}
              className={`font-mono-num rounded px-2 py-0.5 text-[11px] font-bold transition ${
                timeframe === tf ? 'bg-[#282A32] text-[#86D99F]' : 'text-[#757E80] hover:text-[#F0F5F5]'
              }`}
            >
              {tf}
            </button>
          ))}
        </div>

        <div role="group" aria-label="图表成交标记" className="flex flex-wrap items-center gap-1.5 text-[10.5px]">
          {GROUPS.map((g) => (
            <button
              key={g}
              type="button"
              aria-pressed={overlays[g]}
              title={GROUP_STYLE[g].title}
              onClick={() => setOverlays((o) => ({ ...o, [g]: !o[g] }))}
              className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-semibold transition ${
                overlays[g] ? GROUP_STYLE[g].on : 'bg-[#1A1B1F] text-[#757E80] hover:text-[#C4CCCC]'
              }`}
            >
              <span className={`h-1.5 w-1.5 rounded-full ${GROUP_STYLE[g].dot}`} />
              {FILL_GROUP_LABELS[g]}
              <span className="font-mono-num">{counts[g]}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="relative bg-[#0C0C0F]">
        <TerminalChart
          dataKey={dataKey}
          bars={cleanBars}
          digits={digits}
          tickSize={tickSize}
          markers={markers}
          priceLines={priceLines}
          focus={focus}
          onBarClick={handleBarClick}
        />

        {bars === undefined && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-[#0C0C0F]/85 p-4">
            {error ? (
              <ErrorNotice compact title="K 线加载失败" error={error} onRetry={onRetry} />
            ) : (
              <LoadingBlock label={`正在加载 ${symbol} ${timeframe} K 线…`} />
            )}
          </div>
        )}
        {bars !== undefined && cleanBars.length === 0 && (
          <div className="absolute inset-0 z-10 flex items-center justify-center">
            <EmptyState title="暂无 K 线数据" description={`服务端暂未提供 ${symbol} 在 ${timeframe} 周期的 K 线。`} />
          </div>
        )}

        {pinned && pinnedFills.length > 0 && (
          <FillDetailsCard
            time={pinned.time}
            fills={pinnedFills}
            digits={digits}
            onClose={() => setPinned(null)}
            onCopyTrader={onCopyTrader}
          />
        )}
      </div>

      <p className="border-t border-[#22242A] px-3 py-1.5 text-[10px] text-[#5D6466]">
        时间为 UTC · 标记来自已发布策略、公开资料用户以及你自己的成交 · 点击 K 线查看该根 K 线上的成交
      </p>
    </section>
  );
};

interface FillDetailsCardProps {
  time: number;
  fills: PlacedFill[];
  digits: number | undefined;
  onClose: () => void;
  onCopyTrader?: (traderId: string) => void;
}

const FillDetailsCard: React.FC<FillDetailsCardProps> = ({ time, fills, digits, onClose, onCopyTrader }) => {
  const newestFirst = [...fills].reverse();
  const shown = newestFirst.slice(0, MAX_LISTED_FILLS);
  return (
    <div
      role="region"
      aria-label="该根 K 线上的成交"
      className="absolute top-3 left-3 z-20 w-72 max-w-[calc(100%-24px)] rounded-xl border border-[#323642] bg-[#1A1B1F]/95 p-3 text-xs shadow-2xl backdrop-blur"
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="font-bold text-[#F0F5F5]">本根 K 线的成交（{fills.length}）</div>
          <div className="font-mono-num text-[10px] text-[#757E80]">{fmtUtcTimestamp(time)} UTC</div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭成交详情"
          className="rounded-full p-1 text-[#757E80] transition hover:bg-[#23252B] hover:text-[#F0F5F5]"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <ul className="mt-2 max-h-[300px] space-y-1.5 overflow-y-auto">
        {shown.map(({ fill, group }) => {
          const side = fillSideMeta(fill.side);
          const isClose = (fill.side ?? '').toUpperCase() === 'CLOSE';
          return (
            <li key={fill.markerId} className="rounded-lg bg-[#0C0C0F] p-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[9px] font-extrabold text-[#0C0C0F]"
                    style={{ backgroundColor: fill.avatarColor || '#757E80' }}
                  >
                    {fill.initials}
                  </span>
                  <span className="truncate font-bold text-[#F0F5F5]">{group === 'self' ? '我' : fill.handle}</span>
                  {fill.badge && group !== 'self' && (
                    <span className="shrink-0 rounded bg-[#23252B] px-1 text-[9px] text-[#C4CCCC]">
                      {traderBadgeLabel(fill.badge)}
                    </span>
                  )}
                </div>
                <span className={`font-mono-num shrink-0 text-[10.5px] font-bold ${side.className}`}>
                  {side.label} {fmtLots(fill.lots)} 手
                </span>
              </div>
              <div className="font-mono-num mt-1 flex justify-between gap-2 text-[10.5px] text-[#C4CCCC]">
                <span>成交价 {fmtPrice(fill.price, digits)}</span>
                {isClose ? (
                  <span className={pnlClass(fill.pnlUsd)} title="该笔平仓的已实现盈亏">
                    {fmtUsd(fill.pnlUsd, true)}
                  </span>
                ) : (
                  <span className="text-[#757E80]" title="该交易者的历史胜率">
                    胜率 {fmtNum(fill.winRatePct, 1)}%
                  </span>
                )}
              </div>
              {fill.note && <p className="mt-1 text-[10.5px] break-words text-[#757E80]">{fill.note}</p>}
              {onCopyTrader && group !== 'self' && fill.traderId && (
                <button
                  type="button"
                  onClick={() => onCopyTrader(fill.traderId)}
                  className="mt-1.5 inline-flex items-center gap-1 rounded bg-[#86D99F]/15 px-2 py-0.5 text-[10.5px] font-bold text-[#86D99F] transition hover:bg-[#86D99F] hover:text-[#0C0C0F]"
                >
                  <Copy className="h-3 w-3" /> 跟单
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {newestFirst.length > shown.length && (
        <div className="mt-1.5 text-[10px] text-[#757E80]">另有 {newestFirst.length - shown.length} 笔未列出</div>
      )}
    </div>
  );
};
