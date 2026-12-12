import { useLibraryArchive } from '../../hooks/useLibraryData';
import { fmtPct, pnlClass } from '../../lib/format';
import { backtestModelLabel, fmtIsoDate } from '../../lib/libraryMeta';
import { ErrorNotice, LoadingBlock } from '../ui/QueryState';
import type { LibraryBacktestDto } from '../../types/library';

const selectedStudies = [
  { id: 'tx-trend-pullback', title: '黄金趋势回踩', magic: 20263230,
    expert: '0E2010BDD40B3AB25ABE6F95BB55C419066414403D46E53300AFA0A2223F35DF', inputs: 'C9197FE24C93ACBF04F3B8B554F1FFF191B44AB34D6B5AD40989CB69FBA82229' },
  { id: 'tx-ema-cross', title: '黄金 EMA Cross', magic: 20263010,
    expert: '74E8B51CB42C5A05E097914147F7998A3265FE0B678A1A16B1668832EE6C50C3', inputs: 'C43E2B80F7949812CE4705F5B5A7EF6A6ACBFDD54A215D14D0654236335939A8' },
];
const interval = (run: LibraryBacktestDto) => [run.fromUtc, run.toUtc, run.model].join('|');

export function ResearchCompare({ open }: { open: (magic: number) => void }) {
  const query = useLibraryArchive();
  if (query.isPending) return <LoadingBlock label="正在读取策略回测…" />;
  if (!query.data) return <ErrorNotice title="回测对照暂不可用" error={query.error} onRetry={() => void query.refetch()} />;
  const archive = query.data;
  const studies = selectedStudies.map(study => {
    const runs = archive.groups.filter(g => g.strategyId === study.id && g.magic === study.magic && g.timeframe === 'H1' && /^XAUUSD\.?$/.test(g.symbol)).flatMap(g => g.runs);
    return { ...study, runs: runs.filter(r => r.engine === 'TESTER' && r.deposit === 10000 && r.leverage === 500 && r.expertSha256?.toUpperCase() === study.expert && r.inputsSha256?.toUpperCase() === study.inputs) };
  });
  const windows = Array.from(new Map(studies.flatMap(s => s.runs).map(r => [interval(r), r])).values())
    .sort((a, b) => b.toUtc.localeCompare(a.toUtc) || b.fromUtc.localeCompare(a.fromUtc) || a.model.localeCompare(b.model)).slice(0, 3);
  return <section className="op-panel">
    <div className="op-title-row"><div><p className="op-overline">MT5 Strategy Tester</p><h2>策略研究对照</h2></div>
      <span className="op-small">XAUUSD · H1 · 10,000 USD · 1:500 · 风险参数 0.25%</span></div>
    {query.isError && <p role="alert" className="op-notice">档案更新失败，显示上次读取的报告。</p>}
    {windows.length === 0 ? <p className="op-empty">暂无符合对照条件的原生 EA 报告。</p> : <div className="op-scroll"><table className="op-table">
      <thead><tr><th>策略</th>{windows.map(w => <th key={interval(w)}>{fmtIsoDate(w.fromUtc)} – {fmtIsoDate(w.toUtc)}<small>{backtestModelLabel(w.model)}</small></th>)}</tr></thead>
      <tbody>{studies.map(s => <tr key={s.id}><td><button type="button" className="op-name" onClick={() => open(s.magic)}>{s.title}</button>
        <small>{s.id === 'tx-ema-cross' ? '离线基准' : '策略回测'} · v1.5.0</small>
        <details className="op-hashes"><summary>构建指纹</summary><p>EX5 {s.expert}</p><p>Inputs {s.inputs}</p></details></td>{windows.map(w => {
          const matches = s.runs.filter(r => interval(r) === interval(w));
          const run = matches.length === 1 ? matches[0] : null;
          return <td key={interval(w)}><span className={pnlClass(run?.equityReturnPct)}>{fmtPct(run?.equityReturnPct)}</span>
            <small>{run ? `${run.trades} 笔退出` : matches.length ? '多个版本，见档案' : '缺少报告'}</small></td>;
        })}</tr>)}</tbody>
    </table></div>}
    <p className="op-small mt-4">各窗起始资金独立，截止日零时结束。表内为回测净值收益率。</p>
  </section>;
}
