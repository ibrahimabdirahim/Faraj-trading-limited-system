import Link from "next/link";
import { fmtUsdCell, fmtCdfCell } from "@/lib/format";
import { formatLocalDate, formatLocalTime } from "@/lib/timezone";
import type { DashboardOverview } from "@/lib/dashboardOverview";
import type { FpRow } from "@/lib/financialPosition";

// FINANCIAL POSITION (USD) — owner decision 2026-11-17: ONE consolidated reporting currency. Every figure comes from lib/financialPosition.ts (built in getDashboardOverview from the same canonical balance
// functions the Faraj General Report uses), so this panel and the General Report cannot disagree. CDF balances are converted at their SAVED rate; a row with no saved rate at the active Finance → Exchange Rate
// (marked ≈ and listed); with neither, the amount is NOT hidden — it is named below as unconverted. Native CDF / USD amounts stay in the modules, statements and reports; nothing here changes a record.
// Negative = parentheses + red (fmtUsdCell). Total Assets = the categories that are positive, Total Liabilities = the negative ones (the app's sign convention, never re-signed), Net Position = their sum.
const MAX_LISTED = 6;
const accounts = (list: { name: string; cdf: number }[]) => list.slice(0, MAX_LISTED).map((a) => `${a.name} ${fmtCdfCell(a.cdf)}`).join(", ") + (list.length > MAX_LISTED ? ` +${list.length - MAX_LISTED} more` : "");

// Redesign (2026-11-17): compact rows — category left, USD right. The exchange-rate explanation is NOT printed under every row any more: a small "≈" marks an estimate and an ⓘ opens the explanation + the contributing
// accounts on hover / keyboard focus / tap (pure CSS, `.fp-info`, the text stays in the page so nothing is removed). A conversion that could not be made stays a VISIBLE warning (⚠ line + the red note), never hidden.
function Line({ r, canLink }: { r: FpRow; canLink: boolean }) {
  const notes: string[] = [];
  if (r.fallbackUsd !== 0 || r.fallbackItems > 0) notes.push(`≈ ${r.fallbackUsd !== 0 ? `${fmtUsdCell(r.fallbackUsd)} ` : ""}valued at the active Finance exchange rate (no saved rate)${r.fallbackAccounts.length ? `: ${accounts(r.fallbackAccounts)}` : r.fallbackItems > 0 ? ` — ${r.fallbackItems} item${r.fallbackItems === 1 ? "" : "s"}` : ""}`);
  if (r.unconvertedCdf !== 0 || r.unconvertedItems > 0) notes.push(`NOT CONVERTED (no saved rate, no Finance rate): ${r.unconvertedCdf !== 0 ? `${fmtCdfCell(r.unconvertedCdf)} ` : ""}${r.unconvertedAccounts.length ? `— ${accounts(r.unconvertedAccounts)}` : r.unconvertedItems > 0 ? `— ${r.unconvertedItems} item${r.unconvertedItems === 1 ? "" : "s"}` : ""} — not in the $ figure`);
  const estimated = r.fallbackUsd !== 0 || r.fallbackItems > 0, warn = r.unconvertedCdf !== 0 || r.unconvertedItems > 0;
  const inner = (<>
    <span className="fp-label">{r.label}{estimated ? <span className="fp-approx" title="Includes an amount valued at the active Finance exchange rate"> ≈</span> : null}{warn ? <span className="fp-warn" title="Part of this amount could not be converted"> ⚠</span> : null}</span>
    <span className="num fp-amt" style={{ color: r.usd < 0 ? "var(--crit)" : undefined }}>{fmtUsdCell(r.usd)}</span>
  </>);
  return (
    <div data-testid={`fin-pos-${r.key}`} className="fp-line">
      {canLink ? <Link href={r.href} className="fin-pos-row" title={r.basis}>{inner}</Link> : <div className="fin-pos-row" title={r.basis}>{inner}</div>}
      {notes.length > 0 && (
        <span className="fp-info" tabIndex={0} role="button" aria-label={`Exchange-rate details — ${r.label}`}>
          <span className={`fp-info-dot${warn ? " warn" : ""}`}>i</span>
          <span className="fp-tip" role="tooltip">{notes.map((n, i) => <span key={i} className="fp-tip-line" data-testid={n.startsWith("NOT") ? "fin-pos-unconverted" : "fin-pos-note"} style={n.startsWith("NOT") ? { color: "var(--crit)" } : undefined}>{n}</span>)}</span>
        </span>
      )}
    </div>
  );
}

export default function FinancialPositionPanel({
  overview, canSuppliers, canBranches, canCustomers, canDeclarers, asOf, tz,
}: {
  overview: DashboardOverview;
  // The moment this snapshot was read, in the business timezone — these are CURRENT balances, never filtered by the dashboard's date range.
  asOf?: string; tz?: string;
  canSuppliers: boolean; canBranches: boolean; canCustomers: boolean; canDeclarers: boolean;
}) {
  const fp = overview.financialPosition;
  // Permission-gated rows exactly as before (Transport lives under the "suppliers" permission module); totals are recomputed over the rows the viewer may see.
  const visible = fp.rows.filter((r) => r.key === "cash" || (r.key === "suppliers" && canSuppliers) || (r.key === "transport" && canSuppliers) || (r.key === "branches" && canBranches) || (r.key === "customers" && canCustomers) || (r.key === "declarers" && canDeclarers));
  const assets = visible.reduce((a, r) => a + (r.usd > 0 ? r.usd : 0), 0) + 0, liabilities = visible.reduce((a, r) => a + (r.usd < 0 ? r.usd : 0), 0) + 0, net = assets + liabilities + 0;
  const unconvertedTotal = visible.reduce((a, r) => a + r.unconvertedCdf, 0);
  const hasUnconverted = visible.some((r) => r.unconvertedCdf !== 0 || r.unconvertedItems > 0);

  return (
    <div className="report-chart-card compact fp-card">
      <div className="fp-head">
        <span className="fp-head-icon" aria-hidden="true">▥</span>
        <span className="fp-title">Financial Position (USD)</span>
        <span className="fp-info fp-info-head" tabIndex={0} role="button" aria-label="About this figure">
          <span className="fp-info-dot light">i</span>
          <span className="fp-tip" role="tooltip">
            {asOf && tz && <span className="fp-tip-line" data-testid="financial-position-as-of">Current balances as of {formatLocalDate(asOf, tz)} {formatLocalTime(asOf, tz, { withZone: true })} — not affected by the date filter</span>}
            <span className="fp-tip-line">USD only. CDF is converted at each transaction&apos;s saved rate; where none was saved, at the active Finance → Exchange Rate (marked ≈); where neither exists it is flagged ⚠ and left out.</span>
          </span>
        </span>
      </div>
      <div className="fp-body">
        {visible.map((r) => <Line key={r.key} r={r} canLink />)}
        <div className="fp-totals">
          <div className="fin-pos-row fp-total" data-testid="fin-pos-assets"><span>Total Assets (USD)</span><span className="num fp-amt">{fmtUsdCell(assets)}</span></div>
          <div className="fin-pos-row fp-total" data-testid="fin-pos-liabilities"><span>Total Liabilities (USD)</span><span className="num fp-amt" style={{ color: liabilities < 0 ? "var(--crit)" : undefined }}>{fmtUsdCell(liabilities)}</span></div>
        </div>
        {/* No standalone "Net Position" report exists — the Faraj General Report's rows are these same figures, so that is the report this row opens. */}
        <Link href="/reports" className="fin-pos-row fp-net" data-testid="fin-pos-net">
          <span>Net Position (USD)</span>
          <span className="num fp-amt">{fmtUsdCell(net)}</span>
        </Link>
        {hasUnconverted && <div className="fp-alert" data-testid="fin-pos-unconverted-total">⚠ {unconvertedTotal !== 0 ? `${fmtCdfCell(unconvertedTotal)} ` : ""}could not be converted to USD and is excluded from the totals above — open the ⓘ on the flagged category</div>}
        {fp.financeRate == null && <div className="fp-alert muted">No active Finance → Exchange Rate is set: CDF without a saved rate cannot be valued.</div>}
      </div>
    </div>
  );
}
