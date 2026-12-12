import { useLibraryArchive } from '../../hooks/useLibraryData';
import { fmtNum, fmtPct, pnlClass } from '../../lib/format';
import { backtestModelLabel, fmtIsoDate } from '../../lib/libraryMeta';
import { ErrorNotice, LoadingBlock } from '../ui/QueryState';
import type { LibraryBacktestDto } from '../../types/library';

const interval = (run: LibraryBacktestDto) => [run.fromUtc, run.toUtc, run.model].join('|');
const symbol = (value: string) => value.replace(/\.$/, '').toUpperCase();

export function ResearchCompare({ open }: { open: (magic: number) => void }) {
  const query = useLibraryArchive();
  if (query.isPending) return <LoadingBlock label="正在读取策略回测…" />;
  if (!query.data) return <ErrorNotice title="回测对照暂不可用" error={query.error} onRetry={() => void query.refetch()} />;
  const archive = query.data;
  const studies = (archive.studies ?? []).map(study => {
    const runs = archive.groups.filter(g => g.strategyId === study.id && g.magic === study.magic &&
      g.timeframe === study.timeframe && symbol(g.symbol) === symbol(study.symbol)).flatMap(g => g.runs);
    return { ...study, runs: runs.filter(r => r.strategyId === study.id && r.engine === 'TESTER' && r.deposit === study.deposit && r.leverage === study.leverage &&
      r.expertSha256?.toUpperCase() === study.expert.toUpperCase() && r.inputsSha256?.toUpperCase() === study.inputs.toUpperCase()) };
  });
  const windows = Array.from(new Map(studies.flatMap(s => s.runs).map(r => [interval(r), r])).values())
    .sort((a, b) => b.toUtc.localeCompare(a.toUtc) || b.fromUtc.localeCompare(a.fromUtc) || a.model.localeCompare(b.model));
  const comparison = archive.correlation;
  const names = new Map(studies.filter(s => s.runs.length > 0).map(s => [s.magic, s.title]));
  const pairs = comparison?.pairs.filter(p => names.has(p.left) && names.has(p.right)) ?? [];
  return <section className="op-panel">
    <div className="op-title-row"><div><p className="op-overline">MT5 Strategy Tester</p><h2>策略研究对照</h2></div>
      <span className="op-small">各窗口净值收益率 / EA 最大回撤</span></div>
    {query.isError && <p role="alert" className="op-notice">档案更新失败，显示上次读取的报告。</p>}
    {windows.length === 0 ? <p className="op-empty">暂无符合对照条件的原生 EA 报告。</p> : <div className="op-scroll"><table className="op-table op-studies">
      <thead><tr><th>策略</th>{windows.map(w => <th key={interval(w)}>{fmtIsoDate(w.fromUtc)} – {fmtIsoDate(w.toUtc)}<small>{backtestModelLabel(w.model)}</small></th>)}</tr></thead>
      <tbody>{studies.map(s => <tr key={s.magic}><td><button type="button" className="op-name" onClick={() => open(s.magic)}>{s.title}</button>
        <small>{s.benchmark ? '离线基准' : '策略回测'} · {s.symbol} · {s.timeframe}</small>
        <small>{fmtNum(s.deposit)} USD · 1:{s.leverage}</small>
        <details className="op-hashes"><summary>构建指纹</summary><p>EX5 {s.expert}</p><p>Inputs {s.inputs}</p></details></td>{windows.map(w => {
          const matches = s.runs.filter(r => interval(r) === interval(w));
          const run = matches.length === 1 ? matches[0] : null;
          const empty = run?.trades === 0 && run.equityReturnPct === 0 && run.netPnl === 0 && run.endFloatingPnl === 0;
          return <td key={interval(w)}><span className={pnlClass(empty ? null : run?.equityReturnPct)}>{empty ? '无平仓样本' : fmtPct(run?.equityReturnPct)}</span>
            {run && !empty && <small>EA 最大回撤 {Number.isFinite(run.maxDrawdownPct) ? `${run.maxDrawdownPct.toFixed(2)}%` : '—'}</small>}
            {run?.historyQualityPct != null && <small>历史质量 {run.historyQualityPct}%</small>}
            <small>{run ? `${run.trades} 笔退出${run.halted ? ' · 已熔断' : ''}` : matches.length ? '多个版本，见档案' : '缺少报告'}</small></td>;
        })}</tr>)}</tbody>
    </table></div>}
    <p className="op-small mt-4">各窗起始资金独立，截止日零时结束。回撤由 EA 在回测运行中记录，可能与 MT5 报告的相对净值回撤有差异。只展示品种、周期、资金、杠杆、EA 及参数指纹均匹配的回测。历史结果不代表实盘收益。</p>
    {comparison && pairs.length > 0 && <div className="op-correlation">
      <div className="op-title-row"><h2>回测日损益相关性</h2>
        <span className="op-small">{comparison.fromDate} 至 {comparison.throughDate}</span></div>
      <div className="op-scroll"><table className="op-table">
        <thead><tr><th>策略对</th><th>活跃日合计</th><th>日损益相关系数</th><th>共同持仓时间占比</th></tr></thead>
        <tbody>{pairs.map(p => <tr key={`${p.left}-${p.right}`}>
          <td>{names.get(p.left)} × {names.get(p.right)}</td><td>{fmtNum(p.activeDays)} 天</td>
          <td>{p.mtmRho.toFixed(4)}</td><td>{fmtPct(p.overlapPctUnion, false)}</td>
        </tr>)}</tbody>
      </table></div>
      <p className="op-small mt-3">日损益含按 H1 末价估算的浮盈亏变动。按两策略活跃日期的并集计算 Pearson 相关系数，另一方无活动时记为零。共同持仓时间占比为同时持仓时长除以至少一方持仓的时长。</p>
      {comparison.note && <p className="op-notice mt-3">{comparison.note}</p>}
    </div>}
  </section>;
}
