import React, { useEffect, useState } from 'react';
import {
  Activity,
  Award,
  CandlestickChart,
  Copy,
  Flame,
  Radio,
  ShieldCheck,
  Wallet,
} from 'lucide-react';
import type { CfdMarketTickerDto, PaperAccountDto } from '../../types/arena';
import { fmtPct, fmtPrice, fmtUsd } from '../../lib/format';
import type { SignalRStatus } from '../../hooks/useLiveMonitor';

export type GmfxTab =
  | 'trenches'
  | 'markets'
  | 'terminal'
  | 'flash'
  | 'replay'
  | 'callouts'
  | 'copytrade'
  | 'monitor'
  | 'portfolio'
  | 'rewards';

interface GmgnBottomBarProps {
  activeTab: GmfxTab;
  onNavigate: (tab: GmfxTab) => void;
  markets: CfdMarketTickerDto[];
  onSelectSymbol: (symbol: string) => void;
  paperAccount: PaperAccountDto | undefined;
  signalRStatus: SignalRStatus;
  latencyMs: number;
  onOpenPnlShare: () => void;
}

function getSwapCountdownUtc(): string {
  const now = new Date();
  const target = new Date(now);
  target.setUTCHours(22, 0, 0, 0);
  if (target.getTime() <= now.getTime()) {
    target.setUTCDate(target.getUTCDate() + 1);
  }
  const diffSec = Math.max(0, Math.floor((target.getTime() - now.getTime()) / 1000));
  const h = String(Math.floor(diffSec / 3600)).padStart(2, '0');
  const m = String(Math.floor((diffSec % 3600) / 60)).padStart(2, '0');
  const s = String(diffSec % 60).padStart(2, '0');
  return `${h}:${m}:${s}`;
}

export const GmgnBottomBar: React.FC<GmgnBottomBarProps> = ({
  activeTab,
  onNavigate,
  markets,
  onSelectSymbol,
  paperAccount,
  signalRStatus,
  latencyMs,
  onOpenPnlShare,
}) => {
  const [swapCountdown, setSwapCountdown] = useState(getSwapCountdownUtc);

  useEffect(() => {
    const id = window.setInterval(() => setSwapCountdown(getSwapCountdownUtc()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const topTickers = markets.slice(0, 5);

  return (
    <footer className="fixed right-0 bottom-0 left-0 z-40 flex h-[34px] items-center justify-between gap-2 border-t border-[#23252C] bg-[#0C0C0F]/98 px-3 text-[11px] backdrop-blur-md">
      {/* Left Quick Drawers (exact GMGN bottom dock ergonomics) */}
      <div className="flex items-center gap-1 overflow-x-auto">
        {[
          { id: 'trenches', label: '异动雷达', icon: Flame },
          { id: 'markets', label: 'CFD行情', icon: Activity },
          { id: 'terminal', label: '交易终端', icon: CandlestickChart },
          { id: 'flash', label: '5m预测', icon: Flame },
          { id: 'replay', label: 'K线回放', icon: Activity },
          { id: 'copytrade', label: '跟单', icon: Copy },
          { id: 'monitor', label: 'EA监控', icon: Radio },
          { id: 'portfolio', label: `持仓(${paperAccount?.openPositionsCount ?? 0})`, icon: Wallet },
        ].map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onNavigate(item.id as GmfxTab)}
              className={`inline-flex shrink-0 items-center gap-1 rounded px-2 py-1 font-medium transition ${
                active
                  ? 'bg-[#23252C] text-[#F0F5F5]'
                  : 'text-[#757E80] hover:bg-[#17181B] hover:text-[#C4CCCC]'
              }`}
            >
              <Icon className={`h-3 w-3 ${active ? 'text-[#86D99F]' : ''}`} />
              <span>{item.label}</span>
            </button>
          );
        })}

        <button
          type="button"
          onClick={onOpenPnlShare}
          className="inline-flex shrink-0 items-center gap-1 rounded bg-[#F2C366]/15 px-2 py-1 font-semibold text-[#F2C366] transition hover:bg-[#F2C366]/25"
        >
          <Award className="h-3 w-3" />
          <span>炫耀PnL卡</span>
        </button>
      </div>

      {/* Center Live CFD Quote Ticker Tape */}
      <div className="hidden items-center gap-3 overflow-hidden 2xl:flex">
        {topTickers.map((m) => {
          const pos = m.change24hPct >= 0;
          return (
            <button
              key={m.symbol}
              type="button"
              onClick={() => onSelectSymbol(m.symbol)}
              className="font-mono-num inline-flex items-center gap-1.5 rounded px-1.5 py-0.5 text-[11px] transition hover:bg-[#1A1B1F]"
            >
              <span className="font-bold text-[#C4CCCC]">{m.symbol}</span>
              <span className="text-[#F0F5F5]">{fmtPrice(m.mid, m.symbol)}</span>
              <span className={pos ? 'text-[#86D99F]' : 'text-[#F26682]'}>
                {fmtPct(m.change24hPct)}
              </span>
            </button>
          );
        })}
      </div>

      {/* Right Telemetry: Floating PnL + Zero-Overnight Swap Countdown + Stable MS */}
      <div className="font-mono-num flex shrink-0 items-center gap-2.5">
        {paperAccount && (
          <span
            className={`hidden text-[11px] font-semibold md:inline ${
              paperAccount.floatingPnl >= 0 ? 'text-[#86D99F]' : 'text-[#F26682]'
            }`}
          >
            浮盈 {fmtUsd(paperAccount.floatingPnl, true)}
          </span>
        )}

        <span
          title="每日 22:00 UTC 产生 CFD 隔夜仓息；开启零过夜护盾将于 21:30 UTC 自动平仓免息"
          className="hidden items-center gap-1 rounded bg-[#17181B] px-2 py-0.5 text-[10.5px] text-[#F2C366] lg:inline-flex"
        >
          <ShieldCheck className="h-3 w-3 text-[#86D99F]" />
          <span>仓息倒计时 {swapCountdown}</span>
        </span>

        <span
          className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[10.5px] font-semibold ${
            signalRStatus === 'live'
              ? 'bg-[#86D99F]/15 text-[#86D99F]'
              : 'bg-[#F2C366]/15 text-[#F2C366]'
          }`}
        >
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              signalRStatus === 'live' ? 'bg-[#86D99F] shadow-[0_0_6px_#86D99F]' : 'bg-[#F2C366]'
            }`}
          />
          {signalRStatus === 'live' ? `Stable ${latencyMs} MS · London` : 'Reconnecting'}
        </span>
      </div>
    </footer>
  );
};
