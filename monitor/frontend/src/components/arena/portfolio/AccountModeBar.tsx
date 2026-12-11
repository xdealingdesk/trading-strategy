import React, { useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { findAccountMode, useArenaConfig } from '../../../hooks/useArenaData';
import { useTradeActions } from '../../../hooks/useTradeActions';
import { fmtUsd } from '../../../lib/format';
import { accountModeName, accountModeSummary } from '../../../lib/marketMeta';
import type { ArenaAccountModeDto, PaperAccountDto } from '../../../types/arena';
import { ErrorNotice } from '../../ui/QueryState';

const sameMode = (a: string, b: string) => a.toUpperCase() === b.toUpperCase();

/**
 * Account modes defined by the server (/api/arena/config). Switching keeps each mode's own account;
 * only a resettable mode offers a reset. Both ask for confirmation inside useTradeActions.
 */
export const AccountModeBar: React.FC<{ account: PaperAccountDto }> = ({ account }) => {
  const configQuery = useArenaConfig();
  const { switchAccountMode } = useTradeActions();
  const [busy, setBusy] = useState(false);

  const modes = configQuery.data?.accountModes ?? [];
  const current = findAccountMode(configQuery.data, account.accountMode);

  const run = async (mode: ArenaAccountModeDto, reset: boolean) => {
    setBusy(true);
    await switchAccountMode(mode, reset);
    setBusy(false);
  };

  if (!configQuery.data) {
    if (configQuery.isError) {
      return (
        <ErrorNotice
          compact
          title="账户模式加载失败"
          error={configQuery.error}
          onRetry={() => void configQuery.refetch()}
        />
      );
    }
    return <span className="text-[11px] text-[#757E80]">账户模式加载中…</span>;
  }
  if (modes.length === 0) return null;

  return (
    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="账户模式">
      {modes.map((m) => {
        const active = sameMode(m.mode, account.accountMode);
        return (
          <button
            key={m.mode}
            type="button"
            onClick={() => {
              if (!active) void run(m, false);
            }}
            disabled={busy}
            aria-pressed={active}
            title={accountModeSummary(m)}
            className={`rounded-lg border px-2.5 py-1 text-[11px] font-bold transition disabled:cursor-not-allowed disabled:opacity-60 ${
              active
                ? 'border-[#86D99F] bg-[#86D99F]/15 text-[#86D99F]'
                : 'border-[#252830] bg-[#0C0C0F] text-[#757E80] hover:text-[#F0F5F5]'
            }`}
          >
            {accountModeName(m.mode)} <span className="font-mono-num">{m.leverage}x</span>
            {m.ranked && <span className="ml-1 text-[9.5px] font-semibold opacity-80">计排名</span>}
          </button>
        );
      })}

      {current?.resettable && (
        <button
          type="button"
          onClick={() => void run(current, true)}
          disabled={busy}
          title="清空当前账户的持仓与交易记录，资金恢复为初始资金（需确认，无法撤销）"
          className="inline-flex items-center gap-1 rounded-lg border border-[#F2C366]/40 bg-[#F2C366]/12 px-2.5 py-1 text-[11px] font-bold text-[#F2C366] transition hover:bg-[#F2C366]/25 disabled:cursor-not-allowed disabled:opacity-60"
        >
          <RotateCcw className="h-3 w-3" /> 重置为 {fmtUsd(current.initialCapital)}
        </button>
      )}
    </div>
  );
};
