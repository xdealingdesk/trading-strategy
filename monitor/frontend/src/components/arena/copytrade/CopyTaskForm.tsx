import React, { useId, useState } from 'react';
import { AlertTriangle, Plus, X } from 'lucide-react';
import { useMarket, usePaperAccount } from '../../../hooks/useArenaData';
import { useTradeActions } from '../../../hooks/useTradeActions';
import { useZeroOvernight } from '../../../hooks/useZeroOvernight';
import { defaultLotsText, FALLBACK_LOT_SPEC, lotSpecOf, parseLots } from '../../../lib/lots';
import { accountKindMeta } from '../../../lib/marketMeta';
import type { PaperCopyTaskDto, SmartTraderProfileDto } from '../../../types/arena';
import { LotInput } from '../../ui/LotInput';
import { AccountKindBadge } from './AccountKindBadge';
import {
  EXIT_META,
  EXIT_MODES,
  isSelfTrader,
  MAX_CUSTOM_PCT,
  parseAmount,
  SIZING_META,
  SIZING_MODES,
  type AmountResult,
  type ExitMode,
  type SizingMode,
} from './copyTaskMeta';

interface CopyTaskFormProps {
  traders: SmartTraderProfileDto[];
  tradersState: 'loading' | 'error' | 'ready';
  tasks: PaperCopyTaskDto[];
  selectedId: string | null;
  onSelect: (traderId: string | null) => void;
  /** traderId requested from another view that is not in the list (shown as a notice, never guessed). */
  missingTargetId: string | null;
  onDismissMissing: () => void;
  formRef: React.RefObject<HTMLFormElement | null>;
}

const NOT_SET: AmountResult = { ok: true, value: null };

/** Why the chosen copy target cannot be submitted, or null. Mirrors the server's create-task checks. */
function targetProblem(
  state: CopyTaskFormProps['tradersState'],
  selectedId: string | null,
  trader: SmartTraderProfileDto | null,
  tasks: PaperCopyTaskDto[],
): string | null {
  if (state === 'error') return '交易员列表加载失败，暂时无法创建跟单';
  if (state === 'loading') return '交易员列表尚未加载';
  if (!selectedId) return '请选择跟单对象';
  if (!trader) return '该交易员已不在可跟单列表中，请重新选择';
  if (isSelfTrader(trader)) return '不能跟单自己的账户';
  if (trader.copyable === false) {
    return trader.copyBlockedReason || `${trader.primarySymbol || '该策略'} 暂不支持模拟跟单`;
  }
  if (tasks.some((t) => t.targetTraderId === trader.traderId)) {
    return `你已在跟单 ${trader.handle}，可在任务列表中暂停或删除`;
  }
  return null;
}

const FIELD =
  'font-mono-num w-full rounded-lg border bg-[#0C0C0F] px-3 py-1.5 text-xs font-bold text-[#F0F5F5] outline-none placeholder:font-sans placeholder:font-normal placeholder:text-[#5D6466]';
const fieldBorder = (error: boolean) => (error ? 'border-[#F26682]/70' : 'border-[#2A2D36] focus:border-[#86D99F]');

const FieldError: React.FC<{ id?: string; text: string | null }> = ({ id, text }) =>
  text ? (
    <p id={id} role="alert" className="mt-1 text-[10.5px] font-semibold text-[#F26682]">
      {text}
    </p>
  ) : null;

function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
  meta,
}: {
  label: string;
  options: readonly T[];
  value: T;
  onChange: (v: T) => void;
  meta: Record<T, { label: string; description: string }>;
}) {
  return (
    <div role="group" aria-label={label}>
      <div className="mb-1.5 text-[11px] font-semibold text-[#C4CCCC]">{label}</div>
      <div className="grid grid-cols-3 gap-1.5">
        {options.map((id) => (
          <button
            key={id}
            type="button"
            onClick={() => onChange(id)}
            aria-pressed={value === id}
            className={`rounded-lg border py-1.5 text-[11px] font-bold transition ${
              value === id
                ? 'border-[#86D99F] bg-[#86D99F]/15 text-[#86D99F]'
                : 'border-[#252830] bg-[#0C0C0F] text-[#757E80] hover:text-[#C4CCCC]'
            }`}
          >
            {meta[id].label}
          </button>
        ))}
      </div>
      <p className="mt-1 text-[10.5px] leading-relaxed text-[#757E80]">{meta[value].description}</p>
    </div>
  );
}

/**
 * Creates a copy task (POST /api/arena/copy-tasks). Every field is validated inline as typed; nothing is
 * replaced by a default behind the user's back. The server validates again and its message is shown.
 */
export const CopyTaskForm: React.FC<CopyTaskFormProps> = ({
  traders,
  tradersState,
  tasks,
  selectedId,
  onSelect,
  missingTargetId,
  onDismissMissing,
  formRef,
}) => {
  const { createCopyTask } = useTradeActions();
  const zeroOvernightInfo = useZeroOvernight();
  const account = usePaperAccount().data;
  const traderFieldId = useId();
  const riskFieldId = useId();
  const riskHintId = useId();
  const tpFieldId = useId();
  const slFieldId = useId();
  const titleId = useId();

  const selectedTrader = selectedId ? (traders.find((t) => t.traderId === selectedId) ?? null) : null;
  // Lot rules of the trader's main instrument; the fallback spec applies while it is unknown.
  const market = useMarket(selectedTrader?.primarySymbol || null);
  const spec = lotSpecOf(market);

  const [sizing, setSizing] = useState<SizingMode>('FIXED_LOT');
  const [exit, setExit] = useState<ExitMode>('MIRROR_AUTO');
  const [lotsText, setLotsText] = useState(() => defaultLotsText(FALLBACK_LOT_SPEC));
  const [riskText, setRiskText] = useState('');
  const [tpText, setTpText] = useState('');
  const [slText, setSlText] = useState('');
  // null = untouched: follow the account's own zero-overnight default.
  const [zeroChoice, setZeroChoice] = useState<boolean | null>(null);
  const [attempted, setAttempted] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const forceZeroOvernight = zeroChoice ?? account?.zeroOvernightDefault ?? true;
  const isFixed = sizing === 'FIXED_LOT';
  const isRiskSizing = sizing === 'RISK_PCT';
  const isCustomExit = exit === 'CUSTOM_TPSL';

  const lots = isFixed ? parseLots(lotsText, spec) : null;
  const risk = parseAmount(riskText, {
    requiredMessage: isRiskSizing ? '请输入亏损上限（按风险定仓须大于 0）' : '请输入亏损上限，填 0 表示不设上限',
    min: 0,
    minInclusive: !isRiskSizing,
  });
  const pctRules = { min: 0, minInclusive: false, max: MAX_CUSTOM_PCT };
  const tp = isCustomExit ? parseAmount(tpText, pctRules) : NOT_SET;
  const sl = isCustomExit ? parseAmount(slText, pctRules) : NOT_SET;

  const targetError = targetProblem(tradersState, selectedId, selectedTrader, tasks);
  const riskWithoutStop = isRiskSizing && (exit === 'MANUAL' || (isCustomExit && sl.ok && sl.value === null));
  const tpSlMissing = isCustomExit && tp.ok && sl.ok && tp.value === null && sl.value === null;
  const comboError = riskWithoutStop
    ? '按风险定仓需要止损价：请选择「跟随离场」，或在自设止盈止损中填写止损'
    : tpSlMissing
      ? '自设止盈止损：请至少填写止盈或止损中的一项'
      : null;

  const invalid = Boolean(targetError || (lots && !lots.ok) || !risk.ok || !tp.ok || !sl.ok || comboError);
  // Conflicting choices are flagged at once; fields that are merely still empty only after a submit attempt.
  const showTargetError = attempted || selectedId !== null ? targetError : null;
  const riskError = !risk.ok && (attempted || riskText.trim() !== '') ? risk.error : null;
  const showComboError = attempted || riskWithoutStop ? comboError : null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAttempted(true);
    if (submitting || invalid || !selectedTrader || !risk.ok || risk.value === null || !tp.ok || !sl.ok) return;
    setSubmitting(true);
    const created = await createCopyTask({
      targetTraderId: selectedTrader.traderId,
      sizingMode: sizing,
      // Only FIXED_LOT uses the lot size; the server ignores it otherwise.
      fixedLots: lots && lots.ok ? lots.lots : 0,
      maxRiskUsd: risk.value,
      exitMode: exit,
      customTpPct: isCustomExit ? tp.value : null,
      customSlPct: isCustomExit ? sl.value : null,
      forceZeroOvernight,
    });
    setSubmitting(false);
    if (created) {
      setAttempted(false);
      onSelect(null);
    }
  };

  const kindMeta = selectedTrader ? accountKindMeta(selectedTrader.accountKind) : null;
  const symbol = selectedTrader?.primarySymbol || '';
  const pctField = (id: string, label: string, text: string, setText: (v: string) => void, result: AmountResult) => (
    <div>
      <label htmlFor={id} className="mb-1 block text-[11px] font-semibold text-[#757E80]">
        {label}
      </label>
      <input
        id={id}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="不设置"
        aria-invalid={!result.ok || undefined}
        className={`${FIELD} ${fieldBorder(!result.ok)}`}
      />
      <FieldError text={result.ok ? null : result.error} />
    </div>
  );

  return (
    <form
      ref={formRef}
      onSubmit={(e) => void submit(e)}
      noValidate
      aria-labelledby={titleId}
      className="tx-panel h-fit scroll-mt-3 rounded-xl p-4"
    >
      <div className="flex items-center gap-2 border-b border-[#22242A] pb-3">
        <Plus className="h-4 w-4 text-[#86D99F]" />
        <h3 id={titleId} className="text-sm font-extrabold text-[#F0F5F5]">
          创建模拟跟单
        </h3>
      </div>
      <p className="mt-2.5 text-[10.5px] leading-relaxed text-[#757E80]">
        跟单只在你的模拟账户中以虚拟资金、按当前报价成交，不会在任何真实账户下单；手续费、隔夜利息与保证金规则和手动下单相同。
      </p>

      {missingTargetId && (
        <div role="alert" className="mt-3 flex items-start gap-2 rounded-lg border border-[#F2C366]/40 bg-[#221C10] px-3 py-2">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#F2C366]" />
          <p className="min-w-0 flex-1 text-[11px] leading-relaxed break-words text-[#F2C366]">
            未在可跟单列表中找到指定的交易员（ID：{missingTargetId}），可能已下线或未公开资料。请从列表中重新选择。
          </p>
          <button
            type="button"
            onClick={onDismissMissing}
            aria-label="关闭提示"
            className="rounded p-0.5 text-[#F2C366]/80 transition hover:text-[#F2C366]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <div className="mt-3.5 space-y-3.5 text-xs">
        <div>
          <label htmlFor={traderFieldId} className="mb-1 block text-[11px] font-semibold text-[#C4CCCC]">
            跟单对象
          </label>
          <select
            id={traderFieldId}
            value={selectedTrader ? selectedTrader.traderId : ''}
            onChange={(e) => onSelect(e.target.value || null)}
            disabled={tradersState !== 'ready' || traders.length === 0}
            aria-invalid={showTargetError ? true : undefined}
            className={`w-full rounded-lg border bg-[#0C0C0F] px-3 py-2 text-xs font-semibold text-[#F0F5F5] outline-none disabled:opacity-60 ${fieldBorder(
              Boolean(showTargetError),
            )}`}
          >
            <option value="">
              {tradersState === 'loading'
                ? '加载中…'
                : tradersState === 'error'
                  ? '交易员列表加载失败'
                  : traders.length === 0
                    ? '暂无可跟单的交易员'
                    : '请选择跟单对象'}
            </option>
            {traders.map((t) => {
              const self = isSelfTrader(t);
              const already = tasks.some((task) => task.targetTraderId === t.traderId);
              return (
                <option key={t.traderId} value={t.traderId} disabled={self || already}>
                  {t.handle} · {accountKindMeta(t.accountKind).label} · {t.primarySymbol || '—'}
                  {self ? '（你的账户）' : already ? '（已在跟单）' : ''}
                </option>
              );
            })}
          </select>
          <FieldError text={showTargetError} />
          {selectedTrader && kindMeta && (
            <p className="mt-1.5 flex items-start gap-1.5 text-[10.5px] leading-relaxed text-[#757E80]">
              <AccountKindBadge kind={selectedTrader.accountKind} />
              <span>{kindMeta.description}</span>
            </p>
          )}
        </div>

        <Segmented label="仓位方式" options={SIZING_MODES} value={sizing} onChange={setSizing} meta={SIZING_META} />

        {isFixed && (
          <div>
            <LotInput value={lotsText} onChange={setLotsText} spec={spec} quickOptions label="每笔跟单手数" />
            <p className="mt-1 text-[10px] leading-relaxed text-[#5D6466]">
              {market
                ? `手数规则取自 ${market.symbol}；跟单其他品种时按该品种的步长向下取整，低于最小手数的跟单会被跳过。`
                : `未获取到${symbol ? ` ${symbol} ` : '对方主要品种'}的手数规则，暂按通用规则校验；服务端会再次校验。`}
            </p>
          </div>
        )}

        <div>
          <label htmlFor={riskFieldId} className="mb-1 block text-[11px] font-semibold text-[#757E80]">
            单笔亏损上限（USD）
          </label>
          <input
            id={riskFieldId}
            type="text"
            inputMode="decimal"
            autoComplete="off"
            value={riskText}
            onChange={(e) => setRiskText(e.target.value)}
            placeholder={isRiskSizing ? '例如 200' : '例如 200；填 0 表示不设上限'}
            aria-invalid={riskError ? true : undefined}
            aria-describedby={riskHintId}
            className={`${FIELD} ${fieldBorder(Boolean(riskError))}`}
          />
          <FieldError text={riskError} />
          <p id={riskHintId} className="mt-1 text-[10px] leading-relaxed text-[#5D6466]">
            {isRiskSizing
              ? '手数按「亏损上限 ÷ 每手打到止损时的亏损额」计算。'
              : '按止损价计算：单笔可能亏损超过上限时自动减少手数；没有止损价时不生效。'}
          </p>
        </div>

        <Segmented label="离场方式" options={EXIT_MODES} value={exit} onChange={setExit} meta={EXIT_META} />

        {isCustomExit && (
          <div className="grid grid-cols-2 gap-2.5">
            {pctField(tpFieldId, '止盈（开仓价的 %）', tpText, setTpText, tp)}
            {pctField(slFieldId, '止损（开仓价的 %）', slText, setSlText, sl)}
          </div>
        )}

        <FieldError text={showComboError} />

        <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-[#252830] bg-[#0C0C0F] px-3 py-2">
          <input
            type="checkbox"
            checked={forceZeroOvernight}
            onChange={(e) => setZeroChoice(e.target.checked)}
            className="mt-0.5 h-3.5 w-3.5 accent-[#86D99F]"
          />
          <span>
            <span className="text-[11.5px] font-bold text-[#F0F5F5]">跟单持仓开启零过夜</span>
            <span className="mt-0.5 block text-[10.5px] leading-relaxed text-[#757E80]">{zeroOvernightInfo.explain}</span>
          </span>
        </label>

        <button
          type="submit"
          disabled={submitting || tradersState !== 'ready' || traders.length === 0}
          className="w-full rounded-lg bg-[#86D99F] py-2.5 text-xs font-extrabold text-[#0C0C0F] transition hover:bg-[#9BE3B1] disabled:cursor-not-allowed disabled:opacity-50"
        >
          {submitting ? '创建中…' : '创建模拟跟单'}
        </button>
        {attempted && invalid && !submitting && (
          <p role="alert" className="text-center text-[10.5px] font-semibold text-[#F26682]">
            请先修正上方标红的项目
          </p>
        )}
      </div>
    </form>
  );
};
