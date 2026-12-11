import React, { useEffect, useRef, useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import { useArenaConfig } from '../../hooks/useArenaData';

/*
 * LEGAL REVIEW REQUIRED
 * The risk wording below (RISK_STATEMENTS, the badge tooltip and the footer) was written by engineering as
 * a placeholder that states the three required points. It has NOT been reviewed by a lawyer. Before the
 * product is offered to the public the owner must have the text, its placement and the acknowledgement
 * flow reviewed for every jurisdiction the product is offered in (CFD marketing is regulated).
 * Bump RISK_ACK_VERSION whenever the wording changes so that every user acknowledges the new text.
 */
const RISK_ACK_VERSION = 'v1';
const RISK_ACK_STORAGE_KEY = `tradingx_risk_ack_${RISK_ACK_VERSION}`;

export const RISK_STATEMENTS: readonly string[] = [
  '差价合约（CFD）属于高风险杠杆产品，可能导致快速且重大的亏损。',
  '本平台为模拟盘：使用虚拟资金，不涉及真实资金交易；模拟盘成绩不代表实盘表现。',
  '本平台展示的行情、策略数据与用户观点仅供参考，不构成任何投资建议。',
];

function hasAcknowledged(): boolean {
  try {
    return Boolean(window.localStorage.getItem(RISK_ACK_STORAGE_KEY));
  } catch {
    return false;
  }
}

function storeAcknowledgement(): void {
  try {
    window.localStorage.setItem(RISK_ACK_STORAGE_KEY, new Date().toISOString());
  } catch {
    // Storage unavailable (private mode): the notice is shown again on the next visit.
  }
}

/** Persistent label: everything tradable in this product is paper trading. Shown in the header at all times. */
export const PaperBadge: React.FC<{ className?: string }> = ({ className = '' }) => (
  <span
    title="模拟盘：使用虚拟资金，不涉及真实资金交易"
    className={`inline-flex shrink-0 items-center rounded border border-[#F2C366]/50 bg-[#F2C366]/15 px-1.5 py-0.5 text-[10.5px] font-extrabold tracking-wide text-[#F2C366] ${className}`}
  >
    模拟盘
  </span>
);

/** DEMO environment = the server runs on simulated data. Must be visible wherever prices are shown. */
export const EnvironmentNotice: React.FC = () => {
  const { data: config } = useArenaConfig();
  if (!config || String(config.environment).toUpperCase() !== 'DEMO') return null;
  return (
    <div
      role="status"
      className="border-b border-[#F2C366]/30 bg-[#221C10] px-3 py-1 text-center text-[11px] font-semibold text-[#F2C366]"
    >
      演示环境：当前行情与策略数据由程序模拟生成，不是真实市场数据。
    </div>
  );
};

/** Risk disclosure shown at the bottom of every page. */
export const RiskFooter: React.FC = () => {
  const { data: config } = useArenaConfig();
  const serverDisclaimer = config?.disclaimer?.trim();
  return (
    <footer className="mt-6 border-t border-[#22242A] px-1 pt-3 pb-4 text-[10.5px] leading-relaxed text-[#757E80]">
      <div className="mb-1 flex items-center gap-1.5 font-bold text-[#C4CCCC]">
        <ShieldAlert className="h-3.5 w-3.5 text-[#F2C366]" />
        风险提示
      </div>
      <p>{RISK_STATEMENTS.join('')}</p>
      {serverDisclaimer && <p className="mt-1">{serverDisclaimer}</p>}
    </footer>
  );
};

/**
 * First-visit acknowledgement. It blocks the application until the user confirms; there is no close
 * button and Escape does nothing. The confirmation is stored per browser and per text version.
 */
export const RiskAcknowledgement: React.FC = () => {
  const [open, setOpen] = useState<boolean>(() => !hasAcknowledged());
  const buttonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (open) buttonRef.current?.focus();
  }, [open]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm">
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="tx-risk-title"
        aria-describedby="tx-risk-body"
        className="w-full max-w-md rounded-2xl border border-[#2B2D36] bg-[#15161A] p-6 shadow-2xl"
      >
        <div className="flex items-center gap-2">
          <ShieldAlert className="h-5 w-5 text-[#F2C366]" />
          <h2 id="tx-risk-title" className="text-base font-extrabold text-[#F0F5F5]">
            风险提示
          </h2>
          <PaperBadge className="ml-auto" />
        </div>
        <ol id="tx-risk-body" className="mt-4 list-decimal space-y-2.5 pl-5 text-[13px] leading-relaxed text-[#C4CCCC]">
          {RISK_STATEMENTS.map((statement) => (
            <li key={statement}>{statement}</li>
          ))}
        </ol>
        <button
          ref={buttonRef}
          type="button"
          onClick={() => {
            storeAcknowledgement();
            setOpen(false);
          }}
          className="mt-6 w-full rounded-xl bg-[#86D99F] py-2.5 text-sm font-extrabold text-[#0C0C0F] transition hover:bg-[#9BE3B1]"
        >
          我已阅读并知悉
        </button>
      </div>
    </div>
  );
};
