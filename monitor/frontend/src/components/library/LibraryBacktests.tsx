import React from 'react';
import { History } from 'lucide-react';
import { fmtNum, fmtPct, fmtUsd, pnlClass } from '../../lib/format';
import {
  backtestEngineLabel,
  backtestModelLabel,
  drawdownClass,
  fmtIsoDate,
  fmtProfitFactor,
} from '../../lib/libraryMeta';
import type { LibraryBacktestDto } from '../../types/library';

const BACKTEST_NOTE = '数据来自 MT5 Strategy Tester。历史区间按报告日期展示，截止日零时结束。最大回撤取自 EA 运行记录，可能与 MT5 报告的相对净值回撤有差异。';

function reportKey(b: LibraryBacktestDto): string {
  return [b.strategyId, b.fromUtc, b.toUtc, b.engine, b.model, b.deposit, b.leverage, b.expertSha256, b.inputsSha256].join('|');
}

function reportProfitFactor(b: LibraryBacktestDto): string {
  // Older tester archives omit gross profit/loss. A finite positive reported ratio is valid even above 99.
  const allWins = b.trades > 0 && b.winRatePct === 100;
  const confirmedLoss = b.winRatePct === 0 && b.netPnl < 0;
  return fmtProfitFactor(b.profitFactor, b.trades, allWins && b.profitFactor === 0 ? false : confirmedLoss || undefined, allWins);
}

/** Distinct tester models of a backtest list ("1 分钟 OHLC"). */
function modelsOf(backtests: LibraryBacktestDto[]): string {
  return Array.from(new Set(backtests.map((b) => backtestModelLabel(b.model)))).join(' / ');
}

/** Compact backtest rows for a strategy card. */
export const BacktestSummary: React.FC<{ backtests: LibraryBacktestDto[] }> = ({ backtests }) => {
  if (backtests.length === 0) {
    return <p className="text-[10.5px] text-[#5D6466]">历史回测：暂无数据</p>;
  }
  return (
    <div>
      <div className="mb-1 flex items-center gap-1 text-[10px] text-[#757E80]">
        <History className="h-3 w-3" aria-hidden />
        <span>历史回测 · {modelsOf(backtests)}</span>
      </div>
      <table className="w-full text-[10.5px]">
        <thead>
          <tr className="text-left text-[#5D6466]">
            <th className="py-0.5 pr-2 font-medium">区间</th>
            <th className="py-0.5 pr-2 text-right font-medium">净值收益率</th>
            <th className="py-0.5 pr-2 text-right font-medium">盈利因子</th>
            <th className="py-0.5 pr-2 text-right font-medium">EA 最大回撤</th>
            <th className="py-0.5 text-right font-medium">交易</th>
          </tr>
        </thead>
        <tbody className="font-mono-num">
          {backtests.map((b) => (
            <tr key={reportKey(b)} className="text-[#C4CCCC]">
              <td className="py-0.5 pr-2 font-sans">
                {b.label}
                {backtests.some((run) => run.expertSha256) && <span className="ml-1 text-[#8E98A8]">{b.expertSha256?.slice(0, 8) || '版本未记录'}</span>}
                {b.halted && <span className="ml-1 text-[9.5px] font-bold text-[#F26682]">熔断</span>}
              </td>
              <td className={`py-0.5 pr-2 text-right ${pnlClass(b.equityReturnPct)}`} title={b.equityReturnPct == null ? '缺少期末估值或起始资金；平仓盈亏见详情。' : undefined}>{fmtPct(b.equityReturnPct)}</td>
              <td className="py-0.5 pr-2 text-right">{reportProfitFactor(b)}</td>
              <td className={`py-0.5 pr-2 text-right ${drawdownClass(b.maxDrawdownPct)}`}>{fmtPct(Math.abs(b.maxDrawdownPct), false)}</td>
              <td className="py-0.5 text-right">{fmtNum(b.trades)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

/** Full backtest table of the detail view. */
export const BacktestTable: React.FC<{ backtests: LibraryBacktestDto[] }> = ({ backtests }) => (
  <section className="tx-panel rounded-xl p-3">
    <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
      <h3 className="flex items-center gap-1.5 text-xs font-extrabold text-[#F0F5F5]">
        <History className="h-3.5 w-3.5 text-[#8E98A8]" aria-hidden />
        历史回测
        {backtests.length > 0 && <span className="text-[10.5px] font-semibold text-[#757E80]">· 模型 {modelsOf(backtests)}</span>}
      </h3>
      <span className="text-[10px] text-[#5D6466]">{BACKTEST_NOTE}</span>
    </div>
    {backtests.length === 0 ? (
      <p className="py-3 text-center text-[11px] text-[#757E80]">该策略暂无回测数据。</p>
    ) : (
      <div className="overflow-x-auto">
        <table className="w-full min-w-[760px] text-[11px]">
          <thead>
            <tr className="border-b border-[#22242A] text-left text-[10.5px] text-[#757E80]">
              <th className="px-2 py-1.5 font-medium">区间</th>
              <th className="px-2 py-1.5 font-medium">起止日期</th>
              <th className="px-2 py-1.5 font-medium">测试方式与版本</th>
              <th className="px-2 py-1.5 text-right font-medium">交易笔数</th>
              <th className="px-2 py-1.5 text-right font-medium">胜率</th>
              <th className="px-2 py-1.5 text-right font-medium">已平仓盈亏</th>
              <th className="px-2 py-1.5 text-right font-medium">期末浮动</th>
              <th className="px-2 py-1.5 text-right font-medium">净值损益</th>
              <th className="px-2 py-1.5 text-right font-medium">净值收益率</th>
              <th className="px-2 py-1.5 text-right font-medium">盈利因子</th>
              <th className="px-2 py-1.5 text-right font-medium">EA 最大回撤</th>
              <th className="px-2 py-1.5 text-right font-medium">熔断</th>
            </tr>
          </thead>
          <tbody className="font-mono-num text-[#C4CCCC]">
            {backtests.map((b) => (
              <tr key={reportKey(b)} className="border-b border-[#1C1E23] last:border-0">
                <td className="px-2 py-1.5 font-sans font-bold text-[#F0F5F5]">{b.label}</td>
                <td className="px-2 py-1.5">
                  {fmtIsoDate(b.fromUtc)} – {fmtIsoDate(b.toUtc)}
                </td>
                <td className="px-2 py-1.5 font-sans">
                  {backtestEngineLabel(b.engine)} · {backtestModelLabel(b.model)}
                  {b.historyQualityPct != null && <p className="mt-1 text-[11px]">历史质量 {b.historyQualityPct}%</p>}
                  <details className="mt-1 text-[10px] text-[#8E98A8]">
                    <summary className="cursor-pointer">运行记录</summary>
                    <dl className="mt-1 space-y-1 whitespace-normal">
                      <div><dt>原始策略 ID</dt><dd>{b.strategyId || '未记录'}</dd></div>
                      <div><dt>初始资金 / 杠杆</dt><dd>{fmtUsd(b.deposit)} / {b.leverage ? `1:${b.leverage}` : '未记录'}</dd></div>
                      <div><dt>EX5 SHA-256</dt><dd className="max-w-52 break-all font-mono-num">{b.expertSha256 || '未记录'}</dd></div>
                      <div><dt>策略参数 SHA-256</dt><dd className="max-w-52 break-all font-mono-num">{b.inputsSha256 || '未记录'}</dd></div>
                      <div><dt>HTML 报告 SHA-256</dt><dd className="max-w-52 break-all font-mono-num">{b.htmlSha256 || '未记录'}</dd></div>
                    </dl>
                  </details>
                </td>
                <td className="px-2 py-1.5 text-right">{fmtNum(b.trades)}{b.trades === 0 && <small className="block">无平仓样本</small>}</td>
                <td className="px-2 py-1.5 text-right">{b.trades > 0 ? fmtPct(b.winRatePct, false) : '—'}</td>
                <td className={`px-2 py-1.5 text-right ${pnlClass(b.netPnl)}`}>{fmtUsd(b.netPnl, true)}</td>
                <td className={`px-2 py-1.5 text-right ${pnlClass(b.endFloatingPnl)}`}>{fmtUsd(b.endFloatingPnl, true)}</td>
                <td className={`px-2 py-1.5 text-right ${pnlClass(b.equityChangePnl)}`}>{fmtUsd(b.equityChangePnl, true)}</td>
                <td className={`px-2 py-1.5 text-right ${pnlClass(b.equityReturnPct)}`}>{fmtPct(b.equityReturnPct)}</td>
                <td className="px-2 py-1.5 text-right">{reportProfitFactor(b)}</td>
                <td className={`px-2 py-1.5 text-right ${drawdownClass(b.maxDrawdownPct)}`}>{fmtPct(Math.abs(b.maxDrawdownPct), false)}</td>
                <td className="px-2 py-1.5 text-right font-sans">
                  {b.halted ? <span className="font-bold text-[#F26682]">已触发</span> : <span className="text-[#5D6466]">否</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {backtests.some((b) => b.endFloatingPnl == null) && <p className="mt-2 text-[10px] text-[#A3ABAD]">部分旧回测只保存了平仓盈亏，期末浮动和净值收益显示为 —。</p>}
      </div>
    )}
  </section>
);
