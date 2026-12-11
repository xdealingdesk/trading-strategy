import { fmtPoints } from '../../lib/format';

/** Volume / transaction counters only count executions on this platform, not the whole market. */
export const PLATFORM_FLOW_TITLE = '过去 24 小时本平台的成交（模拟盘用户与已发布策略），不是全市场成交量';

/** The server sends spread 0 when there is no quote: that is "unknown", not a zero spread. */
export function spreadText(spreadPts: number | null | undefined): string {
  return typeof spreadPts === 'number' && Number.isFinite(spreadPts) && spreadPts > 0 ? fmtPoints(spreadPts) : '—';
}

export function spreadTitle(healthy: boolean | null | undefined): string {
  return healthy
    ? '当前点差处于该品种的常见范围，且报价新鲜'
    : '点差偏宽、报价不新鲜或当前不可交易，交易成本可能更高';
}

/** Session labels arrive bilingual ("<Chinese> · <English>"): keep the Chinese part. */
export function sessionText(label: string | null | undefined): string | null {
  const zh = (label ?? '').split(' · ')[0].trim();
  return zh || null;
}

/**
 * Chinese text for CfdAuditDto.eaResonanceLabel. The server writes it in English ("No strategy position",
 * "2 EA long", "1 EA long · 1 EA short"); unknown formats are shown as sent.
 */
export function strategyPositionText(label: string | null | undefined): string | null {
  const raw = (label ?? '').trim();
  if (!raw) return null;
  if (/^no strategy position$/i.test(raw)) return '无策略持仓';
  const mixed = /^(\d+) EA long · (\d+) EA short$/i.exec(raw);
  if (mixed) return `策略持仓 ${mixed[1]} 多 · ${mixed[2]} 空`;
  const single = /^(\d+) EA (long|short)$/i.exec(raw);
  if (single) return `${single[1]} 个策略${single[2].toLowerCase() === 'long' ? '做多' : '做空'}`;
  return raw;
}
