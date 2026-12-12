import { useState } from 'react';
import { ArrowDownRight, ArrowUpRight } from 'lucide-react';
import { fmtPrice } from '../../lib/format';
import { closeTarget, openTarget, reservationKey, targetKey, tradeGate, type TradeBook } from '../../lib/operatorStream';
import type { CloseTarget, OpenTarget, OperatorSnapshot, OperatorStrategy, TradeReceipt } from '../../types/operator';

export type Execution = {
  open: (target: OpenTarget) => boolean;
  close: (target: CloseTarget) => boolean;
  receipt: TradeReceipt | null;
  book: TradeBook;
};

const receiptLabels = { REJECTED: '被拒绝', UNKNOWN: '结果待核对', CLOSED: '已确认', OPENED: '已确认', PENDING: '处理中' };
const reviewWindowMs = 15_000;

export function ExecutionNotice({ receipt }: { receipt: TradeReceipt }) {
  const t = receipt.target;
  const closing = 'positionTicket' in t;
  return <div className="op-notice op-receipt mb-4" role="status">
    <b>{closing ? '平仓' : '开仓'}{receiptLabels[receipt.status]}</b> · 账户 {t.login} · {t.symbol} {t.side === 'LONG' ? '多' : '空'} {t.lots} 手
    {closing && <span> · 持仓 {t.positionTicket}</span>}
    <p>{receipt.reason}</p><small>请求编号 {receipt.requestId}</small>
  </div>;
}

function TicketClose({ target, execute, price }: { target: CloseTarget; execute: Execution; price: string }) {
  const [confirmUntil, setConfirmUntil] = useState(0);
  const [error, setError] = useState(false);
  function submit() {
    setConfirmUntil(0);
    setError(Date.now() >= confirmUntil || !execute.close(target));
  }
  return <div className="op-order-row">
    <p>持仓 {target.positionTicket} · {target.side === 'LONG' ? '多' : '空'} {target.lots} 手 · 参考平仓价 {price}</p>
    {Date.now() < confirmUntil ? <div role="group" aria-label="确认全量平仓" className="op-actions">
      <span>将按市价全部平仓，成交价可能变化。</span>
      <button type="button" className="op-link" onClick={() => setConfirmUntil(0)}>取消</button>
      <button type="button" className="op-close-commit" onClick={submit}>确认平仓</button>
    </div> : <button type="button" className="op-close-commit" onClick={() => { setError(false); setConfirmUntil(Date.now() + reviewWindowMs); }}>平仓</button>}
    {error && <p role="alert">未发送，请重新核对持仓与报价。</p>}
  </div>;
}

// Trading fields must not accept exponent notation or silently round an entered decimal.
function decimal(value: string) {
  return /^(?:\d{1,7}(?:\.\d{1,8})?|\.\d{1,8})$/.test(value) ? Number(value) : NaN;
}

type Context = { row: OperatorStrategy; frame: OperatorSnapshot; execute: Execution };

function TicketOpen({ row, frame, execute, blocked }: Context & { blocked?: string }) {
  const [side, setSide] = useState<OpenTarget['side'] | null>(null);
  const [lots, setLots] = useState('');
  const [sl, setSl] = useState('');
  const [tp, setTp] = useState('');
  const [confirmUntil, setConfirmUntil] = useState(0);
  const reviewing = Date.now() < confirmUntil;
  const [failed, setFailed] = useState(false);
  const target = side ? openTarget(frame, row, {
    side, lots: decimal(lots), stopLoss: decimal(sl), takeProfit: decimal(tp),
  }, Date.now()) : '请选择交易方向。';
  const quote = frame.quotes.find(q => q.magic === row.magic && q.symbol === row.symbol);
  const error = blocked || (typeof target === 'string' ? target : null);
  function choose(value: OpenTarget['side']) {
    if (value !== side) { setSl(''); setTp(''); setSide(value); }
  }
  function submit() {
    if (blocked || typeof target === 'string' || !reviewing) return;
    setConfirmUntil(0);
    setFailed(Date.now() >= confirmUntil || !execute.open(target));
  }
  return <>
    <fieldset className="op-order-fields" disabled={!!blocked || reviewing}>
      <div role="group" aria-label="交易方向">
        <button type="button" aria-pressed={side === 'LONG'} onClick={() => choose('LONG')}>
          <ArrowUpRight size={15} aria-hidden />买入做多</button>
        <button type="button" aria-pressed={side === 'SHORT'} onClick={() => choose('SHORT')}>
          <ArrowDownRight size={15} aria-hidden />卖出做空</button>
      </div>
      <label>手数<input inputMode="decimal" autoComplete="off" value={lots} onChange={e => setLots(e.target.value)} placeholder="输入手数" /></label>
      <label>止损价 SL<input inputMode="decimal" autoComplete="off" value={sl} onChange={e => setSl(e.target.value)} placeholder="绝对价格" /></label>
      <label>止盈价 TP<input inputMode="decimal" autoComplete="off" value={tp} onChange={e => setTp(e.target.value)} placeholder="绝对价格" /></label>
      {!reviewing && <button type="button" className="op-primary" disabled={!!error} onClick={() => { setFailed(false); setConfirmUntil(Date.now() + reviewWindowMs); }}>核对开仓</button>}
    </fieldset>
    {failed && <p role="alert">未发送，请确认最新行情和账户状态后重新核对。</p>}
    {error ? <p className="op-small">{error}</p> : typeof target !== 'string' && <p className="op-order-summary">
      {row.symbol} · {side === 'LONG' ? '买入' : '卖出'} {target.lots} 手 · 实时参考 {side === 'LONG' ? 'Ask' : 'Bid'} {fmtPrice(target.price, quote?.digits)}
      {' · '}止损 {target.stopLoss} · 止盈 {target.takeProfit}
      {' · '}毛盈亏比 {(Math.abs(target.takeProfit - target.price) / Math.abs(target.price - target.stopLoss)).toFixed(2)}
    </p>}
    <div className="op-order-row">
      <p className="op-small">市价成交可能出现滑点。绑定 EA 核验成本、风险和保证金并管理持仓，主动交易计入策略业绩。</p>
      {reviewing && <div className="op-actions" role="group" aria-label="确认市价开仓">
        <button type="button" className="op-link" onClick={() => setConfirmUntil(0)}>返回修改</button>
        <button type="button" className="op-close-commit" disabled={!!error} onClick={submit}>确认{side === 'LONG' ? '买入' : '卖出'}开仓</button>
      </div>}
    </div>
  </>;
}

function Controls({ row, frame, execute }: Context) {
  if (execute.receipt?.status === 'PENDING') return <p>等待当前交易回报，暂不可重复提交。</p>;
  const position = row.positions[0];
  const closing = !!position || row.accountPositions.length > 0;
  const quote = tradeGate(frame, row, closing ? 'close' : 'open', Date.now());
  if (closing) {
    if (typeof quote === 'string') return <p>{quote}</p>;
    const target = position && closeTarget(frame, row, position, Date.now());
    if (!target) return <p>请先核对专户持仓。仅允许平掉本户唯一且归属于当前 EA 的持仓。</p>;
    if (execute.book.blocked.has(reservationKey(target))) return <p>该票已提交平仓，请核对柜台回报。</p>;
    const price = fmtPrice(target.side === 'LONG' ? quote.bid : quote.ask, quote.digits);
    return <TicketClose key={targetKey(target)} target={target} price={price} execute={execute} />;
  }
  const entry = row.review && execute.book.blocked.get(reservationKey({ login: row.login, bindingId: row.review.bindingId }));
  if (entry) return <p>开仓请求 {entry.requestId} 等待核对柜台持仓和成交，禁止重复提交。</p>;
  return <TicketOpen key={typeof quote === 'string' ? 'paused' : 'ready'} row={row} frame={frame} execute={execute}
    blocked={typeof quote === 'string' ? quote : undefined} />;
}

export function OrderTicket({ row, frame, execute }: Omit<Context, 'frame'> & { frame?: OperatorSnapshot }) {
  const closing = row.accountPositions.length > 0 || row.positions.length > 0;
  return <section className="op-panel op-order" aria-label="专户交易">
    <div className="op-order-row"><h2>{closing ? '按票平仓' : '市价开仓'}</h2>
      <span className="op-badge is-warn">生产账户 {row.login} · {row.symbol}</span></div>
    {frame ? <Controls row={row} frame={frame} execute={execute} /> : <p>交易需要实时连接，当前只读。</p>}
  </section>;
}
