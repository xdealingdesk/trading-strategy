import React, { useEffect, useRef } from 'react';
import { Download, ShieldCheck, X } from 'lucide-react';
import { fmtPct, fmtPrice, fmtUsd } from '../../lib/format';

export interface ShareableTradeData {
  symbol: string;
  side: string;
  lots: number;
  entryPrice: number;
  exitPrice: number;
  netPnl: number;
  returnPct: number;
  zeroSwap: boolean;
}

interface PnlShareCardModalProps {
  trade: ShareableTradeData | null;
  onClose: () => void;
}

export const PnlShareCardModal: React.FC<PnlShareCardModalProps> = ({ trade, onClose }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (!trade || !canvasRef.current) return;
    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = 680;
    const h = 380;
    canvas.width = w;
    canvas.height = h;

    const win = trade.netPnl >= 0;
    const accent = win ? '#86D99F' : '#F26682';

    // Deep obsidian card background + ambient neon glow
    ctx.fillStyle = '#0C0C0F';
    ctx.fillRect(0, 0, w, h);

    const grad = ctx.createRadialGradient(540, 70, 20, 540, 70, 340);
    grad.addColorStop(0, win ? 'rgba(134, 217, 159, 0.24)' : 'rgba(242, 102, 130, 0.24)');
    grad.addColorStop(1, 'rgba(12, 12, 15, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // Subtle grid lines
    ctx.strokeStyle = 'rgba(255,255,255,0.04)';
    ctx.lineWidth = 1;
    for (let x = 40; x < w; x += 48) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
    for (let y = 40; y < h; y += 48) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    // Outer neon border
    ctx.strokeStyle = win ? 'rgba(134, 217, 159, 0.45)' : 'rgba(242, 102, 130, 0.45)';
    ctx.lineWidth = 2;
    ctx.strokeRect(10, 10, w - 20, h - 20);

    // Brand Header
    ctx.fillStyle = '#86D99F';
    ctx.font = '800 20px Inter, sans-serif';
    ctx.fillText('TRADING X · CFD PAPER DESK', 36, 54);

    ctx.fillStyle = '#757E80';
    ctx.font = '600 12px Inter, sans-serif';
    ctx.fillText('LONDON ECN VERIFIED · SERVER SETTLED', 36, 76);

    // Zero-Swap Badge
    if (trade.zeroSwap) {
      ctx.fillStyle = 'rgba(134, 217, 159, 0.16)';
      ctx.fillRect(470, 32, 174, 30);
      ctx.fillStyle = '#86D99F';
      ctx.font = '700 12px Inter, sans-serif';
      ctx.fillText('✓ 零过夜免仓息认证', 494, 52);
    }

    // Symbol + Direction
    ctx.fillStyle = '#F0F5F5';
    ctx.font = '800 32px JetBrains Mono, monospace';
    ctx.fillText(`${trade.symbol}`, 36, 136);

    ctx.fillStyle = trade.side === 'LONG' ? 'rgba(134, 217, 159, 0.18)' : 'rgba(242, 102, 130, 0.18)';
    ctx.fillRect(200, 108, 128, 32);
    ctx.fillStyle = trade.side === 'LONG' ? '#86D99F' : '#F26682';
    ctx.font = '800 15px JetBrains Mono, monospace';
    ctx.fillText(`${trade.side} ${trade.lots.toFixed(2)}L`, 214, 130);

    // Giant PnL Hero Numbers
    ctx.fillStyle = accent;
    ctx.font = '800 58px JetBrains Mono, monospace';
    ctx.fillText(fmtUsd(trade.netPnl, true), 36, 218);

    ctx.fillStyle = '#F0F5F5';
    ctx.font = '700 22px JetBrains Mono, monospace';
    ctx.fillText(`收益率 ${fmtPct(trade.returnPct)}`, 36, 256);

    // Entry / Exit Strip
    ctx.fillStyle = '#757E80';
    ctx.font = '600 13px Inter, sans-serif';
    ctx.fillText('开仓均价 ENTRY', 36, 304);
    ctx.fillText('平仓/现价 EXIT', 210, 304);
    ctx.fillText('交易员 TRADER', 385, 304);

    ctx.fillStyle = '#F0F5F5';
    ctx.font = '700 18px JetBrains Mono, monospace';
    ctx.fillText(fmtPrice(trade.entryPrice, trade.symbol), 36, 332);
    ctx.fillText(fmtPrice(trade.exitPrice, trade.symbol), 210, 332);
    ctx.fillStyle = '#F2C366';
    ctx.fillText('@You_TradingX', 385, 332);

    // Decorative Mini Trajectory Curve on right side
    ctx.strokeStyle = accent;
    ctx.lineWidth = 3;
    ctx.beginPath();
    const pts = win
      ? [230, 224, 232, 205, 198, 208, 178, 165, 140]
      : [150, 158, 148, 175, 185, 178, 206, 220, 235];
    pts.forEach((py, idx) => {
      const px = 460 + idx * 22;
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();
  }, [trade]);

  if (!trade) return null;

  const handleDownload = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const url = canvas.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = url;
    a.download = `TradingX_PnL_${trade.symbol}_${Math.round(trade.netPnl)}.png`;
    a.click();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
      <div className="w-full max-w-[720px] rounded-2xl border border-[#2C303A] bg-[#15161A] p-4 shadow-2xl">
        <div className="mb-3 flex items-center justify-between border-b border-[#22242A] pb-2.5">
          <div className="flex items-center gap-2 text-sm font-extrabold text-[#F0F5F5]">
            <ShieldCheck className="h-4 w-4 text-[#86D99F]" />
            Trading X 权威战报卡（可直接保存分享至小红书 / X / Telegram）
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-[#757E80] hover:bg-[#23252C] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <canvas
          ref={canvasRef}
          className="w-full rounded-xl border border-[#252830] shadow-xl"
        />

        <div className="mt-3.5 flex items-center justify-between">
          <span className="text-[11px] text-[#757E80]">
            服务端真实模拟结算战绩 · 含零过夜防伪标识
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg px-3 py-1.5 text-xs text-[#C4CCCC] hover:text-white"
            >
              关闭
            </button>
            <button
              type="button"
              onClick={handleDownload}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#86D99F] px-4 py-1.5 text-xs font-extrabold text-[#0C0C0F] hover:bg-[#9ee5b4]"
            >
              <Download className="h-3.5 w-3.5" /> 下载高清 PNG 战报图
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
