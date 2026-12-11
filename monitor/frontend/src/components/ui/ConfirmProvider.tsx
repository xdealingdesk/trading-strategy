import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { AlertTriangle, HelpCircle } from 'lucide-react';

export interface ConfirmOptions {
  title: string;
  /** Plain text or nodes. Say exactly what will happen and whether it can be undone. */
  body: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Red confirm button for destructive / irreversible actions. */
  danger?: boolean;
  /**
   * When set, the dialog offers "本次会话内不再提示". The choice is kept in sessionStorage under this key
   * (it ends with the browser tab) and later calls with the same key resolve true without a dialog.
   * Never use it for destructive actions.
   */
  rememberKey?: string;
}

type ConfirmFn = (options: ConfirmOptions) => Promise<boolean>;

const ConfirmContext = createContext<ConfirmFn | null>(null);

const REMEMBER_PREFIX = 'tradingx_skip_confirm:';

function isRemembered(key: string | undefined): boolean {
  if (!key) return false;
  try {
    return window.sessionStorage.getItem(REMEMBER_PREFIX + key) === '1';
  } catch {
    return false;
  }
}

function remember(key: string): void {
  try {
    window.sessionStorage.setItem(REMEMBER_PREFIX + key, '1');
  } catch {
    // Storage unavailable (private mode): the dialog simply keeps appearing.
  }
}

interface Pending {
  options: ConfirmOptions;
  resolve: (ok: boolean) => void;
}

export const ConfirmProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [pending, setPending] = useState<Pending | null>(null);
  const [skipNext, setSkipNext] = useState(false);
  const pendingRef = useRef<Pending | null>(null);
  const cancelButtonRef = useRef<HTMLButtonElement | null>(null);

  const confirm = useCallback<ConfirmFn>((options) => {
    if (isRemembered(options.rememberKey)) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => {
      // A second request while one is open cancels the first: never stack irreversible prompts.
      pendingRef.current?.resolve(false);
      const next = { options, resolve };
      pendingRef.current = next;
      setSkipNext(false);
      setPending(next);
    });
  }, []);

  const skipNextRef = useRef(false);
  skipNextRef.current = skipNext;

  const settle = useCallback((ok: boolean) => {
    const current = pendingRef.current;
    if (!current) return;
    if (ok && skipNextRef.current && current.options.rememberKey) remember(current.options.rememberKey);
    pendingRef.current = null;
    setPending(null);
    current.resolve(ok);
  }, []);

  useEffect(() => {
    if (!pending) return;
    // Focus the safe choice, so that Enter / Space never confirms by accident.
    cancelButtonRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        settle(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pending, settle]);

  // Resolve a dangling promise if the provider unmounts.
  useEffect(
    () => () => {
      pendingRef.current?.resolve(false);
      pendingRef.current = null;
    },
    [],
  );

  const options = pending?.options;

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {options && (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) settle(false);
          }}
        >
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="tx-confirm-title"
            aria-describedby="tx-confirm-body"
            className="w-full max-w-sm rounded-2xl border border-[#2B2D36] bg-[#15161A] p-5 shadow-2xl"
          >
            <div className="flex items-start gap-3">
              <span
                className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${
                  options.danger ? 'bg-[#F26682]/15 text-[#F26682]' : 'bg-[#86D99F]/15 text-[#86D99F]'
                }`}
              >
                {options.danger ? <AlertTriangle className="h-4.5 w-4.5" /> : <HelpCircle className="h-4.5 w-4.5" />}
              </span>
              <div className="min-w-0">
                <h2 id="tx-confirm-title" className="text-sm font-extrabold text-[#F0F5F5]">
                  {options.title}
                </h2>
                <div id="tx-confirm-body" className="mt-1.5 text-xs leading-relaxed break-words text-[#C4CCCC]">
                  {options.body}
                </div>
              </div>
            </div>

            {options.rememberKey && (
              <label className="mt-4 flex cursor-pointer items-center gap-2 text-[11px] text-[#757E80]">
                <input
                  type="checkbox"
                  checked={skipNext}
                  onChange={(e) => setSkipNext(e.target.checked)}
                  className="h-3.5 w-3.5 accent-[#86D99F]"
                />
                本次会话内不再提示
              </label>
            )}

            <div className="mt-5 flex justify-end gap-2">
              <button
                ref={cancelButtonRef}
                type="button"
                onClick={() => settle(false)}
                className="rounded-lg border border-[#2B2D36] bg-[#18191E] px-3.5 py-1.5 text-xs font-bold text-[#C4CCCC] transition hover:border-[#3F4450] hover:text-white"
              >
                {options.cancelLabel ?? '取消'}
              </button>
              <button
                type="button"
                onClick={() => settle(true)}
                className={`rounded-lg px-3.5 py-1.5 text-xs font-extrabold transition ${
                  options.danger
                    ? 'bg-[#F26682] text-[#0C0C0F] hover:bg-[#F58199]'
                    : 'bg-[#86D99F] text-[#0C0C0F] hover:bg-[#9BE3B1]'
                }`}
              >
                {options.confirmLabel ?? '确认'}
              </button>
            </div>
          </div>
        </div>
      )}
    </ConfirmContext.Provider>
  );
};

/** `const confirm = useConfirm(); if (!(await confirm({ ... }))) return;` */
export function useConfirm(): ConfirmFn {
  const ctx = useContext(ConfirmContext);
  if (!ctx) throw new Error('useConfirm must be used inside <ConfirmProvider>');
  return ctx;
}
