/**
 * Display metadata of the strategy library enums. Labels describe what the field means and nothing more:
 * shadow results are 影子盘 / 模拟, never 实盘 or 真实收益.
 */
import { fmtAgo } from './format';

/** One sentence that goes with every library performance figure (past results, backtests). */
export const LIBRARY_DISCLAIMER =
  '影子盘使用实时买卖价模拟成交。测试账户的委托及成交来自券商，资金用于测试。历史表现与回测结果不代表未来收益。';

/** EXTREME risk class, short form for cards. */
export const EXTREME_RISK_EXPLAIN = '马丁 / 网格类加仓策略：单边行情中可能亏掉分配资金的大部分。';

export interface StageMeta {
  label: string;
  /** Text colour class. */
  text: string;
  /** Background class of the progress meter. */
  bar: string;
}

const STAGES: Record<string, StageMeta> = {
  IDLE: { label: '观望', text: 'text-[#C4CCCC]', bar: 'bg-[#5D6466]' },
  SETUP: { label: '形成中', text: 'text-[#F2C366]', bar: 'bg-[#F2C366]' },
  ARMED: { label: '即将触发', text: 'text-[#F29966]', bar: 'bg-[#F29966]' },
  IN_POSITION: { label: '持仓中', text: 'text-[#54ADFF]', bar: 'bg-[#54ADFF]' },
  COOLDOWN: { label: '冷却', text: 'text-[#8E98A8]', bar: 'bg-[#8E98A8]' },
  HALTED: { label: '已熔断', text: 'text-[#F26682]', bar: 'bg-[#F26682]' },
};

export const LIBRARY_STAGES = ['IDLE', 'SETUP', 'ARMED', 'IN_POSITION', 'COOLDOWN', 'HALTED'] as const;

export function stageMeta(stage: string | null | undefined): StageMeta {
  return STAGES[(stage ?? '').toUpperCase()] ?? { label: stage || '—', text: 'text-[#C4CCCC]', bar: 'bg-[#5D6466]' };
}

export interface RiskMeta {
  label: string;
  /** Pill classes. */
  pill: string;
  description: string;
}

export const LIBRARY_RISKS = ['MEDIUM', 'HIGH', 'EXTREME'] as const;

export function riskMeta(risk: string | null | undefined): RiskMeta {
  switch ((risk ?? '').toUpperCase()) {
    case 'MEDIUM':
      return { label: '中风险', pill: 'bg-[#F2C366]/12 text-[#F2C366]', description: '常规止损的单仓策略，仍可能连续亏损。' };
    case 'HIGH':
      return { label: '高风险', pill: 'bg-[#F29966]/15 text-[#F29966]', description: '加仓或宽止损，回撤可能明显大于中风险策略。' };
    case 'EXTREME':
      return { label: '极高风险', pill: 'bg-[#F26682] text-[#0C0C0F]', description: EXTREME_RISK_EXPLAIN };
    default:
      return { label: risk || '风险未知', pill: 'bg-[#23252B] text-[#C4CCCC]', description: '服务端未说明的风险等级。' };
  }
}

export function biasMeta(bias: string | null | undefined): { label: string; text: string } {
  switch ((bias ?? '').toUpperCase()) {
    case 'LONG':
      return { label: '偏多', text: 'text-[#86D99F]' };
    case 'SHORT':
      return { label: '偏空', text: 'text-[#F26682]' };
    case 'NEUTRAL':
      return { label: '中性', text: 'text-[#C4CCCC]' };
    default:
      return { label: bias || '—', text: 'text-[#C4CCCC]' };
  }
}

export function signalActionMeta(action: string | null | undefined): { label: string; text: string; opens: boolean } {
  switch ((action ?? '').toUpperCase()) {
    case 'OPEN_LONG':
      return { label: '开多', text: 'text-[#86D99F]', opens: true };
    case 'OPEN_SHORT':
      return { label: '开空', text: 'text-[#F26682]', opens: true };
    case 'CLOSE_LONG':
      return { label: '平多', text: 'text-[#C4CCCC]', opens: false };
    case 'CLOSE_SHORT':
      return { label: '平空', text: 'text-[#C4CCCC]', opens: false };
    default:
      return { label: action || '—', text: 'text-[#C4CCCC]', opens: false };
  }
}

export function positionSideLabel(side: string | null | undefined): { label: string; text: string } {
  switch ((side ?? '').toUpperCase()) {
    case 'FLAT':
      return { label: '空仓', text: 'text-[#757E80]' };
    case 'LONG':
      return { label: '多头', text: 'text-[#86D99F]' };
    case 'SHORT':
      return { label: '空头', text: 'text-[#F26682]' };
    case 'HEDGED':
      return { label: '多空对冲', text: 'text-[#F2C366]' };
    default:
      return { label: side || '—', text: 'text-[#C4CCCC]' };
  }
}

const MODEL_LABELS: Record<string, string> = {
  '1-MINUTE OHLC': '1 分钟 OHLC',
  'EVERY TICK': '逐笔模拟报价',
  'EVERY TICK BASED ON REAL TICKS': '真实逐笔报价',
  'OPEN PRICES ONLY': '仅开盘价',
};

/** MT5 tester model, e.g. "1-minute OHLC" -> "1 分钟 OHLC". Unknown values verbatim. */
export function backtestModelLabel(model: string | null | undefined): string {
  const raw = (model ?? '').trim();
  return MODEL_LABELS[raw.toUpperCase()] ?? (raw || '模型未说明');
}

export function backtestEngineLabel(engine: string | null | undefined): string {
  switch ((engine ?? '').toUpperCase()) {
    case 'TESTER':
      return 'MT5 Tester · 测试器撮合';
    case 'TESTER_SHADOW':
      return 'MT5 Tester · EA 虚拟成交';
    default:
      return engine || '—';
  }
}

/** Milliseconds of an ISO time, or null. */
export function isoToMs(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

/** Viewer's local time "MM-DD HH:mm[:ss]". */
export function fmtIsoLocal(iso: string | null | undefined, withSeconds = false): string {
  const ms = isoToMs(iso);
  if (ms === null) return '—';
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  const base = `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return withSeconds ? `${base}:${pad(d.getSeconds())}` : base;
}

/** Keep the tester calendar date stable in all viewer timezones. */
export function fmtIsoDate(iso: string | null | undefined): string {
  const ms = isoToMs(iso);
  if (ms === null) return '—';
  return new Date(ms).toISOString().slice(0, 10);
}

/** "3 分钟前" */
export function fmtIsoAgo(iso: string | null | undefined, nowMs: number = Date.now()): string {
  const ms = isoToMs(iso);
  return ms === null ? '—' : fmtAgo(ms / 1000, nowMs);
}

/** Profit factor is meaningless without closed trades. */
export function fmtProfitFactor(pf: number | null | undefined, trades: number, hasLoss?: boolean | null, hasProfit?: boolean | null): string {
  if (!trades || typeof pf !== 'number' || !Number.isFinite(pf) || pf < 0) return '—';
  if (hasLoss === false) return hasProfit ? '∞' : '—';
  if (pf === 0 && hasLoss !== true) return '—';
  return pf.toFixed(2);
}

/** Drawdown as a loss figure ("-7.06%"), 0 / unknown as a dash-free neutral value. */
export function fmtDrawdownPct(dd: number | null | undefined): string {
  if (typeof dd !== 'number' || !Number.isFinite(dd)) return '—';
  if (dd === 0) return '0.00%';
  return `-${Math.abs(dd).toFixed(2)}%`;
}

export function drawdownClass(dd: number | null | undefined): string {
  return typeof dd === 'number' && Number.isFinite(dd) && dd !== 0 ? 'text-[#F26682]' : 'text-[#C4CCCC]';
}
