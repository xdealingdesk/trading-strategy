import type { CloseTarget, OpenTarget, OperatorPortfolio, OperatorSnapshot, OperatorStrategy, TradeReceipt } from '../types/operator';
import type { OpenPositionDto } from '../types/quant';
import { apiUrl, getAccessToken } from './http';

export function streamUrl(origin: string, path = apiUrl('/api/operator/stream')) {
  const url = new URL(path, origin);
  if (url.username || url.password || url.search || url.hash) throw new Error('Invalid stream URL');
  if (url.protocol === 'https:') url.protocol = 'wss:';
  else if (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) url.protocol = 'ws:';
  else throw new Error('A secure WebSocket is required');
  return url.href;
}

export function parseSnapshot(data: unknown): OperatorSnapshot | null {
  if (typeof data !== 'string') return null;
  try {
    const frame: OperatorSnapshot = JSON.parse(data);
    const book = frame.portfolio;
    if (frame.type !== 'snapshot' || !Number.isSafeInteger(frame.seq) || frame.seq < 1 ||
        !Number.isFinite(Date.parse(frame.asOfUtc)) || !Array.isArray(frame.quotes) ||
        !Array.isArray(book.strategies) || book.strategies.length !== book.totalCount ||
        !Number.isFinite(Date.parse(book.asOfUtc))) return null;
    const symbols = new Map<number, string>();
    for (const row of book.strategies) {
      if (!Number.isSafeInteger(row.magic) || symbols.has(row.magic) || typeof row.symbol !== 'string' ||
          !Array.isArray(row.accountPositions) || !Array.isArray(row.positions) || !Array.isArray(row.recentTrades)) return null;
      symbols.set(row.magic, row.symbol);
    }
    // Invalid or mismatched prices must never suppress a valid broker position update.
    frame.quotes = frame.quotes.filter(q => q && symbols.has(q.magic) && q.symbol === symbols.get(q.magic) &&
      Number.isFinite(q.bid) && q.bid > 0 && Number.isFinite(q.ask) && q.ask >= q.bid &&
      Number.isFinite(Date.parse(q.timeUtc)) && typeof q.fresh === 'boolean');
    return frame;
  } catch { return null; }
}

// A push in flight before a note was saved may contain the older version.
export function keepNewerReviews(next: OperatorPortfolio, previous?: OperatorPortfolio) {
  if (!previous) return next;
  return { ...next, strategies: next.strategies.map(row => {
    const saved = previous.strategies.find(old => old.magic === row.magic)?.review;
    return saved && row.review && saved.bindingId === row.review.bindingId && saved.version > row.review.version
      ? { ...row, review: saved } : row;
  }) };
}

interface StreamListener {
  snapshot: (frame: OperatorSnapshot, first: boolean) => void;
  fallback: () => void;
  denied: () => void;
  renewing: () => void;
  receipt: (message: TradeReceipt) => void;
}

// The permission is per operation. A daily loss lock must never prevent a risk-reducing exit.
export function tradeGate(frame: OperatorSnapshot, row: OperatorStrategy, action: 'open' | 'close', now: number) {
  const valid = (at: string | null, maxAge: number) => {
    const age = now - Date.parse(at ?? '');
    return age >= -500 && age <= maxAge;
  };
  if ((action === 'open' ? frame.openEnabled : frame.closeEnabled) !== true) return '该账户未开放此操作。';
  if (!valid(frame.asOfUtc, 5_000) || !valid(row.brokerAsOfUtc, 10_000)) return '等待最新柜台快照。';
  if (row.state !== 'VERIFIED' || row.brokerVerified !== true || row.accountVerified !== true ||
      !Number.isSafeInteger(row.login) || !row.review?.bindingId) return '请先核对账户和策略绑定。';
  if (row.online !== true || !valid(row.heartbeatUtc, 30_000) || !row.executionStatus ||
      ['ALGO_DISABLED', 'UNKNOWN', 'STALE_HEARTBEAT'].includes(row.executionStatus)) return '请检查 EA 心跳和算法交易权限。';
  const quotes = frame.quotes.filter(q => q.magic === row.magic && q.symbol === row.symbol);
  if (quotes.length !== 1 || quotes[0].fresh !== true || !valid(quotes[0].timeUtc, 5_000) ||
      !(quotes[0].bid > 0 && quotes[0].ask >= quotes[0].bid && Number.isFinite(quotes[0].ask))) return '等待有效的实时买卖报价。';
  if (action === 'open') {
    if (row.positions.length !== 0 || row.accountPositions.length !== 0) return '专户已有持仓，不允许加仓。';
    const digits = quotes[0].digits;
    if (digits == null || !Number.isInteger(digits) || digits < 0 || digits > 8) return '等待柜台确认报价精度。';
    if (row.halted !== false || row.dayBlocked !== false) return '请核对 EA 日损锁和熔断状态。';
    if (row.executionStatus === 'OUTSIDE_WINDOW') return '当前在 EA 入场时段外。';
    if (row.executionStatus !== 'ACTIVE' || row.quotesFresh !== true) return '等待 EA 确认允许入场。';
  }
  return quotes[0];
}

export type OpenOrder = Pick<OpenTarget, 'side' | 'lots' | 'stopLoss' | 'takeProfit'>;

export function openTarget(frame: OperatorSnapshot, row: OperatorStrategy, order: OpenOrder, now: number): OpenTarget | string {
  const quote = tradeGate(frame, row, 'open', now);
  if (typeof quote === 'string') return quote;
  const { side, lots, stopLoss, takeProfit } = order;
  const valid = (n: number, digits: number) => Number.isFinite(n) && n > 0 && n < 1e12 && Number(n.toFixed(digits)) === n;
  if (side !== 'LONG' && side !== 'SHORT') return '请选择交易方向。';
  if (!valid(lots, 8)) return '请输入有效手数。';
  const long = side === 'LONG';
  const price = long ? quote.ask : quote.bid;
  const digits = quote.digits;
  if (digits == null || !valid(price, digits)) return '柜台报价精度异常。';
  if (!valid(stopLoss, digits) || !valid(takeProfit, digits)) return `止损和止盈均须填写正数，最多 ${digits} 位小数。`;
  if (long ? stopLoss >= quote.bid || takeProfit <= price : stopLoss <= quote.ask || takeProfit >= price)
    return long ? '买入止损须低于 Bid，止盈须高于 Ask。' : '卖出止损须高于 Ask，止盈须低于 Bid。';
  // Compare in price points to avoid accepting a 1:1 order due to floating-point rounding.
  const points = (n: number) => Math.round(n * 10 ** digits);
  if (Math.abs(points(takeProfit) - points(price)) <= Math.abs(points(price) - points(stopLoss)))
    return '目标盈利距离须大于止损距离。';
  return { login: row.login, magic: row.magic, symbol: row.symbol, bindingId: row.review.bindingId,
    price, lots, side, stopLoss, takeProfit };
}

export function closeTarget(frame: OperatorSnapshot, row: OperatorStrategy, position: OpenPositionDto, now: number): CloseTarget | null {
  const ticket = position.positionTicket;
  const { side, lots } = position;
  const account = row.accountPositions[0];
  if (typeof tradeGate(frame, row, 'close', now) === 'string' ||
      row.accountPositions.length !== 1 || row.positions.length !== 1 || account.positionTicket !== ticket ||
      account.login !== position.login || account.magicNumber !== position.magicNumber ||
      account.symbol !== position.symbol || account.lots !== lots || account.side !== side ||
      row.login !== position.login || row.magic !== position.magicNumber ||
      !ticket || typeof ticket !== 'string' || !/^[1-9]\d{0,19}$/.test(ticket) || BigInt(ticket) > 18446744073709551615n ||
      row.positions[0].positionTicket !== ticket ||
      row.symbol !== position.symbol || !Number.isFinite(lots) || lots <= 0 || (side !== 'LONG' && side !== 'SHORT')) return null;
  return { login: row.login, magic: row.magic, symbol: row.symbol, bindingId: row.review.bindingId,
    positionTicket: ticket, lots, side };
}

export function targetKey(target: CloseTarget) {
  return JSON.stringify([target.bindingId, target.magic, target.login, target.symbol, target.positionTicket, target.side, target.lots]);
}

// Reserve entries by account binding and exits by ticket, even after a partial fill.
export function reservationKey(target: { bindingId: string; login: number; positionTicket?: string }) {
  return JSON.stringify([target.bindingId, target.login, target.positionTicket ?? 'open']);
}

export function createTradeBook() {
  return { blocked: new Map<string, TradeReceipt>(), last: null as TradeReceipt | null };
}
export type TradeBook = ReturnType<typeof createTradeBook>;

// Never release an entry on an old flat snapshot or UNKNOWN. Require broker evidence
// of the newly opened position before another flat state can accept a new entry.
function observeEntries(book: TradeBook, frame: OperatorSnapshot) {
  for (const row of frame.portfolio.strategies) {
    if (!row.review?.bindingId || row.state !== 'VERIFIED' || !row.brokerVerified || !row.accountVerified ||
        row.positions.length !== 1 || row.accountPositions.length !== 1) continue;
    const key = reservationKey({ login: row.login, bindingId: row.review.bindingId });
    const receipt = book.blocked.get(key);
    if (receipt?.status !== 'OPENED') continue;
    const { target } = receipt;
    const p = row.positions[0];
    if (p.positionTicket && p.positionTicket === row.accountPositions[0].positionTicket &&
        p.login === target.login && p.magicNumber === target.magic && p.symbol === target.symbol &&
        p.side === target.side && p.lots === target.lots) book.blocked.delete(key);
  }
}

// One socket per signed-in workspace. No token in the URL, logs, React state or query cache.
export function startOperatorStream(listener: StreamListener, book = createTradeBook()) {
  let stopped = false;
  let current: WebSocket | null = null;
  let failures = 0;
  let timer: number;
  let generation = 0;
  let lastAt = 0;
  let lastCommand = 0;
  let latest: OperatorSnapshot | null = null;
  let pending: TradeReceipt | undefined;
  let deadline: number;

  function finish(status: TradeReceipt['status'], reason: string) {
    if (!pending) return;
    const receipt = { ...pending, status, reason };
    if (status !== 'PENDING') {
      window.clearTimeout(deadline);
      pending = undefined;
    }
    const key = reservationKey(receipt.target);
    if (status === 'REJECTED') book.blocked.delete(key);
    else book.blocked.set(key, receipt);
    if (status === 'OPENED' && latest) observeEntries(book, latest);
    book.last = receipt;
    if (!stopped) listener.receipt(receipt);
  }

  function submit(target: OpenTarget | CloseTarget) {
    if (!current || current.readyState !== WebSocket.OPEN || pending || book.blocked.has(reservationKey(target))
        || Date.now() - lastCommand < 2_250 || !globalThis.crypto?.randomUUID) return false;
    const { magic, bindingId, lots, side } = target;
    const action = 'positionTicket' in target
      ? { type: 'close', positionTicket: target.positionTicket }
      : { type: 'open', price: target.price, stopLoss: target.stopLoss, takeProfit: target.takeProfit };
    const requestId = crypto.randomUUID();
    lastCommand = Date.now();
    pending = { requestId, target, status: 'PENDING', reason: '等待服务端确认，尚未确认成交。' };
    book.blocked.set(reservationKey(target), pending);
    book.last = pending;
    listener.receipt(pending);
    deadline = window.setTimeout(() => finish('UNKNOWN', '回报超时，请先核对柜台持仓和成交。'), 15_000);
    try {
      current.send(JSON.stringify({ ...action, requestId, magic, bindingId, lots, side, issuedUtc: new Date().toISOString() }));
    } catch { finish('UNKNOWN', '发送状态未知，请先核对柜台持仓和成交。'); }
    return true;
  }

  function open(expected: OpenTarget) {
    if (!latest) return false;
    const row = latest.portfolio.strategies.find(s => s.magic === expected.magic);
    const target = row && openTarget(latest, row, expected, Date.now());
    return !!target && typeof target !== 'string' && target.bindingId === expected.bindingId &&
      target.login === expected.login && target.symbol === expected.symbol && target.price === expected.price && submit(target);
  }

  function close(expected: CloseTarget) {
    if (!latest) return false;
    const row = latest.portfolio.strategies.find(s => s.magic === expected.magic);
    const position = row?.positions.find(p => p.positionTicket === expected.positionTicket);
    const target = row && position && closeTarget(latest, row, position, Date.now());
    return !!target && targetKey(target) === targetKey(expected) && submit(target);
  }

  function disconnect() {
    generation++;
    window.clearTimeout(timer);
    const ws = current;
    current = null;
    latest = null;
    finish('UNKNOWN', '连接中断，请先核对柜台持仓和成交。');
    ws?.close();
  }

  function retry() {
    disconnect();
    if (stopped) return;
    listener.fallback();
    const delay = Math.min(20_000, 500 * 2 ** Math.min(failures++, 6));
    timer = window.setTimeout(connect, delay + Math.floor(Math.random() * 250));
  }

  function deny() {
    stopped = true;
    disconnect();
    listener.denied();
  }

  async function connect(renew = false) {
    if (stopped) return;
    const epoch = ++generation;
    const active = () => epoch === generation && !stopped;
    timer = window.setTimeout(retry, 10_000);
    const token = await getAccessToken(renew);
    if (!active()) return;
    if (!token) { deny(); return; }
    try {
      const ws = new WebSocket(streamUrl(window.location.origin));
      current = ws;
      let seq = 0;
      ws.onopen = () => {
        if (!active()) return;
        try { ws.send(JSON.stringify({ type: 'auth', token })); }
        catch { retry(); }
      };
      ws.onmessage = event => {
        if (!active()) return;
        const frame = parseSnapshot(event.data);
        if (!frame) {
          try {
            const message = JSON.parse(event.data);
            if (message.type !== 'execution' || !['PENDING', 'REJECTED', 'OPENED', 'CLOSED', 'UNKNOWN'].includes(message.status)
                || typeof message.reason !== 'string') return;
            const success = message.status === 'OPENED' || message.status === 'CLOSED';
            const matches = (r: TradeReceipt) => !success || ('positionTicket' in r.target) === (message.status === 'CLOSED');
            if (pending && message.requestId === pending.requestId) {
              if (matches(pending)) finish(message.status, message.reason.slice(0, 250));
            } else if (success) {
              // A delayed confirmation can resolve a timeout, never reopen the ticket.
              for (const [key, old] of book.blocked) {
                if (old.status !== 'UNKNOWN' || old.requestId !== message.requestId || !matches(old)) continue;
                const receipt = { ...old, status: message.status, reason: message.reason.slice(0, 250) };
                book.blocked.set(key, receipt);
                if (latest) observeEntries(book, latest);
                if (book.last?.requestId === receipt.requestId) {
                  book.last = receipt;
                  listener.receipt(receipt);
                }
              }
            }
          } catch { /* malformed frames do not extend any deadline */ }
          return;
        }
        if (frame.seq <= seq) return;
        const first = seq === 0;
        latest = frame;
        observeEntries(book, frame);
        seq = frame.seq;
        lastAt = Date.now();
        failures = 0;
        window.clearTimeout(timer);
        // The server also sends a full snapshot during a quote holiday.
        timer = window.setTimeout(retry, 12_000);
        listener.snapshot(frame, first);
      };
      ws.onclose = event => {
        if (!active()) return;
        if (event.code === 4403 || (event.code === 4401 && renew && !seq)) deny();
        else if (event.code === 4401) {
          disconnect();
          listener.renewing();
          void connect(true);
        } else retry();
      };
      // A WebSocket error is followed by close; the watchdog also covers stalled handshakes.
    } catch { retry(); }
  }

  function resume() {
    if (stopped || document.hidden || (current && lastAt && Date.now() - lastAt < 12_000)) return;
    disconnect();
    listener.fallback();
    void connect();
  }
  document.addEventListener('visibilitychange', resume);
  window.addEventListener('online', resume);
  void connect();
  function stop() {
    stopped = true;
    disconnect();
    document.removeEventListener('visibilitychange', resume);
    window.removeEventListener('online', resume);
    window.removeEventListener('tx:session-ended', stop);
  }
  window.addEventListener('tx:session-ended', stop);
  return { stop, open, close };
}
