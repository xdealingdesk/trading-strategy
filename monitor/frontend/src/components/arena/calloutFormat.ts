import type { CalloutPostDto } from '../../types/arena';

/**
 * Default of the server's ArenaOptions.CalloutMaxLength. /api/arena/config does not expose the value, so the
 * client mirrors the default; the server stays authoritative and rejects longer texts with its own message.
 */
export const CALLOUT_MAX_LENGTH = 500;

/**
 * The text as the server stores and counts it (CalloutService.Sanitize): control / format characters
 * removed, whitespace runs collapsed to one space, trimmed.
 */
export function normalizeCalloutText(text: string): string {
  return text
    .normalize('NFC')
    .replace(/[\t\n\v\f\r\u0085]/g, ' ')
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Display text of CalloutPostDto.badge / trader badges; unknown server values are shown verbatim. */
export function traderBadgeLabel(badge: string | null | undefined): string | null {
  const raw = (badge ?? '').trim();
  switch (raw.toUpperCase()) {
    case '':
      return null;
    case 'SELF':
      return '我';
    case 'TOP1':
      return '排行榜第 1';
    case 'PAPER':
      return '模拟盘用户';
    case 'EA':
      return '策略';
    default:
      return raw;
  }
}

/**
 * Live result of the paper position a post is bound to. null when the post is not bound, or when the server
 * reports 0 / 0 (it does so once the bound position has been closed).
 */
export function boundPositionResult(c: CalloutPostDto): { pnlUsd: number; returnPct: number } | null {
  if (!c.verifiedPosition) return null;
  if (!Number.isFinite(c.currentPnlUsd) || !Number.isFinite(c.currentReturnPct)) return null;
  if (c.currentPnlUsd === 0 && c.currentReturnPct === 0) return null;
  return { pnlUsd: c.currentPnlUsd, returnPct: c.currentReturnPct };
}

const HEX_COLOR = /^#[0-9a-fA-F]{3,8}$/;

/** Avatar colour from the server, or a neutral fallback for anything that is not a plain hex colour. */
export function safeAvatarColor(color: string | null | undefined): string {
  return color && HEX_COLOR.test(color) ? color : '#3A3F4B';
}
