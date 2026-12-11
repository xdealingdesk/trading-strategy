import { fmtLots, fmtUsd } from '../../../lib/format';
import type { PaperCopyTaskDto, SmartTraderProfileDto } from '../../../types/arena';

/** The server marks the viewer's own public profile with badge "SELF"; it rejects copying yourself. */
export function isSelfTrader(trader: Pick<SmartTraderProfileDto, 'badge'>): boolean {
  return (trader.badge ?? '').toUpperCase() === 'SELF';
}

/*
 * Copy-task options exactly as the server accepts them (monitor/backend Arena/CopyTradeService.cs validates
 * sizingMode and exitMode against these values and rejects anything else).
 */
export const SIZING_MODES = ['FIXED_LOT', 'PROPORTIONAL', 'RISK_PCT'] as const;
export type SizingMode = (typeof SIZING_MODES)[number];

export const EXIT_MODES = ['MIRROR_AUTO', 'CUSTOM_TPSL', 'MANUAL'] as const;
export type ExitMode = (typeof EXIT_MODES)[number];

interface ModeMeta {
  label: string;
  description: string;
}

/** Wording follows the server's sizing rules; nothing here promises more than the server does. */
export const SIZING_META: Record<SizingMode, ModeMeta> = {
  FIXED_LOT: { label: '固定手数', description: '每笔跟单都使用你设定的手数。' },
  PROPORTIONAL: {
    label: '按净值比例',
    description: '手数 = 对方手数 × 你的模拟账户净值 ÷ 对方账户净值；对方净值未知时该笔跟单会被跳过。',
  },
  RISK_PCT: {
    label: '按风险定仓',
    description: '手数 = 亏损上限 ÷ 每手打到止损价时的亏损额；没有止损价的跟单会被跳过。',
  },
};

export const EXIT_META: Record<ExitMode, ModeMeta> = {
  MIRROR_AUTO: { label: '跟随离场', description: '复制对方的止损 / 止盈，对方平仓时同步平仓。' },
  CUSTOM_TPSL: {
    label: '自设止盈止损',
    description: '按你的开仓价百分比设置止盈 / 止损；对方平仓时不跟随。',
  },
  MANUAL: { label: '手动管理', description: '不设止损 / 止盈，对方平仓时不跟随，由你自行平仓。' },
};

/** Server limit for customTpPct / customSlPct (percent of the entry price). */
export const MAX_CUSTOM_PCT = 50;

/**
 * PaperCopyTaskDto plus the skip statistics the server sends (skippedCount, lastSkipReason, lastSkipUnix)
 * but src/types/arena.ts does not declare yet. Optional, because older servers omit them.
 */
export type CopyTaskView = PaperCopyTaskDto & {
  skippedCount?: number;
  lastSkipReason?: string | null;
  lastSkipUnix?: number | null;
};

function pctText(value: number | null | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? `${Number(value.toFixed(2))}%` : '未设';
}

const upper = (v: string | null | undefined) => (v ?? '').toUpperCase();

/** Position sizing of a task, e.g. "固定 0.1 手". Unknown server values are shown verbatim. */
export function sizingText(task: PaperCopyTaskDto): string {
  switch (upper(task.sizingMode)) {
    case 'FIXED_LOT':
      return `固定 ${fmtLots(task.fixedLots)} 手`;
    case 'PROPORTIONAL':
      return SIZING_META.PROPORTIONAL.label;
    case 'RISK_PCT':
      return `按风险 ${fmtUsd(task.maxRiskUsd)}`;
    default:
      return task.sizingMode || '—';
  }
}

/** Loss cap of a task; null for RISK_PCT where the cap is the sizing itself. */
export function riskCapText(task: PaperCopyTaskDto): string | null {
  if (upper(task.sizingMode) === 'RISK_PCT') return null;
  return task.maxRiskUsd > 0 ? `亏损上限 ${fmtUsd(task.maxRiskUsd)}` : '不设亏损上限';
}

export function exitText(task: PaperCopyTaskDto): string {
  switch (upper(task.exitMode)) {
    case 'MIRROR_AUTO':
      return EXIT_META.MIRROR_AUTO.label;
    case 'CUSTOM_TPSL':
      return `止盈 ${pctText(task.customTpPct)} · 止损 ${pctText(task.customSlPct)}`;
    case 'MANUAL':
      return EXIT_META.MANUAL.label;
    default:
      return task.exitMode || '—';
  }
}

export type AmountResult = { ok: true; value: number | null } | { ok: false; error: string };

interface AmountRules {
  /** Error for an empty field. Omit for optional fields: empty input then means "not set" (null). */
  requiredMessage?: string;
  min: number;
  /** true = `min` itself is valid (e.g. 0 = "no cap"). */
  minInclusive: boolean;
  max?: number;
}

/**
 * Parses an amount the user typed. Never substitutes a default value: the text is either valid as typed
 * or the caller shows the error and blocks the submit.
 */
export function parseAmount(text: string, rules: AmountRules): AmountResult {
  const t = text.trim();
  if (!t) return rules.requiredMessage ? { ok: false, error: rules.requiredMessage } : { ok: true, value: null };
  if (!/^\d+\.?\d*$|^\.\d+$/.test(t)) return { ok: false, error: '请输入数字（不含单位或符号）' };
  const value = Number(t);
  if (!Number.isFinite(value)) return { ok: false, error: '数值无效' };
  if (rules.minInclusive ? value < rules.min : value <= rules.min) {
    return { ok: false, error: rules.minInclusive ? `不能小于 ${rules.min}` : `必须大于 ${rules.min}` };
  }
  if (rules.max !== undefined && value > rules.max) return { ok: false, error: `不能超过 ${rules.max}` };
  return { ok: true, value };
}
