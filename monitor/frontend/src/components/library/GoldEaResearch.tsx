import { fmtNum, fmtPct, fmtUsd, pnlClass } from '../../lib/format';
import { backtestModelLabel, fmtIsoDate } from '../../lib/libraryMeta';
import type { LibraryBacktestDto } from '../../types/library';

type Run = Pick<LibraryBacktestDto, 'fromUtc' | 'toUtc' | 'model' | 'trades' | 'netPnl' | 'maxDrawdownPct'> &
  Partial<Pick<LibraryBacktestDto, 'label' | 'deposit' | 'leverage' | 'htmlSha256' | 'halted'>> & {
    profitFactor: number | null;
    historyQualityPct: number | null;
    winRatePct?: number | null;
    overnightTrades: number;
    swapUsd: number;
    expertSha256: string;
    inputsSha256: string;
  };

type Study = {
  id: string;
  title: string;
  strategyId?: string;
  symbol: string;
  timeframe: string;
  ea?: string;
  magic?: number;
  note?: string;
  runs: Run[];
};

export type GoldResearchFile = {
  studies: Study[];
  note?: string;
  drawdownLabel?: string;
  tradesLabel?: string;
};

// These offline tester runs never enter the API archive, study rankings or operator data.
export function filterGoldStudies(data: GoldResearchFile, terms: string[]) {
  return data.studies.filter(s => {
    const label = ['黄金', s.id, s.title, s.symbol, s.timeframe, s.ea, s.strategyId, s.magic].join(' ').toLowerCase();
    return terms.every(term => label.includes(term));
  });
}

const hash = (value: string) => /^[a-f\d]{64}$/i.test(value);
const percent = (value: number | null | undefined) => value == null || (value >= 0 && value <= 100);

export function validGoldRun(r: Run) {
  return Date.parse(r.fromUtc) < Date.parse(r.toUtc) && !!r.model.trim() &&
    Number.isSafeInteger(r.trades) && r.trades >= 0 && Number.isFinite(r.netPnl) &&
    Number.isSafeInteger(r.overnightTrades) && r.overnightTrades >= 0 && Number.isFinite(r.swapUsd) &&
    (r.profitFactor === null || (Number.isFinite(r.profitFactor) && r.profitFactor >= 0)) &&
    Number.isFinite(r.maxDrawdownPct) && r.maxDrawdownPct >= 0 &&
    percent(r.winRatePct) && percent(r.historyQualityPct) &&
    hash(r.expertSha256) && hash(r.inputsSha256) && (!r.htmlSha256 || hash(r.htmlSha256));
}

function Fingerprints({ run }: { run: Run }) {
  return <details className="op-hashes">
    <summary>EX5 {run.expertSha256.slice(0, 8)} · Inputs {run.inputsSha256.slice(0, 8)}</summary>
    <p>SHA-256</p>
    <p>EX5 {run.expertSha256}</p><p>Inputs {run.inputsSha256}</p>
    {run.htmlSha256 && <p>HTML {run.htmlSha256}</p>}
  </details>;
}

export function GoldEaResearch({ data }: { data: GoldResearchFile }) {
  if (!data.studies.length) return null;
  return <section aria-labelledby="gold-research" className="op-panel op-stack">
    <div>
      <div className="op-title-row">
        <h2 id="gold-research">黄金 EA 研究回测</h2>
        <span className="op-small">独立复测 · MT5 Strategy Tester</span>
      </div>
      {data.studies.length > 1 && <nav aria-label="定位黄金研究" className="op-actions mt-2">
        {data.studies.map(s => <a key={s.id} className="op-link" href={`#gold-${s.id}`}>{s.id} · {s.timeframe}</a>)}
      </nav>}
      <p className="op-small mt-2">各窗口单独回测，截止日不计入。{!data.note && '部分区间重叠，请勿合计。'}结果不计入组合业绩，历史收益不保证未来表现。</p>
      {data.note && <p className="op-notice mt-3">{data.note}</p>}
    </div>
    {data.studies.map(study => {
      const runs = study.runs.filter(validGoldRun);
      const showWinRate = runs.some(r => r.winRatePct != null);
      return <section id={`gold-${study.id}`} key={study.id} className="min-w-0 border-t border-[#344138] pt-4">
        <div className="op-title-row">
          <h3 className="text-sm font-semibold"><span className="mr-2 text-[#a5dbb7]">{study.id}</span>{study.title}</h3>
          <span className="op-small">{[study.symbol, study.timeframe, study.ea, study.magic && `#${study.magic}`].filter(Boolean).join(' · ')}</span>
        </div>
        {study.note && <p className="op-small mt-2">{study.note}</p>}
        {runs.length !== study.runs.length && <p className="op-notice mt-2" role="status">{study.runs.length - runs.length} 份报告未通过日期、指标或文件指纹校验。</p>}
        {!runs.length ? <p className="op-empty">暂无完整的研究回测报告。</p> :
          <div className="op-scroll"><table className="op-table op-gold" aria-label={`${study.id} 研究回测`}>
            <thead><tr><th>版本 / 回测区间</th><th>净损益 USD</th><th>盈利因子 PF</th>
              <th>{data.drawdownLabel || '最大回撤'}</th><th>{data.tradesLabel || '交易笔数'}</th>
              {showWinRate && <th>胜率</th>}<th>历史质量</th><th>模型与版本</th></tr></thead>
            <tbody>{runs.map(r => <tr key={[r.label, r.fromUtc, r.toUtc, r.model, r.expertSha256, r.inputsSha256, r.deposit, r.leverage].join('|')}>
              <td><strong>{r.label || '研究回测'}</strong>{r.halted && <span className="ml-2 text-[#F2C366]">触发熔断</span>}
                <small>{fmtIsoDate(r.fromUtc)} 至 {fmtIsoDate(r.toUtc)}</small>
                <small><span className={r.overnightTrades > 0 ? 'op-badge is-warn' : undefined}>跨日 {fmtNum(r.overnightTrades)} 笔</span>
                  {' · '}隔夜费 {fmtUsd(r.swapUsd, true)}</small>
              </td>
              <td data-label="净损益 USD" className={pnlClass(r.netPnl)}>{fmtUsd(r.netPnl, true)}</td>
              <td data-label="盈利因子 PF">{r.trades > 0 && r.profitFactor != null ? fmtNum(r.profitFactor, 3) : '—'}</td>
              <td data-label={data.drawdownLabel || '最大回撤'}>{fmtPct(r.maxDrawdownPct, false)}</td>
              <td data-label={data.tradesLabel || '交易笔数'}>{r.trades ? fmtNum(r.trades) : <span className="op-badge is-warn">无交易样本</span>}</td>
              {showWinRate && <td data-label="胜率">{r.trades ? fmtPct(r.winRatePct, false) : '—'}</td>}
              <td data-label="历史质量">{r.historyQualityPct == null ? '—' : `${r.historyQualityPct}%`}</td>
              <td>{backtestModelLabel(r.model)}
                {(r.deposit != null || r.leverage != null) && <small>{[r.deposit != null && `起始 ${fmtUsd(r.deposit)}`,
                  r.leverage != null && `杠杆 1:${r.leverage}`].filter(Boolean).join(' · ')}</small>}
                <Fingerprints run={r} />
              </td>
            </tr>)}</tbody>
          </table></div>}
      </section>;
    })}
  </section>;
}
