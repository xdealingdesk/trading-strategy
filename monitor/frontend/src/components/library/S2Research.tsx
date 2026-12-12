import { useState } from 'react';
import december from '../../data/s2December.json';
import ticks from '../../data/s2Ticks.json';
import { fmtNum, fmtPct, fmtPrice, fmtUsd, pnlClass } from '../../lib/format';
import { Fingerprints, validReport, type GoldReport } from './GoldReport';

type TickRun = GoldReport & {
  profile: string;
  label: string;
  window: string;
  halted: boolean;
  deposit: number;
  leverage: number;
  model: string;
  fromServer: string;
  toExclusiveServer: string;
  maxConsecutiveLosses: number;
  lastExitServer: string | null;
  netAfterExtra7UsdPerLot: number;
};

const deposit = 10_000;
const date = (stamp: string) => stamp.slice(0, 10).replaceAll('.', '-');
const period = (r: TickRun) => `${date(r.fromServer)} 至 ${date(r.toExclusiveServer)}`;

export function validTickRun(r: TickRun) {
  return validReport(r) && !!r.htmlSha256 && !!r.profile && !!r.label &&
    r.deposit === deposit && r.leverage === 500 && r.model === 'Every tick based on real ticks' &&
    Date.parse(date(r.fromServer)) < Date.parse(date(r.toExclusiveServer)) &&
    Number.isSafeInteger(r.maxConsecutiveLosses) && r.maxConsecutiveLosses >= 0 && r.maxConsecutiveLosses <= r.trades &&
    Number.isFinite(r.netAfterExtra7UsdPerLot) && (r.trades === 0 ? r.netPnl === 0 && !r.lastExitServer :
      !!r.lastExitServer && date(r.fromServer) <= date(r.lastExitServer) && date(r.lastExitServer) < date(r.toExclusiveServer));
}

export function S2TickComparison({ runs, note }: { runs: TickRun[]; note?: string }) {
  const [selected, setSelected] = useState('');
  const valid = runs.filter(validTickRun);
  const first = valid.find(r => r.window === 'Dec') ?? valid.find(r => r.window === 'JanNov') ?? valid[0];
  if (!first) return <p className="op-empty">暂无可核验的真实 Tick 版本对比。</p>;
  const options = [...new Set(valid.map(period))];
  const current = options.includes(selected) ? selected : period(first);
  return <section aria-label="S2 真实 Tick 版本对比" className="mt-5">
    <div className="op-title-row">
      <h4 className="text-sm font-semibold">S2 版本对比 · 真实 Tick 研究</h4>
      <label className="op-small">回测窗口（不含截止日）
        <select className="rounded-md border border-[#415246] bg-[#101713] p-2 text-[#eef4ee]" value={current}
          onChange={e => setSelected(e.target.value)}>
          {options.map(option => <option key={option}>{option}</option>)}
        </select>
      </label>
    </div>
    <p className="op-small mt-2">MT5 Model 4 · 杠杆 1:500 · 收益回撤比按净收益率 ÷ 相对净值回撤计算。{note}</p>
    {valid.length !== runs.length && <p role="status" className="op-notice mt-2">{runs.length - valid.length} 份对比报告未通过校验。</p>}
    <div className="op-scroll"><table className="op-table op-gold" aria-label={`S2 版本对比 · ${current}`}>
      <thead><tr><th>版本 / 最后平仓</th><th>净损益 / 收益率</th><th>相对净值回撤</th><th>收益回撤比</th>
        <th>PF</th><th>交易 / 最长连亏</th><th>每手加收 $7 后</th><th>历史质量 / 指纹</th></tr></thead>
      <tbody>{valid.filter(r => period(r) === current).map(r => {
        const roi = r.netPnl / deposit * 100;
        return <tr key={r.htmlSha256}>
          <td><strong>{r.label}</strong><small>{r.lastExitServer || '无交易样本'}</small>
            {r.halted && <span className="op-badge is-warn mt-1">触发总回撤停机</span>}
          </td>
          <td data-label="净损益 / 收益率" className={pnlClass(r.netPnl)}>{r.trades ? fmtUsd(r.netPnl, true) : '—'}<small>{r.trades ? fmtPct(roi) : null}</small></td>
          <td data-label="相对净值回撤">{r.trades ? fmtPct(r.maxDrawdownPct, false) : '—'}</td>
          <td data-label="收益回撤比">{r.trades && r.maxDrawdownPct > 0 ? fmtNum(roi / r.maxDrawdownPct, 2) : '—'}</td>
          <td data-label="盈利因子 PF">{r.trades ? fmtNum(r.profitFactor, 3) : '—'}</td>
          <td data-label="交易 / 最长连亏">{fmtNum(r.trades)} / {r.trades ? fmtNum(r.maxConsecutiveLosses) : '—'}</td>
          <td data-label="每手加收 $7 后" className={pnlClass(r.netAfterExtra7UsdPerLot)}>{r.trades ? fmtUsd(r.netAfterExtra7UsdPerLot, true) : '—'}</td>
          <td data-label="历史质量 / 指纹">{fmtPct(r.historyQualityPct, false)}<Fingerprints run={r} /></td>
        </tr>;
      })}</tbody>
    </table></div>
  </section>;
}

function DecemberReview({ report }: { report: GoldReport }) {
  const { trades } = december;
  const stops = trades.filter(t => t.exitAction === 'SL');
  const risk = trades.map(t => t.plannedSLRiskPct);
  return <section className="mt-5" aria-labelledby="s2-december">
    <div className="op-title-row">
      <h4 className="text-sm font-semibold" id="s2-december">原仓位对照 · 2026 年 12 月 1–10 日独立回测</h4>
      <span className="op-small">真实 Tick · 起始 {fmtUsd(deposit)} · 服务器时间</span>
    </div>
    <p className="mt-2 text-sm">连续亏损 {trades.length} 笔，净损益 <strong className={pnlClass(report.netPnl)}>{fmtUsd(report.netPnl)}（{fmtPct(report.netPnl / deposit * 100)}）</strong>，相对净值回撤 {fmtPct(report.maxDrawdownPct, false)}。</p>
    <dl className="op-quotes leading-relaxed">
      <div className="op-quote">
        <dt className="mb-1 font-semibold text-[#eef5ee]">4 笔做空，3 笔做多</dt>
        <dd>1 日、2 日两笔空单评分均为 100 分，仍触发止损。评分只反映满足了哪些规则，不能当作胜率。</dd>
      </div>
      <div className="op-quote">
        <dt className="mb-1 font-semibold text-[#eef5ee]">计划止损占余额 {fmtPct(Math.min(...risk), false)}–{fmtPct(Math.max(...risk), false)}</dt>
        <dd>12 月 3 日，日线下行，EA 仍做多。波动率乘数为 1.50，基准 0.10 手放大到 0.15 手，单笔亏损 $392.25。</dd>
      </div>
      <div className="op-quote">
        <dt className="mb-1 font-semibold text-[#eef5ee]">{stops.length} 笔止损合计 {fmtUsd(stops.reduce((sum, t) => sum + t.netUSD, 0))}</dt>
        <dd>另 1 笔在 7 日 16:00 市价平多，亏损 $68.81。v1.20 复测确认，空方评分达到 65 分，触发 REV_S。</dd>
      </div>
    </dl>
    <p className="op-notice mt-3">3% 日熔断只拦截当日后续开仓，持仓仍可继续亏损。5 天触发熔断，日志记录了 4 次开仓被拦截。若从 10 月 1 日连续回测，12 月初余额和熔断路径不同，同期共 11 笔，2 胜 9 负，净损益 {fmtUsd(-2234.06)}。</p>
    <details className="mt-3">
      <summary className="cursor-pointer text-sm font-semibold text-[#aadbb8]">查看 7 笔成交与日熔断记录</summary>
      <div className="op-scroll"><table className="op-table op-gold" aria-label="S2 12 月独立窗口逐笔诊断">
        <thead><tr><th>开仓 / 平仓</th><th>方向 / 手数</th><th>入场 / 止损价</th><th>计划风险</th>
          <th>日熔断 / 拦截</th><th>平仓价 / 方式</th><th>净损益 / 比例</th><th>平仓后余额</th></tr></thead>
        <tbody>{trades.map(t => <tr key={t.entryServer}>
          <td><strong>{date(t.entryServer).slice(5)} {t.entryServer.slice(11)}</strong><small>平仓 {t.exitServer.slice(11)}</small></td>
          <td data-label="方向 / 手数">{t.side === 'sell' ? '空' : '多'} {fmtNum(t.lots, 2)} 手<small>评分 {t.score}</small></td>
          <td data-label="入场 / 止损价">{fmtPrice(t.entryPrice)}<small>SL {fmtPrice(t.slPrice)}</small></td>
          <td data-label="计划风险">{fmtNum(t.plannedSLRiskPct, 3)}%</td>
          <td data-label="日熔断 / 拦截">{t.dailyBreakerServer.slice(11) || '—'}{t.loggedBlockedEntryServer && <small>拦截 {t.loggedBlockedEntryServer.slice(11)}</small>}</td>
          <td data-label="平仓价 / 方式">{fmtPrice(t.exitPrice)}<small>{t.exitAction === 'SL' ? '止损' : '市价平多 · REV_S'}</small></td>
          <td data-label="净损益 / 比例" className={pnlClass(t.netUSD)}>{fmtUsd(t.netUSD)}<small>{fmtNum(t.netPct, 3)}%</small></td>
          <td data-label="平仓后余额">{fmtUsd(t.balanceAfterUSD)}</td>
        </tr>)}</tbody>
      </table></div>
    </details>
  </section>;
}

export function S2Research({ reports }: { reports: GoldReport[] }) {
  const report = reports.find(r => r.htmlSha256 === december.reportSHA256);
  return <>
    {report && <DecemberReview report={report} />}
    <S2TickComparison {...ticks} />
    <h4 className="mt-5 border-t border-[#344138] pt-4 text-sm font-semibold">S2 历史研究档案</h4>
  </>;
}
