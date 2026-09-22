import Link from "next/link";
import { fmtUsdCell, fmtCdfCell } from "@/lib/format";
import type { DashboardOverview } from "@/lib/dashboardOverview";

type Row = { label: string; cdf: number; usd: number; href: string };

// Financial Position (§2/§3 of the "Remove Duplicate Financial Dashboard Information" ticket) —
// every row reads straight off getDashboardOverview() (lib/dashboardOverview.ts), itself built
// from the exact same canonical balance functions lib/managementSummary.ts's getManagementSummary
// already sums for the Faraj General Report — so this panel's Net Position can never disagree
// with that report's own Variance row for the same company. Sign convention passed through
// completely unchanged (negative = parentheses, same fmtUsdCell/fmtCdfCell the General Report and
// every other report table already use) — never re-signed for "readability."
//
// Now the Dashboard's ONE high-level financial summary (the separate "Outstanding Money" panel
// that used to repeat these same 4 balances was removed — see app/(app)/page.tsx's own comment).
// Every row is a real link to the exact report that already shows this figure as its own Total —
// same hrefs ManagementDashboard.tsx's (Faraj General Report) drill-downs already use, never a
// new/duplicate destination.
export default function FinancialPositionPanel({
  overview, canSuppliers, canBranches, canCustomers, canDeclarers,
}: {
  overview: DashboardOverview;
  canSuppliers: boolean; canBranches: boolean; canCustomers: boolean; canDeclarers: boolean;
}) {
  const rows: Row[] = [
    { label: "Cash", cdf: overview.cash.cdf, usd: overview.cash.usd, href: "/reports/operations?slug=cash&auto=1" },
    ...(canSuppliers ? [{ label: "Supplier Payables", cdf: overview.suppliers.cdf, usd: overview.suppliers.usd, href: "/reports/operations?slug=outstanding-balance&auto=1" }] : []),
    ...(canBranches ? [{ label: "Branch Balances", cdf: overview.branches.cdf, usd: overview.branches.usd, href: "/reports/operations?slug=branch-settlement&auto=1" }] : []),
    ...(canCustomers ? [{ label: "Customer Receivables", cdf: overview.customers.cdf, usd: overview.customers.usd, href: "/reports/operations?slug=customer-balance&auto=1" }] : []),
    ...(canDeclarers ? [{ label: "Declarer Balances", cdf: overview.declarers.cdf, usd: overview.declarers.usd, href: "/reports/operations?slug=declarer-balance&auto=1" }] : []),
    // 2026-09-22 "System-wide Transport integration" — gated the same as Supplier Payables
    // (Transport lives under the "suppliers" permission module — see createTransport's own
    // comment, app/actions.ts).
    ...(canSuppliers ? [{ label: "Transport Payable", cdf: overview.transport.cdf, usd: overview.transport.usd, href: "/reports/operations?slug=transport&auto=1" }] : []),
  ];
  const net = rows.reduce((a, r) => ({ cdf: a.cdf + r.cdf, usd: a.usd + r.usd }), { cdf: 0, usd: 0 });

  return (
    <div className="report-chart-card compact">
      <div className="report-section-title" style={{ margin: "0 0 6px" }}>Financial Position</div>
      <div style={{ flex: 1, display: "flex", flexDirection: "column", justifyContent: "center", gap: 2 }}>
        {rows.map((r) => (
          <Link key={r.label} href={r.href} className="fin-pos-row">
            <span style={{ color: "var(--muted)" }}>{r.label}</span>
            <span className="num" style={{ fontWeight: 650, textAlign: "right" }}>
              <span style={{ color: r.usd < 0 ? "var(--crit)" : undefined }}>{fmtUsdCell(r.usd)}</span>
              <span style={{ color: "var(--muted)", fontWeight: 500, marginLeft: 6, fontSize: 10.5 }}>{fmtCdfCell(r.cdf)}</span>
            </span>
          </Link>
        ))}
        <hr style={{ border: "none", borderTop: "1px solid var(--border)", margin: "4px 0" }} />
        {/* No standalone "Net Position" report exists — the Faraj General Report's own Variance
            row is exactly this same sum (see this file's own header comment), so that's the
            "relevant financial report" this row opens, not a new destination. */}
        <Link href="/reports" className="fin-pos-row" style={{ fontSize: 12.5, fontWeight: 800 }}>
          <span>Net Position</span>
          <span className="num" style={{ textAlign: "right" }}>
            <span style={{ color: net.usd < 0 ? "var(--crit)" : undefined }}>{fmtUsdCell(net.usd)}</span>
            <span style={{ color: "var(--muted)", fontWeight: 600, marginLeft: 6, fontSize: 10.5 }}>{fmtCdfCell(net.cdf)}</span>
          </span>
        </Link>
      </div>
    </div>
  );
}
