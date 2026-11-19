import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { getBranchAccess } from "@/lib/branchAccess";
import { getManagementSummary, getGeneralReportUsd } from "@/lib/managementSummary";
import { getCashLedger, getCanonicalCashWindow } from "@/lib/metrics";
import { describeCashWindow } from "@/lib/cashWindow";
import { parseReportFilters } from "@/lib/reports";
import { parseGeneralReportPeriod, generalReportBasisNote } from "@/lib/generalReportPeriod";
import ReportsTabs from "@/components/reports/ReportsTabs";
import ReportsMobileMenu from "@/components/reports/ReportsMobileMenu";
import ManagementDashboard from "@/components/reports/ManagementDashboard";
import ExportGeneralButton from "@/components/reports/ExportGeneralButton";
import AccessDenied from "@/components/shared/AccessDenied";
import PageHeader from "@/components/shared/PageHeader";
import { fmtDateInput } from "@/lib/format";
import { getConfiguredTimezone, formatLocalDate, formatLocalTime } from "@/lib/timezone";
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
  // 2026-10-01 accuracy audit — the pair is VALIDATED first (lib/generalReportPeriod.ts: both dates
  // present, real calendar dates, end not before start). A bad pair is shown as an error and the
  // report falls back to the live figures; it is never silently reported against some other range.
  const periodParse = parseGeneralReportPeriod(fromParam, toParam);
  const periodError = periodParse.ok ? null : periodParse.error;
  const period = periodParse.ok ? periodParse.period : null;
  const filters = parseReportFilters(new URLSearchParams(period ? { from: period.from, to: period.to } : {}));
  const range = filters.from && filters.to ? { from: filters.from, to: filters.to } : undefined;
  // "single" | "custom" keeps the toolbar's own control sticky across navigations (a single date
  // that happens to be today would otherwise read as the "Today" preset).
  const periodMode = asStr(sp.mode) === "single" ? "single" : asStr(sp.mode) === "custom" ? "custom" : "";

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
  // 2026-09-25 "Cash Report / Dashboard date-window parity": the Faraj Cash Flow worksheet opens on
  // THE canonical cash window (getCanonicalCashWindow, lib/metrics.ts — Opening Cash Balance
  // effective date through the end of today's business date, exclusive of tomorrow), the exact
  // window getCashAtHand / the Dashboard's Available Cash read. Until now it opened on "the last
  // 14 days", which — once the Opening Cash Balance's effective date fell outside those 14 days —
  // silently dropped the Opening Balance row (a windowed getCashLedger starts its running balance
  // at 0 and only shows the opening row when its own date is inside the window), so the sheet's
  // "Cash at Hand" was the Dashboard figure MINUS the opening balance (production: CDF
  // −94,417,250 vs −88,952,250 = exactly the CDF 5,465,000 opening; USD 577,155 vs 552,490 =
  // exactly the USD −24,665 opening). Same getCashLedger, same window — no second calculation;
  // CashFlowPanel's own "Generate Report" re-fetches this same ledger for whatever range the
  // user then picks (a custom period, clearly labelled as such — see CashFlowPanel).
  const cashWindow = await getCanonicalCashWindow();
  const [summary, cashFlowRows] = await withPerf("navigation:reports", () => Promise.all([
    getManagementSummary(access.allBranches ? undefined : access.branchIds, range),
    getCashLedger({ from: cashWindow.from ?? undefined, to: cashWindow.to }),
  ]));
  // The window's end is exclusive (tomorrow); the date picker shows the inclusive business date
  // (today). A missing lower bound (no effective Opening Cash Balance) is an empty From. ONE
  // description (lib/cashWindow.ts) — the same strings/label the Dashboard's Available Cash
  // card and Cash Flow panel show for this same window.
  const cashWindowView = describeCashWindow(cashWindow);
  const cashFlowInitialFrom = cashWindowView.fromInput;
  const cashFlowInitialTo = cashWindowView.toInput;
  // 2026-09-19 "General Report — USD Only" — the SAME shared function generalTable (lib/reports.ts,
  // Print/PDF/Excel/CSV) calls, so the on-screen worksheet and every export can never disagree.
  const generalUsd = await getGeneralReportUsd(summary, { range, branchIds: access.allBranches ? undefined : access.branchIds });
  const cashFlowInitialRows = cashFlowRows.map((r) => ({
    date: fmtDateInput(r.date), type: r.type, description: r.description,
    inCdf: r.inCdf, outCdf: r.outCdf, inUsd: r.inUsd, outUsd: r.outUsd,
    balanceCdf: r.balanceCdf, balanceUsd: r.balanceUsd,
  }));

  return (
    <>
      <PageHeader
        title="Management Reports"
        actions={
          <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
            <span className="tag neutral" data-testid="live-position-stamp" title="Central Stock, Declarer Stock, Cash and Transport are the live position at this moment — not a period-end snapshot. Suppliers, Branches, Customers, Declarers and Expenses follow the selected period." style={{ fontSize: 12.5, padding: "6px 12px" }}>{formatLocalDate(generatedAt, tz)} {formatLocalTime(generatedAt, tz, { withZone: true })}</span>
            <ExportGeneralButton from={period?.from ?? ""} to={period?.to ?? ""} />
          </div>
        }
      />
      <ReportsTabs />
      <ReportsMobileMenu canSuppliers={canSuppliers} canBranches={canBranches} canCustomers={canCustomers} canInventory={canInventory} canExpense={canExpense} />
      <ManagementDashboard
        usd={generalUsd} canSuppliers={canSuppliers} canBranches={canBranches} canCustomers={canCustomers} canDeclarers={canDeclarers} canExpense={canExpense}
        generatedAt={generatedAt} tz={tz} basisNote={generalReportBasisNote(period, formatLocalDate(generatedAt, tz))} periodFrom={period?.from ?? ""} periodTo={period?.to ?? ""} periodInputFrom={fromParam} periodInputTo={toParam} periodMode={periodMode} periodError={periodError}
        cashFlowInitialFrom={cashFlowInitialFrom} cashFlowInitialTo={cashFlowInitialTo} cashFlowInitialRows={cashFlowInitialRows} cashFlowOpeningEffective={cashWindowView.openingEffective} cashFlowCurrentLabel={cashWindowView.label}
      />
    </>
  );
}
