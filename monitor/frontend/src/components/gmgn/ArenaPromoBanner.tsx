import React, { useEffect, useState } from 'react';
import { Trophy, X } from 'lucide-react';

interface ArenaPromoBannerProps {
  onJoin: () => void;
}

export const ArenaPromoBanner: React.FC<ArenaPromoBannerProps> = ({ onJoin }) => {
  const [dismissed, setDismissed] = useState(false);
  const [secLeft, setSecLeft] = useState(5 * 86400 + 19 * 3600 + 14 * 60 + 28);

  useEffect(() => {
    const id = window.setInterval(() => setSecLeft((s) => Math.max(0, s - 1)), 1000);
    return () => window.clearInterval(id);
  }, []);

  if (dismissed) return null;

  const d = String(Math.floor(secLeft / 86400)).padStart(2, '0');
  const h = String(Math.floor((secLeft % 86400) / 3600)).padStart(2, '0');
  const m = String(Math.floor((secLeft % 3600) / 60)).padStart(2, '0');
  const s = String(secLeft % 60).padStart(2, '0');

  return (
    <div className="fixed bottom-11 left-3 z-30 hidden w-[262px] overflow-hidden rounded-xl border border-[#86D99F]/35 bg-gradient-to-br from-[#121D18] via-[#15161A] to-[#1A1B1F] p-3 shadow-2xl shadow-black/70 sm:block">
      <button
        type="button"
        onClick={() => setDismissed(true)}
        className="absolute top-2 right-2 rounded-full bg-black/40 p-0.5 text-[#757E80] hover:text-white"
      >
        <X className="h-3.5 w-3.5" />
      </button>

      <div className="flex items-center gap-1.5 text-[11px] font-bold text-[#86D99F]">
        <Trophy className="h-3.5 w-3.5" />
        <span>Trading X · S1 模拟交易大奖赛</span>
      </div>
      <div className="mt-1 text-sm font-extrabold leading-tight text-white">
        送 $100K 零过夜 CFD 考级账户
      </div>
      <div className="mt-0.5 text-[11px] text-[#C4CCCC]">
        周榜 Top 10 赢 Prop 考级券 + 实盘体验金
      </div>

      <div className="mt-2.5 flex items-center justify-between gap-2">
        <div className="font-mono-num flex items-center gap-1 text-[10px] text-[#C4CCCC]">
          <span className="rounded bg-[#0C0C0F] px-1.5 py-0.5 text-[#F0F5F5]">{d}</span>:
          <span className="rounded bg-[#0C0C0F] px-1.5 py-0.5 text-[#F0F5F5]">{h}</span>:
          <span className="rounded bg-[#0C0C0F] px-1.5 py-0.5 text-[#F0F5F5]">{m}</span>:
          <span className="rounded bg-[#0C0C0F] px-1.5 py-0.5 text-[#F0F5F5]">{s}</span>
        </div>
        <button
          type="button"
          onClick={onJoin}
          className="rounded-lg bg-[#86D99F] px-3 py-1 text-[11px] font-extrabold text-[#0C0C0F] transition hover:bg-[#9ee5b4]"
        >
          立即冲榜
        </button>
      </div>
    </div>
  );
};
