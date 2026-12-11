import React, { useMemo } from 'react';
import {
  Activity,
  Award,
  ChartCandlestick,
  ChartLine,
  Copy,
  History,
  Library,
  Megaphone,
  Radar,
  Timer,
  Trophy,
  Wallet,
  type LucideIcon,
} from 'lucide-react';
import { useAuth } from '../../auth/AuthContext';
import { useAllMarkets, useFeatures, usePaperAccount } from '../../hooks/useArenaData';
import { useCutoffCountdown, useZeroOvernight } from '../../hooks/useZeroOvernight';
import { useFeedExtras, useFeedHealth, type HubStatus } from '../../lib/feedStore';
import { fmtUsd, pnlClass } from '../../lib/format';
import { accountModeName, TONE_PILL, type Tone } from '../../lib/marketMeta';
import { useWorkspace, type ArenaTab } from '../../workspace/WorkspaceContext';
import { useToast } from '../ui/ToastProvider';
import { TickerTape } from './TickerTape';

interface TabShortcut {
  id: ArenaTab;
  label: string;
  title: string;
  icon: LucideIcon;
  visible: boolean;
}

const HUB_STATUS: Record<HubStatus, { label: string; tone: Tone; title: string }> = {
  off: { label: '未登录 · 行情定时刷新', tone: 'neutral', title: '实时推送需要登录；未登录时行情按固定间隔刷新' },
  connecting: { label: '推送连接中…', tone: 'warn', title: '正在建立实时推送连接，期间行情按固定间隔刷新' },
  live: { label: '实时推送', tone: 'ok', title: '实时推送已连接' },
  reconnecting: { label: '推送重连中…', tone: 'warn', title: '实时推送连接中断，正在自动重连；期间行情按固定间隔刷新' },
  disconnected: {
    label: '推送已断开 · 行情定时刷新',
    tone: 'danger',
    title: '实时推送已断开，正在自动重连；期间行情按固定间隔刷新',
  },
};

const DOT: Record<Tone, string> = {
  ok: 'bg-[#86D99F]',
  warn: 'bg-[#F2C366]',
  danger: 'bg-[#F26682]',
  neutral: 'bg-[#757E80]',
};

function fmtCountdown(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}

/** Fixed bottom bar: tab shortcuts, quote tape, paper equity, feed / push state and the result card. */
export const ArenaBottomBar: React.FC = () => {
  const { isAuthenticated, requireAuth } = useAuth();
  const { activeTab, navigate, openSymbol, openShareCard } = useWorkspace();
  const features = useFeatures();
  const { data: markets } = useAllMarkets();
  const { data: account, isLoading: accountLoading } = usePaperAccount();
  const { hubStatus, feedDown } = useFeedHealth();
  const { latencyMs } = useFeedExtras();
  const zero = useZeroOvernight();
  const { secondsLeft } = useCutoffCountdown();
  const toast = useToast();

  const tabs = useMemo<TabShortcut[]>(
    () => [
      { id: 'trenches', label: '雷达', title: '异动雷达', icon: Radar, visible: true },
      { id: 'markets', label: '行情', title: 'CFD 行情', icon: ChartLine, visible: true },
      { id: 'terminal', label: '终端', title: '交易终端', icon: ChartCandlestick, visible: true },
      { id: 'flash', label: '预测', title: '5 分钟预测', icon: Timer, visible: features.flashPredict },
      { id: 'replay', label: '回放', title: 'K 线回放', icon: History, visible: features.barReplay },
      { id: 'callouts', label: '观点', title: '观点广场', icon: Megaphone, visible: features.callouts },
      { id: 'copytrade', label: '跟单', title: '模拟跟单', icon: Copy, visible: features.copyTrade },
      { id: 'library', label: '策略库', title: '策略库', icon: Library, visible: true },
      { id: 'leaderboard', label: '排行榜', title: '排行榜', icon: Trophy, visible: true },
      { id: 'monitor', label: '监控', title: '策略监控', icon: Activity, visible: true },
      { id: 'portfolio', label: '资产', title: '模拟资产', icon: Wallet, visible: true },
    ],
    [features],
  );

  const openAccountCard = () => {
    if (!requireAuth()) return;
    if (!account) {
      toast.info('模拟账户数据尚未加载，请稍后再试');
      return;
    }
    openShareCard({
      kind: 'ACCOUNT',
      title: accountModeName(account.accountMode),
      pnlUsd: account.equity - account.initialCapital,
      returnPct: account.cumulativeReturnPct,
      accountMode: account.accountMode,
    });
  };

  const status = feedDown
    ? { label: '行情中断', tone: 'danger' as Tone, title: '长时间未收到报价更新，下单已暂停，正在自动重连' }
    : HUB_STATUS[hubStatus];

  return (
    <footer className="fixed right-0 bottom-0 left-0 z-40 flex h-[34px] items-center gap-2 border-t border-[#23252C] bg-[#0C0C0F]/98 px-3 text-[11px] backdrop-blur-md">
      <nav aria-label="快捷入口" className="flex min-w-0 shrink items-center gap-0.5 overflow-x-auto">
        {tabs
          .filter((t) => t.visible)
          .map((t) => {
            const Icon = t.icon;
            const active = activeTab === t.id;
            const count = t.id === 'portfolio' && account ? account.openPositionsCount : null;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => navigate(t.id)}
                title={t.title}
                aria-label={t.title}
                aria-current={active ? 'page' : undefined}
                className={`inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-1 font-medium transition ${
                  active ? 'bg-[#23252C] text-[#F0F5F5]' : 'text-[#757E80] hover:bg-[#17181B] hover:text-[#C4CCCC]'
                }`}
              >
                <Icon className={`h-3 w-3 ${active ? 'text-[#86D99F]' : ''}`} aria-hidden="true" />
                <span className="hidden xl:inline">{t.label}</span>
                {count !== null && <span className="font-mono-num text-[10px]">({count})</span>}
              </button>
            );
          })}
      </nav>

      <TickerTape markets={markets ?? []} onOpen={openSymbol} className="hidden flex-1 lg:block" />
      <div className="flex-1 lg:hidden" />

      <div className="font-mono-num flex shrink-0 items-center gap-2.5">
        {isAuthenticated && (
          <span className="hidden items-center gap-1.5 md:inline-flex" title="模拟账户（虚拟资金）的净值与浮动盈亏">
            <span className="rounded bg-[#F2C366]/15 px-1 font-sans text-[9.5px] font-extrabold text-[#F2C366]">模拟</span>
            <span className="text-[#757E80]">净值</span>
            <span className="font-semibold text-[#F0F5F5]">{account ? fmtUsd(account.equity) : accountLoading ? '…' : '—'}</span>
            {account && (
              <span className={`font-semibold ${pnlClass(account.floatingPnl)}`}>浮动 {fmtUsd(account.floatingPnl, true)}</span>
            )}
          </span>
        )}

        {secondsLeft !== null && (
          <span
            title={zero.explain}
            className="hidden items-center gap-1 rounded bg-[#17181B] px-2 py-0.5 text-[10.5px] text-[#C4CCCC] 2xl:inline-flex"
          >
            <span className="font-sans text-[#757E80]">距零过夜平仓</span>
            {fmtCountdown(secondsLeft)}
          </span>
        )}

        <span
          title={status.title}
          className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 font-sans text-[10.5px] font-semibold whitespace-nowrap ${TONE_PILL[status.tone]}`}
        >
          <span className={`h-1.5 w-1.5 rounded-full ${DOT[status.tone]}`} aria-hidden="true" />
          {status.label}
        </span>

        {latencyMs !== null && (
          <span
            title="本设备测得：收到推送的时间减去服务端发出的时间，受两端时钟误差影响"
            className="hidden text-[10.5px] text-[#757E80] sm:inline"
          >
            <span className="font-sans">推送延迟</span> {latencyMs} ms
          </span>
        )}

        <button
          type="button"
          onClick={openAccountCard}
          title="生成模拟盘成绩卡"
          aria-label="生成模拟盘成绩卡"
          className="inline-flex shrink-0 items-center gap-1 rounded bg-[#F2C366]/15 px-2 py-1 font-sans font-semibold text-[#F2C366] transition hover:bg-[#F2C366]/25"
        >
          <Award className="h-3 w-3" aria-hidden="true" />
          <span className="hidden sm:inline">成绩卡</span>
        </button>
      </div>
    </footer>
  );
};
