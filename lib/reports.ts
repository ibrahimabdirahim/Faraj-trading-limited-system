import { prisma } from "./db";
import { getBranchComparison, getCashLedger, getOverallCashCollected, getAvailableCash, getSuppliersWithBalances, getCurrencyConversionsTotal, getCurrencyConversionCashImpact, getMissingReportsSummary, getCanonicalCashWindow, getCashHistorical, branchRunningBalanceBefore, orphanedBranchPaymentsByBranch, startOfToday, dayStart, addDays, supplierPaymentStatus, type BranchComparisonRow, type ComparisonBadge, type ReportStatusCounts } from "./metrics";
import { getMonthlyBranchProfits, getMonthlyBranchProfitList } from "./branchProfit";
import { getExpenseCategoryBalances, getExpenseEndingBalanceBreakdown } from "./expenses";
import { getActiveFinanceRate } from "./rateResolution";
import { CASH_REPORT_CURRENT_LABEL, CASH_REPORT_CUSTOM_LABEL, CASH_REPORT_CUSTOM_NOTE } from "./cashReportLabels";
import { fmt, fmtDate, fmtDateInput, fmtQty, fmtUsdCell, fmtCdfCell, money, reportNumber, companyExpenseNumber, goodsSettlementNumber, branchGoodsSettlementNumber, paymentNumber, declarerDispatchNumber, parseBusinessDate } from "./format";
import { managementExposureLines } from "./financialPosition";
import { canExportReports, canManageMonthlyProfit } from "./permissionTypes";
import { hasPermission } from "./permissions";
import { canAccessBranch, type BranchAccess } from "./branchAccess";
import { getConfiguredTimezone, formatLocalDateStamp, civilTimeInZone } from "./timezone";
import { applyCurrencySettlementDirection, type SettlementDirection } from "./currencySettlementMath";
import { isSupplierReceiveCash, supplierPaymentAccountSign } from "./accountSigns";
import { outstandingBalanceTable, customerBalanceTable, branchSettlementTable, rangeLabel, unconvertedCdfNote } from "./balanceReportTables";
import { getManagementSummary, getGeneralReportUsd } from "./managementSummary";
import { describeGeneralReportScope, generalReportFilenamePeriod, unconvertedEntries, GENERAL_REPORT_PERIOD_ERRORS } from "./generalReportPeriod";
import { getCentralBranch, getWarehouseStockRowsForWarehouses } from "./distribution";
import { centralLandedValue, centralTotal } from "./centralStockDisplay";
import { getDriversOutstandingHistorical, generalReportTransportUsd } from "./drivers";
import { outstandingLabel } from "./driverOutstanding";
import { getTransportPayableRows, transportNumber, getTransportOpeningBalances, getDriverOtherPayments, foldDriverOtherPayments } from "./transport";
import { getDeclarerStockByDeclarer, getDeclarersWithBalances } from "./declarers";
import { declarerRowValueIn } from "./inventoryExport";

// Distinguishes "requested a branch you're not authorized for" from every other error inside
// getReportTable, so every caller (the 4 export routes, the print page, generateReport) can
// catch this one specifically and return a 403/AccessDenied instead of a generic 500.
export class ReportBranchAccessError extends Error {}
// A date filter that cannot describe a period (end before start) — thrown by a builder instead of
// silently reporting against some other range; the export/print routes answer it with a 400.
export class ReportDateRangeError extends Error {}

// The period part of a downloaded file's name — General Report only (2026-10-01): a single-date or
// range export names its period even in a format with no heading (CSV). `filters.to` is the
// exclusive next-day bound, so the inclusive date shown is the day before it.
export function reportFilenamePeriod(slug: string, filters: ReportFilters): string {
  if (slug !== "general" || !filters.from || !filters.to) return "";
  return generalReportFilenamePeriod({ from: fmtDateInput(filters.from), to: fmtDateInput(addDays(filters.to, -1)) });
}

export type ReportMeta = { slug: string; title: string; subtitle: string; color: string };

export const REPORTS: ReportMeta[] = [
  { slug: "general", title: "Faraj General Report", subtitle: "Current financial and inventory position", color: "var(--brand)" },
  { slug: "daily", title: "Daily report", subtitle: "Full end-of-day snapshot", color: "var(--brand)" },
  { slug: "weekly", title: "Weekly report", subtitle: "Week ending summary", color: "var(--cdf)" },
  { slug: "monthly", title: "Monthly report", subtitle: "Month-end comparison", color: "var(--good)" },
  { slug: "annual", title: "Annual report", subtitle: "Full year comparison", color: "var(--brand)" },
  { slug: "custom", title: "Custom date report", subtitle: "Any date range you choose", color: "var(--warn)" },
  { slug: "inventory", title: "Inventory report", subtitle: "Stock value & movement", color: "var(--cdf)" },
  { slug: "finance", title: "Finance report", subtitle: "Cash, expenses & profit", color: "var(--good)" },
  { slug: "expense", title: "Expense report", subtitle: "Category breakdown", color: "var(--warn)" },
  { slug: "branch", title: "Branch report", subtitle: "Rank all branches", color: "var(--brand)" },
  { slug: "profit", title: "Profit report", subtitle: "Margins & net profit", color: "var(--brand)" },
  { slug: "cash", title: "Cash report", subtitle: "Ledger of every cash movement", color: "var(--good)" },
  { slug: "purchase", title: "Purchase report", subtitle: "Supplier invoices", color: "var(--warn)" },
  { slug: "payment", title: "Payment report", subtitle: "Supplier payment history", color: "var(--good)" },
  { slug: "goods-received", title: "Goods received report", subtitle: "Stock received from suppliers", color: "var(--cdf)" },
  { slug: "goods-settlement", title: "Goods Settlement Report", subtitle: "Goods settled per supplier, with payment detail", color: "var(--cdf)" },
  { slug: "outstanding-balance", title: "Outstanding balance report", subtitle: "What's owed, per supplier", color: "var(--brand)" },
  { slug: "customer-balance", title: "Customer Balance Report", subtitle: "Sales, payments and outstanding, per customer", color: "var(--brand)" },
  { slug: "central-stock", title: "Central Stock Report", subtitle: "Quantity on hand and valuation, per product", color: "var(--cdf)" },
  { slug: "declarer-stock", title: "Declarer Stock Report", subtitle: "Quantity on hand and valuation, per declarer", color: "var(--cdf)" },
  { slug: "declarer-balance", title: "Declarer Balance Report", subtitle: "Outstanding balance, per declarer", color: "var(--brand)" },
  { slug: "branch-settlement", title: "Branch Settlement Report", subtitle: "Goods dispatched, payments & outstanding balance, per branch", color: "var(--cdf)" },
  { slug: "branch-goods-settlement", title: "Branch Goods Settlement Report", subtitle: "Goods returned per branch, Branch Stock → Central Stock", color: "var(--cdf)" },
  { slug: "company-expense", title: "Expenses report", subtitle: "Head Office & company expenses", color: "var(--crit)" },
  { slug: "profit-monthly", title: "Monthly Profit Report", subtitle: "Official month-end profit, per branch", color: "var(--good)" },
  { slug: "profit-branch", title: "Branch Profit Report", subtitle: "One branch's profit history over time", color: "var(--brand)" },
  { slug: "profit-annual", title: "Annual Profit Summary", subtitle: "Every branch, every month, one year", color: "var(--cdf)" },
  { slug: "declaration", title: "Declaration Report", subtitle: "Declarer declarations, with Supplier & Purchase detail", color: "var(--warn)" },
  { slug: "transport", title: "Transport Report", subtitle: "Transport obligations — cost, paid, outstanding and payment history", color: "var(--warn)" },
  { slug: "declarer-payment", title: "Declarer Payment Report", subtitle: "Declarer payment history, with Supplier & Products", color: "var(--good)" },
  { slug: "declarer-dispatch", title: "Declarer Dispatch Report", subtitle: "Goods dispatched, Declarer Stock → Central Stock", color: "var(--cdf)" },
  { slug: "customer-sales", title: "Customer Sales Report", subtitle: "Sales invoices, with product detail", color: "var(--warn)" },
  { slug: "customer-payment", title: "Customer Payment Report", subtitle: "Customer payment history, with Related Sale", color: "var(--good)" },
];

export function reportMeta(slug: string): ReportMeta {
  return REPORTS.find((r) => r.slug === slug) ?? REPORTS[0];
}

// Supplier-domain reports live behind /suppliers/reports (gated on "suppliers" view) —
// everything else lives behind /reports (gated on "reports" view). Shared here so the
// PDF/Excel export routes can require the same permission as whichever page linked to them,
// regardless of which page the request actually came from.
export const SUPPLIER_REPORT_SLUGS = ["purchase", "payment", "goods-received", "goods-settlement", "outstanding-balance", "transport"];

// "branch-settlement" lives behind /branches/accounts/report (gated on "branches" view) — same
// carve-out pattern as SUPPLIER_REPORT_SLUGS above, just for the Branch Accounts module instead.
export const BRANCH_ACCOUNTS_REPORT_SLUGS = ["branch-settlement", "branch-goods-settlement"];

// Declarer reports live in their OWN dedicated section — /suppliers/declarers/reports — same
// carve-out pattern as SUPPLIER_REPORT_SLUGS/BRANCH_ACCOUNTS_REPORT_SLUGS, deliberately kept
// separate from /suppliers/reports rather than folded into SUPPLIER_REPORT_SLUGS (2026-09-12: "a
// Declarer is a financial party in the same domain as Suppliers" governs the PERMISSION it's
// gated on, not which page it appears on — Supplier and Declarer reports must never be mixed
// into one list, per the ticket's own explicit instruction).
export const DECLARER_REPORT_SLUGS = ["declaration", "declarer-payment", "declarer-dispatch", "declarer-balance"];

// Customer reports live in their OWN dedicated section — /customers/reports — same carve-out
// pattern as SUPPLIER_REPORT_SLUGS/DECLARER_REPORT_SLUGS, gated on the "customers" module (a
// Customer is its own independent financial party, never folded into Suppliers — see
// permissionTypes.ts's own comment).
export const CUSTOMER_REPORT_SLUGS = ["customer-sales", "customer-payment", "customer-balance"];

// "company-expense" is the one deliberate exception to the flat suppliers/reports split — see
// the export-gate carve-out in each app/api/reports/[type]/*/route.ts and app/print/[type]/page.tsx,
// which checks this module's own "export" permission instead of the hardcoded admin-tier-only
// canExportReports() rule every other slug still uses.
export const MONTHLY_PROFIT_REPORT_SLUGS = ["profit-monthly", "profit-branch", "profit-annual"];

// Reports Center — Inventory Reports / Operational Reports tabs (2026-09-15 Reports UI/UX
// redesign). Same carve-out pattern as SUPPLIER_REPORT_SLUGS/BRANCH_ACCOUNTS_REPORT_SLUGS/etc
// above — a curated VIEW of report types that already exist, never a new slug or a new builder.
// A slug can legitimately appear in more than one list (e.g. "purchase" is both an Inventory
// movement and a Supplier-domain operational record) — that's the redesign spec's own overlap,
// not a mistake. Real access to each slug is still enforced per-row by reportRequiredModule/
// canAccessReportExport exactly as before; these lists only decide what's OFFERED on each tab.
export const INVENTORY_REPORT_SLUGS = ["inventory", "purchase", "goods-received", "goods-settlement", "branch-goods-settlement", "declarer-dispatch", "central-stock", "declarer-stock"];
export const OPERATIONAL_REPORT_SLUGS = ["purchase", "payment", "transport", "branch-settlement", "branch-goods-settlement", "declaration", "declarer-payment", "declarer-dispatch", "declarer-balance", "customer-sales", "customer-payment", "customer-balance", "company-expense", "cash", "outstanding-balance", "daily"];

export function reportRequiredModule(slug: string): "suppliers" | "reports" | "expense-management" | "monthly-branch-profit" | "branches" | "customers" {
  if (slug === "company-expense") return "expense-management";
  if (MONTHLY_PROFIT_REPORT_SLUGS.includes(slug)) return "monthly-branch-profit";
  if (BRANCH_ACCOUNTS_REPORT_SLUGS.includes(slug)) return "branches";
  if (DECLARER_REPORT_SLUGS.includes(slug)) return "suppliers";
  if (CUSTOMER_REPORT_SLUGS.includes(slug)) return "customers";
  return SUPPLIER_REPORT_SLUGS.includes(slug) ? "suppliers" : "reports";
}

// Every report's preview/export/print is gated by canExportReports (admin-tier only, hardcoded,
// not overridable via the permission matrix) — EXCEPT "company-expense", which is deliberately
// permission-driven instead: whoever has been granted expense-management:export (by role
// default or per-user override) can preview/export/print it, admin or not. See the module's
// design decision in the plan — every app/api/reports/[type]/*/route.ts and
// app/print/[type]/page.tsx calls this instead of canExportReports() directly.
export async function canAccessReportExport(slug: string, userId: string, roleKey: string | null | undefined): Promise<boolean> {
  if (slug === "company-expense") return hasPermission(userId, "expense-management", "export");
  // Monthly Branch Profit reports use the SAME hard, Super Administrator/General Administrator-
  // only rule as the module itself (canManageMonthlyProfit) — deliberately narrower than the
  // broader admin-tier canExportReports() every other report slug uses (which also includes IT
  // Admin), since this figure is Head Office's official record.
  if (MONTHLY_PROFIT_REPORT_SLUGS.includes(slug)) return canManageMonthlyProfit(roleKey);
  return canExportReports(roleKey);
}

// Every filter is optional — omitted means "don't narrow this dimension" (e.g. no branchId
// means all branches). Each report type applies whichever of these are meaningful to it.
// `branchIds` and `myBranches` exist for the branch-access layer, not as user-facing filters:
// `myBranches` is a client-sent boolean intent ("give me my assigned branches combined") that
// getReportTable resolves into `branchIds` from the caller's OWN server-derived BranchAccess —
// never from a client-supplied id list — before any table builder runs. See lib/branchAccess.ts.
export type ReportFilters = {
  from?: Date;
  to?: Date; // exclusive
  branchId?: string;
  branchIds?: string[];
  myBranches?: boolean;
  supplierId?: string;
  // Declarer Payment Report only (2026-09-12) — mirrors supplierId exactly.
  declarerId?: string;
  // Customer Sales/Payment Report only (2026-09-12) — mirrors supplierId/declarerId exactly.
  customerId?: string;
  status?: "approved" | "pending";
  currency?: "CDF" | "USD";
  // Branch Settlement Report only (see branchSettlementTable) — opt-in, never auto-applied, so
  // a deactivated branch with a real historical balance can still be reported on when asked for.
  includeInactive?: boolean;
  // Declarer Dispatch Report only (2026-10-01) — "summary" = one row per original dispatch instead of
  // one row per product line. Absent/anything else = the unchanged detailed report.
  view?: "detailed" | "summary";
};

// Parses the query-string shape shared by the excel/pdf routes and the print page —
// dates come in as yyyy-mm-dd, "to" is inclusive on the wire and converted to exclusive here.
export function parseReportFilters(sp: URLSearchParams): ReportFilters {
  const fromStr = sp.get("from");
  const toStr = sp.get("to");
  const branchId = sp.get("branchId") || undefined;
  const myBranches = sp.get("myBranches") === "1";
  const supplierId = sp.get("supplierId") || undefined;
  const declarerId = sp.get("declarerId") || undefined;
  const customerId = sp.get("customerId") || undefined;
  const statusRaw = sp.get("status");
  const currencyRaw = sp.get("currency");
  const includeInactive = sp.get("includeInactive") === "1";
  const view = sp.get("view") === "summary" ? ("summary" as const) : undefined;
  // Operations Report filters — these bound BUSINESS DATE fields (Purchase.date, Payment.date,
  // Dispatch.date, ...), not system timestamps, so parseBusinessDate (UTC-anchored, deterministic
  // regardless of server timezone) is the correct parser — see that function's own comment
  // (lib/format.ts). "to" stays exclusive-upper-bound (start of the next day), same convention
  // as before.
  return {
    from: fromStr ? parseBusinessDate(fromStr) : undefined,
    to: toStr ? addDays(parseBusinessDate(toStr), 1) : undefined,
    branchId,
    myBranches,
    supplierId,
    declarerId,
    customerId,
    status: statusRaw === "approved" || statusRaw === "pending" ? statusRaw : undefined,
    currency: currencyRaw === "CDF" || currencyRaw === "USD" ? currencyRaw : undefined,
    includeInactive,
    view,
  };
}

export type ReportSummary = {
  totalRevenueCdf: number; totalRevenueUsd: number;
  totalAvailableCashCdf: number; totalAvailableCashUsd: number;
  totalExpensesCdf: number; totalExpensesUsd: number;
  totalSupplierPaymentsCdf: number; totalSupplierPaymentsUsd: number;
  totalConvertedToUsd: number; // manual CDF → USD currency conversions (see CurrencyConversion) — the only direction the module supports
  netCashPositionCdf: number; netCashPositionUsd: number;
  transactionCount: number; branchCount: number;
  // Report submission counts across this report's own date range — optional because they're
  // only computed when the range is known (see getReportTable), and absent on any
  // GeneratedReport snapshot persisted before this field existed (every renderer must guard
  // its presence rather than assume it's there).
  approvedReportsCount?: number;
  pendingReportsCount?: number;
  missingReportsCount?: number;
  expectedReportsCount?: number;
};

// A self-contained mini-table, shaped exactly like ReportTable's own columns/rows/totals, so
// every renderer (PDF/Excel/print) can draw it with the same table styling it already has for
// the main table — just placed as a second section, after the Summary block.
export type SupplierSection = {
  title: string;
  columns: string[];
  rows: (string | number)[][];
  totals: (string | number)[];
  numericCols: number[];
};

// Same shape as SupplierSection — an itemized table with its own totals row, reused for the
// statement's Expenses / Supplier Payments / Goods Received sections.
export type StatementSection = SupplierSection;

// The single-branch, single-day "Daily Operations Report" — a full business document merging
// what used to be two separate exports (the branch's Daily Report and its Supplier Report) into
// one: Branch Name/Report Number/Submitted By/Approved By/Status up top, then Executive Summary
// → Cash Summary → Products Received → Supplier Report → Expenses → Currency Conversion Summary
// → Final Totals → signatures, in that order. Only built when the report is narrowed to exactly
// one branch and exactly one calendar day (see buildDailyBranchStatement) — otherwise the report
// stays the plain multi-branch comparison table.
export type BranchStatement = {
  branchName: string;
  reportNumber: string;
  reportDate: Date;
  submittedBy: string;
  approvedBy: string | null;
  status: "approved" | "pending" | "missing";
  openingCdf: number; openingUsd: number;
  cashCollectedCdf: number; cashCollectedUsd: number;
  expenses: StatementSection; expensesCdf: number; expensesUsd: number;
  // Supplier Payments tagged to this branch on this day, presented as the merged-in Supplier
  // Report section — see buildDailyBranchStatement for why this can only ever be payments (not
  // purchase invoices, which the schema never ties to a branch). Shown for context only:
  // paymentsCdf/paymentsUsd is NEVER folded into this branch's own closingCdf/closingUsd — a
  // branch's own cash never pays a supplier, that cash always comes from Head Office's central
  // Available Cash (same "company-wide movement, not attributable to one branch" treatment as
  // conversionsCdf/conversionsUsd below).
  supplierReport: StatementSection; paymentsCdf: number; paymentsUsd: number;
  goodsReceived: StatementSection;
  productsReceivedQty: number; // sum of quantities across every goods-received line this day
  distinctProductsReceived: number; // count of distinct products among those lines
  // Company-wide (never branch-specific — CurrencyConversion has no branchId) conversions
  // approved on this exact date. conversionsCdf/conversionsUsd is the NET effect (destination
  // added, source deducted, see getCurrencyConversionCashImpact) — shown for context in the
  // Executive Summary, but deliberately NOT folded into this branch's own closingCdf/closingUsd,
  // since a company-wide movement can't correctly be attributed to one single branch.
  conversions: StatementSection; conversionsCdf: number; conversionsUsd: number;
  cashSummary: StatementSection;
  transactionCount: number;
  closingCdf: number; closingUsd: number;
};

export type ReportTable = {
  slug: string;
  title: string;
  subtitle: string;
  generatedAt: Date;
  columns: string[];
  rows: (string | number)[][];
  totals?: (string | number)[];
  numericCols: number[];
  // Free-text notes a reader must see with the figures (2026-10-01: the General Report's
  // missing-rate warning). Appended after the totals by the CSV export; absent on every snapshot
  // persisted before this field existed.
  notes?: string[];
  // A heading for the main table (2026-10-30: the Expenses Report is only the "Expense Category Balances" table, and says so above it). Absent on every other
  // report and on every snapshot persisted before this field existed — renderers guard it.
  tableCaption?: string;
  documentNo: string;
  reportingPeriod: string;
  summary: ReportSummary;
  supplierSection?: SupplierSection;
  branchStatement?: BranchStatement;
  // Both optional and both absent from any GeneratedReport snapshot persisted before this
  // redesign shipped — every renderer must guard their presence, same as supplierSection/
  // branchStatement already do.
  branchPerformance?: SupplierSection;
  missingReportsPanel?: SupplierSection;
  // Branch Settlement Report only — 2026-09-09 addition, removed 2026-09-18 (see getReportTable's
  // own comment). Kept as an optional field, always undefined for any report generated now,
  // purely so any GeneratedReport snapshot saved before that removal — which can genuinely have
  // this populated — still renders correctly on screen/PDF/Excel/CSV.
  branchGoodsSection?: SupplierSection;
  // Expenses Report only (2026-09-09) — see buildExpenseBalanceSection's own comment.
  expenseBalanceSection?: SupplierSection;
  // 2026-09-14 "simplify report summary tables to Name + Outstanding Balance" — one id per row,
  // same order/length as `rows`, so the on-screen simplified renderers (EntityBalanceTable/
  // StockValueTable/ExpenseSummaryTable in ReportPreview.tsx) can link each row's own "View"
  // straight to that exact entity's Statement of Account / product / expense detail page,
  // without re-deriving or guessing an id from the row's own display text. Screen-only: PDF/
  // Excel/CSV/Print never read this field (a "View" link means nothing on a printed page), so
  // adding it never changes what those four already-identical exports show.
  rowIds?: string[];
};

// What each individual builder returns — documentNo/reportingPeriod/summary are attached once,
// centrally, in getReportTable below, so no builder needs to know about them. resolvedFrom/To
// let a builder that defaults its own date range (e.g. "this month" when no filter is given)
// tell getReportTable what range it actually used, so the Summary section is scoped to match
// rather than falling back to the raw (absent) filters and reporting all-time totals instead.
export type ReportTableBase = Omit<ReportTable, "documentNo" | "reportingPeriod" | "summary"> & { resolvedFrom?: Date; resolvedTo?: Date };

// A short, readable per-generation document number — not stored, these are regenerated live
// documents rather than persisted numbered records (same "compute, don't store" philosophy as
// the rest of this file's derived figures).
// The stamp is the business date and time in `tz` — the same day the document's own "Generated"
// line shows — never the server's clock (UTC on Render numbered a 00:30 CAT report with yesterday).
export function documentNumber(slug: string, tz: string): string {
  return `FRJ-${slug.toUpperCase()}-${formatLocalDateStamp(tz).replace(/-/g, "")}-${civilTimeInZone(new Date(), tz).replace(":", "")}`;
}

// Several builders (daily/monthly/annual/custom/finance) resolve a default date range
// internally when no explicit filter is given, and already bake that resolved range into
// their subtitle — deriving the header's "Period" from the raw filters instead would say
// "All time" even when the table itself is scoped to, say, the current year. Reusing the
// subtitle's own trailing clause keeps the two in agreement for every report type.
function reportingPeriodFromSubtitle(subtitle: string): string {
  const idx = subtitle.lastIndexOf(" — ");
  return idx === -1 ? subtitle : subtitle.slice(idx + 3);
}

// The universal 7-metric block appended to the end of every report regardless of type —
// "Total Available Cash" is the current, global Available Cash snapshot (same figure the
// dashboard shows, independent of this report's own filters); every other figure here is
// scoped to this report's own date/branch/supplier filters (all-time if no date range given).
async function getReportSummaryMetrics(filters: ReportFilters): Promise<ReportSummary> {
  // Not every table builder resolves/sets a date range (inventoryTable and
  // outstandingBalanceTable never touch dates at all — their Summary block previously ran this
  // query genuinely unbounded whenever no filter was picked). Bounded here too, independent of
  // whichever builder ran, so this can't silently become an unbounded fetch just because one
  // particular report type doesn't have a natural date concept of its own.
  const { from, to } = resolveUnboundedRange(filters, await getConfiguredTimezone());
  const dateWhere = { date: { gte: from, lt: to } };
  const branchWhere = filters.branchId ? { branchId: filters.branchId } : filters.branchIds ? { branchId: { in: filters.branchIds } } : {};
  const reportBranchIds = filters.branchId ? [filters.branchId] : filters.branchIds;
  const [reports, payments, orphaned] = await Promise.all([
    prisma.dailyReport.findMany({
      where: { status: "approved", deletedAt: null, ...dateWhere, ...branchWhere },
      include: { expenses: true },
    }),
    // kind "payment" only — this figure is "paid OUT to suppliers"; a Receive Cash (cash IN from a
    // supplier) is never a payment made. Available Cash below already nets it (getAvailableCash).
    prisma.supplierPayment.findMany({
      where: { status: "approved", kind: "payment", ...dateWhere, ...branchWhere, ...(filters.supplierId ? { supplierId: filters.supplierId } : {}) },
    }),
    // Same approved-only + orphaned-Branch-Payment rule getCashCollectedInRange/
    // getBranchComparison use everywhere else — without this, this Summary block's own "Total
    // Revenue" could disagree with the Dashboard's Cash Collected KPI for the same range.
    orphanedBranchPaymentsByBranch(reportBranchIds, { from, to }),
  ]);

  let revenueCdf = 0, revenueUsd = 0, expCdf = 0, expUsd = 0, transactionCount = 0;
  const branchIds = new Set<string>();
  for (const r of reports) {
    revenueCdf += r.cashCdf; revenueUsd += r.cashUsd;
    branchIds.add(r.branchId);
    transactionCount += 1;
    for (const e of r.expenses) {
      if (e.currency === "USD") expUsd += e.amount; else expCdf += e.amount;
      transactionCount += 1;
    }
  }
  for (const [branchId, v] of orphaned) {
    revenueCdf += v.cdf; revenueUsd += v.usd;
    branchIds.add(branchId);
  }
  let paymentsCdf = 0, paymentsUsd = 0;
  for (const p of payments) {
    paymentsCdf += p.amountCdf; paymentsUsd += p.amountUsd;
    transactionCount += 1;
  }

  // Delegates to getAvailableCash (lib/metrics.ts) rather than re-deriving the formula here —
  // that function is the single canonical source for this figure everywhere in the app.
  const overallCash = await getOverallCashCollected();
  const [availableCash, conversions] = await Promise.all([
    getAvailableCash(overallCash),
    getCurrencyConversionsTotal(filters.from, filters.to),
  ]);

  return {
    totalRevenueCdf: revenueCdf, totalRevenueUsd: revenueUsd,
    totalAvailableCashCdf: availableCash.cdf, totalAvailableCashUsd: availableCash.usd,
    // totalExpensesCdf/Usd is Branch Expenses REPORTED — reporting-only (2026-09-22 "Branch
    // Expenses must be reporting-only"), shown for context but never subtracted from
    // netCashPositionCdf/Usd below.
    totalExpensesCdf: expCdf, totalExpensesUsd: expUsd,
    totalSupplierPaymentsCdf: paymentsCdf, totalSupplierPaymentsUsd: paymentsUsd,
    totalConvertedToUsd: conversions.usd,
    netCashPositionCdf: revenueCdf - paymentsCdf, netCashPositionUsd: revenueUsd - paymentsUsd,
    transactionCount, branchCount: branchIds.size,
  };
}

function sum<T extends Record<string, unknown>>(list: T[], key: keyof T): number {
  return list.reduce((a, b) => a + (Number(b[key]) || 0), 0);
}


// A handful of report types (purchase/payment/goods-received/company-expense/cash,
// plus getReportSummaryMetrics itself) previously ran genuinely unbounded — no date filter meant
// "every matching row ever," fetched with no limit. That's fine on a young dataset; on a mature,
// multi-year one it's a real out-of-memory/timeout risk, and for cashTable specifically a raw
// row cap would silently corrupt its running-balance math (which needs the true full history to
// be correct), so the fix is a bounded DEFAULT range, not a truncated fetch — exactly the same
// "no filter still means a real, finite query" convention branchSummaryTable's own family
// (daily/monthly/annual/custom/finance) already uses. 3 years comfortably covers "recent
// history" for any realistic near-term dataset while staying a normal, correctly-computed query;
// a user who genuinely needs a wider window can always pick an explicit Custom Date Range in the
// toolbar, which is never bounded by this.
const UNBOUNDED_REPORT_YEARS = 3;
function resolveUnboundedRange(filters: ReportFilters, tz: string): { from: Date; to: Date; defaulted: boolean } {
  if (filters.from && filters.to) return { from: filters.from, to: filters.to, defaulted: false };
  const to = addDays(startOfToday(tz), 1);
  // UTC getters — `to` is already UTC-midnight-anchored (business-date convention), never local
  // ones, which would re-interpret it through the server's own ambient timezone.
  const from = new Date(Date.UTC(to.getUTCFullYear() - UNBOUNDED_REPORT_YEARS, to.getUTCMonth(), to.getUTCDate()));
  return { from, to, defaulted: true };
}
function unboundedSubtitle(prefix: string, from: Date, to: Date, defaulted: boolean): string {
  return `${prefix} — ${defaulted ? `last ${UNBOUNDED_REPORT_YEARS} years (${rangeLabel(from, to)})` : rangeLabel(from, to)}`;
}

// Drops the CDF or USD half of any "X CDF" / "X USD" column pair when filters.currency
// narrows the report to a single currency — applied once, after a table is built.
function applyCurrencyFilter(table: ReportTable, currency?: "CDF" | "USD"): ReportTable {
  if (!currency) return table;
  const drop = currency === "CDF" ? "USD" : "CDF";
  const keepIdx = table.columns.map((c, i) => (c.includes(drop) ? -1 : i)).filter((i) => i !== -1);
  if (keepIdx.length === table.columns.length) return table;
  const remap = (arr: (string | number)[]) => keepIdx.map((i) => arr[i]);
  return {
    ...table,
    columns: remap(table.columns) as string[],
    rows: table.rows.map(remap),
    totals: table.totals ? remap(table.totals) : undefined,
    numericCols: keepIdx.map((oldI, newI) => (table.numericCols.includes(oldI) ? newI : -1)).filter((i) => i !== -1),
  };
}

// Shared shape for Daily / Custom / Monthly / Finance — a per-branch cash+expense+profit
// summary over an arbitrary date range, optionally narrowed to one branch and/or one status.
// Delegates to getBranchComparison — the exact same canonical, approved-only + orphaned-
// Branch-Payment figures the Dashboard's Branch Comparison and the Branch Report (branchTable,
// below) already use — instead of its own raw dailyReport.findMany+reduce, which previously
// missed both the approved-only rule and orphaned Branch Payments and could show a different
// total than the Dashboard for the same range.
async function branchSummaryTable(opts: { slug: string; title: string; subtitle: string; from: Date; to: Date; filters: ReportFilters }): Promise<ReportTableBase> {
  const { slug, title, subtitle, from, to, filters } = opts;
  const branchIds = filters.branchId ? [filters.branchId] : filters.branchIds;
  let rows = await getBranchComparison(from, to, branchIds);
  // Money is always approved-only (see getBranchComparison) — a status filter here means "only
  // show branches whose latest report has this status," mirroring branchTable's own precedent,
  // not "only sum reports with this status."
  if (filters.status) rows = rows.filter((r) => r.lastReportStatus === filters.status);

  const columns = ["Branch", "Manager", "Cash CDF", "Cash USD", "Expenses CDF", "Expenses USD", "Profit CDF", "Status"];
  const tableRows: (string | number)[][] = rows.map((r) => [r.name, r.manager, r.revenueCdf, r.revenueUsd, r.expenseCdf, r.expenseUsd, r.profitCdf, r.lastReportStatus]);

  const totals: (string | number)[] = ["Total", ""];
  for (let i = 2; i <= 6; i++) totals.push(tableRows.reduce((a, r) => a + (Number(r[i]) || 0), 0));
  totals.push("");

  return { slug, title, subtitle, generatedAt: new Date(), columns, rows: tableRows, totals, numericCols: [2, 3, 4, 5, 6], resolvedFrom: from, resolvedTo: to };
}

// Faraj General Report (2026-09-15 Reports UI/UX redesign) — a live, all-time snapshot (no date
// range — same "As of {today}" convention outstandingBalanceTable already uses), never a new
// calculation: every figure is read straight from getManagementSummary (lib/managementSummary.ts),
// itself pure composition over getSuppliersWithBalances/getBranchesWithGoodsBalances/
// getCustomersWithBalances/getAllDeclarerStockRows/getWarehouseStockRowsForWarehouses/
// getApprovedCompanyExpensesTotal/getAvailableCash. Exists so the Management Reports dashboard's
// own "Faraj General Report" card can offer real Print/PDF/Excel/CSV through the SAME generic
// export pipeline every other report type uses, instead of a one-off export path — see §13's own
// "must not independently recalculate" rule.
//
// 2026-09-19 "General Report — USD Only" fix (supersedes the 2026-09-14/09-17/09-18 FC+USD
// split) — every row is now exactly ONE USD figure, via the shared getGeneralReportUsd
// (lib/managementSummary.ts): Suppliers/Branches/Customers/Declarers/Central Stock/Declarer Stock
// were already complete, historically-correct USD totals (nothing to convert); Expenses/Cash's
// own CDF portion is converted using the canonical getCurrentExchangeRate()/convertOneWay pair
// (never a hardcoded or fabricated rate). ManagementDashboard.tsx (the on-screen render) calls the
// exact same shared function, so the two can never disagree. The Faraj Cash Flow report (cashTable,
// below) is a completely separate table/function and keeps its own Debit/Credit USD+CDF columns
// unchanged — this fix touches generalTable only. Cells are pre-formatted strings (fmtUsdCell)
// rather than raw numbers — the column's index stays in numericCols purely so the shared table
// renderers (ReportPreview/ReportDocument/Excel route) still right-align it like any other numeric
// column; each renderer already falls back to printing a non-number cell's value as-is, so this
// exact string reaches the screen, Print, PDF, Excel, and CSV identically.
//
// 2026-09-17 "General Report period selection" — filters.from/filters.to, when both present,
// scope Suppliers/Branches/Customers/Declarers to that period (see getManagementSummary's own
// `range` param comment for exactly what "as of"/"period closing" means for each). Central
// Stock/Declarer Stock/Expenses/Cash are NEVER scoped to a period — always the live, current-state
// figure — so the subtitle spells out both dates whenever a period is selected, rather than
// implying every row obeys it.
async function generalTable(filters: ReportFilters): Promise<ReportTableBase> {
  // filters.to is already the EXCLUSIVE next-day bound (parseReportFilters), so a reversed pair
  // ("to" before "from") shows up as to <= from. Refused outright — never a report for a different
  // range than the one asked for.
  if (filters.from && filters.to && filters.to.getTime() <= filters.from.getTime()) throw new ReportDateRangeError(GENERAL_REPORT_PERIOD_ERRORS.reversed);
  const range = filters.from && filters.to ? { from: filters.from, to: filters.to } : undefined;
  const summary = await getManagementSummary(filters.branchIds, range);
  const usd = await getGeneralReportUsd(summary, { range, branchIds: filters.branchIds });
  const columns = ["Description", "Value"];
  const rowDefs: { label: string; usd: number }[] = [
    { label: "Suppliers", usd: usd.suppliers },
    { label: "Branches", usd: usd.branches },
    { label: "Customers", usd: usd.customers },
    { label: "Declarers", usd: usd.declarers },
    { label: "Central Stock", usd: usd.centralStock },
    { label: "Declarer Stock", usd: usd.declarerStock },
    { label: "Expenses", usd: usd.expenses },
    { label: "Cash", usd: usd.cash },
    // 2026-09-22 "System-wide Transport integration" — Transport Opening Balance + every
    // obligation's own outstanding, signed like Suppliers (negative = Faraj owes) — the SAME
    // getTransportBalance (lib/transport.ts) the Dashboard's Financial Position panel reads, never
    // scoped to `range` (Transport, like Central Stock/Declarer Stock/Expenses/Cash above, has no
    // historical-balance-as-of-a-past-date reconstruction).
    { label: "Transport", usd: usd.transport },
  ];
  const rows: (string | number)[][] = rowDefs.map((r) => [r.label, fmtUsdCell(r.usd)]);
  // fmtDate reads UTC getters — safe only on an already business-date-anchored Date (like
  // startOfToday(tz)), never on a raw `new Date()` instant, which it would silently reinterpret
  // through the server's own ambient timezone instead of the configured business one (2026-09-17
  // "Master Date Architecture" audit).
  const todayLabel = fmtDate(startOfToday(await getConfiguredTimezone()));
  // ONE shared description (lib/generalReportPeriod.ts) — the on-screen worksheet renders the exact
  // same words. `range.to` is exclusive, so the inclusive end date shown is the day before it.
  const period = range ? { from: fmtDateInput(range.from), to: fmtDateInput(addDays(range.to, -1)) } : null;
  const scope = describeGeneralReportScope(period, todayLabel, unconvertedEntries(usd));
  return {
    slug: "general", title: "Faraj General Report", subtitle: scope.subtitle,
    generatedAt: new Date(), columns, rows, totals: ["Variance", fmtUsdCell(usd.variance)], numericCols: [1],
    // 2026-11-17: the separate management view of the party rows (Accounting USD / Unconverted CDF / ≈ Estimated USD / Consolidated USD) — never part of the rows or the Variance above.
    notes: managementExposureLines(usd.management, ["suppliers", "branches", "customers", "declarers"], { usd: fmtUsdCell, cdf: fmtCdfCell }),
    resolvedFrom: range?.from, resolvedTo: range?.to,
  };
}

async function dailyTable(filters: ReportFilters): Promise<ReportTableBase> {
  const from = filters.from ?? startOfToday(await getConfiguredTimezone());
  const to = filters.to ?? addDays(from, 1);
  return branchSummaryTable({ slug: "daily", title: "Daily Report", subtitle: `Branch snapshot — ${rangeLabel(from, to)}`, from, to, filters });
}

async function customTable(filters: ReportFilters): Promise<ReportTableBase> {
  const from = filters.from ?? startOfToday(await getConfiguredTimezone());
  const to = filters.to ?? addDays(from, 1);
  return branchSummaryTable({ slug: "custom", title: "Custom Date Report", subtitle: rangeLabel(from, to), from, to, filters });
}

async function monthlyTable(filters: ReportFilters): Promise<ReportTableBase> {
  let from = filters.from, to = filters.to;
  let label: string;
  if (from && to) {
    label = rangeLabel(from, to);
  } else {
    // UTC getters — `now` is already business-timezone-anchored via startOfToday(tz), never local
    // getters, which would re-interpret it through the server's own ambient timezone.
    const now = startOfToday(await getConfiguredTimezone());
    from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    to = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
    label = `${MONTH_NAMES[now.getUTCMonth()]} ${now.getUTCFullYear()}`;
  }
  return branchSummaryTable({ slug: "monthly", title: "Monthly Report", subtitle: label, from, to, filters });
}

async function annualTable(filters: ReportFilters): Promise<ReportTableBase> {
  let from = filters.from, to = filters.to;
  let label: string;
  if (from && to) {
    label = rangeLabel(from, to);
  } else {
    const now = startOfToday(await getConfiguredTimezone());
    from = new Date(Date.UTC(now.getUTCFullYear(), 0, 1));
    to = new Date(Date.UTC(now.getUTCFullYear() + 1, 0, 1));
    label = String(now.getUTCFullYear());
  }
  return branchSummaryTable({ slug: "annual", title: "Annual Report", subtitle: label, from, to, filters });
}

async function financeTable(filters: ReportFilters): Promise<ReportTableBase> {
  const from = filters.from ?? startOfToday(await getConfiguredTimezone());
  const to = filters.to ?? addDays(from, 1);
  return branchSummaryTable({ slug: "finance", title: "Finance Report", subtitle: `Cash, expenses & profit — ${rangeLabel(from, to)}`, from, to, filters });
}

async function weeklyTable(filters: ReportFilters): Promise<ReportTableBase> {
  // dayStart/startOfToday now both resolve in the CONFIGURED COMPANY TIMEZONE (2026-09-17 "Fix
  // and Standardize All Date Handling" — startOfToday() itself was fixed; dayStart is UTC-safe
  // truncation of an already business-timezone-anchored Date, so both boundaries AND the row
  // buckets below stay internally consistent, same as before this fix, just against the correct
  // "today" now).
  const endDay = filters.to ? dayStart(addDays(filters.to, -1)) : startOfToday(await getConfiguredTimezone());
  const startDay = addDays(endDay, -6);
  const columns = ["Date", "Cash CDF", "Cash USD", "Expenses CDF", "Expenses USD"];
  const rows: (string | number)[][] = [];
  let tCdf = 0, tUsd = 0, tExpCdf = 0, tExpUsd = 0;

  const branchIds = filters.branchId ? [filters.branchId] : filters.branchIds;

  // One query covering the whole week, grouped back out per day below — avoids an N+1
  // round-trip per day (same pattern branchSummaryTable uses per branch). Approved-only, plus
  // one orphanedBranchPaymentsByBranch call per day — the same "confirmed money" rule
  // getCashCollectedInRange/getBranchComparison use everywhere else, so this report can't
  // disagree with the Dashboard for the same days. Money is always approved-only, so (unlike the
  // old behavior) filters.status no longer gates which reports get summed here.
  const [allReports, orphanedByDayEntries] = await Promise.all([
    prisma.dailyReport.findMany({
      where: {
        date: { gte: startDay, lt: addDays(endDay, 1) }, deletedAt: null, status: "approved",
        ...(branchIds ? { branchId: { in: branchIds } } : {}),
      },
      include: { expenses: true },
    }),
    Promise.all(
      Array.from({ length: 7 }, (_, i) => addDays(startDay, i)).map(async (d) => {
        const orphaned = await orphanedBranchPaymentsByBranch(branchIds, { from: d, to: addDays(d, 1) });
        let cdf = 0, usd = 0;
        for (const v of orphaned.values()) { cdf += v.cdf; usd += v.usd; }
        return [d.getTime(), { cdf, usd }] as const;
      }),
    ),
  ]);
  const reportsByDay = new Map<number, typeof allReports>();
  for (const r of allReports) {
    const key = dayStart(r.date).getTime();
    const list = reportsByDay.get(key);
    if (list) list.push(r); else reportsByDay.set(key, [r]);
  }
  const orphanedByDay = new Map(orphanedByDayEntries);

  for (let i = 6; i >= 0; i--) {
    const d = addDays(endDay, -i);
    const reps = reportsByDay.get(d.getTime()) ?? [];
    const orphan = orphanedByDay.get(d.getTime()) ?? { cdf: 0, usd: 0 };
    const cdf = reps.reduce((a, r) => a + r.cashCdf, 0) + orphan.cdf;
    const usd = reps.reduce((a, r) => a + r.cashUsd, 0) + orphan.usd;
    let expCdf = 0, expUsd = 0;
    for (const r of reps) for (const e of r.expenses) { if (e.currency === "USD") expUsd += e.amount; else expCdf += e.amount; }
    tCdf += cdf; tUsd += usd; tExpCdf += expCdf; tExpUsd += expUsd;
    rows.push([fmtDate(d), cdf, usd, expCdf, expUsd]);
  }
  return {
    slug: "weekly", title: "Weekly Report", subtitle: `Week ending ${fmtDate(endDay)}`, generatedAt: new Date(), columns, rows,
    totals: ["Total", tCdf, tUsd, tExpCdf, tExpUsd], numericCols: [1, 2, 3, 4],
    resolvedFrom: addDays(endDay, -6), resolvedTo: addDays(endDay, 1),
  };
}

async function branchTable(filters: ReportFilters): Promise<ReportTableBase> {
  const from = filters.from ?? startOfToday(await getConfiguredTimezone());
  const to = filters.to ?? addDays(from, 1);
  let rows = await getBranchComparison(from, to);
  if (filters.branchId) rows = rows.filter((r) => r.id === filters.branchId);
  else if (filters.branchIds) rows = rows.filter((r) => filters.branchIds!.includes(r.id));
  if (filters.status) rows = rows.filter((r) => r.lastReportStatus === filters.status);

  const columns = ["Rank", "Branch", "Manager", "Revenue CDF", "Revenue USD", "Expenses CDF", "Profit CDF", "Products Received", "Status"];
  const tableRows = rows.map((r) => [r.rank, r.name, r.manager, r.revenueCdf, r.revenueUsd, r.expenseCdf, r.profitCdf, r.productsReceivedQty, r.lastReportStatus]);
  const totals: (string | number)[] = ["", "Total", ""];
  for (const i of [3, 4, 5, 6, 7]) totals.push(tableRows.reduce((a, r) => a + (Number(r[i]) || 0), 0));
  totals.push("");
  return { slug: "branch", title: "Branch Report", subtitle: `Ranked by performance — ${rangeLabel(from, to)}`, generatedAt: new Date(), columns, rows: tableRows, totals, numericCols: [0, 3, 4, 5, 6, 7], resolvedFrom: from, resolvedTo: to };
}

async function inventoryTable(filters: ReportFilters): Promise<ReportTableBase> {
  const branches = filters.branchId
    ? await prisma.branch.findMany({ where: { id: filters.branchId } })
    : await prisma.branch.findMany({ where: { type: "branch", active: true }, orderBy: { sortOrder: "asc" } });
  const valuations = await prisma.inventoryValuation.findMany({ orderBy: { periodEnding: "desc" } });
  const latest: Record<string, { weeklyUsd?: number; weeklyCdf?: number; monthlyUsd?: number; monthlyCdf?: number }> = {};
  for (const v of valuations) {
    const key = v.branchId ?? "wh";
    latest[key] ??= {};
    if (v.periodType === "weekly" && latest[key].weeklyUsd === undefined) { latest[key].weeklyUsd = v.valueUsd; latest[key].weeklyCdf = v.valueCdf; }
    else if (v.periodType === "monthly" && latest[key].monthlyUsd === undefined) { latest[key].monthlyUsd = v.valueUsd; latest[key].monthlyCdf = v.valueCdf; }
  }
  const columns = ["Branch", "Weekly USD", "Weekly CDF", "Monthly USD", "Monthly CDF"];
  const rows = branches.map((b) => {
    const l = latest[b.id] ?? {};
    return [b.name, l.weeklyUsd ?? 0, l.weeklyCdf ?? 0, l.monthlyUsd ?? 0, l.monthlyCdf ?? 0];
  });
  return { slug: "inventory", title: "Inventory Report", subtitle: `Latest valuations — ${fmtDate(startOfToday(await getConfiguredTimezone()))}`, generatedAt: new Date(), columns, rows, numericCols: [1, 2, 3, 4] };
}

// Central Stock Report — the Faraj General Report's "Central Stock" drill-down (2026-09-14). ONE
// canonical source (getWarehouseStockRowsForWarehouses, lib/distribution.ts) — the EXACT SAME
// function the Inventory page's own Central Stock table and managementSummary.ts's Central Stock
// figure already read, never a second inventory calculation.
//
// 2026-09-14 "simplify report summary tables" — the main table is now Product + Stock Value only
// (Category/Quantity/Unit/Unit Cost/Status all dropped); every one of those still lives on the
// Inventory page's own Central Stock table (unchanged) and stays reachable per-row via `rowIds`
// (this row's productId) — ReportPreview's StockValueTable renders a "View" link to that exact
// product's own detail modal from this simplified row, never re-deriving the dropped figures.
//
// 2026-09-18 "Final Stock Currency Report Structure + Historical FX Valuation" — each product's
// USD/CDF cells are now its own real stockValueUsd/stockValueCdf (getWarehouseStockRowsForWarehouses,
// lib/distribution.ts), converted using the rate that applied AT PURCHASE TIME for the
// purchase-sourced portion (never today's rate) — no more "≈" today's-rate estimate, and no
// separate Combined row; this table already shows both currencies as two real columns.
// filters is unused here — signature must match every other table function in the
// getReportTable dispatch table (see its own switch below), even though this particular report
// has no filterable dimension of its own (never scoped to a period — see this file's own
// generalTable comment on why Central Stock has no historical "as of" mode).
// eslint-disable-next-line @typescript-eslint/no-unused-vars
async function centralStockTable(filters: ReportFilters): Promise<ReportTableBase> {
  const central = await getCentralBranch();
  const rows_ = central ? (await getWarehouseStockRowsForWarehouses([central.id])).get(central.id) ?? [] : [];
  // The breakdown columns (2026-10-01) are APPENDED so the first three keep their positions —
  // Stock Value USD/CDF stay at [1]/[2] for every existing reader of this table.
  const columns = ["Product", "Stock Value USD", "Stock Value CDF", "Quantity", "Goods Value CDF", "Dispatch Transport CDF", "Goods Value USD", "Dispatch Transport USD"];

  // 2026-11-17 (system-wide reconciliation): ONE Central Stock valuation rule everywhere — lib/centralStockDisplay.ts centralLandedValue / centralTotal, the rule the Inventory screen, its downloads and the
  // Dashboard already use. A product whose value in a currency is not backed by a recorded historical rate for every inflow (rateGapUsd / rateGapCdf) shows "—" in that currency's columns and is left out
  // of that currency's total (counted in the subtitle) — it used to be summed here at today's-rate figures, so this report and the General Report disagreed with Inventory.
  const unvaluedFor = (r: (typeof rows_)[number], c: "USD" | "CDF") => centralLandedValue(r, c) === null;
  const cell = (r: (typeof rows_)[number], c: "USD" | "CDF", v: number): string | number => (unvaluedFor(r, c) ? "—" : v);
  const rows = rows_.map((r) => [r.productName, cell(r, "USD", r.stockValueUsd), cell(r, "CDF", r.stockValueCdf), r.available, cell(r, "CDF", r.goodsValueCdf), cell(r, "CDF", r.dispatchTransportValueCdf), cell(r, "USD", r.goodsValueUsd), cell(r, "USD", r.dispatchTransportValueUsd)]);
  const rowIds = rows_.map((r) => r.productId);

  // Grand totals — summed from each row's own stockValueUsd/stockValueCdf directly, never by
  // re-deriving from a blanket current-rate conversion (avoids double-converting the
  // purchase-sourced bucket, which already carries its own per-purchase historical rate).
  const tUsd = centralTotal(rows_, "USD"), tCdf = centralTotal(rows_, "CDF");
  const sumIn = (c: "USD" | "CDF", f: (r: (typeof rows_)[number]) => number) => rows_.reduce((a, r) => a + (unvaluedFor(r, c) ? 0 : f(r)), 0);
  const totals: (string | number)[] = ["Total", tUsd.total, tCdf.total, "", sumIn("CDF", (r) => r.goodsValueCdf), sumIn("CDF", (r) => r.dispatchTransportValueCdf), sumIn("USD", (r) => r.goodsValueUsd), sumIn("USD", (r) => r.dispatchTransportValueUsd)];
  const unvaluedNote = [tUsd.fallback > 0 ? `${tUsd.fallback} product${tUsd.fallback === 1 ? "" : "s"} valued in USD at the active Finance exchange rate (fallback — no saved rate for part of the cost)` : null, tCdf.fallback > 0 ? `${tCdf.fallback} product${tCdf.fallback === 1 ? "" : "s"} valued in CDF at the active Finance exchange rate (fallback)` : null,
    tUsd.unvalued > 0 ? `${tUsd.unvalued} product${tUsd.unvalued === 1 ? "" : "s"} not valued in USD (no recorded exchange rate)` : null, tCdf.unvalued > 0 ? `${tCdf.unvalued} product${tCdf.unvalued === 1 ? "" : "s"} not valued in CDF (no recorded exchange rate)` : null].filter(Boolean).join(" · ");

  return {
    slug: "central-stock", title: "Central Stock Report",
    subtitle: `As of ${fmtDate(startOfToday(await getConfiguredTimezone()))} — Landed valuation, at inventory cost: Goods Value (supplier price + declaration fee + purchase transport) + Declarer Dispatch Transport (FC stock converted at its own purchase's historical exchange rate where applicable)${unvaluedNote ? ` — ${unvaluedNote}` : ""}`,
    generatedAt: new Date(), columns, rows, rowIds, totals, numericCols: [1, 2, 3, 4, 5, 6, 7],
  };
}

// Declarer Stock Report — the Faraj General Report's "Declarer Stock" drill-down (2026-09-14).
// ONE canonical source per row: getDeclarerStockRows (lib/declarers.ts) — the SAME
// quantity-weighted-average function the Declarer Stock tab and getAllDeclarerStockRows (the
// General Report's own Declarer Stock figure) already call, run once per declarer so a product
// held by more than one declarer keeps each declarer's own separate row rather than being merged
// into one company-wide total the way getAllDeclarerStockRows' own aggregate view intentionally
// does — this is exactly why "Declarer" stays its own column instead of collapsing to a single
// "Name" alongside Product the way centralStockTable's simplification does: two declarers holding
// the same product must never read as one unexplained duplicate row.
//
// 2026-09-14 "simplify report summary tables" — Category/Quantity/Unit/Unit Cost/Status dropped
// from the main table (still on the Inventory page's own Declarer Stock tab, unchanged); `rowIds`
// carries this row's productId so ReportPreview's StockValueTable can still link "View" to that
// product's own detail. Stock Value split into its own USD/CDF column exactly like
// centralStockTable above.
// Each row's USD/CDF cells are its own stockValueUsd/stockValueCdf (getDeclarerStockRows,
// lib/declarers.ts): quantity × that declarer's Average Landed Purchase Cost — exact in the unit
// cost's own currency, the other currency at the current company rate (lib/declarerStockCost.ts).
async function declarerStockTable(filters: ReportFilters): Promise<ReportTableBase> {
  // 2026-11-17 (S2): the Inventory page's Declarer Stock figure is the reference. This report reads the SAME groups
  // (getDeclarerStockByDeclarer — every declarer, FIFO layers, zero-quantity excluded, voided / reversed records already out) and the
  // SAME per-currency valuation (group.valueIn: saved purchase-rate policy; a declarer whose stock cannot be expressed in a
  // currency is left out of THAT currency's total and its cells say "—", exactly like the Inventory Total row) — so the totals are equal by construction.
  const allGroups = await getDeclarerStockByDeclarer();
  const groups = filters.declarerId ? allGroups.filter((g) => g.declarerId === filters.declarerId) : allGroups;
  const rows: (string | number)[][] = [];
  const rowIds: string[] = [];
  const productIds = new Set<string>();
  let totalUsd = 0, totalCdf = 0;
  const unvalued = { USD: 0, CDF: 0 };
  for (const g of groups) {
    const okUsd = g.valueIn.USD.complete, okCdf = g.valueIn.CDF.complete;
    if (okUsd) totalUsd += g.valueIn.USD.total; else unvalued.USD++;
    if (okCdf) totalCdf += g.valueIn.CDF.total; else unvalued.CDF++;
    for (const r of g.rows) {
      productIds.add(r.productId);
      const usd = okUsd ? declarerRowValueIn(r, "USD").value : null, cdf = okCdf ? declarerRowValueIn(r, "CDF").value : null;
      rows.push([`${g.declarerName} — ${r.productName}`, usd ?? "—", cdf ?? "—"]);
      rowIds.push(r.productId);
    }
  }
  const columns = ["Declarer — Product", "Stock Value USD", "Stock Value CDF"];
  const totals: (string | number)[] = ["Total", totalUsd + 0, totalCdf + 0];
  const notes = [
    ...(unvalued.USD > 0 ? [`${unvalued.USD} declarer${unvalued.USD === 1 ? "" : "s"} not valued in USD (no recorded exchange rate) — shown as — and not counted`] : []),
    ...(unvalued.CDF > 0 ? [`${unvalued.CDF} declarer${unvalued.CDF === 1 ? "" : "s"} not valued in CDF (no recorded exchange rate) — shown as — and not counted`] : []),
  ];
  return {
    slug: "declarer-stock", title: "Declarer Stock Report",
    subtitle: `As of ${fmtDate(startOfToday(await getConfiguredTimezone()))} — Valuation, per declarer (${groups.length} declarer${groups.length === 1 ? "" : "s"}, ${productIds.size} product${productIds.size === 1 ? "" : "s"}) — same valuation as Inventory → Declarer Stock (live current stock position, not a period-end snapshot)${notes.length ? ` · ${notes.join(" · ")}` : ""}`,
    generatedAt: new Date(), columns, rows, rowIds, totals, numericCols: [1, 2],
  };
}

// Branch Expenses (BranchExpense — REPORTING ONLY, see its own schema comment), by category, for
// one day. A narrower, single-day counterpart to the dedicated Branch Expenses view/monthly
// summary (lib/branchExpenses.ts) — both read the same rows, never a second/competing total.
async function expenseTable(filters: ReportFilters): Promise<ReportTableBase> {
  const from = filters.from ?? startOfToday(await getConfiguredTimezone());
  const to = filters.to ?? addDays(from, 1);
  const expenses = await prisma.branchExpense.findMany({
    where: { report: { date: { gte: from, lt: to }, deletedAt: null, ...(filters.branchId ? { branchId: filters.branchId } : {}), ...(filters.status ? { status: filters.status } : {}) } },
  });
  const byCat: Record<string, { cdf: number; usd: number }> = {};
  for (const e of expenses) {
    const k = e.category || "Other";
    byCat[k] ??= { cdf: 0, usd: 0 };
    if (e.currency === "USD") byCat[k].usd += e.amount; else byCat[k].cdf += e.amount;
  }
  const entries = Object.entries(byCat).sort((a, b) => b[1].cdf - a[1].cdf);
  const columns = ["Category", "CDF", "USD"];
  const rows = entries.map(([cat, v]) => [cat, v.cdf, v.usd]);
  const totals = ["Total", entries.reduce((a, [, v]) => a + v.cdf, 0), entries.reduce((a, [, v]) => a + v.usd, 0)];
  return { slug: "expense", title: "Expense Report", subtitle: `By category — ${rangeLabel(from, to)}`, generatedAt: new Date(), columns, rows, totals, numericCols: [1, 2], resolvedFrom: from, resolvedTo: to };
}

async function profitTable(filters: ReportFilters): Promise<ReportTableBase> {
  const from = filters.from ?? startOfToday(await getConfiguredTimezone());
  const to = filters.to ?? addDays(from, 1);
  let rows = await getBranchComparison(from, to);
  if (filters.branchId) rows = rows.filter((r) => r.id === filters.branchId);
  else if (filters.branchIds) rows = rows.filter((r) => filters.branchIds!.includes(r.id));
  if (filters.status) rows = rows.filter((r) => r.lastReportStatus === filters.status);
  rows = [...rows].sort((a, b) => b.profitCdf - a.profitCdf);
  const columns = ["Rank", "Branch", "Cash CDF", "Expenses CDF", "Profit CDF"];
  const tableRows = rows.map((r, i) => [i + 1, r.name, r.revenueCdf, r.expenseCdf, r.profitCdf]);
  const totals = ["Total", "", sum(tableRows.map((r) => ({ v: r[2] })), "v"), sum(tableRows.map((r) => ({ v: r[3] })), "v"), sum(tableRows.map((r) => ({ v: r[4] })), "v")];
  return { slug: "profit", title: "Profit Report", subtitle: `Margins & net profit — ${rangeLabel(from, to)}`, generatedAt: new Date(), columns, rows: tableRows, totals, numericCols: [0, 2, 3, 4], resolvedFrom: from, resolvedTo: to };
}

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

// Derives which (month, year) a Monthly-Profit-family report should show from the shared
// from/to filter (Branch/Month/Year/Custom Range all resolve through the same ReportToolbar as
// every other report, per the module's design decision) — `from`'s own month/year when a range
// was picked, defaulting to the current month otherwise, same fallback style as monthlyTable.
// `d` is always UTC-midnight-anchored here (either a business-date filter value or
// startOfToday(tz)) — UTC getters, never local ones.
function resolveProfitPeriod(filters: ReportFilters, tz: string): { month: number; year: number; label: string } {
  const d = filters.from ?? startOfToday(tz);
  return { month: d.getUTCMonth() + 1, year: d.getUTCFullYear(), label: `${MONTH_NAMES[d.getUTCMonth()]} ${d.getUTCFullYear()}` };
}

// One row per branch for one resolved period — includes branches that haven't reported yet
// (Amount/Currency blank, Notes says so) rather than silently omitting them, same left-join
// shape getMonthlyBranchProfits already returns.
async function profitMonthlyTable(filters: ReportFilters): Promise<ReportTableBase> {
  const { month, year, label } = resolveProfitPeriod(filters, await getConfiguredTimezone());
  let rows = await getMonthlyBranchProfits(month, year);
  if (filters.branchId) rows = rows.filter((r) => r.branchId === filters.branchId);
  else if (filters.branchIds) rows = rows.filter((r) => filters.branchIds!.includes(r.branchId));
  if (filters.currency) rows = rows.filter((r) => r.currency === filters.currency || r.currency === null);

  const columns = ["Branch", "Amount", "Currency", "Notes"];
  const tableRows = rows.map((r) => [r.branchName, r.amount ?? 0, r.currency ?? "—", r.amount == null ? "Not yet reported" : (r.notes || "")]);
  const totalsByCurrency: Record<string, number> = {};
  for (const r of rows) if (r.currency && r.amount != null) totalsByCurrency[r.currency] = (totalsByCurrency[r.currency] ?? 0) + r.amount;
  const totalsLabel = Object.entries(totalsByCurrency).map(([cur, amt]) => `${cur} ${amt.toLocaleString()}`).join(" · ") || "—";
  const from = new Date(Date.UTC(year, month - 1, 1)), to = new Date(Date.UTC(year, month, 1));
  return {
    slug: "profit-monthly", title: "Monthly Profit Report", subtitle: `Official month-end profit — ${label}`,
    generatedAt: new Date(), columns, rows: tableRows, totals: ["Total", totalsLabel, "", ""], numericCols: [1],
    resolvedFrom: from, resolvedTo: to,
  };
}

// One row per (branch, month) — a single branch's profit history when the Branch filter is
// set, or every branch's entries across the resolved year otherwise. Purchase/Payment-style
// single-currency-per-row shape (a totals-by-currency label, not a CDF/USD column pair), since a
// branch reports in one currency at a time — see the comment above purchaseTable.
async function profitBranchTable(filters: ReportFilters): Promise<ReportTableBase> {
  // filters.from is UTC-midnight-anchored (a business-date filter value) — UTC getter, never
  // .getFullYear(), which read the server process's own local year instead (same bug class as
  // resolveProfitPeriod above, missed here since this sibling function never called it;
  // 2026-09-17 "LIVE server showing incorrect dates" investigation).
  const year = filters.from?.getUTCFullYear();
  let rows = await getMonthlyBranchProfitList({ branchId: filters.branchId, branchIds: filters.branchIds, year });
  if (filters.currency) rows = rows.filter((r) => r.currency === filters.currency);
  rows = [...rows].sort((a, b) => (a.year - b.year) || (a.month - b.month) || a.branchName.localeCompare(b.branchName));

  const columns = ["Branch", "Month", "Year", "Amount", "Currency", "Notes"];
  const tableRows = rows.map((r) => [r.branchName, MONTH_NAMES[r.month - 1], r.year, r.amount, r.currency, r.notes || ""]);
  const totalsByCurrency: Record<string, number> = {};
  for (const r of rows) totalsByCurrency[r.currency] = (totalsByCurrency[r.currency] ?? 0) + r.amount;
  const totalsLabel = Object.entries(totalsByCurrency).map(([cur, amt]) => `${cur} ${amt.toLocaleString()}`).join(" · ") || "—";
  const subtitle = `${filters.branchId ? "Profit history" : filters.branchIds ? "My assigned branches" : "All branches"}${year ? ` — ${year}` : ""}`;
  return {
    slug: "profit-branch", title: "Branch Profit Report", subtitle,
    generatedAt: new Date(), columns, rows: tableRows, totals: ["", "", "Total", totalsLabel, "", ""], numericCols: [3],
  };
}

// One row per branch, one column per calendar month, for the resolved year — literally an
// "Annual Profit Summary" grid. CDF amounts only: a 12-column grid has no honest way to show a
// branch that reported in USD one month and CDF the next in the same cell, so USD entries are
// omitted here (noted in the subtitle).
async function profitAnnualTable(filters: ReportFilters): Promise<ReportTableBase> {
  // Same fix as profitBranchTable just above, plus the fallback: resolveProfitPeriod's own
  // `startOfToday(tz)` default (never new Date().getFullYear(), the server process's own local
  // year) — reusing the exact canonical helper monthlyTable already calls for this same
  // "Monthly-Profit-family" period resolution, rather than a second hand-rolled one here.
  const year = filters.from?.getUTCFullYear() ?? (await resolveProfitPeriod(filters, await getConfiguredTimezone())).year;
  const rows = await getMonthlyBranchProfitList({ branchId: filters.branchId, branchIds: filters.branchIds, year });
  const branchNames = filters.branchId
    ? [...new Set(rows.map((r) => r.branchName))]
    : filters.branchIds
      ? (await prisma.branch.findMany({ where: { id: { in: filters.branchIds } }, orderBy: { sortOrder: "asc" }, select: { name: true } })).map((b) => b.name)
      : (await prisma.branch.findMany({ where: { type: "branch", active: true }, orderBy: { sortOrder: "asc" }, select: { name: true } })).map((b) => b.name);

  const byBranchMonth = new Map<string, Map<number, number>>();
  for (const r of rows) {
    if (r.currency !== "CDF") continue;
    const m = byBranchMonth.get(r.branchName) ?? new Map<number, number>();
    m.set(r.month, r.amount);
    byBranchMonth.set(r.branchName, m);
  }

  const columns = ["Branch", ...MONTH_NAMES.map((m) => m.slice(0, 3)), "Total"];
  const tableRows = branchNames.map((name) => {
    const m = byBranchMonth.get(name) ?? new Map<number, number>();
    const monthly = MONTH_NAMES.map((_, i) => m.get(i + 1) ?? 0);
    return [name, ...monthly, monthly.reduce((a, b) => a + b, 0)];
  });
  const totals: (string | number)[] = ["Total"];
  for (let col = 1; col <= 13; col++) totals.push(tableRows.reduce((a, r) => a + (Number(r[col]) || 0), 0));
  return {
    slug: "profit-annual", title: "Annual Profit Summary", subtitle: `CDF profit by month — ${year}`,
    generatedAt: new Date(), columns, rows: tableRows, totals, numericCols: Array.from({ length: 13 }, (_, i) => i + 1),
  };
}

// Purchase/Payment rows are each in a single currency (not a CDF+USD pair per row), so they
// don't fit applyCurrencyFilter's column-substring convention — narrow by currency at the
// query level instead, which is the correct shape for this kind of raw transaction ledger.
//
// 2026-09-09 rewrite — one row per PRODUCT LINE (same convention goodsSettlementTable/
// goodsReceivedTable already use), not one row per purchase, so the actual goods (Product/
// Quantity/Unit/Unit Price/Goods Amount) are finally visible here, not just the header total.
// USD Amount/CDF Amount/Exchange Rate are the purchase's own REAL effect on Supplier Outstanding
// — via applyCurrencySettlementDirection's shared "both" formula (the SAME canonical function
// settlePurchases in lib/metrics.ts and the Statement of Account now use, never a second one) —
// so a USD-native purchase's CDF Amount is a genuine converted effect via ITS OWN stored rate
// (never today's), not a merely-informational figure, and vice versa for a CDF-native purchase.
// Deliberately repeated on every product row of the same purchase (never a new/duplicated
// financial transaction — exactly one SupplierPurchase row still exists, all its product rows
// share the same Purchase Reference). Goods Amount/Unit Price are shown in the purchase's own
// native currency (money()-formatted so the currency is self-evident per cell), which can differ
// from the row's own USD/CDF Amount columns by design — those are two different figures (the
// goods' catalog value vs. the transaction's real accounting effect), never conflated.
function purchaseRef(p: { invoiceNumber: string; id: string }): string {
  return p.invoiceNumber || shortRef("PR", p.id);
}
async function purchaseTable(filters: ReportFilters): Promise<ReportTableBase> {
  const { from, to, defaulted } = resolveUnboundedRange(filters, await getConfiguredTimezone());
  const purchases = await prisma.supplierPurchase.findMany({
    where: {
      date: { gte: from, lt: to },
      ...(filters.supplierId ? { supplierId: filters.supplierId } : {}),
      ...(filters.currency ? { currency: filters.currency } : {}),
    },
    // Only supplier.name/createdBy.name are ever read below — select instead of a bare `true`,
    // which pulled every column of the full related Supplier/User rows (incl. User.passwordHash)
    // per purchase row, for a report that can return thousands of rows over "all time."
    include: { supplier: { select: { name: true } }, createdBy: { select: { name: true } }, lines: { include: { product: { select: { unit: true } } } } },
    orderBy: { date: "desc" },
  });
  const columns = ["Date", "Purchase Reference", "Supplier", "Goods / Products", "Quantity", "Unit", "Unit Price", "Goods Amount", "USD Amount", "CDF Amount", "Exchange Rate", "Status", "Due Date", "Linked Delivery", "Attachment", "Recorded By"];
  const rows: (string | number)[][] = [];
  for (const p of purchases) {
    const applied = applyCurrencySettlementDirection(p.currency === "CDF" ? p.totalAmount : 0, p.currency === "USD" ? p.totalAmount : 0, "both", p.exchangeRate);
    const ref = purchaseRef(p);
    const status = p.voidedAt ? "Voided" : "Active";
    const shared: (string | number)[] = [
      fmtDate(p.date), ref, p.supplier.name,
    ];
    const tail: (string | number)[] = [
      applied.usd, applied.cdf, p.exchangeRate ?? "—", status,
      p.dueDate ? fmtDate(p.dueDate) : "—", p.goodsReceiptId ? "Yes" : "—", p.attachment ? "Yes" : "—", p.createdBy?.name ?? "—",
    ];
    // Purchase always requires at least one product line (see validatePurchaseInput's own "Add
    // at least one product" rule) — the no-lines fallback below only guards genuinely legacy/
    // malformed rows, so a purchase can never silently vanish from the report.
    if (p.lines.length === 0) {
      rows.push([...shared, "—", "—", "—", "—", "—", ...tail]);
      continue;
    }
    for (const l of p.lines) {
      rows.push([
        ...shared, l.productName, l.quantity, l.product?.unit ?? "Unit",
        money(l.unitCost, p.currency as "CDF" | "USD"), money(l.lineTotal, p.currency as "CDF" | "USD"),
        ...tail,
      ]);
    }
  }
  // Every row now carries the purchase's REAL dual-currency effect (see this function's own
  // header comment) — summing the full USD Amount / CDF Amount columns across every non-voided
  // purchase is therefore a true total of real accounting effect in each currency, not a
  // native-only approximation; each purchase contributes exactly once to each sum (never twice —
  // a multi-product purchase's USD/CDF Amount is identical on every one of its own rows, so
  // summing per-PURCHASE, not per-row, avoids counting the same purchase's effect once per line).
  const nonVoided = purchases.filter((p) => !p.voidedAt);
  const totalUsd = nonVoided.reduce((a, p) => a + applyCurrencySettlementDirection(p.currency === "CDF" ? p.totalAmount : 0, p.currency === "USD" ? p.totalAmount : 0, "both", p.exchangeRate).usd, 0);
  const totalCdf = nonVoided.reduce((a, p) => a + applyCurrencySettlementDirection(p.currency === "CDF" ? p.totalAmount : 0, p.currency === "USD" ? p.totalAmount : 0, "both", p.exchangeRate).cdf, 0);
  return {
    slug: "purchase", title: "Purchase Report", subtitle: unboundedSubtitle("Supplier invoices", from, to, defaulted),
    generatedAt: new Date(), columns, rows,
    totals: ["Total (active)", "", "", "", "", "", "", "", totalUsd, totalCdf, "", "", "", "", "", ""],
    numericCols: [4, 6, 7, 8, 9, 10],
    resolvedFrom: from, resolvedTo: to,
  };
}

async function paymentTable(filters: ReportFilters): Promise<ReportTableBase> {
  const { from, to, defaulted } = resolveUnboundedRange(filters, await getConfiguredTimezone());
  let payments = await prisma.supplierPayment.findMany({
    where: {
      date: { gte: from, lt: to },
      ...(filters.supplierId ? { supplierId: filters.supplierId } : {}),
      ...(filters.status ? { status: filters.status } : {}),
      ...(filters.branchId ? { branchId: filters.branchId } : filters.branchIds ? { branchId: { in: filters.branchIds } } : {}),
    },
    // Only .name is ever read from supplier/createdBy/branch below.
    include: { supplier: { select: { name: true } }, createdBy: { select: { name: true } }, branch: { select: { name: true } } },
    orderBy: { date: "desc" },
  });
  // A payment can carry both currencies at once, so "only USD"/"only CDF" narrows to payments
  // that actually affect that currency's balance — the exact same applied.cdf/applied.usd
  // foldOpeningBalance itself folds a payment by (via applyCurrencySettlementDirection), reused
  // here rather than re-derived, so this can never disagree with the real balance math.
  //
  // Fixed 2026-09-08: the previous version was a sequential if/if that assumed usdSettlesCdf and
  // cdfSettlesUsd were mutually exclusive (true for a LEGACY single-direction settlement, created
  // before the 2026-09-06 "both" redesign) — `if (p.usdSettlesCdf) return currency === "CDF"`
  // returned BEFORE ever checking cdfSettlesUsd, so for every payment created since that redesign
  // (createSupplierPayment/updateSupplierPayment now set BOTH booleans true unconditionally — see
  // their own comments), filtering by "USD" always evaluated `"USD" === "CDF"` and excluded it,
  // even though the payment carries a real amountUsd and genuinely reduces the USD balance. Every
  // current-model payment now correctly derives its real direction ("both" when both booleans are
  // set) and is judged by whether ITS ACTUAL computed effect on that currency is nonzero — a plain
  // (non-settlement, both false) payment still degrades to "affects whichever currency it has a
  // nonzero raw amount in," exactly as before.
  const paymentAffectsCurrency = (p: (typeof payments)[number], currency: "CDF" | "USD"): boolean => {
    const direction: SettlementDirection = p.usdSettlesCdf && p.cdfSettlesUsd ? "both" : p.usdSettlesCdf ? "usd_to_cdf" : p.cdfSettlesUsd ? "cdf_to_usd" : "none";
    const applied = applyCurrencySettlementDirection(p.amountCdf, p.amountUsd, direction, p.exchangeRate);
    return currency === "USD" ? applied.usd !== 0 : applied.cdf !== 0;
  };
  if (filters.currency) payments = payments.filter((p) => paymentAffectsCurrency(p, filters.currency!));

  // USD Converted / Total Settled CDF are only meaningful for usdSettlesCdf payments, and CDF
  // Converted / Total Settled USD only for cdfSettlesUsd payments — the mixed-currency
  // settlement feature (see schema comment on SupplierPayment.usdSettlesCdf/cdfSettlesUsd).
  // Blank ("—") when neither applies, matching how every other unused figure in this app's
  // reports is shown rather than a misleading 0.
  const columns = ["Date", "Supplier", "Branch", "Paid CDF", "Paid USD", "Exchange Rate", "USD Converted to CDF", "Total Settled CDF", "CDF Converted to USD", "Total Settled USD", "Method", "Reference", "Status", "Recorded By", "Type"];
  const rows = payments.map((p) => {
    const convertedCdf = p.usdSettlesCdf ? applyCurrencySettlementDirection(0, p.amountUsd, "usd_to_cdf", p.exchangeRate).cdf : 0;
    const convertedUsd = p.cdfSettlesUsd ? applyCurrencySettlementDirection(p.amountCdf, 0, "cdf_to_usd", p.exchangeRate).usd : 0;
    // Supplier account convention: Payment = +, Receive Cash = − (cash that came BACK from the
    // supplier), so a Receive Cash row is shown negative and the totals below are net of it.
    const sign = supplierPaymentAccountSign(p.kind);
    return [
      fmtDate(p.date), p.supplier.name, p.branch?.name ?? "—", sign * p.amountCdf, sign * p.amountUsd,
      p.usdSettlesCdf || p.cdfSettlesUsd ? (p.exchangeRate ?? 0) : "—",
      p.usdSettlesCdf ? convertedCdf : "—", p.usdSettlesCdf ? p.amountCdf + convertedCdf : "—",
      p.cdfSettlesUsd ? convertedUsd : "—", p.cdfSettlesUsd ? p.amountUsd + convertedUsd : "—",
      p.method, p.referenceNumber || "—", p.status, p.createdBy?.name ?? "—",
      // Last column on purpose — appended, so no numeric column index above moves.
      isSupplierReceiveCash(p.kind) ? "Receive Cash" : "Pay Supplier",
    ];
  });
  const approved = payments.filter((p) => p.status === "approved");
  const totalUsd = approved.reduce((a, p) => a + supplierPaymentAccountSign(p.kind) * p.amountUsd, 0);
  const totalCdf = approved.reduce((a, p) => a + supplierPaymentAccountSign(p.kind) * p.amountCdf, 0);
  const totalConvertedCdf = approved.reduce((a, p) => a + (p.usdSettlesCdf ? applyCurrencySettlementDirection(0, p.amountUsd, "usd_to_cdf", p.exchangeRate).cdf : 0), 0);
  const totalConvertedUsd = approved.reduce((a, p) => a + (p.cdfSettlesUsd ? applyCurrencySettlementDirection(p.amountCdf, 0, "cdf_to_usd", p.exchangeRate).usd : 0), 0);
  return {
    slug: "payment", title: "Payment Report", subtitle: unboundedSubtitle("Supplier payments", from, to, defaulted),
    generatedAt: new Date(), columns, rows,
    totals: ["Total (approved)", "", "", totalCdf, totalUsd, "", totalConvertedCdf, totalCdf + totalConvertedCdf, totalConvertedUsd, totalUsd + totalConvertedUsd, "", "", "", "", ""],
    numericCols: [3, 4, 5, 6, 7, 8, 9],
    resolvedFrom: from, resolvedTo: to,
  };
}

// Declaration Report (2026-09-13 standardization spec, §19) — the Declarer-domain counterpart to
// Supplier's own "purchase" report: per-product-line detail of every purchase routed through a
// declarer, showing the DECLARATION side (quantity × declarationFee, never the supplier's own
// unitCost/totalAmount — see SupplierPurchaseLine.declarationFee's own schema comment for the
// full Supplier-vs-Declarer accounting split). Mirrors purchaseTable's own per-line-split shape
// exactly, just reading declarationFee instead of unitCost. Declarer Payment Report (below)
// already covers the PAYMENT side; this is the missing DECLARATION (invoice-level) side, the
// same "two separate reports" split Supplier already has (Purchase Report vs Payment Report).
async function declarationTable(filters: ReportFilters): Promise<ReportTableBase> {
  const { from, to, defaulted } = resolveUnboundedRange(filters, await getConfiguredTimezone());
  const purchases = await prisma.supplierPurchase.findMany({
    where: {
      declarerId: { not: null },
      date: { gte: from, lt: to },
      ...(filters.declarerId ? { declarerId: filters.declarerId } : {}),
      ...(filters.supplierId ? { supplierId: filters.supplierId } : {}),
      ...(filters.currency ? { currency: filters.currency } : {}),
    },
    include: { supplier: { select: { name: true } }, declarer: { select: { name: true } }, lines: true },
    orderBy: { date: "desc" },
  });
  const columns = ["Date", "Reference", "Declarer", "Supplier", "Purchase", "Product", "Quantity", "Declaration Fee", "USD Amount", "CDF Amount", "Exchange Rate", "Status"];
  const rows: (string | number)[][] = [];
  for (const p of purchases) {
    const ref = p.invoiceNumber || `PR-${p.id.slice(-8).toUpperCase()}`;
    const status = p.voidedAt ? "Voided" : "Active";
    const shared: (string | number)[] = [fmtDate(p.date), ref, p.declarer!.name, p.supplier.name, ref];
    const tail: (string | number)[] = [p.exchangeRate ?? "—", status];
    // A purchase with no declaration fee at all (declarerId set but every line's fee is 0 — rare,
    // but possible) still gets one row per product line, at $0/0 CDF — never silently dropped,
    // matching purchaseTable's own "every line is a real row" convention.
    for (const l of p.lines) {
      const feeTotal = l.quantity * l.declarationFee;
      const applied = applyCurrencySettlementDirection(p.currency === "CDF" ? feeTotal : 0, p.currency === "USD" ? feeTotal : 0, "both", p.exchangeRate);
      rows.push([...shared, l.productName, l.quantity, money(l.declarationFee, p.currency as "CDF" | "USD"), applied.usd, applied.cdf, ...tail]);
    }
  }
  // Every row carries the purchase's REAL dual-currency declaration effect — summing per-LINE is
  // correct here (unlike purchaseTable's own per-purchase total) because declarationFee is
  // genuinely a per-unit, per-line figure with no separate purchase-level total to double-count
  // against.
  const nonVoided = purchases.filter((p) => !p.voidedAt);
  let totalUsd = 0, totalCdf = 0;
  for (const p of nonVoided) {
    for (const l of p.lines) {
      const feeTotal = l.quantity * l.declarationFee;
      const applied = applyCurrencySettlementDirection(p.currency === "CDF" ? feeTotal : 0, p.currency === "USD" ? feeTotal : 0, "both", p.exchangeRate);
      totalUsd += applied.usd; totalCdf += applied.cdf;
    }
  }
  return {
    slug: "declaration", title: "Declaration Report", subtitle: unboundedSubtitle("Declarer declarations", from, to, defaulted),
    generatedAt: new Date(), columns, rows,
    totals: ["Total (active)", "", "", "", "", "", "", "", totalUsd, totalCdf, "", ""],
    numericCols: [6, 8, 9, 10],
    resolvedFrom: from, resolvedTo: to,
  };
}

// Declarer Payment Report (§20/§21 of the 2026-09-12 spec) — its own report type, never folded
// into "payment" (Supplier Payments must stay a fully separate report from Declarer Payments,
// same rule as the two payment kinds themselves — §26). Columns/filters mirror paymentTable
// exactly wherever the two features share shape (currency-affects-row filter, USD/CDF Paid,
// Method/Reference/Status), plus Supplier/Purchase/Products (§3/§21) read from the payment's own
// linked SupplierPurchase — never re-entered, never a second source of truth.
// Transport Report — one row per Transport OBLIGATION, read from getTransportPayableRows
// (lib/transport.ts), the same canonical source the Suppliers → Transport tab uses, so screen and
// report can never disagree. A Transport Payment is never a row of its own here and never merged
// into the obligation: each obligation shows its cost, what has been paid against it, what is
// outstanding, and its payments listed separately (date · amount · method · reference). USD and
// CDF are separate column pairs with separate totals — Transport is single-currency, so exactly
// one side of each pair is filled. The date range narrows by the Transport's own date; Paid/
// Outstanding are that obligation's current state (all its payments, whenever made).
async function transportTable(filters: ReportFilters): Promise<ReportTableBase> {
  const { from, to, defaulted } = resolveUnboundedRange(filters, await getConfiguredTimezone());
  let transports = await getTransportPayableRows({ from, to });
  if (filters.supplierId) transports = transports.filter((t) => t.sourceSupplierId === filters.supplierId);
  if (filters.declarerId) transports = transports.filter((t) => t.sourceDeclarerId === filters.declarerId);
  if (filters.currency) transports = transports.filter((t) => t.currency === filters.currency);

  const STATUS_LABEL = { paid: "Paid", partial: "Partially Paid", unpaid: "Unpaid" } as const;
  const side = (t: { currency: string }, amount: number, cur: "USD" | "CDF") => (t.currency === cur ? amount : 0);
  const columns = ["Date", "Transport #", "Source", "Source Ref", "Transporter", "Cost USD", "Cost CDF", "Paid USD", "Paid CDF", "Outstanding USD", "Outstanding CDF", "Status", "Payments", "Payment History"];
  const rows = transports.map((t) => [
    fmtDate(t.date), transportNumber(t.seq), !t.sourceId ? "—" : t.sourceType === "purchase" ? "Purchase" : "Declarer Dispatch", t.sourceLabel, t.transporterName,
    side(t, t.amount, "USD"), side(t, t.amount, "CDF"), side(t, t.paid, "USD"), side(t, t.paid, "CDF"), side(t, t.outstanding, "USD"), side(t, t.outstanding, "CDF"),
    STATUS_LABEL[t.status], t.payments.length,
    t.payments.map((p) => `${fmtDate(p.date)} · ${money(p.amount, p.currency as "CDF" | "USD")} · ${p.method}${p.referenceNumber ? ` · ${p.referenceNumber}` : ""}`).join("; ") || "—",
  ]);
  const sum = (pick: (t: (typeof transports)[number]) => number, cur: "USD" | "CDF") => transports.reduce((a, t) => a + side(t, pick(t), cur), 0);
  // The Transport page's own "Totals (including opening balance)" bar reads foldTransportTotals —
  // the SAME helper — so the two can never disagree. Only folded in for the company-wide view: a
  // report scoped to one supplier/declarer is a slice of the company's obligations, and the
  // Transport Opening Balance (a single company-wide, per-currency fact) does not belong to any
  // one of them — see TransportOpeningBalance's own schema comment.
  const scoped = !!(filters.supplierId || filters.declarerId);
  const openingBalances = scoped ? [] : await getTransportOpeningBalances();
  // Approved "Other" driver payments (2026-10-29) are company-wide facts too, so they join the same unscoped view.
  const otherAmounts = scoped ? [] : foldDriverOtherPayments(await getDriverOtherPayments());
  // AUTHORITATIVE NET DRIVER OUTSTANDING (owner decision 2026-11-19): the whole-company, default-window report's Total row is the SAME signed figure as the Transport → Drivers List, the Dashboard and the Faraj General
  // Report (lib/driverOutstanding.ts via getDriversOutstandingHistorical): Σ of every driver's balance (opening + approved obligations − approved Transport payments − ALL approved Other payments), negatives kept.
  // A filtered / scoped / date-bounded view is a slice of obligations, so it keeps the slice totals (labelled as such) and names the all-time net separately.
  const authoritative = !scoped && !filters.currency && defaulted;
  const driverHist = await getDriversOutstandingHistorical(); // ALWAYS read: the all-time net is shown (as the Total row or as a comparison note) in every view
  const dt = driverHist?.driverTotals;
  // Approved "Other" driver payments (no obligation row of their own) count IN FULL as Paid in the totals row (true net balance, 2026-10-30), so
  // Opening + Cost − Paid = Outstanding reconciles on the page — a negative Outstanding is an overpayment (driver credit); the split is only a note.
  const otherApplied = (cur: "USD" | "CDF") => otherAmounts.filter((o) => o.currency === cur).reduce((a, o) => a + o.applied, 0);
  const otherExcess = (cur: "USD" | "CDF") => otherAmounts.filter((o) => o.currency === cur).reduce((a, o) => a + o.excess, 0);
  const openingNote = openingBalances.every((o) => o.amount === 0)
    ? ""
    : authoritative
      ? ` — The company-wide Transport Opening Balance (${openingBalances.map((o) => money(o.amount, o.currency)).join(" · ")}) is NOT part of the Net Driver Outstanding total (it belongs to no driver)`
      : ` — The company-wide Transport Opening Balance (${openingBalances.map((o) => money(o.amount, o.currency)).join(" · ")}) is not part of this slice (nor of the Net Driver Outstanding)`;
  // How each CDF obligation was valued in the General Report (central rate resolution, lib/rateResolution.ts): at the rate saved on its source dispatch / purchase, else at the
  // ACTIVE Finance rate (a fallback — named here), else not at all (named here, excluded from USD). The CDF always stays in the CDF columns.
  const financeRate = await getActiveFinanceRate();
  const noSource = transports.filter((t) => t.currency === "CDF" && t.outstanding !== 0 && !(t.sourceExchangeRate && t.sourceExchangeRate > 0));
  const refs = (rows: typeof noSource) => `${rows.slice(0, 8).map((t) => `${transportNumber(t.seq)} ${money(t.outstanding, "CDF")}`).join(", ")}${rows.length > 8 ? ` +${rows.length - 8} more` : ""}`;
  // Reconciliation line (2026-11-05): the USD figure the Faraj General Report shows for Transport, so View → General Report can be matched at a glance. Whole-company, default-window views only.
  const netText = driverHist && dt ? (["CDF", "USD"] as const).map((c) => `${c} ${money(dt[c].net, c)} (${outstandingLabel(dt[c].net)}: gross obligations ${money(dt[c].grossObligations + dt[c].openings, c)} − payments ${money(dt[c].grossApprovedPayments + dt[c].otherPayments, c)}; drivers owed ${money(dt[c].owedTotal, c)}, drivers in credit ${money(dt[c].creditTotal, c)})`).join(" · ") : "";
  const reconcileNote = !driverHist ? "" : authoritative
    ? ` — NET DRIVER OUTSTANDING (the Total row): ${netText} — USD equivalent as on the Faraj General Report: ${fmtUsdCell(generalReportTransportUsd(driverHist))} (company perspective: the NEGATIVE of the sum of all drivers' balances, each CDF amount at its source dispatch rate, else the active Finance rate ≈ — negative = Faraj owes the drivers, positive = net credit)`
    : ` — The Total row sums only the obligations LISTED in this view; the Net Driver Outstanding for ALL time (Drivers List / Dashboard / General Report) is ${netText}`;
  const noRateNote = reconcileNote + (noSource.length === 0 ? ""
    : financeRate ? ` — Valued at the active Finance rate ${money(financeRate, "CDF")} per $1 (FALLBACK — no saved rate on the source dispatch/purchase): ${refs(noSource)}`
    : ` — No exchange rate at all (kept in CDF, excluded from USD): ${refs(noSource)}`);
  // Unallocated obligations (2026-11-05): outstanding on rows with NO driver (purchase-sourced, unlinked, or a dispatch without a Managed Driver). They are part of THIS report's Outstanding but NOT of the Faraj General Report's
  // Transport row, which is the sum of the drivers' balances (the Drivers List) — so this line names them for investigation instead of letting them look like an unexplained difference. Informational: no figure changes.
  const unassignedNote = (() => {
    const un = transports.filter((t) => !t.driverId && t.outstanding !== 0); if (un.length === 0) return "";
    const part = (cur: "CDF" | "USD") => { const n = un.filter((t) => t.currency === cur).reduce((a, t) => a + t.outstanding, 0); return n !== 0 ? money(n, cur) : ""; };
    const amounts = [part("USD"), part("CDF")].filter(Boolean).join(" + ");
    return ` — ${authoritative ? "Outstanding" : "Of this Outstanding"} of ${amounts} is on ${un.length} obligation(s) with NO driver (${un.slice(0, 6).map((t) => transportNumber(t.seq)).join(", ")}${un.length > 6 ? ` +${un.length - 6} more` : ""}): ${authoritative ? "LISTED above but EXCLUDED from the Net Driver Outstanding total (current rule: obligations with no driver are not part of it)" : "included in this slice's Outstanding, but NOT in the Faraj General Report's Transport row (the sum of the drivers' balances) and on no driver's balance in the Drivers List"} — identified here for investigation`;
  })();
  const otherNote = (["CDF", "USD"] as const).flatMap((cur) => (otherApplied(cur) || otherExcess(cur)
    ? [`${cur}: "Other" driver payments ${money(otherApplied(cur) + otherExcess(cur), cur)}${otherExcess(cur) ? ` (${money(otherExcess(cur), cur)} beyond what was owed → driver credit)` : ""}`] : [])).join("; ");
  return {
    slug: "transport", title: "Transport Report", subtitle: unboundedSubtitle("Transport obligations", from, to, defaulted) + openingNote + noRateNote + unassignedNote + (authoritative && otherNote ? ` — Paid totals include approved Other driver payments (${otherNote})` : ""),
    ...(noRateNote || unassignedNote ? { notes: [noRateNote, unassignedNote].filter(Boolean).map((n) => n.replace(/^ — /, "")) } : {}),
    generatedAt: new Date(), columns, rows, rowIds: transports.map((t) => t.id),
    // Authoritative whole-company view: Cost = driver-linked obligations + drivers' opening balances, Paid = approved Transport payments + ALL approved Other payments, Outstanding = the signed NET (Cost − Paid = Outstanding reconciles).
    // Any other view (filtered / scoped / date-bounded): the plain sum of the LISTED obligations only — no company opening balance, no Other payments — labelled as such; the all-time net is in the note.
    totals: authoritative && dt
      ? ["Total — Net Driver Outstanding", "", "", "", "", dt.USD.grossObligations + dt.USD.openings, dt.CDF.grossObligations + dt.CDF.openings, dt.USD.grossApprovedPayments + dt.USD.otherPayments, dt.CDF.grossApprovedPayments + dt.CDF.otherPayments, dt.USD.net, dt.CDF.net, "", transports.reduce((a, t) => a + t.payments.length, 0), ""]
      : ["Total (listed obligations)", "", "", "", "", sum((t) => t.amount, "USD"), sum((t) => t.amount, "CDF"), sum((t) => t.paid, "USD"), sum((t) => t.paid, "CDF"), sum((t) => t.outstanding, "USD"), sum((t) => t.outstanding, "CDF"), "", transports.reduce((a, t) => a + t.payments.length, 0), ""],
    numericCols: [5, 6, 7, 8, 9, 10, 12],
    resolvedFrom: from, resolvedTo: to,
  };
}

async function declarerPaymentTable(filters: ReportFilters): Promise<ReportTableBase> {
  const { from, to, defaulted } = resolveUnboundedRange(filters, await getConfiguredTimezone());
  let payments = await prisma.declarerPayment.findMany({
    where: {
      date: { gte: from, lt: to },
      ...(filters.declarerId ? { declarerId: filters.declarerId } : {}),
      ...(filters.status ? { status: filters.status } : {}),
    },
    // createdBy/branch were fetched here but never read anywhere below — dropped entirely rather
    // than narrowed. declarer/purchase.supplier only ever need .name; purchase.lines only ever
    // needs productName/quantity.
    include: {
      declarer: { select: { name: true } },
      purchase: { select: { id: true, supplierId: true, invoiceNumber: true, supplier: { select: { name: true } }, lines: { select: { productName: true, quantity: true } } } },
    },
    orderBy: { date: "desc" },
  });
  // A supplierId filter (shared UI slot with every other supplier-domain report) narrows to
  // payments whose LINKED purchase belongs to that supplier — a payment with no linked purchase
  // never matches a supplier filter.
  if (filters.supplierId) payments = payments.filter((p) => p.purchase?.supplierId === filters.supplierId);
  // Same "judge by real computed effect, never assume usdSettlesCdf/cdfSettlesUsd are mutually
  // exclusive" rule as paymentTable's own currency filter — never a second formula.
  const paymentAffectsCurrency = (p: (typeof payments)[number], currency: "CDF" | "USD"): boolean => {
    const direction: SettlementDirection = p.usdSettlesCdf && p.cdfSettlesUsd ? "both" : p.usdSettlesCdf ? "usd_to_cdf" : p.cdfSettlesUsd ? "cdf_to_usd" : "none";
    const applied = applyCurrencySettlementDirection(p.amountCdf, p.amountUsd, direction, p.exchangeRate);
    return currency === "USD" ? applied.usd !== 0 : applied.cdf !== 0;
  };
  if (filters.currency) payments = payments.filter((p) => paymentAffectsCurrency(p, filters.currency!));

  const columns = ["Date", "Payment #", "Declarer", "Supplier", "Purchase", "Products", "USD Paid", "CDF Paid", "Exchange Rate", "USD Effect", "CDF Effect", "Payment Method", "Reference", "Status"];
  const rows = payments.map((p) => {
    const direction: SettlementDirection = p.usdSettlesCdf && p.cdfSettlesUsd ? "both" : p.usdSettlesCdf ? "usd_to_cdf" : p.cdfSettlesUsd ? "cdf_to_usd" : "none";
    const applied = applyCurrencySettlementDirection(p.amountCdf, p.amountUsd, direction, p.exchangeRate);
    const products = p.purchase ? p.purchase.lines.map((l) => `${l.productName} (${fmtQty(l.quantity)})`).join(", ") || "—" : "—";
    return [
      fmtDate(p.date), paymentNumber(p.seq), p.declarer.name, p.purchase?.supplier.name ?? "—", p.purchase?.invoiceNumber || (p.purchase ? `PR-${p.purchase.id.slice(-8).toUpperCase()}` : "—"), products,
      p.amountUsd, p.amountCdf, p.exchangeRate ?? "—", applied.usd, applied.cdf,
      p.method, p.referenceNumber || "—", p.status,
    ];
  });
  const approved = payments.filter((p) => p.status === "approved");
  const totalUsd = approved.reduce((a, p) => a + p.amountUsd, 0);
  const totalCdf = approved.reduce((a, p) => a + p.amountCdf, 0);
  const totalEffectUsd = approved.reduce((a, p) => {
    const direction: SettlementDirection = p.usdSettlesCdf && p.cdfSettlesUsd ? "both" : p.usdSettlesCdf ? "usd_to_cdf" : p.cdfSettlesUsd ? "cdf_to_usd" : "none";
    return a + applyCurrencySettlementDirection(p.amountCdf, p.amountUsd, direction, p.exchangeRate).usd;
  }, 0);
  const totalEffectCdf = approved.reduce((a, p) => {
    const direction: SettlementDirection = p.usdSettlesCdf && p.cdfSettlesUsd ? "both" : p.usdSettlesCdf ? "usd_to_cdf" : p.cdfSettlesUsd ? "cdf_to_usd" : "none";
    return a + applyCurrencySettlementDirection(p.amountCdf, p.amountUsd, direction, p.exchangeRate).cdf;
  }, 0);
  return {
    slug: "declarer-payment", title: "Declarer Payment Report", subtitle: unboundedSubtitle("Declarer payments", from, to, defaulted),
    generatedAt: new Date(), columns, rows,
    totals: ["Total (approved)", "", "", "", "", "", totalUsd, totalCdf, "", totalEffectUsd, totalEffectCdf, "", "", ""],
    numericCols: [6, 7, 8, 9, 10],
    resolvedFrom: from, resolvedTo: to,
  };
}

// Declarer Dispatch Report (2026-09-14 "Declarer Goods Value" ticket) — the missing report for the
// one path that moves physical goods out of Declarer Stock into Central Stock (§Reports of that
// ticket). One row per product line, same "every line is a real row" convention as
// purchaseTable/declarationTable, reading each line's own stored unitCost/currency — the exact
// same landed-cost snapshot getDeclarerDispatchDetail/DeclarerDispatchDetailModal/the print page
// all read, never a second valuation. Never declarationFee (that is the DECLARATION report's own
// figure, a completely different amount — see purchaseTable/declarationTable's own split).
async function declarerDispatchTable(filters: ReportFilters): Promise<ReportTableBase> {
  const { from, to, defaulted } = resolveUnboundedRange(filters, await getConfiguredTimezone());
  const statusWhere = filters.status === "approved" ? { status: "approved" } : filters.status === "pending" ? { status: "pending" } : {};
  const dispatches = await prisma.declarerDispatch.findMany({
    where: {
      date: { gte: from, lt: to },
      ...(filters.declarerId ? { declarerId: filters.declarerId } : {}),
      ...statusWhere,
    },
    include: { declarer: { select: { name: true } }, lines: { include: { product: { select: { name: true, unit: true } } } } },
    orderBy: { date: "desc" },
  });
  const summary = filters.view === "summary";
  const columns = summary
    ? ["Date", "Reference", "Declarer", "Products", "Quantity", "Goods Value", "Status"]
    : ["Date", "Reference", "Declarer", "Product", "Quantity", "Unit", "Unit Cost", "Goods Value", "Status"];
  const rows: (string | number)[][] = [];
  for (const d of dispatches) {
    if (summary) {
      // One row per ORIGINAL dispatch (its own id), aggregating its real product lines — value per
      // currency exactly as the detailed rows price them (quantity × stored unitCost), never summed
      // across currencies and never read back from formatted text.
      const byCur = new Map<string, number>();
      for (const l of d.lines) byCur.set(l.currency, (byCur.get(l.currency) ?? 0) + l.quantity * l.unitCost);
      rows.push([
        fmtDate(d.date), d.reference || declarerDispatchNumber(d.seq), d.declarer.name, d.lines.length,
        d.lines.reduce((a, l) => a + l.quantity, 0),
        [...byCur.entries()].map(([cur, v]) => money(v, cur as "CDF" | "USD")).join(" · ") || "—",
        d.status === "approved" ? "Approved" : "Pending",
      ]);
      continue;
    }
    const ref = d.reference || declarerDispatchNumber(d.seq);
    const dateStr = fmtDate(d.date);
    const status = d.status === "approved" ? "Approved" : "Pending";
    if (d.lines.length === 0) {
      rows.push([dateStr, ref, d.declarer.name, "—", "—", "—", "—", "—", status]);
      continue;
    }
    for (const l of d.lines) {
      rows.push([dateStr, ref, d.declarer.name, l.product.name, l.quantity, l.product.unit, money(l.unitCost, l.currency as "CDF" | "USD"), money(l.quantity * l.unitCost, l.currency as "CDF" | "USD"), status]);
    }
  }
  const approved = dispatches.filter((d) => d.status === "approved");
  const totalQuantity = approved.reduce((a, d) => a + d.lines.reduce((b, l) => b + l.quantity, 0), 0);
  const totalValueByCurrency = new Map<string, number>();
  for (const d of approved) for (const l of d.lines) totalValueByCurrency.set(l.currency, (totalValueByCurrency.get(l.currency) ?? 0) + l.quantity * l.unitCost);
  const totalValueLabel = [...totalValueByCurrency.entries()].map(([cur, v]) => money(v, cur as "CDF" | "USD")).join(" · ") || "—";
  const totals = summary
    ? ["Total (approved)", "", "", approved.reduce((a, d) => a + d.lines.length, 0), totalQuantity, totalValueLabel, ""]
    : ["Total (approved)", "", "", "", totalQuantity, "", "", totalValueLabel, ""];
  return {
    slug: "declarer-dispatch", title: "Declarer Dispatch Report",
    subtitle: unboundedSubtitle(`Goods dispatched per declarer, Declarer Stock → Central Stock — ${summary ? "Summary Statement" : "Detailed Statement"}`, from, to, defaulted),
    generatedAt: new Date(), columns, rows, totals, numericCols: summary ? [3, 4] : [4, 6, 7],
    resolvedFrom: from, resolvedTo: to,
  };
}

// Customer Sales Report (2026-09-12) — mirrors purchaseTable exactly (own dual-currency effect
// via the sale's own stored exchangeRate, one row per product line, §17 of the feature spec:
// "For multiple products, show the actual products. Do NOT show only one generic total").
async function customerSalesTable(filters: ReportFilters): Promise<ReportTableBase> {
  const { from, to, defaulted } = resolveUnboundedRange(filters, await getConfiguredTimezone());
  const sales = await prisma.customerSale.findMany({
    where: {
      date: { gte: from, lt: to },
      ...(filters.customerId ? { customerId: filters.customerId } : {}),
      ...(filters.currency ? { currency: filters.currency } : {}),
      // a branch-restricted user's report lists only their branches' sales (filters.branchIds is the caller's access; undefined = all-branches)
      ...(filters.branchIds ? { branchId: { in: filters.branchIds } } : {}),
    },
    // createdBy was fetched here but never read below — dropped entirely. customer only ever
    // needs .name.
    include: { customer: { select: { name: true } }, lines: true },
    orderBy: { date: "desc" },
  });
  const columns = ["Date", "Sale #", "Customer", "Product", "Quantity", "Unit", "Unit Price", "USD Amount", "CDF Amount", "Exchange Rate", "Status"];
  const rows: (string | number)[][] = [];
  for (const s of sales) {
    // A sale now carries genuine dual amounts directly (2026-09-13 redesign, same shape as
    // CustomerPayment) — no more currency-conditional single-amount trick.
    const applied = applyCurrencySettlementDirection(s.amountCdf, s.amountUsd, "both", s.exchangeRate);
    const ref = s.referenceNumber || `SAL-${s.id.slice(-8).toUpperCase()}`;
    const status = s.voidedAt ? "Voided" : "Active";
    const shared: (string | number)[] = [fmtDate(s.date), ref, s.customer.name];
    const tail: (string | number)[] = [applied.usd, applied.cdf, s.exchangeRate ?? "—", status];
    // A sale always requires at least one product line (see createCustomerSale's own "Add at
    // least one product" rule) — the no-lines fallback below only guards genuinely legacy/
    // malformed rows.
    if (s.lines.length === 0) {
      rows.push([...shared, "—", "—", "—", "—", ...tail]);
      continue;
    }
    for (const l of s.lines) {
      rows.push([...shared, l.productName, l.quantity, l.unit || "Unit", money(l.unitPrice, s.currency as "CDF" | "USD"), ...tail]);
    }
  }
  // Every row carries the sale's REAL dual-currency effect — summing per-SALE, not per-row,
  // avoids counting the same sale's effect once per product line (same reasoning as purchaseTable).
  const nonVoided = sales.filter((s) => !s.voidedAt);
  const totalUsd = nonVoided.reduce((a, s) => a + applyCurrencySettlementDirection(s.amountCdf, s.amountUsd, "both", s.exchangeRate).usd, 0);
  const totalCdf = nonVoided.reduce((a, s) => a + applyCurrencySettlementDirection(s.amountCdf, s.amountUsd, "both", s.exchangeRate).cdf, 0);
  return {
    slug: "customer-sales", title: "Customer Sales Report", subtitle: unboundedSubtitle("Customer sales", from, to, defaulted),
    generatedAt: new Date(), columns, rows,
    totals: ["Total (active)", "", "", "", "", "", "", totalUsd, totalCdf, "", ""],
    // Date0 Sale#1 Customer2 Product3 Quantity4 Unit5 UnitPrice6 USD7 CDF8 Rate9 Status10 — fixed
    // 2026-09-12: this previously pointed at columns that were one position off because the row
    // builder above never actually pushed l.unitPrice despite declaring the "Unit Price" header,
    // silently shifting every column from Unit Price onward left by one (USD Amount showing the
    // rate, CDF Amount showing the exchange rate, etc.) — found live via browser validation.
    numericCols: [4, 6, 7, 8, 9],
    resolvedFrom: from, resolvedTo: to,
  };
}

// Customer Payment Report (2026-09-12) — mirrors declarerPaymentTable exactly wherever the two
// features share shape (currency-affects-row filter, USD/CDF Received, Method/Reference/Status),
// plus Related Sale (§18) read from the payment's own linked CustomerSale — never re-entered.
async function customerPaymentTable(filters: ReportFilters): Promise<ReportTableBase> {
  const { from, to, defaulted } = resolveUnboundedRange(filters, await getConfiguredTimezone());
  const payments = await prisma.customerPayment.findMany({
    where: {
      date: { gte: from, lt: to },
      ...(filters.customerId ? { customerId: filters.customerId } : {}),
      ...(filters.status ? { status: filters.status } : {}),
    },
    // createdBy/branch were fetched here but never read below — dropped entirely. customer only
    // ever needs .name.
    include: { customer: { select: { name: true } }, sale: { select: { referenceNumber: true, id: true } } },
    orderBy: { date: "desc" },
  });
  const paymentAffectsCurrency = (p: (typeof payments)[number], currency: "CDF" | "USD"): boolean => {
    const direction: SettlementDirection = p.usdSettlesCdf && p.cdfSettlesUsd ? "both" : p.usdSettlesCdf ? "usd_to_cdf" : p.cdfSettlesUsd ? "cdf_to_usd" : "none";
    const applied = applyCurrencySettlementDirection(p.amountCdf, p.amountUsd, direction, p.exchangeRate);
    return currency === "USD" ? applied.usd !== 0 : applied.cdf !== 0;
  };
  const filtered = filters.currency ? payments.filter((p) => paymentAffectsCurrency(p, filters.currency!)) : payments;

  const columns = ["Date", "Payment #", "Customer", "Related Sale", "USD Received", "CDF Received", "Exchange Rate", "USD Effect", "CDF Effect", "Payment Method", "Reference", "Status"];
  const rows = filtered.map((p) => {
    const direction: SettlementDirection = p.usdSettlesCdf && p.cdfSettlesUsd ? "both" : p.usdSettlesCdf ? "usd_to_cdf" : p.cdfSettlesUsd ? "cdf_to_usd" : "none";
    const applied = applyCurrencySettlementDirection(p.amountCdf, p.amountUsd, direction, p.exchangeRate);
    const saleRef = p.sale ? (p.sale.referenceNumber || `SAL-${p.sale.id.slice(-8).toUpperCase()}`) : "—";
    return [
      fmtDate(p.date), paymentNumber(p.seq), p.customer.name, saleRef,
      p.amountUsd, p.amountCdf, p.exchangeRate ?? "—", applied.usd, applied.cdf,
      p.method, p.referenceNumber || "—", p.status,
    ];
  });
  const approved = filtered.filter((p) => p.status === "approved");
  const totalUsd = approved.reduce((a, p) => a + p.amountUsd, 0);
  const totalCdf = approved.reduce((a, p) => a + p.amountCdf, 0);
  const totalEffectUsd = approved.reduce((a, p) => {
    const direction: SettlementDirection = p.usdSettlesCdf && p.cdfSettlesUsd ? "both" : p.usdSettlesCdf ? "usd_to_cdf" : p.cdfSettlesUsd ? "cdf_to_usd" : "none";
    return a + applyCurrencySettlementDirection(p.amountCdf, p.amountUsd, direction, p.exchangeRate).usd;
  }, 0);
  const totalEffectCdf = approved.reduce((a, p) => {
    const direction: SettlementDirection = p.usdSettlesCdf && p.cdfSettlesUsd ? "both" : p.usdSettlesCdf ? "usd_to_cdf" : p.cdfSettlesUsd ? "cdf_to_usd" : "none";
    return a + applyCurrencySettlementDirection(p.amountCdf, p.amountUsd, direction, p.exchangeRate).cdf;
  }, 0);
  return {
    slug: "customer-payment", title: "Customer Payment Report", subtitle: unboundedSubtitle("Customer payments", from, to, defaulted),
    generatedAt: new Date(), columns, rows,
    totals: ["Total (approved)", "", "", "", totalUsd, totalCdf, "", totalEffectUsd, totalEffectCdf, "", "", ""],
    numericCols: [4, 5, 7, 8],
    resolvedFrom: from, resolvedTo: to,
  };
}

async function goodsReceivedTable(filters: ReportFilters): Promise<ReportTableBase> {
  const { from, to, defaulted } = resolveUnboundedRange(filters, await getConfiguredTimezone());
  const receipts = await prisma.stockReceipt.findMany({
    where: {
      goodsReceiptId: { not: null },
      date: { gte: from, lt: to },
      ...(filters.branchId ? { branchId: filters.branchId } : {}),
      ...(filters.supplierId ? { goodsReceipt: { supplierId: filters.supplierId } } : {}),
    },
    // branch/product only ever need .name; goodsReceipt only ever needs its own attachment plus
    // supplier.name/createdBy.name/purchases (already narrowed).
    include: {
      branch: { select: { name: true } }, product: { select: { name: true } },
      goodsReceipt: { select: { attachment: true, supplier: { select: { name: true } }, createdBy: { select: { name: true } }, purchases: { select: { id: true } } } },
    },
    orderBy: { date: "desc" },
  });
  const columns = ["Date", "Supplier", "Branch", "Goods", "Quantity", "Attachment", "Linked Purchase", "Recorded By"];
  const rows = receipts.map((r) => [
    fmtDate(r.date), r.goodsReceipt?.supplier.name ?? r.supplier, r.branch.name, r.product.name, r.quantity,
    r.goodsReceipt?.attachment ? "Yes" : "—", (r.goodsReceipt?.purchases.length ?? 0) > 0 ? "Yes" : "—", r.goodsReceipt?.createdBy?.name ?? "—",
  ]);
  const totals = ["Total", "", "", "", rows.reduce((a, r) => a + (Number(r[4]) || 0), 0), "", "", ""];
  return {
    slug: "goods-received", title: "Goods Received Report", subtitle: unboundedSubtitle("Stock received from suppliers", from, to, defaulted),
    generatedAt: new Date(), columns, rows, totals, numericCols: [4],
    resolvedFrom: from, resolvedTo: to,
  };
}

// Goods Settlement Report (2026-09-09) — one row per PRODUCT LINE (same "itemize the goods"
// convention goodsReceivedTable above already uses), not one row per settlement — a settlement's
// actual goods were previously invisible from every export/report surface (only its payment
// amount ever showed), even though SupplierGoodsSettlementLine has always carried real
// productName/quantity/unitValue; this was a missing SELECT/read, never a missing relationship —
// the line items already exist and are already linked via settlementId, they just weren't being
// loaded/rendered here. Amount Paid USD/Amount Paid CDF/Rate/Status are the settlement's own
// real, settlement-level fields (2026-09-08 dual-currency redesign — see
// SupplierGoodsSettlement's own schema comment) and are deliberately REPEATED on every product
// row of that settlement so the payment context travels with each line — a display convenience
// only, never a new payment record: exactly one SupplierGoodsSettlement row still exists per
// settlement, every one of its product rows sharing that same goodsSettlementNumber reference.
// Unit Price/Goods Amount are the line's own catalog value, in whichever currency the goods are
// itemized in (settlement.currency — goods lines are priced in ONE currency, independent of the
// settlement's real dual amountCdf/amountUsd payment, per the schema's own comment) — formatted
// via money() so the currency is self-evident per cell, and NEVER blended with or substituted by
// Amount Paid USD/CDF, which is a completely different number (what was actually paid, not what
// the goods are worth). A settlement with no itemized lines (optional since the 2026-09-08
// redesign) still gets exactly one row, with the goods columns blank — never silently dropped.
async function goodsSettlementTable(filters: ReportFilters): Promise<ReportTableBase> {
  const { from, to, defaulted } = resolveUnboundedRange(filters, await getConfiguredTimezone());
  // Same 3-way status mapping companyExpenseTable already uses — SupplierGoodsSettlement has the
  // same richer draft/submitted/approved/rejected/cancelled lifecycle as CompanyExpense, not the
  // simple approved/pending binary the shared toolbar's Status filter assumes.
  const statusWhere = filters.status === "approved" ? { status: "approved" } : filters.status === "pending" ? { status: { in: ["draft", "submitted"] } } : {};
  const settlements = await prisma.supplierGoodsSettlement.findMany({
    where: {
      date: { gte: from, lt: to },
      ...(filters.supplierId ? { supplierId: filters.supplierId } : {}),
      ...(filters.branchId ? { branchId: filters.branchId } : filters.branchIds ? { branchId: { in: filters.branchIds } } : {}),
      ...statusWhere,
    },
    include: { supplier: { select: { name: true } }, lines: { include: { product: { select: { unit: true } } } } },
    orderBy: { date: "desc" },
  });
  // A settlement can carry both currencies at once (2026-09-08 redesign) — "CDF only"/"USD only"
  // narrows to settlements that actually paid something in that currency, same
  // paymentTable/filters.currency convention — never a real currency TOGGLE on the row shape
  // itself; both Amount Paid columns always stay on every row regardless of this filter (see
  // this report's own exemption from applyCurrencyFilter in getReportTable below).
  const filtered = filters.currency
    ? settlements.filter((s) => { const a = settlementActualAmounts(s); return filters.currency === "USD" ? a.usd !== 0 : a.cdf !== 0; })
    : settlements;

  const columns = ["Date", "Settlement Reference", "Supplier", "Goods / Products Settled", "Quantity", "Unit", "Unit Price", "Goods Amount", "Amount Paid USD", "Amount Paid CDF", "Exchange Rate", "Status"];
  const rows: (string | number)[][] = [];
  for (const s of filtered) {
    const ref = goodsSettlementNumber(s.seq);
    const { cdf: paidCdf, usd: paidUsd } = settlementActualAmounts(s);
    const dateStr = fmtDate(s.date);
    const rate = s.exchangeRate ?? "—";
    if (s.lines.length === 0) {
      rows.push([dateStr, ref, s.supplier.name, "—", "—", "—", "—", "—", paidUsd, paidCdf, rate, s.status]);
      continue;
    }
    for (const l of s.lines) {
      rows.push([
        dateStr, ref, s.supplier.name, l.productName, l.quantity, l.product?.unit ?? "Unit",
        money(l.unitValue, s.currency as "CDF" | "USD"), money(l.lineTotal, s.currency as "CDF" | "USD"),
        paidUsd, paidCdf, rate, s.status,
      ]);
    }
  }
  // "Total (approved)" mirrors paymentTable/companyExpenseTable's own convention — always
  // approved-only regardless of which status filter is currently narrowing the visible rows, so
  // it agrees with the real Supplier Outstanding balance math instead of blending in
  // draft/submitted/rejected/cancelled amounts. Goods Amount/Unit Price have no total — a line's
  // own money() string is already currency-specific per row, and a naive sum across rows would
  // risk silently combining CDF-itemized and USD-itemized goods into one meaningless number
  // (the exact "never combine CDF and USD" rule this app's health check enforces elsewhere).
  const approved = filtered.filter((s) => s.status === "approved");
  const totalPaidUsd = approved.reduce((a, s) => a + settlementActualAmounts(s).usd, 0);
  const totalPaidCdf = approved.reduce((a, s) => a + settlementActualAmounts(s).cdf, 0);
  const totals = ["Total (approved)", "", "", "", "", "", "", "", totalPaidUsd, totalPaidCdf, "", ""];
  return {
    slug: "goods-settlement", title: "Goods Settlement Report", subtitle: unboundedSubtitle("Goods settled per supplier, with payment detail", from, to, defaulted),
    generatedAt: new Date(), columns, rows, totals, numericCols: [4, 6, 7, 8, 9],
    resolvedFrom: from, resolvedTo: to,
  };
}

// Branch Goods Settlement (2026-09-13, financial effect added 2026-09-14) — a branch settles what
// it owes with physical goods instead of cash, Branch Stock -> Central Stock. Mirrors
// goodsSettlementTable above exactly: one row per PRODUCT LINE sharing the same
// branchGoodsSettlementNumber reference, PLUS the settlement's own Amount Settled CDF/USD/Rate
// columns on every one of those rows (same "blank-goods row when lines is empty" handling too,
// since a settlement's itemized goods are now optional — see BranchGoodsSettlementInput's own
// comment in app/actions.ts). Never a second calculation of Amount Settled — these are the exact
// stored amountCdf/amountUsd/exchangeRate fields, the same ones foldBranchGoodsBalance folds.
async function branchGoodsSettlementTable(filters: ReportFilters): Promise<ReportTableBase> {
  const { from, to, defaulted } = resolveUnboundedRange(filters, await getConfiguredTimezone());
  // Same 3-way status mapping goodsSettlementTable/companyExpenseTable already use — this feature
  // shares the same draft/submitted/approved/rejected/cancelled lifecycle.
  const statusWhere = filters.status === "approved" ? { status: "approved" } : filters.status === "pending" ? { status: { in: ["draft", "submitted"] } } : {};
  const settlements = await prisma.branchGoodsSettlement.findMany({
    where: {
      date: { gte: from, lt: to },
      ...(filters.branchId ? { branchId: filters.branchId } : filters.branchIds ? { branchId: { in: filters.branchIds } } : {}),
      ...statusWhere,
    },
    include: { branch: { select: { name: true } }, lines: { include: { product: { select: { unit: true } } } } },
    orderBy: { date: "desc" },
  });

  const columns = ["Date", "Reference", "Branch", "Product", "Quantity", "Unit", "Unit Cost", "Goods Value", "Amount Settled USD", "Amount Settled CDF", "Exchange Rate", "Status"];
  const rows: (string | number)[][] = [];
  for (const s of settlements) {
    const ref = branchGoodsSettlementNumber(s.seq);
    const dateStr = fmtDate(s.date);
    const rate = s.exchangeRate ?? "—";
    if (s.lines.length === 0) {
      rows.push([dateStr, ref, s.branch.name, "—", "—", "—", "—", "—", s.amountUsd, s.amountCdf, rate, s.status]);
      continue;
    }
    for (const l of s.lines) {
      rows.push([
        dateStr, ref, s.branch.name, l.productName, l.quantity, l.product?.unit ?? "Unit",
        money(l.unitCost, s.currency as "CDF" | "USD"), money(l.lineTotal, s.currency as "CDF" | "USD"),
        s.amountUsd, s.amountCdf, rate, s.status,
      ]);
    }
  }
  // "Total (approved)" mirrors goodsSettlementTable/paymentTable's own convention — always
  // approved-only regardless of which status filter is currently narrowing the visible rows.
  // Amount Settled USD/CDF summed straight from the stored fields (never re-derived), same as
  // goodsSettlementTable's own totalPaidUsd/totalPaidCdf. Goods Value has no total for the same
  // reason goodsSettlementTable's Goods Amount doesn't — rows can mix CDF- and USD-itemized goods.
  const approved = settlements.filter((s) => s.status === "approved");
  const totalUsd = approved.reduce((a, s) => a + s.amountUsd, 0);
  const totalCdf = approved.reduce((a, s) => a + s.amountCdf, 0);
  const totalQuantity = approved.reduce((a, s) => a + s.lines.reduce((b, l) => b + l.quantity, 0), 0);
  const totals = ["Total (approved)", "", "", "", totalQuantity, "", "", "", totalUsd, totalCdf, "", ""];
  return {
    slug: "branch-goods-settlement", title: "Branch Goods Settlement Report",
    subtitle: unboundedSubtitle("Goods returned per branch, Branch Stock → Central Stock", from, to, defaulted),
    generatedAt: new Date(), columns, rows, totals, numericCols: [4, 6, 7, 8, 9],
    resolvedFrom: from, resolvedTo: to,
  };
}

// Expenses Report (Expense Management module) — every CompanyExpense, a distinct data source from
// the Daily Report's reporting-only expense lines (BranchExpense). The shared toolbar's 3-way status
// choice (Any/Approved/Pending) maps "pending" to draft+submitted here, since CompanyExpense has a
// richer 5-state workflow than the toolbar's binary status filter — rejected/cancelled rows are only
// visible under "Any".
//
// 2026-09-27 "Expense integration": one row per expense with its full detail — Reference, Date, Branch,
// Category, Description, Payment Method, Status, Currency, the STORED Exchange Rate, the amount and
// Notes — so pending/rejected rows are clearly distinguished by their Status. (The 2026-09-14
// Name + Total simplification is superseded for this report only.) A single expense is always
// recorded in exactly ONE currency (CompanyExpense.currency), so exactly one of Total USD/Total CDF is
// ever nonzero per row — kept as two columns (never one blended "Total") so filters.currency's shared
// column-stripping pass (applyCurrencyFilter, which drops any header containing the other currency's
// code) works on this table exactly like every other one. The exchange rate is informational per row
// (the one stored on the expense, never today's) — it is never used to add CDF and USD together.
// "Total (approved)" is approved-only regardless of the status filter, so it agrees with the
// Dashboard / Finance / Available Cash (all approved-only).
// THE Expenses Report (Reports Center, slug "company-expense") is now ONLY the Expense Category Balances table — Opening + Period Activity = Ending, per
// category / branch / currency (2026-10-30, owner request). The per-expense transaction table and its TOTAL (APPROVED) row were removed from the
// report, its print/PDF/Excel/CSV and its history snapshot alike (every output reads this one table). Nothing underneath changed: the balances are
// still getExpenseCategoryBalances' canonical fold (approved expenses only, the Reports' direction rule), the expense records themselves are
// untouched and still listed on Expenses → Manage Expenses / the Expenses Report statement. CDF and USD stay separate rows and separate totals.
// A currency filter narrows the rows to that currency; the date filter is the period the activity is summed over.
async function companyExpenseTable(filters: ReportFilters): Promise<ReportTableBase> {
  const { from, to, defaulted } = resolveUnboundedRange(filters, await getConfiguredTimezone());
  const section = await buildExpenseBalanceSection(filters);
  // Rate basis of the General Report's Expenses figure: each CDF expense at its OWN saved rate; an opening balance (or an expense saved without a rate) at the ACTIVE Finance rate — a fallback, named
  // here — or, with no Finance rate at all, not converted (named here). The CDF always stays in the report.
  const valuation = await getExpenseEndingBalanceBreakdown(fmtDateInput(addDays(to, -1)), filters.branchIds);
  const show = (list: { ref: string; cdf: number }[]) => `${list.slice(0, 6).map((m) => `${m.ref} ${money(m.cdf, "CDF")}`).join(", ")}${list.length > 6 ? ` +${list.length - 6} more` : ""}`;
  // Reconciliation line: the USD figure the Faraj General Report shows for Expenses (each CDF expense at its own saved rate; an opening balance or rate-less expense at the active Finance rate).
  const reconcileNote = !filters.currency && !filters.branchId ? ` — USD equivalent of this ending balance, as on the Faraj General Report: ${fmtUsdCell(valuation.usdEquivalent)} (each CDF expense at its own saved rate)` : "";
  const noRateNote = filters.currency === "USD" ? "" : reconcileNote + [
    valuation.fallback.length ? ` — Valued at the active Finance rate ${money(valuation.financeRate ?? 0, "CDF")} per $1 (FALLBACK — no saved rate): ${show(valuation.fallback)}` : "",
    valuation.missing.length ? ` — No exchange rate at all (kept in CDF, excluded from USD): ${show(valuation.missing)}` : "",
  ].join("");
  return {
    slug: "company-expense", title: "Expenses Report",
    subtitle: unboundedSubtitle(section.title, from, to, defaulted) + noRateNote,
    ...(noRateNote ? { notes: [noRateNote.replace(/^ — /, "")] } : {}),
    tableCaption: section.title, generatedAt: new Date(), columns: section.columns, rows: section.rows, totals: section.totals, numericCols: section.numericCols,
    resolvedFrom: from, resolvedTo: to,
  };
}

// Expenses Report's own balance-oriented companion section (2026-09-09) — the transaction table
// above stays exactly as it was (every row a real CompanyExpense, "Total (approved)" a plain sum
// of them) since it's intentionally transaction-only; an Opening Balance is never folded into it
// as a fake extra row. This section is added ALONGSIDE it instead, same "summary table + itemized
// detail section" pattern the Daily Report's own supplierSection and the Branch Settlement
// Report's own branchGoodsSection already use — reusing the SAME generic SupplierSection shape
// and the SAME PDF/Excel/on-screen renderers, no new UI component needed. One row per
// (category, branch, currency) that has an opening balance and/or period activity — see
// getExpenseCategoryBalances (lib/expenses.ts), the one canonical fold this reads rather than
// re-deriving. Never affects the Expenses page's own Dashboard KPIs (Total Expenses/Expense
// Count/Average Expense), which stay purely transaction-based — this section is additive/
// informational only, read here for display, not fed back into any transaction total.
async function buildExpenseBalanceSection(filters: ReportFilters): Promise<SupplierSection> {
  const { from, to } = resolveUnboundedRange(filters, await getConfiguredTimezone());
  const allBalances = await getExpenseCategoryBalances(from, to, { branchId: filters.branchId, branchIds: filters.branchIds, settlementSubtracts: true, rollForward: true });
  const balances = filters.currency ? allBalances.filter((b) => b.currency === filters.currency) : allBalances; // the same direction the Expenses page's statement uses
  const columns = ["Category", "Branch", "Currency", "Opening Balance", "Period Expenses", "Ending Balance", "Effective Date"];
  const rows = balances.map((b) => [
    b.categoryName, b.branchName, b.currency, b.openingBalance, b.periodActivity, b.endingBalance, b.effectiveDate ?? "—",
  ]);
  const totalsByCurrency = new Map<string, { opening: number; activity: number; ending: number }>();
  for (const b of balances) {
    const t = totalsByCurrency.get(b.currency) ?? { opening: 0, activity: 0, ending: 0 };
    t.opening += b.openingBalance; t.activity += b.periodActivity; t.ending += b.endingBalance;
    totalsByCurrency.set(b.currency, t);
  }
  // Never a single blended number — CDF and USD totals stay separate, same rule every other
  // report in this app follows (see purchaseTable's own totals comment).
  const fmtTotals = (pick: "opening" | "activity" | "ending") =>
    [...totalsByCurrency.entries()].map(([cur, t]) => `${cur} ${t[pick].toLocaleString()}`).join(" · ") || "—";
  const totals = ["Total", "", "", fmtTotals("opening"), fmtTotals("activity"), fmtTotals("ending"), ""];
  return {
    title: "Expense Category Balances (Opening + Period Activity = Ending)",
    columns, rows, totals, numericCols: [3, 4, 5],
  };
}

async function cashTable(filters: ReportFilters): Promise<ReportTableBase> {
  const resolved = resolveUnboundedRange(filters, await getConfiguredTimezone());
  const { defaulted } = resolved;
  let from: Date | undefined = resolved.from, to = resolved.to;
  // THE canonical cash window (getCanonicalCashWindow, lib/metrics.ts): from the Opening Cash
  // Balance's effective date (or from the very beginning when there is none) to the end of today
  // — the exact window getCashAtHand / the Dashboard's Available Cash use.
  const window = await getCanonicalCashWindow();
  if (defaulted && !filters.branchId && !filters.supplierId) {
    // No range picked = the whole-company cash book over the canonical window, so this report's
    // "Cash at Hand" IS the Dashboard figure — never a second calculation. A branch/supplier-
    // scoped ledger has no such anchor (it is a plain cumulative total for that slice), so the
    // shared default range stays as it was.
    from = window.from ?? undefined;
    to = window.to;
  }
  // 2026-09-25 "Cash Report / Dashboard date-window parity": whether THIS range is the canonical
  // window (the current cash position — closing balance = Available Cash) or a custom period
  // (a transaction listing whose closing balance is for that period only, never Available Cash).
  // The Faraj Cash Flow worksheet passes its picker's own from/to to every Print/PDF/Excel/CSV,
  // so the same distinction is printed on the document itself — a historical report can never
  // read as the current balance. Pure comparison of the resolved bounds, no second window logic.
  // Compared as business dates (fmtDateInput), the only precision a date picker can express — a
  // legacy Opening Cash Balance whose stored effectiveDate isn't exactly UTC midnight still names
  // the same business day.
  const sameDay = (a: Date | undefined | null, b: Date | undefined | null) => (a ? fmtDateInput(a) : null) === (b ? fmtDateInput(b) : null);
  const isCanonical = !filters.branchId && !filters.supplierId && sameDay(to, window.to) && sameDay(from, window.from);
  const ledger = await getCashLedger({ from, to, branchId: filters.branchId, supplierId: filters.supplierId });
  // 2026-09-14 "Faraj Cash Flow presentation" — column set/order/labels/title now match the
  // on-screen worksheet (CashFlowPanel.tsx) exactly: Debit/Credit (the traditional cash-book
  // terms, a relabeling of the exact same inCdf/outCdf/inUsd/outUsd this table always read),
  // USD before CDF in every pair, explicit "USD" (never "$"), and no separate Type column (its
  // own already-reworded Description line already says what kind of entry this is — see
  // getCashLedger's own comment). Never a second calculation — every value below is still read
  // straight off the same ledger rows getCashLedger already computed.
  const columns = ["Date", "Description", "Debit USD", "Debit CDF", "Credit USD", "Credit CDF", "Balance USD", "Balance CDF"];
  const rows = ledger.map((e) => [fmtDate(e.date), e.description || e.type, e.inUsd, e.inCdf, e.outUsd, e.outCdf, e.balanceUsd, e.balanceCdf]);
  const last = ledger[ledger.length - 1];
  const totals: (string | number)[] = [
    "Cash at Hand", "",
    ledger.reduce((a, e) => a + e.inUsd, 0), ledger.reduce((a, e) => a + e.inCdf, 0),
    ledger.reduce((a, e) => a + e.outUsd, 0), ledger.reduce((a, e) => a + e.outCdf, 0),
    last?.balanceUsd ?? 0, last?.balanceCdf ?? 0,
  ];
  // With no Opening Cash Balance the canonical window has no lower bound — label it from the
  // first real entry (or the shared default when the ledger is empty).
  const labelFrom = from ?? ledger[0]?.date ?? resolved.from;
  // The CDF part of the closing balance that the General Report cannot value in USD (no historical rate stored on its source record) is named here, grouped by
  // movement type — the full per-record list is getCashHistorical().missing. Only on the canonical (current cash position) view, whose closing IS Available Cash.
  let noRateNote = "";
  if (isCanonical) {
    const h = await getCashHistorical();
    // The two balances side by side, never combined; the General Report's Cash row is Native USD + the CDF ÷ its rate (own rate, else the labelled Finance fallback).
    noRateNote = ` — Balances: ${money(h.balance.usd, "USD")} · ${money(h.balance.cdf, "CDF")}`;
    if (h.fallback.length > 0) {
      const fg = new Map<string, { n: number; cdf: number }>();
      for (const m of h.fallback) { const g = fg.get(m.type) ?? { n: 0, cdf: 0 }; g.n++; g.cdf += m.cdf; fg.set(m.type, g); }
      noRateNote += ` — Valued at the active Finance rate ${money(h.financeRate ?? 0, "CDF")} per $1 (FALLBACK — these CDF movements stored no rate of their own): ${[...fg].map(([type, g]) => `${type} ×${g.n} ${money(g.cdf, "CDF")}`).join(", ")}`;
    }
    if (h.missing.length > 0) {
      const groups = new Map<string, { n: number; cdf: number }>();
      for (const m of h.missing) { const g = groups.get(m.type) ?? { n: 0, cdf: 0 }; g.n++; g.cdf += m.cdf; groups.set(m.type, g); }
      noRateNote += ` — CDF without a historical exchange rate, kept as CDF (net ${money(h.unconvertedCdf, "CDF")}); no Finance rate is set either, so the General Report shows the native USD balance only: ${[...groups].map(([type, g]) => `${type} ×${g.n} ${money(g.cdf, "CDF")}`).join(", ")}`;
    }
  }
  const subtitle = isCanonical
    ? `${CASH_REPORT_CURRENT_LABEL} — Cash Window ${rangeLabel(labelFrom, to)}${noRateNote}`
    : filters.branchId || filters.supplierId
      ? unboundedSubtitle("Cash movements and running balances in USD and CDF", labelFrom, to, defaulted)
      : `${CASH_REPORT_CUSTOM_LABEL} — ${rangeLabel(labelFrom, to)} (${CASH_REPORT_CUSTOM_NOTE})`;
  return {
    slug: "cash", title: "Faraj Cash Flow", subtitle,
    // A CSV has no heading, so the balances / unconverted-CDF information also travels as a Note row (the other outputs carry it in the subtitle).
    ...(noRateNote ? { notes: [noRateNote.replace(/^ — /, "")] } : {}),
    generatedAt: new Date(), columns, rows, totals, numericCols: [2, 3, 4, 5, 6, 7],
    resolvedFrom: labelFrom, resolvedTo: to,
  };
}



// Declarer Balance Report — the Faraj General Report's financial (not stock) Declarer drill-down
// (2026-09-14, new — no aggregate Declarer balance report existed before this). ONE canonical
// source, getDeclarersWithBalances (lib/declarers.ts) — the same fold Declarer Payment/the
// Declarer detail page already read. Sign convention unchanged and matches this app's own
// established StatementLedger caption (outstandingCaption, kind "declarer"): negative = Declarer
// Owes Us, positive = We Owe Declarer, zero = Settled. Main table is Declarer + Outstanding
// Balance only; full detail (opening balance, fees, payments, running balance) stays on that
// declarer's own Statement of Account, reachable per-row via `rowIds` (this row's declarerId).
async function declarerBalanceTable(filters: ReportFilters): Promise<ReportTableBase> {
  const balances = (await getDeclarersWithBalances()).filter((d) => !filters.declarerId || d.id === filters.declarerId);
  const columns = ["Declarer", "Outstanding USD", "Outstanding CDF"];
  const rows = balances.map((d) => [d.name, d.balanceUsd, d.balanceCdf]);
  const rowIds = balances.map((d) => d.id);
  const totals: (string | number)[] = ["Total", rows.reduce((a, r) => a + (Number(r[1]) || 0), 0), rows.reduce((a, r) => a + (Number(r[2]) || 0), 0)];
  return {
    slug: "declarer-balance", title: "Declarer Balance Report",
    subtitle: `As of ${fmtDate(startOfToday(await getConfiguredTimezone()))} — Negative = Declarer owes us, Positive = We owe Declarer${unconvertedCdfNote(balances)}`,
    ...(unconvertedCdfNote(balances) ? { notes: [unconvertedCdfNote(balances).replace(/^ — /, "")] } : {}),
    generatedAt: new Date(), columns, rows, rowIds, totals, numericCols: [1, 2],
  };
}


// Short, readable internal reference for records that don't carry a dedicated reference field
// of their own (SupplierPurchase and GoodsReceipt) — derived from the record's own id, not a
// new persisted number, matching this file's existing "compute, don't store" convention.
function shortRef(prefix: string, id: string): string {
  return `${prefix}-${id.slice(-8).toUpperCase()}`;
}

// Paid/Partially Paid/Unpaid reflects the supplier's overall (all-time, live) payment
// standing — the same balanceCdf/balanceUsd/paidCdf/paidUsd figures the Suppliers module
// itself shows — not a per-invoice allocation, since purchases and payments aren't linked
// to one another anywhere in the schema.
// A Goods Settlement's REAL actual paid amounts (2026-09-08 dual-currency redesign — mirrors
// SupplierPayment's own amountCdf/amountUsd, never a converted equivalent). Legacy rows created
// before the redesign carry amountCdf===amountUsd===0 (the column default), so those fall back to
// the old single-currency totalValue/currency reading — same fallback settleGoodsSettlements
// (lib/metrics.ts) already uses for the balance math, kept in sync here for report display.
function settlementActualAmounts(s: { totalValue: number; currency: string; amountCdf: number; amountUsd: number }): { cdf: number; usd: number } {
  if (s.amountCdf === 0 && s.amountUsd === 0) return { cdf: s.currency === "CDF" ? s.totalValue : 0, usd: s.currency === "USD" ? s.totalValue : 0 };
  return { cdf: s.amountCdf, usd: s.amountUsd };
}

// Delegates to the canonical supplierPaymentStatus (lib/metrics.ts) — the same rule the
// Suppliers page/Dashboard use — only translating its "paid"/"partial"/"unpaid" into this
// report's own display wording. Previously reimplemented independently here and only looked at
// paidCdf/paidUsd, so a supplier settled purely through Goods Settlement (paidCdf=paidUsd=0)
// showed "Unpaid" in the Daily Report while every other module already showed "Paid" — a live
// disagreement about the same fact. Never reintroduce a second copy of this rule.
export function supplierStatus(bal: { balanceCdf: number; balanceUsd: number; paidCdf: number; paidUsd: number; settledCdf?: number; settledUsd?: number }): string {
  const status = supplierPaymentStatus(bal);
  return status === "paid" ? "Paid" : status === "unpaid" ? "Unpaid" : "Partially Paid";
}

// Daily Report's Supplier Report section — every supplier purchase (invoice) and approved
// payment dated within the report's own period, each row carrying the supplier's live
// outstanding balance (same formula as getSuppliersWithBalances / Outstanding Balance Report,
// reused rather than re-derived, so the figures always agree with the Suppliers module).
async function buildSupplierSection(from: Date, to: Date, filters: ReportFilters): Promise<SupplierSection> {
  const [purchases, payments, settlements, goodsReceipts, balances] = await Promise.all([
    prisma.supplierPurchase.findMany({
      where: { date: { gte: from, lt: to }, ...(filters.supplierId ? { supplierId: filters.supplierId } : {}) },
      // `lines` (2026-09-09) — same reason as goodsSettlements' own include below: without this,
      // a purchase's actual goods never appeared here at all. supplier only ever needs .name.
      include: { supplier: { select: { name: true } }, lines: true },
      orderBy: { date: "asc" },
    }),
    prisma.supplierPayment.findMany({
      where: { date: { gte: from, lt: to }, status: "approved", ...(filters.supplierId ? { supplierId: filters.supplierId } : {}) },
      include: { supplier: { select: { name: true } } },
      orderBy: { date: "asc" },
    }),
    prisma.supplierGoodsSettlement.findMany({
      where: { date: { gte: from, lt: to }, status: "approved", ...(filters.supplierId ? { supplierId: filters.supplierId } : {}) },
      // `lines` (2026-09-09) — previously omitted here, which is exactly why a settlement's own
      // goods never appeared in the Daily Report: the query simply never loaded them, even though
      // SupplierGoodsSettlementLine has always carried real productName/quantity per settlement.
      // supplier only ever needs .name.
      include: { supplier: { select: { name: true } }, lines: true },
      orderBy: { date: "asc" },
    }),
    prisma.goodsReceipt.findMany({
      where: { date: { gte: from, lt: to }, ...(filters.supplierId ? { supplierId: filters.supplierId } : {}) },
    }),
    getSuppliersWithBalances(),
  ]);

  const balanceBySupplier = new Map(balances.map((b) => [b.id, b]));
  // No direct link from a purchase to a goods receipt (deliberately, per schema) — matched
  // best-effort by same supplier + same calendar day instead.
  const grnBySupplierDay = new Map<string, string>();
  for (const g of goodsReceipts) {
    const key = `${g.supplierId}-${g.date.toDateString()}`;
    if (!grnBySupplierDay.has(key)) grnBySupplierDay.set(key, shortRef("GR", g.id));
  }

  const columns = ["Supplier Name", "Invoice Number", "Purchase Reference", "Goods Received Reference", "Amount Paid (CDF)", "Amount Paid (USD)", "USD Converted to CDF", "CDF Converted to USD", "Purchase Value (CDF)", "Purchase Value (USD)", "Settlement Value (CDF)", "Settlement Value (USD)", "Rate", "Goods / Products", "Outstanding Balance (CDF)", "Outstanding Balance (USD)", "Payment Method", "Payment Date", "Status", "Notes"];
  const rows: (string | number)[][] = [];
  const suppliersIncluded = new Set<string>();
  const zeroBal = { balanceCdf: 0, balanceUsd: 0, paidCdf: 0, paidUsd: 0 };

  for (const p of purchases) {
    suppliersIncluded.add(p.supplierId);
    const bal = balanceBySupplier.get(p.supplierId) ?? zeroBal;
    const grn = grnBySupplierDay.get(`${p.supplierId}-${p.date.toDateString()}`) ?? "—";
    // Purchase Value (CDF)/(USD) — 2026-09-09: a purchase's REAL dual-currency effect via its own
    // stored exchangeRate (never today's), the exact same shared applyCurrencySettlementDirection
    // "both" formula settlePurchases (lib/metrics.ts) and the Statement of Account now use — never
    // a second formula. Previously this section showed 0/0 for every purchase, the same "Purchase
    // accounting only ever reflected its own native currency" gap the whole Purchase fix closes.
    const applied = applyCurrencySettlementDirection(p.currency === "CDF" ? p.totalAmount : 0, p.currency === "USD" ? p.totalAmount : 0, "both", p.exchangeRate);
    const goodsSummary = p.lines.length > 0 ? p.lines.map((l) => `${l.productName} ×${fmtQty(l.quantity)}`).join(", ") : "—";
    rows.push([
      p.supplier.name, p.invoiceNumber || "—", shortRef("PR", p.id), grn, 0, 0, "—", "—",
      applied.cdf, applied.usd, 0, 0, p.exchangeRate ?? "—", goodsSummary,
      bal.balanceCdf, bal.balanceUsd, "—", "—", supplierStatus(bal), p.notes || "—",
    ]);
  }
  for (const pay of payments) {
    suppliersIncluded.add(pay.supplierId);
    const bal = balanceBySupplier.get(pay.supplierId) ?? zeroBal;
    const convertedCdf = pay.usdSettlesCdf ? applyCurrencySettlementDirection(0, pay.amountUsd, "usd_to_cdf", pay.exchangeRate).cdf : 0;
    const convertedUsd = pay.cdfSettlesUsd ? applyCurrencySettlementDirection(pay.amountCdf, 0, "cdf_to_usd", pay.exchangeRate).usd : 0;
    // Receive Cash = − on the supplier account (Payment = +): shown negative under Amount Paid and
    // named in the method column, so it is never read as money paid out.
    const received = isSupplierReceiveCash(pay.kind);
    const sign = supplierPaymentAccountSign(pay.kind);
    rows.push([
      pay.supplier.name, "—", "—", "—", sign * pay.amountCdf, sign * pay.amountUsd, pay.usdSettlesCdf ? sign * convertedCdf : "—", pay.cdfSettlesUsd ? sign * convertedUsd : "—",
      0, 0, 0, 0, "—", "—",
      bal.balanceCdf, bal.balanceUsd, received ? `Receive Cash (${pay.method})` : pay.method, fmtDate(pay.date), supplierStatus(bal), pay.notes || "—",
    ]);
  }
  // Distinguished from a cash payment by its "Goods Settlement" Payment Method value and its own
  // GS-#### reference in the Invoice Number slot (a settlement has no invoice of its own).
  for (const s of settlements) {
    suppliersIncluded.add(s.supplierId);
    const bal = balanceBySupplier.get(s.supplierId) ?? zeroBal;
    const { cdf: settledCdf, usd: settledUsd } = settlementActualAmounts(s);
    // Compact "Product ×Qty" summary (2026-09-09) — the goods a settlement actually covers were
    // previously invisible here (this section's own query never loaded `lines` at all — see the
    // include above); multiple products stay on this ONE row (never split into per-product rows,
    // which would duplicate the settlement's Amount Paid/Outstanding figures across rows and
    // break this section's existing one-row-per-transaction shape — the full per-product
    // breakdown with Quantity/Unit/Unit Price as their own columns lives in the dedicated Goods
    // Settlement Report instead, see goodsSettlementTable above). Same treatment as Purchase above.
    const goodsSummary = s.lines.length > 0 ? s.lines.map((l) => `${l.productName} ×${fmtQty(l.quantity)}`).join(", ") : "—";
    rows.push([
      s.supplier.name, goodsSettlementNumber(s.seq), "—", "—", 0, 0, "—", "—",
      0, 0, settledCdf, settledUsd, s.exchangeRate ?? "—", goodsSummary,
      bal.balanceCdf, bal.balanceUsd, "Goods Settlement", fmtDate(s.date), supplierStatus(bal), s.notes || "—",
    ]);
  }
  // Purchases were pushed before payments before settlements — stable sort keeps that sub-order within each supplier.
  rows.sort((a, b) => String(a[0]).localeCompare(String(b[0])));

  // Purchase Value totals exclude voided purchases — same "active-only" convention purchaseTable
  // itself uses for its own totals; a voided purchase's row above still shows its real historical
  // amount (existing behavior, unchanged), just never counted here.
  const activePurchases = purchases.filter((p) => !p.voidedAt);
  const totalPurchaseCdf = activePurchases.reduce((a, p) => a + applyCurrencySettlementDirection(p.currency === "CDF" ? p.totalAmount : 0, p.currency === "USD" ? p.totalAmount : 0, "both", p.exchangeRate).cdf, 0);
  const totalPurchaseUsd = activePurchases.reduce((a, p) => a + applyCurrencySettlementDirection(p.currency === "CDF" ? p.totalAmount : 0, p.currency === "USD" ? p.totalAmount : 0, "both", p.exchangeRate).usd, 0);
  const paySign = (p: { kind: string }) => supplierPaymentAccountSign(p.kind);
  const totalPaidUsd = payments.reduce((a, p) => a + paySign(p) * p.amountUsd, 0);
  const totalPaidCdf = payments.reduce((a, p) => a + paySign(p) * p.amountCdf, 0);
  const totalConvertedCdf = payments.reduce((a, p) => a + paySign(p) * (p.usdSettlesCdf ? applyCurrencySettlementDirection(0, p.amountUsd, "usd_to_cdf", p.exchangeRate).cdf : 0), 0);
  const totalConvertedUsd = payments.reduce((a, p) => a + paySign(p) * (p.cdfSettlesUsd ? applyCurrencySettlementDirection(p.amountCdf, 0, "cdf_to_usd", p.exchangeRate).usd : 0), 0);
  const totalSettledCdf = settlements.reduce((a, s) => a + settlementActualAmounts(s).cdf, 0);
  const totalSettledUsd = settlements.reduce((a, s) => a + settlementActualAmounts(s).usd, 0);
  let totalOutstandingUsd = 0, totalOutstandingCdf = 0;
  for (const id of suppliersIncluded) {
    const bal = balanceBySupplier.get(id);
    if (bal) { totalOutstandingUsd += bal.balanceUsd; totalOutstandingCdf += bal.balanceCdf; }
  }

  return {
    title: "Supplier Report",
    columns,
    rows,
    totals: ["Total", "", "", "", totalPaidCdf, totalPaidUsd, totalConvertedCdf, totalConvertedUsd, totalPurchaseCdf, totalPurchaseUsd, totalSettledCdf, totalSettledUsd, "", "", totalOutstandingCdf, totalOutstandingUsd, "", "", "", ""],
    numericCols: [4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 15],
  };
}

// Builds the single-branch "Daily Operations Report" (see BranchStatement) for exactly one
// calendar day — merging in what used to be the separate Supplier Report and adding a Currency
// Conversion Summary, Cash Summary, and richer Executive Summary counts. Returns undefined when
// the range isn't exactly one day — the caller falls back to the plain multi-branch table in
// that case.
async function buildDailyBranchStatement(branchId: string, from: Date, to: Date): Promise<BranchStatement | undefined> {
  if (addDays(from, 1).getTime() !== to.getTime()) return undefined;

  const [branch, report, opening, dayPayments, receipts, conversionRows, conversionImpact, balances] = await Promise.all([
    prisma.branch.findUnique({ where: { id: branchId } }),
    // createdBy/approvedBy only ever need .name below.
    prisma.dailyReport.findFirst({ where: { branchId, date: from, deletedAt: null }, include: { expenses: true, createdBy: { select: { name: true } }, approvedBy: { select: { name: true } } } }),
    branchRunningBalanceBefore(branchId, from),
    prisma.supplierPayment.findMany({ where: { branchId, date: from, status: "approved", kind: "payment" }, include: { supplier: { select: { name: true } } } }),
    prisma.stockReceipt.findMany({ where: { branchId, date: { gte: from, lt: to } }, include: { product: { select: { name: true } }, goodsReceipt: { select: { supplier: { select: { name: true } } } } }, orderBy: { id: "asc" } }),
    // Company-wide (not branch-scoped — see BranchStatement) conversions approved on this date.
    prisma.currencyConversion.findMany({ where: { date: { gte: from, lt: to }, status: "approved", deletedAt: null }, include: { createdBy: { select: { name: true } } }, orderBy: { date: "asc" } }),
    getCurrencyConversionCashImpact(from, to),
    getSuppliersWithBalances(),
  ]);
  if (!branch) return undefined;

  const expenseLines = report?.expenses ?? [];
  let expCdf = 0, expUsd = 0;
  for (const e of expenseLines) { if (e.currency === "USD") expUsd += e.amount; else expCdf += e.amount; }
  const payCdf = dayPayments.reduce((a, p) => a + p.amountCdf, 0);
  const payUsd = dayPayments.reduce((a, p) => a + p.amountUsd, 0);
  const cashCdf = report?.cashCdf ?? 0, cashUsd = report?.cashUsd ?? 0;
  // Supplier Payments never come out of this branch's own cash (see branchRunningBalanceBefore's
  // comment) — excluded from the branch's own net/closing balance, same treatment as Currency
  // Conversions below. Branch Expenses (expCdf/expUsd) are EXCLUDED here too (2026-09-22 "Branch
  // Expenses must be reporting-only") — they're the branch's own reported spending, not a real
  // cash outflow, so they must never reduce this branch-day's net/closing cash.
  const netCdf = cashCdf, netUsd = cashUsd;
  const closingCdf = opening.cdf + netCdf, closingUsd = opening.usd + netUsd;

  const expenses: StatementSection = {
    title: "Branch Expenses Reported (reporting only — not included in the Closing Balance)",
    columns: ["Category", "Description", "Currency", "Amount"],
    rows: expenseLines.map((e) => [e.category, e.description, e.currency, e.amount]),
    totals: ["Total", "", "", `${fmt(expCdf)} CDF · $${fmt(expUsd, 2)}`],
    numericCols: [3],
  };

  const balanceBySupplier = new Map(balances.map((b) => [b.id, b]));
  const zeroBal = { balanceCdf: 0, balanceUsd: 0, paidCdf: 0, paidUsd: 0 };
  const supplierReport: StatementSection = {
    title: "Supplier Report",
    columns: ["Supplier Name", "Invoice/Reference", "Amount Paid (CDF)", "Amount Paid (USD)", "USD Converted to CDF", "CDF Converted to USD", "Outstanding Balance", "Payment Status", "Notes"],
    rows: dayPayments.map((p) => {
      const bal = balanceBySupplier.get(p.supplierId) ?? zeroBal;
      const convertedCdf = p.usdSettlesCdf ? applyCurrencySettlementDirection(0, p.amountUsd, "usd_to_cdf", p.exchangeRate).cdf : 0;
      const convertedUsd = p.cdfSettlesUsd ? applyCurrencySettlementDirection(p.amountCdf, 0, "cdf_to_usd", p.exchangeRate).usd : 0;
      return [p.supplier.name, p.referenceNumber || "—", p.amountCdf, p.amountUsd, p.usdSettlesCdf ? convertedCdf : "—", p.cdfSettlesUsd ? convertedUsd : "—", `${fmt(bal.balanceCdf)} CDF · $${fmt(bal.balanceUsd, 2)}`, supplierStatus(bal), p.notes || "—"];
    }),
    totals: ["Total", "", payCdf, payUsd, "", "", "", "", ""],
    numericCols: [2, 3],
  };

  const goodsReceived: StatementSection = {
    title: "Products Received",
    columns: ["Product", "Quantity", "Supplier", "Note"],
    rows: receipts.map((r) => [r.product.name, r.quantity, r.goodsReceipt?.supplier.name ?? r.supplier, r.note || "—"]),
    totals: ["Total", receipts.reduce((a, r) => a + r.quantity, 0), "", ""],
    numericCols: [1],
  };
  const productsReceivedQty = receipts.reduce((a, r) => a + r.quantity, 0);
  const distinctProductsReceived = new Set(receipts.map((r) => r.productId)).size;

  const conversions: StatementSection = {
    title: "Currency Conversion Summary",
    columns: ["Conversion Type", "Exchange Rate", "Amount Converted", "User", "Date"],
    rows: conversionRows.map((c) => ["CDF → USD", c.exchangeRate, money(c.convertedAmount, "USD"), c.createdBy?.name ?? "—", fmtDate(c.date)]),
    totals: ["Total", "", `${fmt(conversionImpact.cdf, conversionImpact.cdf % 1 === 0 ? 0 : 2)} CDF · ${fmt(conversionImpact.usd, conversionImpact.usd % 1 === 0 ? 0 : 2)} USD (net)`, "", ""],
    numericCols: [1],
  };

  const cashSummary: StatementSection = {
    title: "Cash Summary",
    columns: ["Item", "CDF", "USD"],
    rows: [
      ["Opening Balance", opening.cdf, opening.usd],
      ["Cash Collected", cashCdf, cashUsd],
      // All three shown for context only, none included in the Closing Balance total below:
      // Supplier Payments are always disbursed from Head Office's central cash (never this
      // branch's own collected cash) and Currency Conversions are company-wide — neither is
      // attributable to this one branch (see BranchStatement's conversionsCdf/conversionsUsd doc
      // comment, and branchRunningBalanceBefore's comment, for why). Branch Expenses are the
      // branch's own reported spending, not a real cash outflow (2026-09-22 "Branch Expenses must
      // be reporting-only").
      ["Branch Expenses Reported (not in total — reporting only)", -expCdf, -expUsd],
      ["Supplier Payments (not in total)", -payCdf, -payUsd],
      ["Currency Conversions (not in total)", conversionImpact.cdf, conversionImpact.usd],
    ],
    totals: ["Closing Balance", closingCdf, closingUsd],
    numericCols: [1, 2],
  };

  // Every individually recorded money/goods movement this branch-day — cash collection (if
  // submitted), each expense line, each supplier payment, each goods-received line — matching
  // the same "count every record" convention getReportSummaryMetrics uses for its own
  // transactionCount.
  const transactionCount = (report ? 1 : 0) + expenseLines.length + dayPayments.length + receipts.length;

  return {
    branchName: branch.name,
    reportNumber: reportNumber(branch.name, from),
    reportDate: from,
    submittedBy: report?.createdBy?.name ?? "—",
    approvedBy: report?.approvedBy?.name ?? null,
    status: !report ? "missing" : report.status === "approved" ? "approved" : "pending",
    openingCdf: opening.cdf, openingUsd: opening.usd,
    cashCollectedCdf: cashCdf, cashCollectedUsd: cashUsd,
    expenses, expensesCdf: expCdf, expensesUsd: expUsd,
    supplierReport, paymentsCdf: payCdf, paymentsUsd: payUsd,
    goodsReceived, productsReceivedQty, distinctProductsReceived,
    conversions, conversionsCdf: conversionImpact.cdf, conversionsUsd: conversionImpact.usd,
    cashSummary,
    transactionCount,
    closingCdf, closingUsd,
  };
}

// Branch Performance and Missing Reports are only meaningful for a multi-branch, date-ranged
// view — not when the Daily Report has already narrowed to one branch (which gets its own,
// richer BranchStatement instead) and not for report types that aren't branch/date shaped
// (inventory, expense, cash, purchase, payment, goods-received, outstanding-balance).
function reportShowsMissingReportsPanel(slug: string): boolean {
  return ["daily", "weekly", "monthly", "annual", "custom", "finance", "branch"].includes(slug);
}
function reportShowsBranchPerformance(slug: string): boolean {
  // "branch"/"profit" already show rank/status in their own main table, but not trend%/
  // performanceScore/badges — this section is genuinely incremental there, not redundant.
  return ["daily", "weekly", "monthly", "annual", "custom", "finance", "branch", "profit"].includes(slug);
}

const BADGE_LABELS: Record<ComparisonBadge, string> = { best: "Best", improved: "Most Improved", attention: "Needs Attention" };
function badgeLabel(badges: ComparisonBadge[]): string {
  return badges.map((b) => BADGE_LABELS[b]).join(" · ") || "—";
}

function buildBranchPerformanceSection(rows: BranchComparisonRow[]): SupplierSection {
  const columns = ["Rank", "Branch", "Manager", "Revenue CDF", "Revenue USD", "Expenses CDF", "Profit CDF", "Trend %", "Score", "Badges"];
  const tableRows = rows.map((r) => [r.rank, r.name, r.manager, r.revenueCdf, r.revenueUsd, r.expenseCdf, r.profitCdf, Math.round(r.trendPct * 10) / 10, r.performanceScore, badgeLabel(r.badges)]);
  const totals: (string | number)[] = ["", "Total", ""];
  for (const i of [3, 4, 5, 6]) totals.push(tableRows.reduce((a, r) => a + (Number(r[i]) || 0), 0));
  totals.push("", "", "");
  return { title: "Branch Performance", columns, rows: tableRows, totals, numericCols: [0, 3, 4, 5, 6, 7, 8] };
}

// Truncates a branch's list of missing calendar days to a short, readable string rather than
// dumping every date (a branch missing 60 days shouldn't produce an unreadable cell).
function formatMissingDates(dates: Date[]): string {
  const shown = dates.slice(0, 3).map((d) => fmtDate(d));
  const extra = dates.length - shown.length;
  return extra > 0 ? `${shown.join(", ")} (+${extra} more)` : shown.join(", ");
}

function buildMissingReportsSection(status: ReportStatusCounts): SupplierSection {
  const columns = ["Branch", "Manager", "Missing Reports", "Missing Dates"];
  const rows = status.missingByBranch.map((b) => [b.branchName, b.manager, b.missingDates.length, formatMissingDates(b.missingDates)]);
  return { title: "Missing Reports", columns, rows, totals: ["Total", "", status.missingCount, ""], numericCols: [2] };
}

// Resolves the caller's raw, client-submitted filters into their actual, effective branch
// scope — exported so both getReportTable (below) and generateReport (app/actions.ts) compute
// and PERSIST the exact same resolved filters. Previously each computed this independently:
// getReportTable resolved it into a purely local variable to build the table correctly, but
// generateReport still saved the caller's ORIGINAL (pre-resolution) filters into
// GeneratedReport.filters — so a "My Assigned Branches" or single-branch-auto-narrowed report
// was built correctly but persisted with branchId/branchIds still unset. getGeneratedReport's
// later re-open branch check reads that persisted filters.branchId and finds nothing, so the
// report the user just generated 404s the moment they try to view/export/print it. Calling
// this once and reusing the result for both the table build AND the save closes that gap.
export function resolveReportBranchFilters(filters: ReportFilters, access?: BranchAccess): ReportFilters {
  if (!access || access.allBranches) return filters;
  if (filters.branchId) {
    if (!canAccessBranch(access, filters.branchId)) throw new ReportBranchAccessError("You are not assigned to this branch.");
    return filters;
  }
  if (filters.myBranches) {
    // "My Assigned Branches" — resolved from the caller's OWN server-derived access, never
    // from a client-supplied id list. Table builders that understand `branchIds` (the
    // multi-branch-shaped report types) combine exactly these; ones that don't just see no
    // branchId filter at all, which for a restricted caller would be wrong — so this still
    // requires at least one authorized branch to mean anything.
    if (access.branchIds.length === 0) throw new ReportBranchAccessError("You aren't assigned to any branch yet — ask an administrator for access.");
    return { ...filters, branchIds: access.branchIds };
  }
  if (access.branchIds.length === 1) {
    // No explicit branch requested ("All Branches") but the caller only has one authorized
    // branch — silently narrow to it instead of showing/aggregating branches they can't see.
    return { ...filters, branchId: access.branchIds[0] };
  }
  // Zero or multiple authorized branches and no explicit selection — there's no single
  // correct implicit answer, so ask rather than guess (the UI offers "My Assigned
  // Branches" for exactly this case — see ReportToolbar.tsx).
  throw new ReportBranchAccessError("Select one of your authorized branches, or \"My Assigned Branches\", to generate this report.");
}

// `access` is the single choke point for branch-level report authorization — every one of
// this function's callers (the 4 export routes, the print page, generateReport) already
// resolves the caller's session/role before calling this, so threading their BranchAccess in
// here protects every report type and every export format at once, rather than duplicating
// the check in 6 different route files. A client-supplied filters.branchId is never trusted on
// its own — always re-checked against the server-derived access below.
export async function getReportTable(slug: string, filters: ReportFilters = {}, access?: BranchAccess): Promise<ReportTable> {
  filters = resolveReportBranchFilters(filters, access);
  let table: ReportTableBase;
  switch (slug) {
    case "general": table = await generalTable(filters); break;
    case "daily": table = await dailyTable(filters); break;
    case "weekly": table = await weeklyTable(filters); break;
    case "monthly": table = await monthlyTable(filters); break;
    case "annual": table = await annualTable(filters); break;
    case "custom": table = await customTable(filters); break;
    case "inventory": table = await inventoryTable(filters); break;
    case "finance": table = await financeTable(filters); break;
    case "expense": table = await expenseTable(filters); break;
    case "branch": table = await branchTable(filters); break;
    case "profit": table = await profitTable(filters); break;
    case "cash": table = await cashTable(filters); break;
    case "purchase": table = await purchaseTable(filters); break;
    case "payment": table = await paymentTable(filters); break;
    case "goods-received": table = await goodsReceivedTable(filters); break;
    case "goods-settlement": table = await goodsSettlementTable(filters); break;
    case "branch-goods-settlement": table = await branchGoodsSettlementTable(filters); break;
    case "outstanding-balance": table = await outstandingBalanceTable(filters); break;
    case "declarer-balance": table = await declarerBalanceTable(filters); break;
    case "customer-balance": table = await customerBalanceTable(filters); break;
    case "central-stock": table = await centralStockTable(filters); break;
    case "declarer-stock": table = await declarerStockTable(filters); break;
    case "branch-settlement": table = await branchSettlementTable(filters); break;
    case "company-expense": table = await companyExpenseTable(filters); break;
    case "profit-monthly": table = await profitMonthlyTable(filters); break;
    case "profit-branch": table = await profitBranchTable(filters); break;
    case "profit-annual": table = await profitAnnualTable(filters); break;
    case "declaration": table = await declarationTable(filters); break;
    case "declarer-payment": table = await declarerPaymentTable(filters); break;
    case "transport": table = await transportTable(filters); break;
    case "declarer-dispatch": table = await declarerDispatchTable(filters); break;
    case "customer-sales": table = await customerSalesTable(filters); break;
    case "customer-payment": table = await customerPaymentTable(filters); break;
    default: table = await dailyTable(filters);
  }
  const summaryFilters: ReportFilters = { ...filters, from: table.resolvedFrom ?? filters.from, to: table.resolvedTo ?? filters.to };
  const [documentNo, reportingPeriod, summary, statusCounts] = await Promise.all([
    getConfiguredTimezone().then((tz) => documentNumber(slug, tz)),
    Promise.resolve(reportingPeriodFromSubtitle(table.subtitle)),
    getReportSummaryMetrics(summaryFilters),
    summaryFilters.from && summaryFilters.to ? getMissingReportsSummary(summaryFilters.from, summaryFilters.to, filters.branchId, filters.branchIds) : Promise.resolve(undefined),
  ]);
  // Every Daily Report export must carry a Supplier Report section — not gated behind any
  // filter, since it documents that same day's supplier activity regardless of what else the
  // report is narrowed to.
  const supplierSection = slug === "daily" && summaryFilters.from && summaryFilters.to
    ? await buildSupplierSection(summaryFilters.from, summaryFilters.to, summaryFilters)
    : undefined;
  // The single-branch statement layout only replaces the plain table when the Daily Report is
  // narrowed to exactly one branch — with every branch shown at once there's no single "Branch
  // Name" to head the document with, so it stays the multi-branch comparison table.
  const branchStatement = slug === "daily" && filters.branchId && summaryFilters.from && summaryFilters.to
    ? await buildDailyBranchStatement(filters.branchId, summaryFilters.from, summaryFilters.to)
    : undefined;

  const summaryWithCounts: ReportSummary = statusCounts
    ? { ...summary, approvedReportsCount: statusCounts.approvedCount, pendingReportsCount: statusCounts.pendingCount, missingReportsCount: statusCounts.missingCount, expectedReportsCount: statusCounts.expectedReports }
    : summary;

  // Both new sections only make sense for a genuine multi-branch, date-ranged comparison — not
  // when the Daily Report has already narrowed to a single branch (which gets its own richer
  // BranchStatement instead), and only for report types that are branch/date shaped.
  const missingReportsPanel = statusCounts && statusCounts.missingCount > 0 && reportShowsMissingReportsPanel(slug) && !branchStatement && !filters.branchId
    ? buildMissingReportsSection(statusCounts)
    : undefined;
  const branchPerformance = reportShowsBranchPerformance(slug) && !branchStatement && !filters.branchId && summaryFilters.from && summaryFilters.to
    ? buildBranchPerformanceSection(await getBranchComparison(summaryFilters.from, summaryFilters.to, filters.branchIds))
    : undefined;
  // Expenses Report only — same "resolves its own default range internally" convention.
  // (2026-10-30) the Expense Category Balances ARE the Expenses Report's main table now — no separate companion section on top of it.
  const expenseBalanceSection = undefined;

  // 2026-09-18 "Fix Branches -> Settlement Report UI" — the Branch Settlement Report's own
  // "Goods Dispatched (detail)" companion section (buildBranchGoodsSection) is removed entirely
  // per explicit request. branchGoodsSection is left undefined on every ReportTable now — every
  // consumer (ReportPreview.tsx, ReportDocument.tsx, the PDF/Excel export routes) already treats
  // it as optional (`table.branchGoodsSection &&`/`?.columns ?? 0`), so leaving it undefined here
  // is sufficient to remove the section from screen, PDF, Excel, and CSV alike — no consumer
  // needed to change. The summary table above (branchSettlementTable) is unaffected.
  const full: ReportTable = { ...table, documentNo, reportingPeriod, summary: summaryWithCounts, supplierSection, branchStatement, missingReportsPanel, branchPerformance, expenseBalanceSection };
  // Purchase/Payment already narrow by currency themselves (see the comment above
  // purchaseTable/paymentTable) — running them through applyCurrencyFilter too would strip a
  // "Paid USD"/"Paid CDF"-style column purely because its header contains the currency code,
  // even though paymentTable deliberately keeps both amounts on a row that has either.
  // Same reasoning as purchase/payment above — profit-monthly/profit-branch already narrow by
  // currency themselves (single-currency-per-row data), and profit-annual has no CDF/USD column
  // pair to strip in the first place (it's CDF-only by design). goods-settlement narrows by
  // currency itself too (see goodsSettlementTable's own filters.currency handling) and must keep
  // BOTH "Amount Paid USD"/"Amount Paid CDF" columns simultaneously regardless — stripping one
  // would recreate exactly the currency-toggle behavior this feature explicitly must not have.
  if (slug === "purchase" || slug === "payment" || slug === "transport" || slug === "goods-settlement" || slug === "declaration" || slug === "declarer-payment" || slug === "customer-sales" || slug === "customer-payment" || MONTHLY_PROFIT_REPORT_SLUGS.includes(slug)) return full;
  return applyCurrencyFilter(full, filters.currency);
}
