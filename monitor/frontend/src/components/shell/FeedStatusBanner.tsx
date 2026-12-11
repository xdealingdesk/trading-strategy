import React, { useEffect, useState } from 'react';
import { RefreshCw, WifiOff } from 'lucide-react';
import { getLastMarketDataAtMs, useFeedHealth } from '../../lib/feedStore';

/**
 * Visible state of the quote feed.
 *  - feedDown: red "行情中断" banner. Order entry is disabled everywhere while it shows
 *    (lib/marketMeta.ts tradeBlockReason + hooks/useTradeActions.ts).
 *  - push connection lost but polling still delivers quotes: slim notice, trading stays enabled.
 */
export const FeedStatusBanner: React.FC = () => {
  const { feedDown, hubStatus } = useFeedHealth();
  const [silentSeconds, setSilentSeconds] = useState<number | null>(null);

  useEffect(() => {
    if (!feedDown) {
      setSilentSeconds(null);
      return undefined;
    }
    const update = () => {
      const last = getLastMarketDataAtMs();
      setSilentSeconds(last === null ? null : Math.max(0, Math.floor((Date.now() - last) / 1000)));
    };
    update();
    const timer = window.setInterval(update, 1_000);
    return () => window.clearInterval(timer);
  }, [feedDown]);

  if (feedDown) {
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    return (
      <div
        role="alert"
        className="sticky top-[48px] z-30 flex flex-wrap items-center justify-center gap-x-2 gap-y-0.5 border-b border-[#F26682]/50 bg-[#2A1318] px-3 py-1.5 text-center text-xs font-bold text-[#F26682]"
      >
        <WifiOff className="h-3.5 w-3.5 shrink-0" />
        <span>行情中断</span>
        <span className="font-semibold text-[#F5A3B3]">
          {offline
            ? '网络已断开，'
            : silentSeconds !== null
              ? `已 ${silentSeconds} 秒未收到报价更新，`
              : '尚未收到报价数据，'}
          页面价格可能已过期，下单已暂停，正在自动重连…
        </span>
      </div>
    );
  }

  if (hubStatus === 'reconnecting' || hubStatus === 'disconnected') {
    return (
      <div
        role="status"
        className="flex items-center justify-center gap-1.5 border-b border-[#F2C366]/30 bg-[#221C10] px-3 py-1 text-[11px] font-semibold text-[#F2C366]"
      >
        <RefreshCw className="h-3 w-3 animate-spin" />
        实时推送连接中断，正在重连；期间报价改为定时刷新，更新可能慢几秒。
      </div>
    );
  }

  return null;
};
