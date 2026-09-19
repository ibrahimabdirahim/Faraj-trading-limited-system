import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { getBranchAccess } from "@/lib/branchAccess";
import { getManagementSummary, getGeneralReportUsd } from "@/lib/managementSummary";
import { getCashLedger, addDays, startOfToday } from "@/lib/metrics";
import { parseReportFilters } from "@/lib/reports";
import ReportsTabs from "@/components/reports/ReportsTabs";
import ReportsMobileMenu from "@/components/reports/ReportsMobileMenu";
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

  const [canSuppliers, canBranches, canCustomers, canExpense, canInventory] = await Promise.all([
    hasPermission(user.id, "suppliers", "view"),
    hasPermission(user.id, "branches", "view"),
    hasPermission(user.id, "customers", "view"),
    hasPermission(user.id, "expense-management", "view"),
    // Mobile Reports menu's own "Inventory Report" tile (§14, 2026-09-19 "Mobile UI Rebuild").
    hasPermission(user.id, "inventory", "view"),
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

  const [access, tz] = await Promise.all([getBranchAccess(user.id, user.roleRef?.key), getConfiguredTimezone()]);
  // `generatedAt` (a genuine instant) is kept ONLY for the header's own "as of" timestamp display
  // (formatLocalDate below already converts it through `tz` explicitly, so that one use is safe
  // regardless). The Cash Flow default WINDOW must never be built from this raw instant — that
  // used to feed `fmtDateInput` (a UTC-getter formatter meant for an already business-date-
  // anchored Date, never a live instant — see fmtDateInput's own "the wrong pattern" comment in
  // lib/format.ts) and a Prisma query boundary, silently resolving "today" against the server
  // process's own ambient timezone instead of Africa/Lubumbashi (2026-09-17 "Live Report Stops At
  // September 15" investigation). `businessToday` (startOfToday(tz)) is the correct anchor for
  // both: it's what every other "today"-based report/dashboard default already uses.
  const generatedAt = new Date();
  const businessToday = startOfToday(tz);
  const cashFlowFrom = addDays(businessToday, -13);
  const [summary, cashFlowRows] = await withPerf("navigation:reports", () => Promise.all([
    getManagementSummary(access.allBranches ? undefined : access.branchIds, range),
    // Default Cash Flow chart window (last 14 days, through today) — same getCashLedger the
    // "cash" report itself reads (cashTable, lib/reports.ts); CashFlowPanel's own "Generate
    // Report" re-fetches this same action for whatever range the user picks, never a second
    // calculation.
    getCashLedger({ from: cashFlowFrom, to: addDays(businessToday, 1) }),
  ]));
  // 2026-09-19 "General Report — USD Only" — the SAME shared function generalTable (lib/reports.ts,
  // Print/PDF/Excel/CSV) calls, so the on-screen worksheet and every export can never disagree.
  const generalUsd = await getGeneralReportUsd(summary);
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
      <ReportsMobileMenu canSuppliers={canSuppliers} canBranches={canBranches} canCustomers={canCustomers} canInventory={canInventory} canExpense={canExpense} />
      <ManagementDashboard
        usd={generalUsd} canSuppliers={canSuppliers} canBranches={canBranches} canCustomers={canCustomers} canDeclarers={canDeclarers} canExpense={canExpense}
        generatedAt={generatedAt} tz={tz} periodFrom={fromParam} periodTo={toParam}
        cashFlowInitialFrom={fmtDateInput(cashFlowFrom)} cashFlowInitialTo={fmtDateInput(businessToday)} cashFlowInitialRows={cashFlowInitialRows}
      />
    </>
  );
}
