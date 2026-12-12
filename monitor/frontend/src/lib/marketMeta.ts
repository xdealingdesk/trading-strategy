/**
 * Display metadata for server enums. Every label describes what the field really means; nothing here may
 * promise more than the server reports (no "direct feed", "verified", latency or certification wording).
 */
import type { ArenaAccountModeDto, CfdMarketTickerDto } from '../types/arena';

export type Tone = 'ok' | 'warn' | 'danger' | 'neutral';

export const TONE_PILL: Record<Tone, string> = {
  ok: 'tx-pill-green',
  warn: 'tx-pill-yellow',
  danger: 'tx-pill-red',
  neutral: 'bg-[#23252B] text-[#C4CCCC]',
};

export const TONE_TEXT: Record<Tone, string> = {
  ok: 'text-[#86D99F]',
  warn: 'text-[#F2C366]',
  danger: 'text-[#F26682]',
  neutral: 'text-[#C4CCCC]',
};

export interface EnumMeta {
  label: string;
  tone: Tone;
  description: string;
}

/** CfdMarketTickerDto.quoteSource */
export function quoteSourceMeta(source: string | null | undefined): EnumMeta {
  switch ((source ?? '').toUpperCase()) {
    case 'LONDON_MT5':
      return { label: '经纪商报价', tone: 'ok', description: '来自经纪商实时行情源的报价' };
    case 'DELAYED_PROXY':
      return { label: '延迟报价', tone: 'warn', description: '第三方代理行情，存在延迟，价格仅供参考' };
    case 'SIMULATED':
      return { label: '模拟报价', tone: 'danger', description: '程序生成的模拟价格，不是真实市场行情' };
    default:
      return { label: '来源未知', tone: 'warn', description: `服务端未说明的报价来源：${source || '空'}` };
  }
}

/** CfdMarketTickerDto.marketStatus */
export function marketStatusMeta(status: string | null | undefined): EnumMeta {
  switch ((status ?? '').toUpperCase()) {
    case 'OPEN':
      return { label: '交易中', tone: 'ok', description: '市场开放，报价有效' };
    case 'CLOSED':
      return { label: '休市', tone: 'neutral', description: '市场休市，暂不接受下单' };
    case 'STALE':
      return { label: '报价过期', tone: 'danger', description: '报价超过有效期，暂不接受下单' };
    default:
      return { label: '状态未知', tone: 'warn', description: `服务端未说明的市场状态：${status || '空'}` };
  }
}

/**
 * Why an order for this market cannot be sent right now, or null when it can.
 * `feedDown` comes from useFeedHealth(): no quote update received for longer than the server's stale limit.
 */
export function tradeBlockReason(
  market: Pick<CfdMarketTickerDto, 'tradable' | 'marketStatus'> | null | undefined,
  feedDown: boolean,
): string | null {
  if (feedDown) return '行情中断，已暂停下单';
  if (!market) return '行情加载中';
  const status = (market.marketStatus ?? '').toUpperCase();
  if (status === 'CLOSED') return '休市中，暂不可交易';
  if (status === 'STALE') return '报价已过期，暂不可交易';
  if (!market.tradable) return '该品种当前不可交易';
  return null;
}

/** SmartTraderProfileDto.accountKind / LeaderboardEntryDto.accountKind */
export function accountKindMeta(kind: string | null | undefined): EnumMeta {
  switch ((kind ?? '').toUpperCase()) {
    case 'LIVE_STRATEGY':
      return { label: '实盘策略', tone: 'ok', description: '真实资金的策略账户' };
    case 'TEST_STRATEGY':
      return { label: '测试账户 · 券商委托', tone: 'warn', description: '策略向指定测试、Demo 或竞赛账户发送真实委托，成交使用券商回报。' };
    case 'SHADOW_STRATEGY':
      return {
        label: '影子盘策略',
        tone: 'warn',
        description: '影子盘：策略信号真实，按实时买卖价虚拟成交（含手续费与隔夜利息），不下真实订单，非真实资金',
      };
    case 'PAPER_USER':
      return { label: '模拟盘用户', tone: 'neutral', description: '使用虚拟资金的模拟盘用户' };
    case 'UNVERIFIED':
    case 'UNKNOWN':
      return {
        label: '账户性质待核实',
        tone: 'warn',
        description: '服务端尚未确认这是真实资金账户（未登记为实盘账户或券商信息不全），按非真实资金展示。',
      };
    default:
      return { label: '未分类', tone: 'neutral', description: `服务端未说明的账户类型：${kind || '空'}` };
  }
}

const ACCOUNT_MODE_NAMES: Record<string, string> = {
  SANDBOX: '练习账户',
  RANKED_100X: '排位账户',
  PRO_500X: '高杠杆排位账户',
};

/** Name of a paper account mode; unknown modes show the server's identifier. */
export function accountModeName(mode: string | null | undefined): string {
  const key = (mode ?? '').toUpperCase();
  return ACCOUNT_MODE_NAMES[key] ?? (mode || '—');
}

/** "排位账户 · 100x · 初始 $100,000" built from the server's mode definition. */
export function accountModeSummary(mode: ArenaAccountModeDto): string {
  const capital = mode.initialCapital.toLocaleString('en-US', { maximumFractionDigits: 0 });
  return `${accountModeName(mode.mode)} · ${mode.leverage}x · 初始 $${capital}${mode.ranked ? ' · 计入排行榜' : ' · 不计排行榜'}`;
}

const CATEGORY_LABELS: Record<string, string> = {
  ALL: '全部',
  METALS: '贵金属',
  INDICES: '指数',
  FOREX: '外汇',
  ENERGY: '能源',
};

export const MARKET_CATEGORIES = ['ALL', 'METALS', 'INDICES', 'FOREX', 'ENERGY'] as const;

export function categoryLabel(category: string): string {
  return CATEGORY_LABELS[category.toUpperCase()] ?? category;
}
