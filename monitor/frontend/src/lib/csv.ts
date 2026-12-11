import type { MqTradeRoundTripDto } from '../types/quant';

export type CsvCell = string | number | boolean | null | undefined;

/**
 * Characters that make a spreadsheet application evaluate a cell as a formula / DDE command
 * (OWASP "CSV Injection"), including the full-width forms that East-Asian Excel builds normalise.
 */
const FORMULA_TRIGGER = /^[\s\u00A0\uFEFF]*[=+\-@\t\r\uFF1D\uFF0B\uFF0D\uFF20]/;

/**
 * One CSV field. Text is always quoted; text that could be interpreted as a formula is neutralised with a
 * leading apostrophe. Finite numbers are written as-is (a negative number is data, not a formula).
 */
export function csvField(value: CsvCell): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  const text = String(value);
  const safe = FORMULA_TRIGGER.test(text) ? `'${text}` : text;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function toCsv(header: string[], rows: CsvCell[][]): string {
  return [header.map(csvField).join(','), ...rows.map((row) => row.map(csvField).join(','))].join('\r\n');
}

export function downloadCsv(filename: string, csv: string): void {
  // BOM so that Excel opens UTF-8 (Chinese text) correctly.
  const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

function safeFileStem(name: string): string {
  const stem = name.replace(/[^\p{L}\p{N}_-]+/gu, '_').replace(/^_+|_+$/g, '');
  return stem.slice(0, 80) || 'strategy';
}

export function exportTradesCsv(strategyName: string, trades: MqTradeRoundTripDto[]): void {
  const header = [
    'PositionId',
    'EntryTicket',
    'ExitTicket',
    'Login',
    'Magic',
    'Symbol',
    'Side',
    'Lots',
    'EntryTimeUTC',
    'ExitTimeUTC',
    'EntryPrice',
    'ExitPrice',
    'StopLoss',
    'TakeProfit',
    'GrossProfit',
    'Commission',
    'Swap',
    'Fee',
    'NetProfit',
    'HoldMinutes',
    'ExitReason',
    'Comment',
  ];

  const iso = (unixSeconds: number) =>
    Number.isFinite(unixSeconds) && unixSeconds > 0 ? new Date(unixSeconds * 1000).toISOString() : '';

  const rows: CsvCell[][] = trades.map((t) => [
    t.positionId,
    t.entryDealTicket,
    t.exitDealTicket,
    t.login,
    t.magicNumber,
    t.symbol,
    t.side,
    t.lots,
    iso(t.entryTimeUnix),
    iso(t.exitTimeUnix),
    t.entryPrice,
    t.exitPrice,
    t.stopLoss,
    t.takeProfit,
    t.grossProfit,
    t.commission,
    t.swap,
    t.fee,
    t.netProfit,
    t.holdMinutes,
    t.exitReason,
    t.comment,
  ]);

  downloadCsv(`${safeFileStem(strategyName)}_mq_trades.csv`, toCsv(header, rows));
}
