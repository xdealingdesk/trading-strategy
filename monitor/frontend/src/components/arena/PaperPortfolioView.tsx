import React from 'react';
import { Layers, Wallet } from 'lucide-react';
import { useAuth } from '../../auth/AuthContext';
import { findAccountMode, useArenaConfig, useOpenPositions, usePaperAccount } from '../../hooks/useArenaData';
import { fmtUsd } from '../../lib/format';
import { accountModeName } from '../../lib/marketMeta';
import { ErrorNotice, LoadingBlock } from '../ui/QueryState';
import { OpenPositionsTable } from './OpenPositionsTable';
import { AccountModeBar } from './portfolio/AccountModeBar';
import { AccountSummary } from './portfolio/AccountSummary';
import { ClosedTradesPanel } from './portfolio/ClosedTradesPanel';
import { ProfileSettingsCard } from './portfolio/ProfileSettingsCard';
import { fmtLocalDateTime } from './portfolio/timeFormat';

/**
 * 模拟资产: the signed-in user's paper account (virtual money) – summary, account modes, open positions and
 * closed trades. No season, prize or cash-value promises: the ranking lives in the 排行榜 tab.
 * Rendered by App only for signed-in users.
 */
export const PaperPortfolioView: React.FC = () => {
  const { openAuth } = useAuth();
  const { data: config } = useArenaConfig();
  const accountQuery = usePaperAccount();
  const positionsQuery = useOpenPositions();
  const account = accountQuery.data;
  const positions = positionsQuery.data;
  const modeDef = account ? findAccountMode(config, account.accountMode) : undefined;
  const updatedAt = account ? new Date(account.updatedAtUtc) : null;

  return (
    <div className="space-y-3">
      <section className="tx-panel rounded-xl px-4 py-3" aria-labelledby="paper-account-title">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <Wallet className="h-5 w-5 shrink-0 text-[#86D99F]" />
            <div className="min-w-0">
              <h2 id="paper-account-title" className="flex flex-wrap items-center gap-2 text-sm font-extrabold text-[#F0F5F5]">
                我的模拟账户
                <span className="tx-pill-yellow rounded px-1.5 py-0.5 text-[10px] font-extrabold">模拟盘 · 虚拟资金</span>
              </h2>
              <p className="mt-0.5 text-[11px] text-[#757E80]">
                {account ? (
                  <>
                    当前：<b className="text-[#C4CCCC]">{accountModeName(account.accountMode)}</b> · {account.leverage}x 杠杆 ·
                    初始资金 {fmtUsd(account.initialCapital)}
                    {modeDef ? (modeDef.ranked ? ' · 计入排行榜' : ' · 不计排行榜') : ''}
                    {updatedAt && <span className="font-mono-num"> · 更新于 {fmtLocalDateTime(updatedAt)}</span>}
                  </>
                ) : (
                  '账户中的资金为虚拟资金，仅用于模拟交易。'
                )}
              </p>
            </div>
          </div>
          {account && <AccountModeBar account={account} />}
        </div>
      </section>

      {accountQuery.isError && (
        <ErrorNotice
          compact={Boolean(account)}
          error={accountQuery.error}
          title={account ? '账户数据刷新失败，以下为上次获取的数据' : '模拟账户加载失败'}
          onRetry={() => void accountQuery.refetch()}
          onSignIn={() => openAuth('signin')}
        />
      )}
      {account ? (
        <AccountSummary account={account} />
      ) : (
        !accountQuery.isError && <LoadingBlock label="正在加载模拟账户…" />
      )}

      <ProfileSettingsCard />

      <section className="tx-panel overflow-hidden rounded-xl" aria-labelledby="open-positions-title">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#22242A] px-4 py-2.5">
          <div className="flex items-center gap-2">
            <Layers className="h-4 w-4 text-[#C4CCCC]" />
            <h3 id="open-positions-title" className="text-xs font-extrabold text-[#F0F5F5]">
              当前持仓{positions ? ` (${positions.length})` : ''}
            </h3>
          </div>
          <span className="text-[10.5px] text-[#757E80]">平仓与修改止损止盈前都会再次确认</span>
        </div>
        <div className="px-4 py-3">
          {positionsQuery.isError && (
            <ErrorNotice
              compact
              error={positionsQuery.error}
              title={positions ? '持仓刷新失败，以下为上次获取的数据' : '持仓加载失败'}
              onRetry={() => void positionsQuery.refetch()}
              onSignIn={() => openAuth('signin')}
              className="mb-2"
            />
          )}
          {positions ? (
            <OpenPositionsTable
              positions={positions}
              showCloseAll
              emptyTitle="暂无持仓"
              emptyDescription="可在交易终端、行情列表或异动雷达中下单（模拟盘）。"
            />
          ) : (
            !positionsQuery.isError && <LoadingBlock label="正在加载持仓…" />
          )}
        </div>
      </section>

      <ClosedTradesPanel />
    </div>
  );
};
