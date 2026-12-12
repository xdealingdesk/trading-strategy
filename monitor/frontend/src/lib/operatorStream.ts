import type { CloseReceipt, CloseTarget, OperatorPortfolio, OperatorSnapshot, OperatorStrategy } from '../types/operator';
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
  receipt: (message: CloseReceipt) => void;
}

export function closeTarget(frame: OperatorSnapshot, row: OperatorStrategy, position: OpenPositionDto, now: number): CloseTarget | null {
  const valid = (at: string | null, maxAge: number) => {
    const age = now - Date.parse(at ?? '');
    return age >= -500 && age <= maxAge;
  };
  const ticket = position.positionTicket;
  const { side, lots } = position;
  const account = row.accountPositions[0];
  const quotes = frame.quotes.filter(q => q.magic === row.magic && q.symbol === row.symbol);
  if (frame.closeEnabled !== true || !valid(frame.asOfUtc, 5_000) || !valid(row.brokerAsOfUtc, 10_000) ||
      row.state !== 'VERIFIED' || !row.online || !row.brokerVerified || !row.accountVerified || !row.review?.bindingId ||
      !valid(row.heartbeatUtc, 30_000) || !row.executionStatus || ['ALGO_DISABLED', 'UNKNOWN'].includes(row.executionStatus) ||
      row.accountPositions.length !== 1 || row.positions.length !== 1 || account.positionTicket !== ticket ||
      account.login !== position.login || account.magicNumber !== position.magicNumber ||
      account.symbol !== position.symbol || account.lots !== lots || account.side !== side ||
      quotes.length !== 1 || quotes[0].fresh !== true || !valid(quotes[0].timeUtc, 5_000) ||
      !Number.isSafeInteger(row.login) || row.login !== position.login || row.magic !== position.magicNumber ||
      !ticket || typeof ticket !== 'string' || !/^[1-9]\d{0,19}$/.test(ticket) || BigInt(ticket) > 18446744073709551615n ||
      row.positions[0].positionTicket !== ticket ||
      row.symbol !== position.symbol || !Number.isFinite(lots) || lots <= 0 || (side !== 'LONG' && side !== 'SHORT')) return null;
  return { login: row.login, magic: row.magic, symbol: row.symbol, bindingId: row.review.bindingId,
    positionTicket: ticket, lots, side };
}

export function targetKey(target: CloseTarget) {
  return JSON.stringify([target.bindingId, target.magic, target.login, target.symbol, target.positionTicket, target.side, target.lots]);
}

// A partial fill must not make an unresolved ticket eligible for resubmission.
export function ticketKey(target: CloseTarget) {
  return JSON.stringify([target.bindingId, target.login, target.positionTicket]);
}

export function createCloseBook() {
  return { blocked: new Map<string, CloseReceipt>(), last: null as CloseReceipt | null };
}
export type CloseBook = ReturnType<typeof createCloseBook>;

// One socket per signed-in workspace. No token in the URL, logs, React state or query cache.
export function startOperatorStream(listener: StreamListener, book = createCloseBook()) {
  let stopped = false;
  let current: WebSocket | null = null;
  let failures = 0;
  let timer: number;
  let generation = 0;
  let lastAt = 0;
  let lastCommand = 0;
  let latest: OperatorSnapshot | null = null;
  let pending: CloseReceipt | undefined;
  let deadline: number;

  function finish(status: CloseReceipt['status'], reason: string) {
    if (!pending) return;
    const receipt = { ...pending, status, reason };
    if (status !== 'PENDING') {
      window.clearTimeout(deadline);
      pending = undefined;
    }
    const key = ticketKey(receipt.target);
    if (status === 'REJECTED') book.blocked.delete(key);
    else book.blocked.set(key, receipt);
    book.last = receipt;
    if (!stopped) listener.receipt(receipt);
  }

  function close(expected: CloseTarget) {
    if (!latest || !current || current.readyState !== WebSocket.OPEN || pending || book.blocked.has(ticketKey(expected))
        || Date.now() - lastCommand < 2_250) return false;
    const row = latest.portfolio.strategies.find(s => s.magic === expected.magic);
    const position = row?.positions.find(p => p.positionTicket === expected.positionTicket);
    const target = row && position && closeTarget(latest, row, position, Date.now());
    if (!target || targetKey(target) !== targetKey(expected) || !globalThis.crypto?.randomUUID) return false;
    const { magic, bindingId, positionTicket, lots, side } = target;
    const requestId = crypto.randomUUID();
    lastCommand = Date.now();
    pending = { requestId, target, status: 'PENDING', reason: '等待服务端确认，尚未确认成交。' };
    book.blocked.set(ticketKey(target), pending);
    book.last = pending;
    listener.receipt(pending);
    deadline = window.setTimeout(() => finish('UNKNOWN', '回报超时，请先核对柜台持仓和成交。'), 15_000);
    try {
      current.send(JSON.stringify({ type: 'close', requestId, magic, bindingId, positionTicket, lots, side,
        issuedUtc: new Date().toISOString() }));
    } catch { finish('UNKNOWN', '发送状态未知，请先核对柜台持仓和成交。'); }
    return true;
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
            if (message.type !== 'execution' || !['PENDING', 'REJECTED', 'CLOSED', 'UNKNOWN'].includes(message.status)
                || typeof message.reason !== 'string') return;
            if (pending && message.requestId === pending.requestId) {
              finish(message.status, message.reason.slice(0, 250));
            } else if (message.status === 'CLOSED') {
              // A delayed confirmation can resolve a timeout, never reopen the ticket.
              for (const [key, old] of book.blocked) {
                if (old.status !== 'UNKNOWN' || old.requestId !== message.requestId) continue;
                const receipt = { ...old, status: 'CLOSED' as const, reason: message.reason.slice(0, 250) };
                book.blocked.set(key, receipt);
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
  return { stop, close };
}
