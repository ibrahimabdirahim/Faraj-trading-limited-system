import Link from "next/link";
import { fmt, fmtUsdCell, fmtCdfCell } from "@/lib/format";
import type { DashboardOverview } from "@/lib/dashboardOverview";

// Inventory Position (§7) — units/values read straight off getDashboardOverview() (lib/
// dashboardOverview.ts), itself the exact same canonical stock functions the Inventory page and
// Reports Center's Central/Declarer Stock reports already read. Declarer Stock is the
// company-wide total here (matching the General Report's own figure) — the per-declarer
// breakdown that must never be merged stays on the Inventory page's own DeclarerStockTable,
// untouched by this panel.
export default function InventoryPositionPanel({ overview }: { overview: DashboardOverview }) {
  const rows = [
    { label: "Central Stock", units: overview.centralStock.units },
    { label: "Declarer Stock", units: overview.declarerStock.units },
    { label: "Branch Stock", units: overview.branchStock.units },
  ];
  const totalValueUsd = overview.totalStockValue.usd;
  const totalValueCdf = overview.totalStockValue.cdf;

  return (
    <div className="report-chart-card compact">
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
        <div className="report-section-title" style={{ margin: 0 }}>Inventory Position</div>
        <Link href="/reports/inventory" className="mini-btn" style={{ marginLeft: "auto" }}>View Inventory →</Link>
      </div>
      <div style={{ flex: 1, display: "flex", flexDirection: "column", justifyContent: "center", gap: 5 }}>
        {rows.map((r) => (
          <div key={r.label} style={{ display: "flex", justifyContent: "space-between", fontSize: 12 }}>
            <span style={{ color: "var(--muted)" }}>{r.label}</span>
            <span className="num" style={{ fontWeight: 650 }}>{fmt(r.units)} <span className="unit">units</span></span>
          </div>
        ))}
        <hr style={{ border: "none", borderTop: "1px solid var(--border)", margin: "4px 0" }} />
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12.5, fontWeight: 800 }}>
          <span>Total Value</span>
          <span className="num" style={{ textAlign: "right" }}>
            {fmtUsdCell(totalValueUsd)}
            <span style={{ color: "var(--muted)", fontWeight: 600, marginLeft: 6, fontSize: 10.5 }}>{fmtCdfCell(totalValueCdf)}</span>
          </span>
        </div>
        <div style={{ display: "flex", justifyContent: "space-between", gap: 12, marginTop: 6, paddingTop: 6, borderTop: "1px dashed var(--border)" }}>
          <span style={{ fontSize: 11.5, color: overview.lowStockCount > 0 ? "var(--warn)" : "var(--muted)", fontWeight: 600 }}>
            {overview.lowStockCount > 0 ? `⚠ ${overview.lowStockCount} Low Stock` : "No Low Stock"}
          </span>
          <span style={{ fontSize: 11.5, color: overview.deficitStockCount > 0 ? "var(--crit)" : "var(--muted)", fontWeight: 600 }}>
            {overview.deficitStockCount > 0 ? `⚠ ${overview.deficitStockCount} Deficit Stock` : "No Deficit Stock"}
          </span>
        </div>
      </div>
    </div>
  );
}
