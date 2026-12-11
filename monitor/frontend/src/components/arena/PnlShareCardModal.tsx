import React, { useEffect, useId, useRef, useState } from 'react';
import { Download, X } from 'lucide-react';
import { useWorkspace, type ShareCardData } from '../../workspace/WorkspaceContext';
import { useToast } from '../ui/ToastProvider';
import {
  CARD_DISCLAIMER,
  CARD_HEIGHT,
  CARD_SCALE,
  CARD_WIDTH,
  describeShareCard,
  drawShareCard,
  KIND_LABELS,
} from './portfolio/shareCardCanvas';
import { fileStamp, fmtLocalDateTime, fmtUtcDateTime, safeFileStem, utcOffsetLabel } from './portfolio/timeFormat';

const KIND_SLUGS: Record<ShareCardData['kind'], string> = {
  OPEN_POSITION: 'position',
  CLOSED_TRADE: 'trade',
  ACCOUNT: 'account',
};

/**
 * Paper-trading result card (模拟盘成绩卡), opened through useWorkspace().openShareCard from the positions
 * table, the closed trades and the header. Always mounted by App; renders nothing while no card is requested.
 */
export const PnlShareCardModal: React.FC = () => {
  const { shareCard, closeShareCard } = useWorkspace();
  if (!shareCard) return null;
  // Keyed by content: a different card gets a fresh generation time.
  return <ShareCardDialog key={JSON.stringify(shareCard)} data={shareCard} onClose={closeShareCard} />;
};

const ShareCardDialog: React.FC<{ data: ShareCardData; onClose: () => void }> = ({ data, onClose }) => {
  const toast = useToast();
  const titleId = useId();
  const descId = useId();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  // The moment the card was generated; printed on the card and in the file name.
  const [generatedAt] = useState(() => new Date());

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    drawShareCard(canvas, data, generatedAt);
    // Redraw once the self-hosted fonts are ready, in case the first pass used a fallback font.
    let alive = true;
    document.fonts?.ready
      .then(() => {
        if (alive && canvasRef.current) drawShareCard(canvasRef.current, data, generatedAt);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [data, generatedAt]);

  useEffect(() => {
    // Return focus to the control that opened the card when it closes.
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      if (opener?.isConnected) opener.focus();
    };
  }, [onClose]);

  const download = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.toBlob((blob) => {
      if (!blob) {
        toast.error('成绩卡图片生成失败，请重试');
        return;
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `tradingx_paper_${KIND_SLUGS[data.kind]}_${safeFileStem(data.title, 'card')}_${fileStamp(generatedAt)}.png`;
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
    }, 'image/png');
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
        className="max-h-full w-full max-w-[720px] overflow-y-auto rounded-2xl border border-[#2C303A] bg-[#15161A] p-4 shadow-2xl"
      >
        <div className="mb-3 flex items-center justify-between gap-2 border-b border-[#22242A] pb-2.5">
          <h2 id={titleId} className="flex items-center gap-2 text-sm font-extrabold text-[#F0F5F5]">
            模拟盘成绩卡
            <span className="rounded bg-[#23252B] px-1.5 py-0.5 text-[10.5px] font-bold text-[#C4CCCC]">
              {KIND_LABELS[data.kind]}
            </span>
          </h2>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label="关闭成绩卡"
            className="rounded-lg p-1 text-[#757E80] transition hover:bg-[#23252C] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <canvas
          ref={canvasRef}
          width={CARD_WIDTH * CARD_SCALE}
          height={CARD_HEIGHT * CARD_SCALE}
          role="img"
          aria-label={describeShareCard(data)}
          className="h-auto w-full rounded-xl border border-[#252830]"
        />

        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <p id={descId} className="min-w-0 flex-1 text-[11px] leading-relaxed text-[#757E80]">
            {CARD_DISCLAIMER}。生成于 {fmtLocalDateTime(generatedAt)}（{utcOffsetLabel(generatedAt)}）/{' '}
            {fmtUtcDateTime(generatedAt)} UTC。图片在你的浏览器中生成，不会上传。
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-[#2B2D36] bg-[#18191E] px-3 py-1.5 text-xs font-bold text-[#C4CCCC] transition hover:text-white"
            >
              关闭
            </button>
            <button
              type="button"
              onClick={download}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#86D99F] px-4 py-1.5 text-xs font-extrabold text-[#0C0C0F] transition hover:bg-[#9BE3B1]"
            >
              <Download className="h-3.5 w-3.5" /> 下载 PNG
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
