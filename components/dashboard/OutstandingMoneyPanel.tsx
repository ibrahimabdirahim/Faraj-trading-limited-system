import Link from "next/link";
import { fmtUsdCell, fmtCdfCell } from "@/lib/format";
import type { DashboardOverview } from "@/lib/dashboardOverview";

type Row = { key: string; label: string; cdf: number; usd: number; count: number; href: string };

// Outstanding Money (§6) — same 4 totals FinancialPositionPanel shows, plus an entity count and a
// direct link to that entity's own Reports Center report, from the exact same
// getDashboardOverview() object (lib/dashboardOverview.ts). Hrefs match
// components/reports/ManagementDashboard.tsx's own drill-down links exactly (same slugs) so
// "View All" always lands on the report whose own Total is this row's number.
export default function OutstandingMoneyPanel({
  overview, canSuppliers, canBranches, canCustomers, canDeclarers,
}: {
  overview: DashboardOverview;
  canSuppliers: boolean; canBranches: boolean; canCustomers: boolean; canDeclarers: boolean;
}) {
  const rows: Row[] = [
    ...(canSuppliers ? [{ key: "suppliers", label: "Suppliers", ...overview.suppliers, href: "/reports/operations?slug=outstanding-balance&auto=1" }] : []),
    ...(canBranches ? [{ key: "branches", label: "Branches", ...overview.branches, href: "/reports/operations?slug=branch-settlement&auto=1" }] : []),
    ...(canCustomers ? [{ key: "customers", label: "Customers", ...overview.customers, href: "/reports/operations?slug=customer-balance&auto=1" }] : []),
    ...(canDeclarers ? [{ key: "declarers", label: "Declarers", ...overview.declarers, href: "/reports/operations?slug=declarer-balance&auto=1" }] : []),
  ];

  if (rows.length === 0) return null;

  return (
    <div className="report-chart-card compact">
      <div className="report-section-title" style={{ margin: "0 0 6px" }}>Outstanding Money</div>
      <div className="table-wrap" style={{ flex: 1 }}>
        <table className="dash-table" style={{ width: "100%" }}>
          <thead><tr><th style={{ textAlign: "left" }}>Entity</th><th style={{ textAlign: "right" }}>Outstanding</th><th style={{ textAlign: "right" }}>Count</th><th></th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key}>
                <td className="t-name">{r.label.toUpperCase()}</td>
                <td className="num" style={{ textAlign: "right", color: r.usd < 0 ? "var(--crit)" : undefined }}>
                  {fmtUsdCell(r.usd)}<div style={{ fontSize: 10, color: "var(--muted)", fontWeight: 500 }}>{fmtCdfCell(r.cdf)}</div>
                </td>
                <td className="num" style={{ textAlign: "right" }}>{r.count}</td>
                <td style={{ textAlign: "right" }}><Link href={r.href} className="mini-btn">View All →</Link></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
