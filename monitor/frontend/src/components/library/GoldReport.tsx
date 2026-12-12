export type GoldReport = {
  trades: number;
  netPnl: number;
  profitFactor: number | null;
  maxDrawdownPct: number;
  historyQualityPct: number | null;
  expertSha256: string;
  inputsSha256: string;
  htmlSha256?: string | null;
};

const hash = (value: string) => /^[a-f\d]{64}$/i.test(value);

export function validReport(r: GoldReport) {
  return Number.isSafeInteger(r.trades) && r.trades >= 0 && Number.isFinite(r.netPnl) &&
    (r.profitFactor === null || (Number.isFinite(r.profitFactor) && r.profitFactor >= 0)) &&
    Number.isFinite(r.maxDrawdownPct) && r.maxDrawdownPct >= 0 &&
    (r.historyQualityPct === null || (Number.isFinite(r.historyQualityPct) && r.historyQualityPct >= 0 && r.historyQualityPct <= 100)) &&
    hash(r.expertSha256) && hash(r.inputsSha256) && (!r.htmlSha256 || hash(r.htmlSha256));
}

export function Fingerprints({ run }: { run: GoldReport }) {
  return <details className="op-hashes">
    <summary>EX5 {run.expertSha256.slice(0, 8)} · Inputs {run.inputsSha256.slice(0, 8)}</summary>
    <p>SHA-256</p>
    <p>EX5 {run.expertSha256}</p><p>Inputs {run.inputsSha256}</p>
    {run.htmlSha256 && <p>HTML {run.htmlSha256}</p>}
  </details>;
}
