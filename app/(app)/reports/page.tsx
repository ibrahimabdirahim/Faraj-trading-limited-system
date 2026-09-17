import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { getBranchAccess } from "@/lib/branchAccess";
import { getManagementSummary } from "@/lib/managementSummary";
import { getCashLedger, addDays } from "@/lib/metrics";
import { parseReportFilters } from "@/lib/reports";
import ReportsTabs from "@/components/reports/ReportsTabs";
import ManagementDashboard from "@/components/reports/ManagementDashboard";
import ExportGeneralButton from "@/components/reports/ExportGeneralButton";
import AccessDenied from "@/components/shared/AccessDenied";
import PageHeader from "@/components/shared/PageHeader";
import { fmtDateInput } from "@/lib/format";
import { getConfiguredTimezone, formatLocalDate } from "@/lib/timezone";
import { withPerf } from "@/lib/perfMonitor";

export const dynamic = "force-dynamic";

// Reports Center — Management Reports (2026-09-15 Reports UI/UX redesign). This is now the
// default landing tab of the Reports Center (see ReportsTabs); the Statement of Account generator
// that used to render directly at this URL has moved to /reports/statements — same
// StatementWorkspace component, same props, same server action calls, just relocated behind its
// own tab (see that page's own comment). Every figure on this dashboard comes from
// getManagementSummary (lib/managementSummary.ts), itself pure composition over the exact
// balance/value functions the Suppliers/Branches/Customers/Inventory/Finance pages already use —
// nothing here is a new calculation.
export default async function ReportsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { user, allowed } = await checkPageAccess("reports", "view");
  if (!allowed) return <AccessDenied module="Reports" />;

  const [canSuppliers, canBranches, canCustomers, canExpense] = await Promise.all([
    hasPermission(user.id, "suppliers", "view"),
    hasPermission(user.id, "branches", "view"),
    hasPermission(user.id, "customers", "view"),
    hasPermission(user.id, "expense-management", "view"),
  ]);
  // Declarer is gated on the same "suppliers" module as everywhere else a Declarer financial
  // figure appears (see StatementWorkspace's own canDeclarer, reportRequiredModule's
  // DECLARER_REPORT_SLUGS mapping in lib/reports.ts) — never a second permission concept.
  const canDeclarers = canSuppliers;

  // 2026-09-17 "General Report period selection" — ?from=&to= on this same URL, parsed through
  // the exact same parseReportFilters every other report's export/print route already uses (never
  // a second date-parsing implementation). Absent (the default on first load), `filters.from/to`
  // stay undefined, which getManagementSummary treats as "no range" — the exact live/all-time
  // behavior this page always had, byte-for-byte.
  const sp = await searchParams;
  const asStr = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
  const fromParam = asStr(sp.from), toParam = asStr(sp.to);
  const filters = parseReportFilters(new URLSearchParams({ from: fromParam, to: toParam }));
  const range = filters.from && filters.to ? { from: filters.from, to: filters.to } : undefined;

  const access = await getBranchAccess(user.id, user.roleRef?.key);
  const generatedAt = new Date();
  const cashFlowFrom = addDays(generatedAt, -13);
  const [summary, cashFlowRows, tz] = await withPerf("navigation:reports", () => Promise.all([
    getManagementSummary(access.allBranches ? undefined : access.branchIds, range),
    // Default Cash Flow chart window (last 14 days) — same getCashLedger the "cash" report itself
    // reads (cashTable, lib/reports.ts); CashFlowPanel's own "Generate Report" re-fetches this same
    // action for whatever range the user picks, never a second calculation.
    getCashLedger({ from: cashFlowFrom, to: addDays(generatedAt, 1) }),
    getConfiguredTimezone(),
  ]));
  const cashFlowInitialRows = cashFlowRows.map((r) => ({
    date: fmtDateInput(r.date), type: r.type, description: r.description,
    inCdf: r.inCdf, outCdf: r.outCdf, inUsd: r.inUsd, outUsd: r.outUsd,
    balanceCdf: r.balanceCdf, balanceUsd: r.balanceUsd,
  }));

  return (
    <>
      <PageHeader
        title="Management Reports"
        subtitle="Key financial overview and cash flow analysis for Faraj Trading Limited"
        actions={
          <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
            <span className="tag neutral" style={{ fontSize: 12.5, padding: "6px 12px" }}>{formatLocalDate(generatedAt, tz)}</span>
            <ExportGeneralButton from={fromParam} to={toParam} />
          </div>
        }
      />
      <ReportsTabs />
      <ManagementDashboard
        summary={summary} canSuppliers={canSuppliers} canBranches={canBranches} canCustomers={canCustomers} canDeclarers={canDeclarers} canExpense={canExpense}
        generatedAt={generatedAt} tz={tz} periodFrom={fromParam} periodTo={toParam}
        cashFlowInitialFrom={fmtDateInput(cashFlowFrom)} cashFlowInitialTo={fmtDateInput(generatedAt)} cashFlowInitialRows={cashFlowInitialRows}
      />
    </>
  );
}
