import React from 'react';
import { fmtCompactUsd, fmtNum, fmtPct, pnlClass } from '../../../lib/format';
import type { CfdMarketTickerDto } from '../../../types/arena';

/**
 * Price change over several windows plus the platform's own 24h flow on the symbol. The flow counts
 * executions inside this platform (published strategy accounts and paper accounts); it is NOT the market's
 * exchange volume and is labelled accordingly. Every counter may legitimately be 0.
 */
export const MarketStatsCard: React.FC<{ market: CfdMarketTickerDto }> = ({ market: m }) => {
  const changes: Array<[string, number]> = [
    ['5 分钟', m.change5mPct],
    ['1 小时', m.change1hPct],
    ['6 小时', m.change6hPct],
    ['24 小时', m.change24hPct],
  ];
  const flow: Array<{ label: string; value: string; title: string }> = [
    { label: '成交额', value: fmtCompactUsd(m.vol24hUsd), title: '过去 24 小时平台内成交的名义金额（美元）' },
    { label: '买入', value: `${fmtNum(m.buys24h)} 笔`, title: '过去 24 小时平台内的买入成交笔数' },
    { label: '卖出', value: `${fmtNum(m.sells24h)} 笔`, title: '过去 24 小时平台内的卖出成交笔数' },
    { label: '正在查看', value: fmtNum(m.onlineViewers), title: '最近一分钟内查看该品种的访客数（服务端统计）' },
  ];

  return (
    <section className="tx-panel rounded-xl p-3" aria-label="涨跌幅与平台成交">
      <div className="font-mono-num grid grid-cols-4 gap-1.5 text-center">
        {changes.map(([label, value]) => (
          <div key={label} className="rounded-lg bg-[#0C0C0F] py-1.5">
            <div className="font-sans text-[10px] text-[#757E80]">{label}</div>
            <div className={`text-xs font-bold ${pnlClass(value)}`}>{fmtPct(value)}</div>
          </div>
        ))}
      </div>

      <div className="mt-2.5 border-t border-[#22242A] pt-2">
        <div className="mb-1 text-[10px] font-semibold text-[#757E80]">平台内成交 · 24 小时</div>
        <div className="font-mono-num grid grid-cols-4 gap-1 text-[10.5px]">
          {flow.map((cell) => (
            <div key={cell.label} title={cell.title}>
              <div className="font-sans text-[#757E80]">{cell.label}</div>
              <div className="font-bold text-[#F0F5F5]">{cell.value}</div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
};
