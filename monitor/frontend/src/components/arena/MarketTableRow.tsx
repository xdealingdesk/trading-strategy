import React from 'react';
import { estimateMarginUsd, usdPerPoint } from '../../lib/contract';
import { fmtCompactUsd, fmtNum, fmtPct, fmtPrice, fmtUsd, pnlClass } from '../../lib/format';
import { categoryLabel } from '../../lib/marketMeta';
import type { CfdMarketTickerDto } from '../../types/arena';
import { useWorkspace } from '../../workspace/WorkspaceContext';
import { MarketQuoteBadges } from '../ui/MarketBadges';
import { SparklineSvg } from '../ui/SparklineSvg';
import { AuditChips } from './AuditChips';
import { PLATFORM_FLOW_TITLE, spreadText, spreadTitle } from './auditText';
import { QuickOrderButtons } from './QuickOrderControls';
import type { QuickOrderSettings } from './useQuickOrderSettings';

interface MarketTableRowProps {
  market: CfdMarketTickerDto;
  rank: number;
  settings: QuickOrderSettings;
  /** Leverage of the user's paper account; null = signed out / not loaded (100x reference is shown). */
  leverage: number | null;
}

const TD = 'px-2 py-2.5 align-top';

/** One market of the CFD market table. Clicking the row opens the symbol in the trading terminal. */
export const MarketTableRow: React.FC<MarketTableRowProps> = ({ market: m, rank, settings, leverage }) => {
  const { openSymbol } = useWorkspace();
  const perPoint = usdPerPoint(m);
  const marginLeverage = leverage ?? 100;
  const margin = estimateMarginUsd(m, 1, marginLeverage);
  const crowding = Number.isFinite(m.audit?.longCrowdingPct) ? Math.min(100, Math.max(0, m.audit.longCrowdingPct)) : null;

  return (
    <tr onClick={() => openSymbol(m.symbol)} className="cursor-pointer transition hover:bg-[#1C1E23]">
      <td className="px-2.5 py-2.5 align-top">
        <div className="flex items-start gap-2.5">
          <span className="font-mono-num w-4 pt-0.5 text-[11px] font-bold text-[#757E80]">{rank}</span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  openSymbol(m.symbol);
                }}
                title="在交易终端中打开"
                className="font-mono-num text-xs font-extrabold text-[#F0F5F5] hover:text-[#86D99F]"
              >
                {m.symbol}
              </button>
              <span className="rounded bg-[#23252C] px-1.5 py-0.5 text-[9.5px] text-[#C4CCCC]">{categoryLabel(m.category)}</span>
            </div>
            <div className="mt-0.5 text-[10.5px] text-[#757E80]">
              {m.displayName} · <span className="font-mono-num text-[#C4CCCC]">{m.contractUnitLabel}</span>
            </div>
            <MarketQuoteBadges market={m} className="mt-1" />
          </div>
        </div>
      </td>

      <td className={`${TD} font-mono-num text-right`}>
        <div className="font-bold whitespace-nowrap text-[#F0F5F5]">
          {fmtPrice(m.bid, m.digits)} / {fmtPrice(m.ask, m.digits)}
        </div>
        <div
          title={spreadTitle(m.audit?.spreadHealthy)}
          className={`text-[10px] ${m.audit?.spreadHealthy ? 'text-[#86D99F]' : 'text-[#F2C366]'}`}
        >
          点差 {spreadText(m.spreadPts)}
        </div>
      </td>

      <td className={`${TD} font-mono-num text-right`}>
        <div className="font-bold whitespace-nowrap text-[#F0F5F5]" title="价格每变动 1 点、每手的盈亏（美元，按实时汇率）">
          {fmtUsd(perPoint)}<span className="font-sans text-[10px] font-normal text-[#757E80]">/点·手</span>
        </div>
        <div className="text-[10px] whitespace-nowrap text-[#757E80]" title="开 1 手所需保证金（美元，按实时汇率）">
          保证金 {fmtUsd(margin)}
          <span className="font-sans">({marginLeverage}x{leverage === null ? ' 参考' : ''})</span>
        </div>
      </td>

      {[m.change5mPct, m.change1hPct, m.change24hPct].map((v, i) => (
        <td
          key={i}
          className={`${TD} font-mono-num text-right font-bold whitespace-nowrap ${pnlClass(v)}${i === 0 ? ' hidden 2xl:table-cell' : ''}`}
        >
          {fmtPct(v)}
        </td>
      ))}

      <td className={`${TD} hidden xl:table-cell`} title="最近 30 根 15 分钟 K 线的收盘价；颜色按 24 小时涨跌">
        <div className="flex justify-end">
          <SparklineSvg data={m.sparkline} positive={m.change24hPct >= 0} width={56} height={22} />
        </div>
      </td>

      {/* Real counters: shown as they are, 0 included. */}
      <td className={`${TD} font-mono-num text-right`}>
        <div className="font-bold text-[#F0F5F5]" title={PLATFORM_FLOW_TITLE}>
          {fmtCompactUsd(m.vol24hUsd)}
        </div>
        <div className="text-[10px] whitespace-nowrap text-[#757E80]" title={`${PLATFORM_FLOW_TITLE}：笔数 · 买入 / 卖出`}>
          {fmtNum(m.tx24h)} 笔 · <span className="text-[#86D99F]">{fmtNum(m.buys24h)}</span> /{' '}
          <span className="text-[#F26682]">{fmtNum(m.sells24h)}</span>
        </div>
      </td>

      <td className={`${TD} font-mono-num text-right`}>
        <div
          className="text-[10px] text-[#C4CCCC]"
          title="模拟盘用户与已发布策略的未平仓手数中多头所占比例；没有未平仓时显示 50%"
        >
          多头 {crowding === null ? '—' : `${crowding.toFixed(0)}%`}
        </div>
        <div className="mt-1 ml-auto flex h-1.5 w-16 overflow-hidden rounded-full bg-[#23252C]" aria-hidden="true">
          {crowding !== null && (
            <>
              <div className="bg-[#86D99F]" style={{ width: `${crowding}%` }} />
              <div className="bg-[#F26682]" style={{ width: `${100 - crowding}%` }} />
            </>
          )}
        </div>
        <div
          className="mt-1 text-[10px] whitespace-nowrap text-[#757E80]"
          title="正在查看该品种的用户数 · 该品种的活跃交易者数（服务端统计）"
        >
          在看 {fmtNum(m.onlineViewers)} · 交易者 {fmtNum(m.activeTradersCount)}
        </div>
      </td>

      <td className={`${TD} hidden 2xl:table-cell`}>
        <AuditChips
          audit={m.audit}
          include={['session', 'strategies', 'netLots', 'adr', 'swap']}
          className="max-w-[220px]"
        />
      </td>

      <td className="sticky right-0 border-l border-[#23252C] bg-[#15161A] px-2.5 py-2.5 text-right align-top">
        <QuickOrderButtons symbol={m.symbol} market={m} settings={settings} className="flex flex-col items-end" />
      </td>
    </tr>
  );
};
