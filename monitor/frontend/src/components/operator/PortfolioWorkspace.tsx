import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Activity, ArrowLeft, ArrowRight, CheckCircle2, ChevronRight, CircleAlert, RefreshCw } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { useAuth } from '../../auth/AuthContext';
import { fmtLots, fmtNum, fmtPct, fmtPrice, fmtUsd, fmtUtcTimestamp, pnlClass } from '../../lib/format';
import { ApiError, requestJson } from '../../lib/http';
import { qk } from '../../lib/queryKeys';
import { strategyCopyOf, strategyDisplayName } from '../../lib/strategyCatalog';
import type { OperatorPerformance, OperatorPortfolio, OperatorReview, OperatorReviewEdit, OperatorStrategy } from '../../types/operator';
import { ReviewEditor } from './ReviewEditor';
import { ErrorNotice, LoadingBlock } from '../ui/QueryState';

const reconciliation: Record<string, string> = {
  VERIFIED: '已对账', AWAITING_LIVE: '待生产绑定', STALE_HEARTBEAT: '心跳过期',
  IDENTITY_MISMATCH: '绑定不一致', BROKER_UNAVAILABLE: '柜台不可用', UNRECONCILED: '待对账',
};
const execution: Record<string, string> = {
  ACTIVE: '允许入场', OUTSIDE_WINDOW: '入场时段外', STALE_QUOTES: '报价过期',
  DAY_BLOCKED: '日损锁定', HALTED: '已熔断', ALGO_DISABLED: '算法交易关闭',
};

function utc(iso: string | null) {
  if (!iso) return '—';
  const time = Date.parse(iso);
  return Number.isFinite(time) ? new Date(time).toISOString().replace('T', ' ').slice(0, 19) : '—';
}

function money(amount: number | null, currency: string, signed = false) {
  if (amount == null || !Number.isFinite(amount) || !/^[A-Z]{3}$/.test(currency)) return '—';
  if (currency === 'USD') return fmtUsd(amount, signed);
  return new Intl.NumberFormat('en-US', { style: 'currency', currency, signDisplay: signed ? 'exceptZero' : 'auto' }).format(amount);
}

function Metric({ name, value, detail, amount }: { name: string; value: string; detail?: string; amount?: number | null }) {
  return <div className="op-metric">
    <dt>{name}</dt><dd className={amount == null ? 'text-[#F2F6F3]' : pnlClass(amount)}>{value}</dd>
    {detail && <small>{detail}</small>}
  </div>;
}

function drawdownPct(value?: number | null) {
  if (value == null || !Number.isFinite(value) || value < 0) return '—';
  return value > 0 && value < 0.01 ? '<0.01%' : `${value.toFixed(2)}%`;
}

function Performance({ data, complete, accountsComplete }: { data: OperatorPerformance; complete: boolean; accountsComplete: boolean }) {
  const visible = (v: number | null) => complete ? v : null;
  const risk = complete ? data.drawdown : null;
  const gap = risk && risk.longestGapSeconds > 90 ? ` · 最长采样间隔 ${Math.ceil(risk.longestGapSeconds / 60)} 分钟` : '';
  return <div><dl className="op-metrics">
    <Metric name="账户净值" value={money(accountsComplete ? data.equity : null, data.currency)} detail={`余额 ${money(accountsComplete ? data.balance : null, data.currency)}`} />
    <Metric name="累计净损益" value={money(visible(data.totalPnl), data.currency, true)} amount={visible(data.totalPnl)} detail={`收益率 ${fmtPct(visible(data.returnPct))}`} />
    <Metric name="已实现损益" value={money(visible(data.realizedPnl), data.currency, true)} amount={visible(data.realizedPnl)} detail="含已入账的佣金、库存费及其他费用" />
    <Metric name="浮动损益" value={money(visible(data.floatingPnl), data.currency, true)} amount={visible(data.floatingPnl)} detail="含持仓未结库存费" />
    <Metric name="当前回撤" value={drawdownPct(risk?.currentPct)} detail={risk ? `调整后峰值 ${money(risk.peakEquity, data.currency)}` : '暂无有效快照'} />
    <Metric name="最大回撤" value={drawdownPct(risk?.maxPct)} detail={risk ? risk.samples > 1 ? `已采样 ${fmtNum(risk.samples)} 次` : '等待第二个快照' : '暂无有效快照'} />
  </dl>
    <p className="op-small mt-3">回撤按绑定本金加累计净损益计算，剔除后续出入金。{risk &&
      `采样覆盖 ${utc(risk.sinceUtc)} 至 ${utc(risk.asOfUtc)} UTC${gap}。采样间的峰谷可能遗漏。`}</p>
  </div>;
}

function Badge({ state }: { state: string }) {
  const good = state === 'VERIFIED';
  const Icon = good ? CheckCircle2 : CircleAlert;
  return <span className={`op-badge ${good ? 'is-good' : 'is-warn'}`}><Icon size={13} aria-hidden />{reconciliation[state] ?? '未知状态'}</span>;
}

function KeyValue({ label, children }: { label: string; children: ReactNode }) {
  return <div className="op-kv"><dt>{label}</dt><dd>{children}</dd></div>;
}

function yesNo(value: boolean | null, yes: string, no: string) {
  return value == null ? '未知' : value ? yes : no;
}

type SaveReview = (magic: number, edit: OperatorReviewEdit) => Promise<void>;
function StrategyRecord({ s, onBack, onResearch, save, reload }: { s: OperatorStrategy; onBack: () => void; onResearch: (s: OperatorStrategy) => void; save: SaveReview; reload: () => void }) {
  const verified = s.brokerVerified === true;
  const source = strategyCopyOf(s.strategyId);
  const financial = (x: number | null) => money(verified ? x : null, s.currency, true);
  const positions = verified ? s.positions : s.accountVerified ? s.accountPositions : [];
  const trades = verified ? s.recentTrades : [];
  return <div className="op-stack">
    <button type="button" className="op-link justify-self-start" onClick={onBack}><ArrowLeft size={16} /> 组合总览</button>
    <header className="op-title-row">
      <div><p className="op-overline">{s.symbol} · {s.timeframe}</p><h1>{strategyDisplayName(s.strategyId, s.name)}</h1>
        {source && <p className="op-desc">{source.summary}</p>}</div><Badge state={s.state} />
    </header>
    {s.state !== 'VERIFIED' && <p className="op-notice" role="status">{s.reason || '等待账户绑定与柜台数据完成核对。'}</p>}
    <Performance data={{ ...s, balance: s.accountBalance, equity: s.accountEquity }} complete={verified} accountsComplete={s.accountVerified} />
    {s.review && <ReviewEditor key={s.review.bindingId} current={s.review} save={edit => save(s.magic, edit)} reload={reload} />}
    <div className="op-detail-grid">
      <section className="op-panel"><h2>账户与运行</h2><dl>
        <KeyValue label="交易账户">{s.login}</KeyValue><KeyValue label="服务器 / 账户组">{s.server} · {s.group}</KeyValue>
        <KeyValue label="Magic">{s.magic}</KeyValue><KeyValue label="EA 心跳">{yesNo(s.online, '在线', '离线')} · {utc(s.heartbeatUtc)} UTC</KeyValue>
        <KeyValue label="柜台数据 UTC">{utc(s.brokerAsOfUtc)}</KeyValue>
      </dl></section>
      <section className="op-panel"><h2>交易与风控</h2><dl>
        <KeyValue label="入场状态">{execution[s.executionStatus ?? ''] ?? '未知'}</KeyValue>
        <KeyValue label="行情">{yesNo(s.quotesFresh, '有效', '报价过期')}</KeyValue>
        <KeyValue label="日损锁">{yesNo(s.dayBlocked, '已锁定', '未触发')}</KeyValue>
        <KeyValue label="熔断">{yesNo(s.halted, '已触发', '未触发')}</KeyValue>
        <KeyValue label="EA 自报峰值">{money(verified && s.online ? s.eaDrawdown?.peakEquity ?? null : null, s.currency)}</KeyValue>
        <KeyValue label="EA 自报当前 / 最大回撤">{verified && s.online && s.eaDrawdown ?
          `${drawdownPct(s.eaDrawdown.currentPct)} / ${drawdownPct(s.eaDrawdown.maxPct)}` : '—'}</KeyValue>
        <KeyValue label="回测"><button type="button" onClick={() => onResearch(s)} className="op-link">查看本策略报告 <ArrowRight size={14} /></button></KeyValue>
      </dl></section>
    </div>
    <section className="op-panel"><h2>成交与成本</h2><dl className="op-costs">
      <Metric name="已平仓笔数" value={fmtNum(verified ? s.closedTrades : null)} />
      <Metric name="佣金" value={financial(s.commission)} /><Metric name="累计库存费" value={financial(s.swap)} detail={`已结 ${financial(s.realizedSwap)} · 未结 ${financial(s.openSwap)}`} />
      <Metric name="其他费用" value={financial(s.fee)} /><Metric name="绑定后净入金" value={financial(s.netFundingAfterBinding)}
        detail={`绑定本金 ${money(verified ? s.openingBalance : null, s.currency)}`} />
    </dl><dl className="op-review-read">
      <KeyValue label="近 30 日已入账净损益">{financial(s.rolling30DayRealizedPnl)}</KeyValue>
      <KeyValue label="实际覆盖 UTC">{verified && s.rolling30DayFromUtc && s.rolling30DayToUtc
        ? `${utc(s.rolling30DayFromUtc)} 至 ${utc(s.rolling30DayToUtc)}` : '—'}</KeyValue>
    </dl><p className="op-small">近 30 日按实际覆盖区间的柜台流水计算。绑定不足 30 日时从生效时刻起计；期间发生出入金时，简单收益率留空。</p></section>
    <section className="op-panel"><h2>{verified ? '策略持仓' : '柜台账户持仓'}</h2>{!verified && s.accountVerified && <p className="op-small mt-2">以下为整户柜台仓位，策略归属待核对。</p>}{positions.length > 0 ? <div className="op-scroll"><table className="op-table">
      <thead><tr>{['持仓 ID','品种 / 方向','手数','开仓价','当前价','SL / TP','盈亏','库存费'].map(h => <th key={h}>{h}</th>)}</tr></thead>
      <tbody>{positions.map(p => <tr key={p.positionId}><td>{p.positionId}</td><td>{p.symbol} · {p.side}</td>
        <td>{fmtLots(p.lots)}</td><td>{fmtPrice(p.priceOpen)}</td><td>{fmtPrice(p.priceCurrent)}</td><td>{fmtPrice(p.stopLoss)} / {fmtPrice(p.takeProfit)}</td>
        <td>{money(p.floatingProfit, s.currency, true)}</td><td>{money(p.swap, s.currency, true)}</td></tr>)}</tbody>
    </table></div> : <p className="op-empty">{s.accountVerified ? '柜台当前没有持仓。' : '待柜台核对后显示持仓。'}</p>}</section>
    <section className="op-panel"><h2>最近平仓</h2>{trades.length > 0 ? <div className="op-scroll"><table className="op-table">
      <thead><tr>{['退出成交','平仓 UTC','品种 / 方向','手数','毛损益','佣金','库存费','其他费用','净损益'].map(h => <th key={h}>{h}</th>)}</tr></thead>
      <tbody>{trades.map(t => <tr key={`${t.entryDealTicket}-${t.exitDealTicket}`}><td>{t.exitDealTicket}</td><td>{fmtUtcTimestamp(t.exitTimeUnix)}</td>
        <td>{t.symbol} · {t.side}</td><td>{fmtLots(t.lots)}</td><td>{financial(t.grossProfit)}</td><td>{financial(t.commission)}</td>
        <td>{financial(t.swap)}</td><td>{financial(t.fee)}</td><td className={pnlClass(t.netProfit)}>{financial(t.netProfit)}</td></tr>)}</tbody>
    </table></div> : <p className="op-empty">{verified ? '当前绑定期间尚无平仓记录。' : '待柜台核对后显示成交。'}</p>}</section>
  </div>;
}

const ranks = {
  totalPnl: { title: '归属净损益', value: (s: OperatorStrategy) => s.totalPnl },
  returnPct: { title: '收益率', value: (s: OperatorStrategy) => s.returnPct },
  currentPct: { title: '当前回撤', value: (s: OperatorStrategy) => s.drawdown?.currentPct },
  maxPct: { title: '最大回撤', value: (s: OperatorStrategy) => s.drawdown?.maxPct },
};
type Rank = keyof typeof ranks;

export function rankStrategies(rows: OperatorStrategy[], by: Rank, descending: boolean) {
  const get = (s: OperatorStrategy) => s.brokerVerified ? ranks[by].value(s) : null;
  return [...rows].sort((a, b) => {
    const x = get(a), y = get(b);
    if (x == null || y == null) return Number(x == null) - Number(y == null);
    return descending ? y - x : x - y;
  });
}

export function PortfolioView({ data, selected, choose, research, save, reload }: {
  save: SaveReview; reload: () => void;
  data: OperatorPortfolio; selected: number | null; choose: (m: number | null) => void; research: (s: OperatorStrategy) => void;
}) {
  const [sort, setSort] = useState<{ by: Rank; desc: boolean }>({ by: 'totalPnl', desc: true });
  if (selected !== null) {
    const s = data.strategies.find(row => row.magic === selected);
    return s ? <StrategyRecord s={s} save={save} reload={reload} onBack={() => choose(null)} onResearch={research} />
      : <div className="op-panel"><p>该策略未列入当前生产组合。</p><button type="button" className="op-link mt-3" onClick={() => choose(null)}>返回总览</button></div>;
  }
  return <div className="op-stack">
    <header className="op-title-row"><div><p className="op-overline">账户汇总 · {data.currency}</p><h1>生产组合</h1></div>
      <span className={`op-badge ${data.complete ? 'is-good' : 'is-warn'}`}><Activity size={14} />{data.verifiedCount} / {data.totalCount} 已对账</span>
    </header>
    <Performance data={data} complete={data.complete} accountsComplete={data.accountsComplete} />
    {!data.complete && <p className="op-notice" role="status">部分策略盈亏尚待核对，归属不完整的组合指标暂缺。</p>}
    <section className="op-panel"><h2>生产策略</h2>
      {data.strategies.length === 0 ? <p className="op-empty">当前没有生产绑定。</p> : <div className="op-scroll"><table className="op-table">
        <thead><tr><th>策略 / 品种</th><th>绑定账户</th>
          {(Object.keys(ranks) as Rank[]).map(by => <th key={by} aria-sort={sort.by !== by ? 'none' : sort.desc ? 'descending' : 'ascending'}>
            <button type="button" className="op-sort" onClick={() => setSort({ by, desc: by !== sort.by || !sort.desc })}>
              {ranks[by].title} <span aria-hidden>{by !== sort.by ? '↕' : sort.desc ? '↓' : '↑'}</span></button></th>)}
          {['浮动损益','平仓笔数','柜台对账','EA 执行',''].map(h => <th key={h}>{h}</th>)}</tr></thead>
        <tbody>{rankStrategies(data.strategies, sort.by, sort.desc).map(s => {
          const ready = s.brokerVerified === true;
          return <tr key={s.magic}><td><button type="button" className="op-name" onClick={() => choose(s.magic)}>{strategyDisplayName(s.strategyId, s.name)}</button>
            <small>{s.symbol} · {s.timeframe}{s.review?.nextReviewDate && ` · 复核 ${s.review.nextReviewDate}`}</small></td><td>{s.login}</td><td className={pnlClass(ready ? s.totalPnl : null)}>{money(ready ? s.totalPnl : null, s.currency, true)}</td>
            <td className={pnlClass(ready ? s.returnPct : null)}>{fmtPct(ready ? s.returnPct : null)}</td>
            <td>{drawdownPct(ready ? s.drawdown?.currentPct : null)}</td>
            <td>{drawdownPct(ready ? s.drawdown?.maxPct : null)}
              {ready && s.drawdown && <small>自 {utc(s.drawdown.sinceUtc).slice(0, 10)}</small>}</td>
            <td>{money(ready ? s.floatingPnl : null, s.currency, true)}</td><td>{fmtNum(ready ? s.closedTrades : null)}</td><td><Badge state={ready ? 'VERIFIED' : s.state} /></td>
            <td>{execution[s.executionStatus ?? ''] ?? '未知'}<small>{yesNo(s.online, '心跳在线', '心跳离线')}</small></td>
            <td><button type="button" className="op-link" aria-label={`查看 ${s.name} 明细`} onClick={() => choose(s.magic)}>明细 <ChevronRight size={13} /></button></td></tr>;
        })}</tbody>
      </table></div>}
    </section>
    <p className="op-small">各策略独立核对柜台成交与持仓。组合回撤按同一批次的合计权益采样，成员变更后重新起算。出入金影响简单收益率时，该项留空。</p>
  </div>;
}

export function PortfolioWorkspace({ userId, selected, choose, research }: { userId: string; selected: number | null; choose: (m: number | null) => void; research: (s: OperatorStrategy) => void }) {
  const client = useQueryClient();
  const { signOut } = useAuth();
  const [denied, setDenied] = useState(false);
  useEffect(() => {
    if (denied) client.removeQueries({ queryKey: qk.operatorPortfolio(userId), exact: true });
  }, [client, denied, userId]);
  async function protect<T>(request: Promise<T>): Promise<T> {
    try { return await request; }
    catch (error) {
      if (error instanceof ApiError && [401, 403].includes(error.status)) setDenied(true);
      throw error;
    }
  }
  const key = qk.operatorPortfolio(userId);
  const query = useQuery({
    enabled: !denied, queryKey: key, queryFn: ({ signal }) => protect(requestJson<OperatorPortfolio>('/api/operator/portfolio', { signal, cache: 'no-store' })),
    refetchInterval: 10_000, refetchIntervalInBackground: false, gcTime: 0,
  });
  const save: SaveReview = async (magic, edit) => {
    const saved = await protect(requestJson<OperatorReview>(`/api/operator/strategies/${magic}/review`, { method: 'PUT', json: edit, cache: 'no-store' }));
    await client.cancelQueries({ queryKey: key });
    client.setQueryData<OperatorPortfolio>(key, old => old ? { ...old, strategies: old.strategies.map(s =>
      s.magic === magic && s.review.bindingId === saved.bindingId ? { ...s, review: saved } : s) } : old);
    void client.invalidateQueries({ queryKey: key });
  };
  if (denied) return <section className="op-panel" role="alert"><h2>运营权限已失效</h2>
    <button type="button" className="op-link mt-3" onClick={() => void signOut()}>退出并重新登录</button></section>;
  if (query.isPending) return <LoadingBlock label="正在核对生产账户…" />;
  if (!query.data || (query.error instanceof ApiError && [401, 403].includes(query.error.status)))
    return <ErrorNotice title="生产数据暂不可用" error={query.error} onRetry={() => void query.refetch()} />;
  return <>
    {query.isError && <p className="op-notice" role="alert">刷新失败，以下是上次成功读取的快照。</p>}
    <PortfolioView data={query.data} selected={selected} choose={choose} research={research} save={save} reload={() => void query.refetch()} />
    <div className="op-updated"><span>组合柜台快照 UTC · {utc(query.data.brokerAsOfUtc)}　读取 UTC · {utc(query.data.asOfUtc)}</span>
      <button type="button" className="op-link" disabled={query.isFetching} onClick={() => void query.refetch()}><RefreshCw size={13} />{query.isFetching ? '刷新中' : '刷新'}</button></div>
  </>;
}
