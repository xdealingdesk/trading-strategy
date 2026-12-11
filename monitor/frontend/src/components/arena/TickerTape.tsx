import React, { useEffect, useRef, useSyncExternalStore } from 'react';
import { fmtPct, fmtPrice, pnlClass } from '../../lib/format';
import type { CfdMarketTickerDto } from '../../types/arena';

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

function subscribeReducedMotion(onChange: () => void): () => void {
  const mq = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(REDUCED_MOTION_QUERY) : null;
  if (!mq) return () => undefined;
  mq.addEventListener('change', onChange);
  return () => mq.removeEventListener('change', onChange);
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(REDUCED_MOTION_QUERY).matches : false;
}

/** Below this many symbols the tape does not scroll (one copy fits the bar). */
const MIN_ANIMATED_ITEMS = 4;
const MS_PER_ITEM = 4_500;

interface TickerTapeProps {
  markets: CfdMarketTickerDto[];
  onOpen: (symbol: string) => void;
  className?: string;
}

/**
 * Scrolling quote tape. The animation runs on the track (Web Animations API, no global CSS) and is keyed on the
 * symbol list only, so quote refreshes never restart it. Pauses on hover / focus; static when the user prefers
 * reduced motion (the tape can then be scrolled by hand).
 */
export const TickerTape: React.FC<TickerTapeProps> = ({ markets, onOpen, className = '' }) => {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const animationRef = useRef<Animation | null>(null);
  const reduceMotion = useSyncExternalStore(subscribeReducedMotion, prefersReducedMotion, () => false);

  const symbolsKey = markets.map((m) => m.symbol).join(',');
  const count = markets.length;
  const animated = !reduceMotion && count >= MIN_ANIMATED_ITEMS;

  useEffect(() => {
    const track = trackRef.current;
    if (!animated || !track || typeof track.animate !== 'function') return undefined;
    // The track holds the list twice: moving it by half its width loops seamlessly.
    const animation = track.animate([{ transform: 'translateX(0)' }, { transform: 'translateX(-50%)' }], {
      duration: Math.max(20_000, count * MS_PER_ITEM),
      iterations: Infinity,
      easing: 'linear',
    });
    animationRef.current = animation;
    return () => {
      animation.cancel();
      animationRef.current = null;
    };
  }, [animated, count, symbolsKey]);

  if (count === 0) return null;

  const pause = () => animationRef.current?.pause();
  const resume = () => animationRef.current?.play();

  const renderItems = (copy: 'main' | 'clone') =>
    markets.map((m) => (
      <button
        key={`${copy}-${m.symbol}`}
        type="button"
        onClick={() => onOpen(m.symbol)}
        tabIndex={copy === 'clone' ? -1 : undefined}
        aria-hidden={copy === 'clone' ? true : undefined}
        title={`${m.displayName} · 在交易终端中打开`}
        className="font-mono-num inline-flex shrink-0 items-center gap-1.5 rounded px-1.5 py-0.5 text-[11px] transition hover:bg-[#1A1B1F]"
      >
        <span className="font-bold text-[#C4CCCC]">{m.symbol}</span>
        <span className="text-[#F0F5F5]">{fmtPrice(m.mid, m.digits)}</span>
        <span className={pnlClass(m.change24hPct)}>{fmtPct(m.change24hPct)}</span>
      </button>
    ));

  return (
    <div
      role="region"
      aria-label="行情滚动条（24 小时涨跌幅）"
      onMouseEnter={pause}
      onMouseLeave={resume}
      onFocus={pause}
      onBlur={resume}
      className={`min-w-0 ${animated ? 'overflow-hidden' : 'overflow-x-auto'} ${className}`}
    >
      <div ref={trackRef} className="flex w-max items-center gap-3 pr-3">
        {renderItems('main')}
        {animated && renderItems('clone')}
      </div>
    </div>
  );
};
