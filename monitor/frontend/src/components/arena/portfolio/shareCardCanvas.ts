import { fmtLots, fmtPct, fmtPrice, fmtUsd, pnlColor } from '../../../lib/format';
import { accountModeName } from '../../../lib/marketMeta';
import { sideLabel } from '../../../lib/orderRules';
import type { ShareCardData } from '../../../workspace/WorkspaceContext';
import { fmtLocalDateTime, fmtUtcDateTime, utcOffsetLabel } from './timeFormat';

/*
 * The paper-trading result card, drawn locally on a canvas: text and shapes only, no images, no external
 * fonts or hosts (the fonts are the self-hosted app fonts, with system fallbacks). It states that it is a
 * paper-trading result and when it was generated; it carries no "verified / certified / settled" claim.
 */

export const CARD_WIDTH = 680;
export const CARD_HEIGHT = 420;
/** Pixel ratio of the canvas, so that the downloaded PNG stays sharp. */
export const CARD_SCALE = 2;

export const CARD_DISCLAIMER = '模拟盘 · 虚拟资金 · 不代表实盘表现';

export const KIND_LABELS: Record<ShareCardData['kind'], string> = {
  OPEN_POSITION: '持仓浮动盈亏',
  CLOSED_TRADE: '已平仓净盈亏',
  ACCOUNT: '账户累计收益',
};

export const RETURN_LABELS: Record<ShareCardData['kind'], string> = {
  OPEN_POSITION: '保证金收益率',
  CLOSED_TRADE: '保证金收益率',
  ACCOUNT: '累计收益率',
};

const PNL_NOTES: Record<ShareCardData['kind'], string> = {
  OPEN_POSITION: '持仓未平，金额随行情变动',
  CLOSED_TRADE: '已扣除手续费与隔夜利息',
  ACCOUNT: '净值减初始资金',
};

const SANS = '"Inter Variable", "Inter", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif';
const MONO = '"JetBrains Mono Variable", "JetBrains Mono", ui-monospace, Menlo, Consolas, monospace';
const PAD = 36;

const TEXT = '#F0F5F5';
const TEXT_2 = '#C4CCCC';
const MUTED = '#757E80';
const YELLOW = '#F2C366';
const LINE = '#23252B';

function sideColor(side: string | undefined): string {
  const s = (side ?? '').toUpperCase();
  if (s === 'LONG' || s === 'BUY') return '#86D99F';
  if (s === 'SHORT' || s === 'SELL') return '#F26682';
  return TEXT_2;
}

/** Shortens text with an ellipsis so that it fits `maxWidth` in the current font. */
function fitText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ctx.measureText(`${text.slice(0, mid)}…`).width <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return `${text.slice(0, lo)}…`;
}

function roundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') ctx.roundRect(x, y, w, h, r);
  else ctx.rect(x, y, w, h);
}

/** A small label in a tinted box; returns its width. */
function pill(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  top: number,
  color: string,
  tint: string,
  font: string,
): number {
  ctx.font = font;
  const width = ctx.measureText(text).width + 16;
  roundedRect(ctx, x, top, width, 24, 5);
  ctx.fillStyle = tint;
  ctx.fill();
  ctx.fillStyle = color;
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x + 8, top + 12.5);
  ctx.textBaseline = 'alphabetic';
  return width;
}

function details(data: ShareCardData): [string, string][] {
  if (data.kind === 'ACCOUNT') return [];
  const rows: [string, string][] = [
    ['开仓价', fmtPrice(data.entryPrice, data.digits)],
    [data.kind === 'OPEN_POSITION' ? '现价' : '平仓价', fmtPrice(data.exitPrice, data.digits)],
  ];
  if (data.kind === 'OPEN_POSITION' && typeof data.zeroOvernight === 'boolean') {
    rows.push(['零过夜', data.zeroOvernight ? '已开启' : '未开启']);
  } else if (data.accountMode) {
    rows.push(['账户', accountModeName(data.accountMode)]);
  }
  return rows;
}

/** One-line text version of the card (screen readers, alt text). */
export function describeShareCard(data: ShareCardData): string {
  return `${KIND_LABELS[data.kind]}：${data.title} ${fmtUsd(data.pnlUsd, true)}，${RETURN_LABELS[data.kind]} ${fmtPct(
    data.returnPct,
  )}。${CARD_DISCLAIMER}`;
}

export function drawShareCard(canvas: HTMLCanvasElement, data: ShareCardData, generatedAt: Date): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const W = CARD_WIDTH;
  const H = CARD_HEIGHT;
  const accent = pnlColor(data.pnlUsd);

  ctx.setTransform(CARD_SCALE, 0, 0, CARD_SCALE, 0, 0);
  ctx.clearRect(0, 0, W, H);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';

  // Frame
  ctx.fillStyle = '#0C0C0F';
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = LINE;
  ctx.lineWidth = 1;
  ctx.strokeRect(10.5, 10.5, W - 21, H - 21);
  ctx.fillStyle = accent;
  ctx.fillRect(11, 11, 3, H - 22);

  // Brand + paper label, kind on the right
  ctx.font = `800 18px ${SANS}`;
  ctx.fillStyle = TEXT;
  ctx.fillText('TRADING X', PAD, 54);
  const brandWidth = ctx.measureText('TRADING X').width;
  pill(ctx, '模拟盘成绩', PAD + brandWidth + 12, 36, YELLOW, 'rgba(242,195,102,0.16)', `700 12px ${SANS}`);

  ctx.font = `700 13px ${SANS}`;
  ctx.fillStyle = TEXT_2;
  ctx.textAlign = 'right';
  ctx.fillText(KIND_LABELS[data.kind], W - PAD, 54);
  ctx.textAlign = 'left';

  // Title (symbol or account mode) + side / lots
  ctx.font = `800 28px ${SANS}`;
  ctx.fillStyle = TEXT;
  const title = fitText(ctx, data.title || '—', W - PAD * 2 - 190);
  ctx.fillText(title, PAD, 114);
  if (data.side) {
    const sideText = `${sideLabel(data.side)}${typeof data.lots === 'number' ? ` ${fmtLots(data.lots)} 手` : ''}`;
    const color = sideColor(data.side);
    const x = PAD + ctx.measureText(title).width + 14;
    pill(ctx, sideText, x, 92, color, color === TEXT_2 ? 'rgba(196,204,204,0.12)' : `${color}29`, `700 13px ${SANS}`);
  }

  // Result
  ctx.font = `800 52px ${MONO}`;
  ctx.fillStyle = accent;
  ctx.fillText(fitText(ctx, fmtUsd(data.pnlUsd, true), W - PAD * 2), PAD, 188);
  ctx.font = `500 12px ${SANS}`;
  ctx.fillStyle = MUTED;
  ctx.fillText(PNL_NOTES[data.kind], PAD, 212);

  ctx.font = `600 14px ${SANS}`;
  ctx.fillStyle = TEXT_2;
  const returnLabel = RETURN_LABELS[data.kind];
  ctx.fillText(returnLabel, PAD, 252);
  const labelWidth = ctx.measureText(returnLabel).width;
  ctx.font = `700 20px ${MONO}`;
  ctx.fillStyle = pnlColor(data.returnPct);
  ctx.fillText(fmtPct(data.returnPct), PAD + labelWidth + 10, 253);

  // Prices / flags
  details(data).forEach(([label, value], i) => {
    const x = PAD + i * 200;
    ctx.font = `500 12px ${SANS}`;
    ctx.fillStyle = MUTED;
    ctx.fillText(label, x, 296);
    ctx.font = `700 17px ${MONO}`;
    ctx.fillStyle = TEXT;
    ctx.fillText(fitText(ctx, value, 185), x, 321);
  });

  // Footer: generation time (local and UTC) + the paper-trading statement
  ctx.strokeStyle = LINE;
  ctx.beginPath();
  ctx.moveTo(PAD, 346.5);
  ctx.lineTo(W - PAD, 346.5);
  ctx.stroke();

  ctx.font = `500 11.5px ${SANS}`;
  ctx.fillStyle = MUTED;
  ctx.fillText(
    fitText(
      ctx,
      `生成时间 ${fmtLocalDateTime(generatedAt)}（${utcOffsetLabel(generatedAt)}）· ${fmtUtcDateTime(generatedAt)} UTC`,
      W - PAD * 2,
    ),
    PAD,
    369,
  );
  ctx.font = `700 12px ${SANS}`;
  ctx.fillStyle = YELLOW;
  ctx.fillText(CARD_DISCLAIMER, PAD, 392);
}
