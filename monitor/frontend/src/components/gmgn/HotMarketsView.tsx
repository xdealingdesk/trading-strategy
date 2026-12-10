import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Flame,
  ShieldCheck,
  Zap,
} from 'lucide-react';
import type { CfdMarketTickerDto } from '../../types/arena';
import { fmtCompactUsd, fmtPct, fmtPrice } from '../../lib/format';
import { SparklineSvg } from '../SparklineSvg';

type SortField = 'vol24hUsd' | 'change24hPct' | 'change1hPct' | 'change5mPct' | 'tx24h' | 'onlineViewers';

interface HotMarketsViewProps {
  markets: CfdMarketTickerDto[];
  category: string;
  onCategoryChange: (cat: string) => void;
  onOpenSymbol: (symbol: string) => void;
  onQuickOrder: (symbol: string, side: 'LONG' | 'SHORT', lots: number, preset: string) => void;
}

const CATEGORIES = [
  { id: 'ALL', label: '全市场' },
  { id: 'METALS', label: '贵金属' },
  { id: 'INDICES', label: '美股指数' },
  { id: 'FOREX', label: '外汇' },
  { id: 'ENERGY', label: '原油' },
  { id: 'CRYPTO', label: '加密CFD' },
];

export const HotMarketsView: React.FC<HotMarketsViewProps> = ({
  markets,
  category,
  onCategoryChange,
  onOpenSymbol,
  onQuickOrder,
}) => {
  const [sortBy, setSortBy] = useState<SortField>('vol24hUsd');
  const [desc, setDesc] = useState(true);
  const [quickLots, setQuickLots] = useState('0.5');

  const lots = Math.max(0.01, Math.min(20, parseFloat(quickLots) || 0.5));

  const sorted = useMemo(() => {
    return [...markets].sort((a, b) => (desc ? b[sortBy] - a[sortBy] : a[sortBy] - b[sortBy]));
  }, [markets, sortBy, desc]);

  const toggleSort = (field: SortField) => {
    if (sortBy === field) setDesc((d) => !d);
    else {
      setSortBy(field);
      setDesc(true);
    }
  };

  const sortIcon = (field: SortField) => {
    if (sortBy !== field) return <ArrowUpDown className="ml-0.5 inline h-3 w-3 opacity-35" />;
    return desc ? (
      <ArrowDown className="ml-0.5 inline h-3 w-3 text-[#86D99F]" />
    ) : (
      <ArrowUp className="ml-0.5 inline h-3 w-3 text-[#86D99F]" />
    );
  };

  return (
    <div className="gm-panel overflow-hidden rounded-xl">
      {/* Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#23252C] px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 pr-2">
            <Flame className="h-4 w-4 text-[#F2C366]" />
            <h2 className="text-sm font-extrabold text-[#F0F5F5]">热门 CFD 排行榜</h2>
          </div>
          {CATEGORIES.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => onCategoryChange(c.id)}
              className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold transition ${
                category === c.id
                  ? 'bg-[#282A32] text-[#F0F5F5] ring-1 ring-[#86D99F]/40'
                  : 'bg-[#111214] text-[#757E80] hover:text-[#C4CCCC]'
              }`}
            >
              {c.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2 text-xs">
          <span className="text-[11px] text-[#757E80]">快捷模拟手数</span>
          <div className="flex items-center gap-1 rounded-lg border border-[#2A2D36] bg-[#0C0C0F] px-2 py-1">
            <Zap className="h-3.5 w-3.5 text-[#86D99F]" />
            <input
              type="text"
              value={quickLots}
              onChange={(e) => setQuickLots(e.target.value)}
              className="font-mono-num w-11 bg-transparent text-right text-xs font-bold text-[#F0F5F5] focus:outline-none"
            />
            <span className="text-[10px] text-[#757E80]">Lot</span>
          </div>
        </div>
      </div>

      {/* Dense GMGN Table */}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[1120px] border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-[#23252C] bg-[#111214] text-[10.5px] font-semibold uppercase tracking-wider text-[#757E80]">
              <th className="px-3.5 py-2.5">品种 / 时段状态</th>
              <th className="px-2.5 py-2.5 text-right">买价 / 卖价 (点差)</th>
              <th onClick={() => toggleSort('change5mPct')} className="cursor-pointer px-2.5 py-2.5 text-right hover:text-white">
                5m{sortIcon('change5mPct')}
              </th>
              <th onClick={() => toggleSort('change1hPct')} className="cursor-pointer px-2.5 py-2.5 text-right hover:text-white">
                1H{sortIcon('change1hPct')}
              </th>
              <th onClick={() => toggleSort('change24hPct')} className="cursor-pointer px-2.5 py-2.5 text-right hover:text-white">
                24H{sortIcon('change24hPct')}
              </th>
              <th className="px-2.5 py-2.5 text-right">走势</th>
              <th onClick={() => toggleSort('vol24hUsd')} className="cursor-pointer px-2.5 py-2.5 text-right hover:text-white">
                24h 模拟成交额{sortIcon('vol24hUsd')}
              </th>
              <th onClick={() => toggleSort('tx24h')} className="cursor-pointer px-2.5 py-2.5 text-right hover:text-white">
                多/空单比{sortIcon('tx24h')}
              </th>
              <th onClick={() => toggleSort('onlineViewers')} className="cursor-pointer px-2.5 py-2.5 text-right hover:text-white">
                盯盘人数{sortIcon('onlineViewers')}
              </th>
              <th className="px-2.5 py-2.5">CFD 环境安检</th>
              <th className="sticky right-0 bg-[#111214] px-3.5 py-2.5 text-right">闪电下单</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#1E2027]">
            {sorted.map((m, idx) => (
              <tr
                key={m.symbol}
                onClick={() => onOpenSymbol(m.symbol)}
                className="cursor-pointer transition hover:bg-[#1C1E23]"
              >
                <td className="px-3.5 py-2.5">
                  <div className="flex items-center gap-2.5">
                    <span className="font-mono-num w-4 text-[11px] font-bold text-[#757E80]">
                      {idx + 1}
                    </span>
                    <div>
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono-num text-xs font-extrabold text-[#F0F5F5]">
                          {m.symbol}
                        </span>
                        <span className="rounded bg-[#23252C] px-1.5 py-0.2 text-[9.5px] text-[#C4CCCC]">
                          {m.category}
                        </span>
                        <span className="gm-pill-blue rounded px-1.5 py-0.2 text-[9.5px] font-semibold">
                          {m.audit.sessionQuality.split('·')[0]}
                        </span>
                      </div>
                      <div className="mt-0.5 text-[10.5px] text-[#757E80]">
                        {m.displayName} · {m.audit.eaResonanceLabel}
                      </div>
                    </div>
                  </div>
                </td>

                <td className="font-mono-num px-2.5 py-2.5 text-right">
                  <div className="font-bold text-[#F0F5F5]">
                    {fmtPrice(m.bid, m.symbol)} / {fmtPrice(m.ask, m.symbol)}
                  </div>
                  <div className="text-[10px] text-[#86D99F]">点差 {m.spreadPts} pts</div>
                </td>

                {[m.change5mPct, m.change1hPct, m.change24hPct].map((val, cIdx) => (
                  <td
                    key={cIdx}
                    className={`font-mono-num px-2.5 py-2.5 text-right font-bold ${
                      val >= 0 ? 'text-[#86D99F]' : 'text-[#F26682]'
                    }`}
                  >
                    {fmtPct(val)}
                  </td>
                ))}

                <td className="px-2.5 py-2.5">
                  <div className="flex justify-end">
                    <SparklineSvg data={m.sparkline} positive={m.change24hPct >= 0} width={86} height={24} />
                  </div>
                </td>

                <td className="font-mono-num px-2.5 py-2.5 text-right font-bold text-[#F0F5F5]">
                  {fmtCompactUsd(m.vol24hUsd)}
                </td>

                <td className="font-mono-num px-2.5 py-2.5 text-right">
                  <div className="flex items-center justify-end gap-1 text-[10.5px]">
                    <span className="text-[#86D99F]">{m.buys24h}</span>
                    <span className="text-[#5D6466]">/</span>
                    <span className="text-[#F26682]">{m.sells24h}</span>
                  </div>
                  <div className="mt-1 ml-auto flex h-1.5 w-20 overflow-hidden rounded-full bg-[#23252C]">
                    <div className="bg-[#86D99F]" style={{ width: `${m.longRatioPct}%` }} />
                    <div className="bg-[#F26682]" style={{ width: `${100 - m.longRatioPct}%` }} />
                  </div>
                </td>

                <td className="font-mono-num px-2.5 py-2.5 text-right text-[#C4CCCC]">
                  <div>👁 {m.onlineViewers}</div>
                  <div className="text-[10px] text-[#757E80]">{m.activeTradersCount} 持仓</div>
                </td>

                <td className="px-2.5 py-2.5">
                  <div className="font-mono-num flex flex-wrap gap-1 text-[9.5px]">
                    <span
                      className={`rounded px-1.5 py-0.5 ${
                        m.audit.smartMoneyNetLots >= 0 ? 'gm-pill-green' : 'gm-pill-red'
                      }`}
                    >
                      SM {m.audit.smartMoneyNetLots >= 0 ? '+' : ''}
                      {m.audit.smartMoneyNetLots}L
                    </span>
                    <span className="gm-pill-yellow rounded px-1.5 py-0.5">ADR {m.audit.adrUsedPct}%</span>
                    {m.audit.macroSafe ? (
                      <span className="gm-pill-green inline-flex items-center gap-0.5 rounded px-1.5 py-0.5">
                        <ShieldCheck className="h-2.5 w-2.5" /> 零过夜
                      </span>
                    ) : (
                      <span className="gm-pill-red inline-flex items-center gap-0.5 rounded px-1.5 py-0.5">
                        <AlertTriangle className="h-2.5 w-2.5" /> 事件警戒
                      </span>
                    )}
                  </div>
                </td>

                <td
                  className="sticky right-0 bg-[#15161A]/95 px-3.5 py-2.5 text-right"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="inline-flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => onQuickOrder(m.symbol, 'LONG', lots, 'P1')}
                      className="inline-flex items-center gap-0.5 rounded-md bg-[#86D99F]/18 px-2.5 py-1 text-[11px] font-extrabold text-[#86D99F] transition hover:bg-[#86D99F] hover:text-[#0C0C0F]"
                    >
                      <Zap className="h-3 w-3" /> 做多
                    </button>
                    <button
                      type="button"
                      onClick={() => onQuickOrder(m.symbol, 'SHORT', lots, 'P1')}
                      className="inline-flex items-center gap-0.5 rounded-md bg-[#F26682]/18 px-2.5 py-1 text-[11px] font-extrabold text-[#F26682] transition hover:bg-[#F26682] hover:text-[#0C0C0F]"
                    >
                      <Zap className="h-3 w-3" /> 做空
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};
