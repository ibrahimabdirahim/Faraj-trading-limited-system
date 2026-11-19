import Link from "next/link";
import { fmt, fmtUsdCell, fmtCdfCell } from "@/lib/format";
import type { DashboardOverview } from "@/lib/dashboardOverview";
import { formatLocalDate, formatLocalTime } from "@/lib/timezone";

// Inventory Position (§7) — units/values read straight off getDashboardOverview() (lib/
// dashboardOverview.ts), itself the exact same canonical stock functions the Inventory page and
// Reports Center's Central/Declarer Stock reports already read. Declarer Stock is the
// company-wide total here (matching the General Report's own figure) — the per-declarer
// breakdown that must never be merged stays on the Inventory page's own DeclarerStockTable,
// untouched by this panel.
export default function InventoryPositionPanel({ overview, asOf, tz }: { overview: DashboardOverview; asOf?: string; tz?: string }) {
  const rows = [
    { label: "Central Stock", units: overview.centralStock.units },
    { label: "Declarer Stock", units: overview.declarerStock.units },
    { label: "Branch Stock", units: overview.branchStock.units },
  ];
  const totalValueUsd = overview.totalStockValue.usd;
  const totalValueCdf = overview.totalStockValue.cdf;

  const u = overview.stockValuation.USD, c = overview.stockValuation.CDF;
  const fbN = Math.max(u.fallbackCentral, c.fallbackCentral), unvC = Math.max(u.unvaluedCentral, c.unvaluedCentral), unvD = Math.max(u.unvaluedDeclarers, c.unvaluedDeclarers), fbB = Math.max(u.fallbackBranch, c.fallbackBranch), unvB = Math.max(u.unvaluedBranch, c.unvaluedBranch);
  const parts = [fbB > 0 ? `${fbB} Branch product${fbB === 1 ? "" : "s"} valued at the Finance rate in the other currency (fallback, ≈)` : null, unvB > 0 ? `${unvB} Branch product${unvB === 1 ? "" : "s"} NOT CONVERTED (no Finance rate)` : null, fbN > 0 ? `${fbN} Central product${fbN === 1 ? "" : "s"} valued at the Finance rate (fallback, ≈)` : null, unvC > 0 ? `${unvC} Central product${unvC === 1 ? "" : "s"} not valued (no saved or Finance rate)` : null, unvD > 0 ? `${unvD} declarer${unvD === 1 ? "" : "s"} not valued` : null].filter(Boolean) as string[];
  const flagged = parts.length > 0;

  // Redesign (2026-11-17): compact rows, quantities right-aligned, Total Value on a light-green band (USD first, CDF equivalent beside it), small Low-stock / Deficit pills. The valuation note moved into the ⓘ tooltip
  // (still in the page); a product that could not be valued keeps a visible ⚠ on the total. Figures are unchanged — same overview fields as before.
  return (
    <div className="report-chart-card compact ip-card">
      <div className="ip-head">
        <span className="ip-head-icon" aria-hidden="true">◈</span>
        <div className="report-section-title" style={{ margin: 0 }}>Inventory Position</div>
        <Link href="/reports/inventory" className="ip-link">View Inventory →</Link>
      </div>
      <div className="ip-body">
        <div className="ip-rows">
          {rows.map((r) => (
            <div key={r.label} className="ip-row">
              <span className="ip-label">{r.label}</span>
              <span className="num ip-val">{fmt(r.units)} <span className="unit">units</span></span>
            </div>
          ))}
        </div>
        <div className="ip-total" title="Each total is the whole inventory valued in that currency at the exchange rates saved on the purchases; Branch Stock uses its carrying cost with the current company rate for the other currency.">
          <span className="ip-total-label">Total Value (USD){flagged ? <span className="fp-approx" title={parts.join(" · ")}> ≈</span> : null}</span>
          <span className="num ip-total-amt">{fmtUsdCell(totalValueUsd)}<span className="ip-cdf">{fmtCdfCell(totalValueCdf)}</span></span>
        </div>
        <div className="ip-meta">
          <span className="fp-info" tabIndex={0} role="button" aria-label="Valuation details">
            <span className={`fp-info-dot${unvC > 0 || unvD > 0 ? " warn" : ""}`}>i</span>
            <span className="fp-tip fp-tip-up" role="tooltip"><span className="fp-tip-line" data-testid="inventory-valuation-note">{parts.length ? parts.join(" · ") : "Whole inventory valued in each currency at saved rates"}</span>
              {asOf && tz && <span className="fp-tip-line" data-testid="inventory-position-as-of">Current stock position as of {formatLocalDate(asOf, tz)} {formatLocalTime(asOf, tz, { withZone: true })}</span>}</span>
          </span>
          {flagged && <span className="ip-flag">{unvC > 0 || unvD > 0 ? "⚠ some items not valued" : "≈ includes Finance-rate estimates"}</span>}
        </div>
        <div className="ip-pills">
          <span className={`ip-pill ${overview.lowStockCount > 0 ? "warn" : "ok"}`}>{overview.lowStockCount > 0 ? `⚠ ${overview.lowStockCount} Low Stock` : "No Low Stock"}</span>
          <span className={`ip-pill ${overview.deficitStockCount > 0 ? "crit" : "ok"}`}>{overview.deficitStockCount > 0 ? `⚠ ${overview.deficitStockCount} Deficit Stock` : "No Deficit Stock"}</span>
        </div>
      </div>
    </div>
  );
}
