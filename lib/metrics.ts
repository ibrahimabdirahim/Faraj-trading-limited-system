import { cache } from "react";
import { CASH_BF_LABEL } from "./cashReportLabels";
import type { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { getMonthlyBranchProfits } from "./branchProfit";
import { getProfitAdjustmentHistoryEntries, isForMonth } from "./branchProfitAdjustment";
import { sumProfitAdjustments, getAdjustedMonthlyProfit } from "./profitAdjustmentMath";
import { getDistributionVsReceivedByBranch } from "./distribution";
import { getConfiguredTimezone, startOfTodayInZone, businessTodayInZone, businessDayEndNow } from "./timezone";
import { parseBusinessDate } from "./businessDate";
import { applyCurrencySettlementDirection, convertOneWay, type SettlementDirection, sumUnconverted, paymentSettlementDirection } from "./currencySettlementMath";
import { fmt, fmtDateInput, endOfBusinessDate, paymentNumber, companyExpenseNumber } from "./format";
import { eligibleSinceOpening, openingAmountsAsOf } from "./openingEligibility";
import { SUPPLIER_RECEIVE_CASH, isSupplierReceiveCash, supplierPaymentAccountSign, supplierPurchaseAccountSign, supplierGoodsSettlementAccountSign, branchPaymentAccountSign, branchGoodsDispatchAccountSign, branchGiveCashAccountSign, branchGoodsSettlementAccountSign, branchTransferOutAccountSign, branchTransferInAccountSign, branchExpenseAccountSign, openingBalanceSign } from "./accountSigns";
import { transportNumber, driverPaymentNumber, resolveTransporterName, dispatchDriverSnapshot } from "./transport";
import { cashAtHandUsd } from "./cashAtHand";
import { getActiveFinanceRate } from "./rateResolution";

type PrismaOrTx = typeof prisma | Prisma.TransactionClient;

// "Today", as a UTC-midnight-anchored business date, in the CONFIGURED COMPANY TIMEZONE — never
// the server's own ambient process timezone (2026-09-17 "Fix and Standardize All Date Handling").
// `tz` is required, not defaulted, so a caller can never silently fall back to server-local by
// forgetting to pass it — the exact same contract lib/format.ts's todayInZone(tz) already
// establishes client-side; this is its server-side, business-date-anchored counterpart (delegates
// to lib/timezone.ts's businessTodayInZone, the one official place every Intl.DateTimeFormat call
// lives). This used to read `new Date()` through LOCAL getters (getFullYear/getMonth/getDate),
// which is the server's own ambient timezone (UTC on Render, absent an explicit TZ override) —
// during the real, recurring 00:00-01:59 CAT window, that returned YESTERDAY's calendar day,
// silently feeding every "Today"/"This Week"/etc. report/dashboard/filter built on it (see
// resolveDateRange below) the wrong day's data.
export function startOfToday(tz: string): Date {
  return businessTodayInZone(tz);
}
// UTC-safe day truncation — for a Date that's ALREADY a UTC-midnight-anchored business date (the
// only kind this file ever works with), extracting via UTC getters (never local getters, which
// would re-interpret an already-correct instant through the server's own ambient timezone and can
// shift it by a day under a non-UTC-offset ambient TZ).
export function dayStart(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}
// Pure millisecond arithmetic — exactly equivalent to calendar-day addition for a UTC-midnight-
// anchored Date (no DST to account for in UTC), and immune to the local-setter corruption
// `x.setDate(x.getDate() + n)` risked under a non-UTC ambient server timezone.
export function addDays(d: Date, n: number): Date {
  return new Date(d.getTime() + n * 24 * 60 * 60 * 1000);
}

export type BranchMetric = {
  id: string; name: string; manager: string; color: string;
  reportedToday: boolean; status: "approved" | "pending" | "missing";
  cashCdf: number; cashUsd: number; expCdf: number; expUsd: number;
  profitCdf: number;
  lastReport: Date | null;
  weeklyValUsd: number | null; monthlyValUsd: number | null;
  score: number; rank: number; health: string;
};

// Sum expenses on a report by currency
function sumExpenses(expenses: { amount: number; currency: string }[]) {
  let cdf = 0, usd = 0;
  for (const e of expenses) { if (e.currency === "USD") usd += e.amount; else cdf += e.amount; }
  return { cdf, usd };
}

// Fetches the most recent InventoryValuation row (just its valueUsd) per branch for a given
// periodType, in exactly 2 queries total regardless of how many branches there are: one
// groupBy to find each branch's latest periodEnding, one findMany to fetch the matching rows.
// Replaces what used to be 1 findFirst call per branch (per period type).
async function latestValuationUsdByBranch(branchIds: string[], periodType: "weekly" | "monthly"): Promise<Map<string, number | null>> {
  const latest = await prisma.inventoryValuation.groupBy({
    by: ["branchId"],
    where: { branchId: { in: branchIds }, periodType },
    _max: { periodEnding: true },
  });
  const pairs = latest.filter((g): g is typeof g & { branchId: string; _max: { periodEnding: Date } } => !!g.branchId && !!g._max.periodEnding);
  if (!pairs.length) return new Map();
  const rows = await prisma.inventoryValuation.findMany({
    where: { periodType, OR: pairs.map((g) => ({ branchId: g.branchId, periodEnding: g._max.periodEnding })) },
    select: { branchId: true, valueUsd: true },
  });
  return new Map(rows.map((r) => [r.branchId as string, r.valueUsd]));
}

// `restrictToBranchIds`, when given, narrows to just those branches — see lib/branchAccess.ts.
export async function getBranchMetrics(restrictToBranchIds?: string[]): Promise<BranchMetric[]> {
  const today = startOfToday(await getConfiguredTimezone());
  const branches = await prisma.branch.findMany({ where: { type: "branch", active: true, ...(restrictToBranchIds ? { id: { in: restrictToBranchIds } } : {}) }, orderBy: { sortOrder: "asc" } });
  const branchIds = branches.map((b) => b.id);

  // Everything the per-branch loop below needs, fetched in bulk up front (a handful of
  // queries total) instead of 4 separate round-trips per branch.
  const [todayReports, lastReportDates, weeklyValByBranch, monthlyValByBranch, orphanedToday] = await Promise.all([
    prisma.dailyReport.findMany({ where: { branchId: { in: branchIds }, date: today, deletedAt: null }, include: { expenses: true } }),
    prisma.dailyReport.groupBy({ by: ["branchId"], where: { branchId: { in: branchIds }, deletedAt: null }, _max: { date: true } }),
    latestValuationUsdByBranch(branchIds, "weekly"),
    latestValuationUsdByBranch(branchIds, "monthly"),
    // Approved Branch Payments with NO Daily Report link at all, today (2026-08-28 fix) — same
    // shared calculation getBranchComparison/getOverallCashCollected use (see
    // orphanedBranchPaymentsByBranch's own comment), so /branches and /inventory (this
    // function's own callers) can never disagree with the Dashboard about which payments count.
    orphanedBranchPaymentsByBranch(branchIds, { from: today, to: addDays(today, 1) }),
  ]);
  const todayReportByBranch = new Map(todayReports.map((r) => [r.branchId, r]));
  const lastReportDateByBranch = new Map(lastReportDates.map((g) => [g.branchId, g._max.date]));

  const metrics: Omit<BranchMetric, "rank" | "score" | "health">[] = branches.map((b) => {
    const report = todayReportByBranch.get(b.id);
    // reportedToday/status still reflect the report's OWN submission state regardless of
    // approval (unchanged) — only the money figures below are gated to approved, matching the
    // "confirmed money" boundary getOverallCashCollected/getBranchComparison already use.
    const approvedReport = report?.status === "approved" ? report : null;
    const exp = approvedReport ? sumExpenses(approvedReport.expenses) : { cdf: 0, usd: 0 };
    const orphan = orphanedToday.get(b.id) ?? { cdf: 0, usd: 0 };
    const cashCdf = (approvedReport?.cashCdf ?? 0) + orphan.cdf;
    const cashUsd = (approvedReport?.cashUsd ?? 0) + orphan.usd;
    return {
      id: b.id, name: b.name, manager: b.manager, color: b.color,
      reportedToday: !!report,
      status: report ? (report.status === "approved" ? "approved" : "pending") : "missing",
      cashCdf, cashUsd,
      // expCdf/expUsd are the branch's own REPORTED expenses — reporting-only (2026-09-22 "Branch
      // Expenses must be reporting-only"), shown for context but never subtracted from profitCdf.
      expCdf: exp.cdf, expUsd: exp.usd,
      profitCdf: cashCdf,
      lastReport: lastReportDateByBranch.get(b.id) ?? null,
      weeklyValUsd: weeklyValByBranch.get(b.id) ?? null, monthlyValUsd: monthlyValByBranch.get(b.id) ?? null,
    };
  });

  const maxCash = Math.max(1, ...metrics.map((m) => m.cashCdf));
  const scored: BranchMetric[] = metrics.map((m) => {
    let score = 40;
    if (m.reportedToday) score += 35;
    else if (m.lastReport) {
      const days = Math.floor((Date.now() - m.lastReport.getTime()) / 86400000);
      score += Math.max(-20, 15 - days * 8);
    } else score -= 15;
    score += Math.round((m.cashCdf / maxCash) * 25);
    score = Math.max(0, Math.min(100, score));
    const health = score >= 85 ? "var(--good)" : score >= 65 ? "var(--warn)" : "var(--crit)";
    return { ...m, score, health, rank: 0 };
  });

  scored.sort((a, b) => b.score - a.score || b.cashCdf - a.cashCdf);
  scored.forEach((m, i) => (m.rank = i + 1));
  return scored;
}

// Today-only dashboard data. Deliberately does not compute weekly/monthly/yearly rollups —
// the dashboard is a same-day operations view; historical analytics belong in the Reports
// module (see getBranchComparison below, which stays range-parameterized for that future
// use, and is called with today's range only from the dashboard).
//
// Cached per-request: the dashboard page's Suspense-streamed widgets (cash cards, today's
// summary, recent activity) each need a different slice of this same bundle and call this
// independently — cache() means the underlying getBranchMetrics() work still only runs once.
// Latest 10 audit log entries, today only — feeds the Dashboard's "Recent Business Activity"
// feed. Deliberately its own lightweight query rather than bundled with a heavier per-branch
// computation (see getBranchMetrics), since the activity feed is the only thing that needs it.
// "Today" here uses startOfTodayInZone (the real zoned INSTANT of midnight) because
// AuditLog.createdAt is a genuine system timestamp, not a business date — see that function's own
// comment in lib/timezone.ts for why the two must never be conflated. startOfToday(tz) just below
// is the business-date-anchored counterpart, used by DailyReport.date and everything else this
// file filters that way (2026-09-17 "Fix and Standardize All Date Handling" — this file's own
// startOfToday() now also resolves in the configured company timezone, so both functions agree on
// which calendar day is "today," each in the representation its own field type needs).
export const getRecentActivity = cache(async () => {
  const today = startOfTodayInZone(await getConfiguredTimezone());
  return prisma.auditLog.findMany({ where: { createdAt: { gte: today } }, orderBy: { createdAt: "desc" }, take: 10, include: { user: true } });
});

// Cheap, direct counts for the dashboard hero's "Reports Submitted Today" progress bar —
// deliberately NOT derived from getBranchMetrics() (which computes a lot more than this one
// number) so the hero can render before the heavier widgets below it resolve.
// `restrictToBranchIds` (2026-09-23 "Dashboard permissions audit") — the caller's own branch
// scope (getBranchAccess), same "undefined = all, array = only these" convention as
// getBranchComparison/getAllTimeBranchPerformance, so a branch-restricted user's Dashboard counts
// only their own branches. Every pre-existing caller passes nothing and is unchanged.
export const getSubmittedTodayCount = cache(async (restrictToBranchIds?: string[]): Promise<number> => {
  const today = startOfToday(await getConfiguredTimezone());
  return prisma.dailyReport.count({ where: { date: today, deletedAt: null, ...(restrictToBranchIds ? { branchId: { in: restrictToBranchIds } } : {}) } });
});

export const getActiveBranchCount = cache(async (restrictToBranchIds?: string[]): Promise<number> => {
  return prisma.branch.count({ where: { type: "branch", active: true, ...(restrictToBranchIds ? { id: { in: restrictToBranchIds } } : {}) } });
});

// The catalog count Faraj AI's inventory section reuses for "which products do we have" style
// questions — deliberately just a count, never a business-rule-laden aggregate. Excludes
// "Inactive" only (Product.status is "Active" | "Inactive" | "Low" — "Low" is a live stock
// state, not a retirement flag, so it still counts as a real, current product).
export const getActiveProductCount = cache(async (): Promise<number> => {
  return prisma.product.count({ where: { status: { not: "Inactive" } } });
});

export type LowStockAlert = {
  productId: string; productName: string; unit: string;
  branchId: string; branchName: string; receivedQty: number; severity: "red" | "orange";
};

// Products manually flagged status="Low" — there's no numeric reorder-threshold field on
// Product (and no branch-level stock-depletion tracking to compute a live "on hand" figure
// against: StockMovement's "sale" type is defined in the schema but never actually written by
// any code path — Daily Reports record cash collected, never itemized units sold). So
// "receivedQty" here is honestly labeled as cumulative stock ever received at that branch, not
// current stock on hand, and severity is status-based rather than a fabricated threshold: red
// when a flagged product has never been received anywhere (0 cumulative), orange otherwise.
export const getLowStockProducts = cache(async (): Promise<LowStockAlert[]> => {
  const [products, receiptTotals] = await Promise.all([
    prisma.product.findMany({ where: { status: "Low" }, orderBy: { name: "asc" } }),
    prisma.stockReceipt.groupBy({ by: ["productId", "branchId"], _sum: { quantity: true } }),
  ]);
  if (products.length === 0) return [];
  const branches = await prisma.branch.findMany({ where: { id: { in: [...new Set(receiptTotals.map((r) => r.branchId))] } }, select: { id: true, name: true } });
  const branchNameById = new Map(branches.map((b) => [b.id, b.name]));
  const receiptsByProduct = new Map<string, { branchId: string; qty: number }[]>();
  for (const r of receiptTotals) {
    const list = receiptsByProduct.get(r.productId) ?? [];
    list.push({ branchId: r.branchId, qty: r._sum.quantity ?? 0 });
    receiptsByProduct.set(r.productId, list);
  }
  const rows: LowStockAlert[] = [];
  for (const p of products) {
    const receipts = receiptsByProduct.get(p.id) ?? [];
    if (receipts.length === 0) {
      rows.push({ productId: p.id, productName: p.name, unit: p.unit, branchId: "", branchName: "No branch has received this yet", receivedQty: 0, severity: "red" });
      continue;
    }
    for (const r of receipts) {
      rows.push({ productId: p.id, productName: p.name, unit: p.unit, branchId: r.branchId, branchName: branchNameById.get(r.branchId) ?? "—", receivedQty: r.qty, severity: r.qty > 0 ? "orange" : "red" });
    }
  }
  return rows;
});

export type DateRangePreset = "today" | "yesterday" | "week" | "month" | "lastMonth" | "year" | "custom";

const MONTH_NAMES_FULL = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAY_ABBR = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
// "September 2026" from a UTC-midnight-anchored business date, via plain UTC getters — never
// `.toLocaleDateString()` (resolves the calendar month in whatever timezone the executing
// process happens to be in, which could disagree with the UTC-anchored value's own intended
// calendar month right at a month boundary — the same class of bug this whole file's fix removes).
function formatBusinessMonthLabel(d: Date): string {
  return `${MONTH_NAMES_FULL[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

// Monday of the calendar week containing `d` — used for "This Week" (calendar week to date,
// not a rolling "last 7 days" window). `d` is always a UTC-midnight-anchored business date here
// (see resolveDateRange below), so UTC getters — never local ones, which would read the server's
// own ambient day-of-week and can be off by one near a midnight boundary under a non-UTC offset.
export function startOfWeek(d: Date): Date {
  const day = d.getUTCDay(); // 0=Sun..6=Sat
  const diffToMonday = day === 0 ? -6 : 1 - day;
  return addDays(dayStart(d), diffToMonday);
}

// `tz` is required, never defaulted (2026-09-17 "Fix and Standardize All Date Handling") — the
// same explicit contract todayInZone(tz)/startOfToday(tz) already establish, so a caller can never
// silently resolve "Today"/"This Week"/etc. against the server's own ambient timezone by
// forgetting to pass it. Every preset here now ultimately anchors on startOfToday(tz)
// (businessTodayInZone), and "custom" parses its own from/to through parseBusinessDate — never
// `new Date(str + "T00:00:00")`, which parses as the server's ambient PROCESS-LOCAL time per the
// ECMAScript spec (the same banned pattern this app's whole business-date architecture exists to
// eliminate — see docs/DATE_TIME_ARCHITECTURE.md).
export function resolveDateRange(preset: DateRangePreset, tz: string, customFrom?: string, customTo?: string): { from: Date; to: Date; label: string } {
  const today = startOfToday(tz);
  if (preset === "yesterday") return { from: addDays(today, -1), to: today, label: "Yesterday" };
  if (preset === "week") return { from: startOfWeek(today), to: addDays(today, 1), label: "This Week" };
  if (preset === "month") {
    const from = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
    return { from, to: addDays(today, 1), label: formatBusinessMonthLabel(from) };
  }
  if (preset === "lastMonth") {
    const from = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1));
    const to = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
    return { from, to, label: formatBusinessMonthLabel(from) };
  }
  if (preset === "year") return { from: new Date(Date.UTC(today.getUTCFullYear(), 0, 1)), to: addDays(today, 1), label: String(today.getUTCFullYear()) };
  if (preset === "custom" && customFrom && customTo) {
    const from = parseBusinessDate(customFrom);
    const to = addDays(parseBusinessDate(customTo), 1);
    return { from, to, label: customFrom === customTo ? customFrom : `${customFrom} → ${customTo}` };
  }
  return { from: today, to: addDays(today, 1), label: "Today" };
}

export type ComparisonBadge = "best" | "attention" | "improved";

export type BranchComparisonRow = {
  id: string; name: string; manager: string; color: string;
  rank: number;
  revenueCdf: number; revenueUsd: number;
  expenseCdf: number; expenseUsd: number;
  profitCdf: number;
  productsReceivedQty: number; productsReceivedCount: number;
  reportsSubmitted: number; // count of reports in this exact range, any status, not deleted
  lastReportStatus: "approved" | "pending" | "missing";
  reportCreatedAt: Date | null;
  trendPct: number;
  progressPct: number; // relative to the top branch, for progress bars
  performanceScore: number; // 0-100 — reported-on-time + relative revenue, for the ranking panel
  badges: ComparisonBadge[];
  // The OFFICIAL, manually-entered Monthly Branch Profit (see MonthlyBranchProfit) for this
  // exact period — null whenever [from,to) isn't a single clean calendar month (e.g. "This
  // Week"/"Custom Range" presets) or the branch hasn't reported yet, never a derived estimate
  // like profitCdf above (a completely different, unrelated figure).
  monthlyProfit: { amount: number; currency: string } | null;
};

// Same "confirmed money" boundary as getBranchMetrics/getBranchComparison: only approved
// reports' cash/expenses count, and an approved Branch Payment with no Daily Report link at all
// for this branch+range is added on top — without both of these, getBranchDetail (this
// function's only caller) could show a different weekly/monthly revenue than the Dashboard's
// own Branch Detail drawer sits right next to (getBranchMetrics), for the same branch and range.
async function branchRevenueBetween(branchId: string, from: Date, to: Date) {
  const [reports, orphaned] = await Promise.all([
    prisma.dailyReport.findMany({ where: { branchId, status: "approved", date: { gte: from, lt: to }, deletedAt: null }, include: { expenses: true } }),
    orphanedBranchPaymentsByBranch([branchId], { from, to }),
  ]);
  const summed = sumRevenueAndExpenses(reports);
  const orphan = orphaned.get(branchId) ?? { cdf: 0, usd: 0 };
  return { revenueCdf: summed.revenueCdf + orphan.cdf, revenueUsd: summed.revenueUsd + orphan.usd, expenseCdf: summed.expenseCdf, expenseUsd: summed.expenseUsd };
}

function sumRevenueAndExpenses(reports: { cashCdf: number; cashUsd: number; expenses: { amount: number; currency: string }[] }[]) {
  const revenueCdf = reports.reduce((a, r) => a + r.cashCdf, 0);
  const revenueUsd = reports.reduce((a, r) => a + r.cashUsd, 0);
  let expenseCdf = 0, expenseUsd = 0;
  for (const r of reports) for (const e of r.expenses) { if (e.currency === "USD") expenseUsd += e.amount; else expenseCdf += e.amount; }
  return { revenueCdf, revenueUsd, expenseCdf, expenseUsd };
}

// Ranked branch performance for a date range — the dashboard always calls this with
// today's range only (trend is automatically "vs the same-length period immediately
// before", i.e. vs yesterday when the range is one day).
// [from,to) represents exactly one calendar month when `from` is the 1st and `to` is the 1st of
// the following month — true for the "This Month"/"Last Month" dashboard presets, false for
// "Today"/"This Week"/"This Year"/any custom range, which have no single matching
// MonthlyBranchProfit period to look up.
function asWholeMonth(from: Date, to: Date): { month: number; year: number } | null {
  // UTC getters — from/to are UTC-midnight-anchored business dates (resolveDateRange's own
  // convention), never local ones.
  if (from.getUTCDate() !== 1) return null;
  const expectedTo = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + 1, 1));
  if (to.getTime() !== expectedTo.getTime()) return null;
  return { month: from.getUTCMonth() + 1, year: from.getUTCFullYear() };
}

// `restrictToBranchIds`, when given, narrows to just those branches at the query level — used
// by branch-scoped callers (Monthly Branch Performance page, the Branch Comparison report via
// lib/reports.ts's getReportTable). Omitted (the Dashboard's own call) stays unrestricted —
// see lib/branchAccess.ts for the enforcement layer this threads through from.
export const getBranchComparison = cache(async (from: Date, to: Date, restrictToBranchIds?: string[]): Promise<BranchComparisonRow[]> => {
  const branches = await prisma.branch.findMany({ where: { type: "branch", active: true, ...(restrictToBranchIds ? { id: { in: restrictToBranchIds } } : {}) }, orderBy: { sortOrder: "asc" } });
  const branchIds = branches.map((b) => b.id);
  const periodLenMs = to.getTime() - from.getTime();
  const prevFrom = new Date(from.getTime() - periodLenMs);
  const wholeMonth = asWholeMonth(from, to);

  // The current and previous comparison windows are adjacent, so one query spanning
  // [prevFrom, to) covers both — replacing what used to be 2 report queries + 1 receipt
  // query + 1 "latest report" query PER BRANCH with 2 queries total, regardless of branch count.
  const [allReports, allReceipts, monthlyProfits, curUnlinkedByBranch, prevUnlinkedByBranch] = await Promise.all([
    prisma.dailyReport.findMany({ where: { branchId: { in: branchIds }, date: { gte: prevFrom, lt: to }, deletedAt: null }, include: { expenses: true } }),
    prisma.stockReceipt.findMany({ where: { branchId: { in: branchIds }, date: { gte: from, lt: to } }, select: { branchId: true, productId: true, quantity: true } }),
    wholeMonth ? getMonthlyBranchProfits(wholeMonth.month, wholeMonth.year) : Promise.resolve(null),
    // Approved Branch Payments with NO Daily Report link at all (2026-08-28 fix) — same shared
    // calculation getOverallCashCollected/getCashCollectedInRange and getBranchMetrics use (see
    // orphanedBranchPaymentsByBranch's own comment), so the Dashboard's "Branch Cash Collection"
    // chart and "Top Performing Branches" table (both fed by this function) can never disagree
    // with the company-wide Cash Collected KPI or the /branches page about which payments count.
    orphanedBranchPaymentsByBranch(branchIds, { from, to }),
    orphanedBranchPaymentsByBranch(branchIds, { from: prevFrom, to: from }),
  ]);
  const monthlyProfitByBranch = new Map((monthlyProfits ?? []).map((r) => [r.branchId, r]));

  const reportsByBranch = new Map<string, typeof allReports>();
  for (const r of allReports) {
    const list = reportsByBranch.get(r.branchId);
    if (list) list.push(r); else reportsByBranch.set(r.branchId, [r]);
  }
  const receiptsByBranch = new Map<string, typeof allReceipts>();
  for (const rc of allReceipts) {
    const list = receiptsByBranch.get(rc.branchId);
    if (list) list.push(rc); else receiptsByBranch.set(rc.branchId, [rc]);
  }

  const rows: BranchComparisonRow[] = branches.map((b) => {
    const branchReports = reportsByBranch.get(b.id) ?? [];
    const curReports = branchReports.filter((r) => r.date >= from && r.date < to);
    const prevReports = branchReports.filter((r) => r.date >= prevFrom && r.date < from);
    const curUnlinked = curUnlinkedByBranch.get(b.id) ?? { cdf: 0, usd: 0 };
    const prevUnlinked = prevUnlinkedByBranch.get(b.id) ?? { cdf: 0, usd: 0 };
    // Revenue/expense sums count only approved reports — same "confirmed money" boundary as
    // getOverallCashCollected/getCashCollectedInRange everywhere else in this file. curReports/
    // prevReports themselves stay unfiltered (any status) because reportsSubmitted and
    // lastReportStatus below need to see pending reports too — only the money sums are gated.
    const cur = sumRevenueAndExpenses(curReports.filter((r) => r.status === "approved"));
    const prev = sumRevenueAndExpenses(prevReports.filter((r) => r.status === "approved"));
    const curRevenueCdf = cur.revenueCdf + curUnlinked.cdf;
    const curRevenueUsd = cur.revenueUsd + curUnlinked.usd;
    const prevRevenueCdf = prev.revenueCdf + prevUnlinked.cdf;
    const branchReceipts = receiptsByBranch.get(b.id) ?? [];
    const report = curReports.length ? curReports.reduce((latest, r) => (r.date > latest.date ? r : latest)) : null;

    const trendPct = prevRevenueCdf ? ((curRevenueCdf - prevRevenueCdf) / prevRevenueCdf) * 100 : (curRevenueCdf > 0 ? 100 : 0);

    return {
      id: b.id, name: b.name, manager: b.manager, color: b.color, rank: 0,
      revenueCdf: curRevenueCdf, revenueUsd: curRevenueUsd,
      // Reporting-only (2026-09-22 "Branch Expenses must be reporting-only") — shown for context,
      // never subtracted from profitCdf.
      expenseCdf: cur.expenseCdf, expenseUsd: cur.expenseUsd,
      profitCdf: curRevenueCdf,
      productsReceivedQty: branchReceipts.reduce((a, r) => a + r.quantity, 0),
      productsReceivedCount: new Set(branchReceipts.map((r) => r.productId)).size,
      reportsSubmitted: curReports.length,
      lastReportStatus: report ? (report.status === "approved" ? "approved" : "pending") : "missing",
      reportCreatedAt: report?.createdAt ?? null,
      trendPct, progressPct: 0, performanceScore: 0, badges: [],
      monthlyProfit: (() => {
        const mp = monthlyProfitByBranch.get(b.id);
        return mp?.amount != null && mp.currency ? { amount: mp.amount, currency: mp.currency } : null;
      })(),
    };
  });

  return rankAndScoreBranchRows(rows);
});

// Sort-by-revenue, rank, progress-bar-%, performance-score, and best/improved/attention badge
// assignment — pure post-processing over already-computed rows, with no date-range dependency
// of its own. Extracted so getAllTimeBranchPerformance (below) can share the exact same ranking
// math as getBranchComparison instead of a second, driftable copy of it.
function rankAndScoreBranchRows(rows: BranchComparisonRow[]): BranchComparisonRow[] {
  rows.sort((a, b) => b.revenueCdf - a.revenueCdf);
  rows.forEach((r, i) => (r.rank = i + 1));
  const topRevenue = Math.max(1, rows[0]?.revenueCdf ?? 0);
  rows.forEach((r) => {
    r.progressPct = Math.max(2, Math.round((r.revenueCdf / topRevenue) * 100));
    let score = r.lastReportStatus === "missing" ? 30 : r.lastReportStatus === "pending" ? 55 : 70;
    score += Math.round((r.revenueCdf / topRevenue) * 30);
    r.performanceScore = Math.max(0, Math.min(100, score));
  });

  if (rows.length) {
    if (rows[0].revenueCdf > 0) rows[0].badges.push("best");
    // "Improved" only means something when trendPct reflects a real vs-previous-period
    // comparison — getAllTimeBranchPerformance passes trendPct: 0 for every row (no previous
    // period precedes "all time"), so this naturally never fires there, which is correct.
    const mostImproved = [...rows].sort((a, b) => b.trendPct - a.trendPct)[0];
    if (mostImproved && mostImproved.trendPct > 0 && mostImproved.id !== rows[0].id) mostImproved.badges.push("improved");
    const worst = [...rows].sort((a, b) => a.revenueCdf - b.revenueCdf)[0];
    if (worst && (worst.lastReportStatus === "missing" || worst.trendPct < 0) && worst.id !== rows[0].id) worst.badges.push("attention");
  }

  return rows;
}

// All-time counterpart to getBranchComparison, for the Dashboard's "Top Performing Branches"
// panel specifically — that panel answers "which branches have performed best since the system
// started," which must NOT move when the Dashboard's date filter changes (unlike "Branch Cash
// Collection", which stays on getBranchComparison(from, to) and DOES follow the filter). Reuses
// the exact same approved-only / orphaned-Branch-Payment-no-double-counting rules as
// getBranchComparison (sumRevenueAndExpenses, orphanedBranchPaymentsByBranch) with every date
// bound simply omitted — the same "all-time = no date clause at all" convention already used by
// getOverallCashCollected, never a fixed epoch-date stand-in. No previous-period/trendPct concept
// applies to an all-time total, so trendPct is always 0 (neutral, never fabricated); no single
// calendar month applies either, so monthlyProfit is always null here (see BranchComparisonRow's
// own comment on that field) — TopBranchesTable already renders both cases correctly today.
export const getAllTimeBranchPerformance = cache(async (restrictToBranchIds?: string[]): Promise<BranchComparisonRow[]> => {
  const branches = await prisma.branch.findMany({ where: { type: "branch", active: true, ...(restrictToBranchIds ? { id: { in: restrictToBranchIds } } : {}) }, orderBy: { sortOrder: "asc" } });
  const branchIds = branches.map((b) => b.id);

  const [allReports, allReceipts, unlinkedByBranch] = await Promise.all([
    prisma.dailyReport.findMany({ where: { branchId: { in: branchIds }, deletedAt: null }, include: { expenses: true } }),
    prisma.stockReceipt.findMany({ where: { branchId: { in: branchIds } }, select: { branchId: true, productId: true, quantity: true } }),
    orphanedBranchPaymentsByBranch(branchIds),
  ]);

  const reportsByBranch = new Map<string, typeof allReports>();
  for (const r of allReports) {
    const list = reportsByBranch.get(r.branchId);
    if (list) list.push(r); else reportsByBranch.set(r.branchId, [r]);
  }
  const receiptsByBranch = new Map<string, typeof allReceipts>();
  for (const rc of allReceipts) {
    const list = receiptsByBranch.get(rc.branchId);
    if (list) list.push(rc); else receiptsByBranch.set(rc.branchId, [rc]);
  }

  const rows: BranchComparisonRow[] = branches.map((b) => {
    const branchReports = reportsByBranch.get(b.id) ?? [];
    const unlinked = unlinkedByBranch.get(b.id) ?? { cdf: 0, usd: 0 };
    // Same "money sums count approved only, reportsSubmitted/lastReportStatus see every status"
    // split as getBranchComparison — see its own comment for why.
    const cur = sumRevenueAndExpenses(branchReports.filter((r) => r.status === "approved"));
    const revenueCdf = cur.revenueCdf + unlinked.cdf;
    const revenueUsd = cur.revenueUsd + unlinked.usd;
    const branchReceipts = receiptsByBranch.get(b.id) ?? [];
    const report = branchReports.length ? branchReports.reduce((latest, r) => (r.date > latest.date ? r : latest)) : null;

    return {
      id: b.id, name: b.name, manager: b.manager, color: b.color, rank: 0,
      revenueCdf, revenueUsd,
      // Reporting-only (2026-09-22 "Branch Expenses must be reporting-only") — shown for context,
      // never subtracted from profitCdf.
      expenseCdf: cur.expenseCdf, expenseUsd: cur.expenseUsd,
      profitCdf: revenueCdf,
      productsReceivedQty: branchReceipts.reduce((a, r) => a + r.quantity, 0),
      productsReceivedCount: new Set(branchReceipts.map((r) => r.productId)).size,
      reportsSubmitted: branchReports.length,
      lastReportStatus: report ? (report.status === "approved" ? "approved" : "pending") : "missing",
      reportCreatedAt: report?.createdAt ?? null,
      trendPct: 0, progressPct: 0, performanceScore: 0, badges: [],
      monthlyProfit: null,
    };
  });

  return rankAndScoreBranchRows(rows);
});

export type BranchMonthlyPerformanceRow = {
  branchId: string; branchName: string; branchColor: string;
  cashCdf: number; cashUsd: number;
  expenseCdf: number; expenseUsd: number;
  productsReceivedQty: number; productsDistributedQty: number;
  reportsSubmitted: number; expectedReports: number; completionPct: number;
  monthlyProfit: { amount: number; currency: string } | null;
  // The Branch Performance "Opening Balance" — the same Monthly Profit/Loss running chain
  // totalBalanceCdf/Usd belongs to, evaluated one month earlier (the previous month's Balance
  // After IS this month's Opening Balance). See getBranchOpeningPositionForMonthlyProfit.
  monthlyProfitOpeningCdf: number; monthlyProfitOpeningUsd: number;
  // Opening Balance + every submitted Monthly Profit result (signed, never clamped) from the
  // Opening Balance's effective month through this row's month — see getBranchTotalPosition.
  totalBalanceCdf: number; totalBalanceUsd: number;
  // ---- Management profit adjustments (2026-09-24), all from lib/profitAdjustmentMath.ts ----
  // Net BranchProfitAdjustment for THIS reporting month only (signed; a deduction is negative),
  // and how many live adjustment rows make it up (the UI flags repeats with this).
  adjustmentCdf: number; adjustmentUsd: number; adjustmentCount: number;
  // Adjusted Monthly Profit/Loss = Recorded (monthlyProfit, 0 if not yet recorded) + adjustment.
  // monthlyProfit itself is NEVER replaced by this — both are always shown.
  adjustedProfitCdf: number; adjustedProfitUsd: number;
  // The management chain (getBranchAdjustedTotalPosition): Opening = previous month's adjusted
  // Balance After; Balance After = that Opening + this month's Adjusted Profit/Loss. Equal to
  // monthlyProfitOpening*/totalBalance* whenever no adjustment exists anywhere in the chain.
  adjustedOpeningCdf: number; adjustedOpeningUsd: number;
  adjustedBalanceCdf: number; adjustedBalanceUsd: number;
  performanceScore: number; trendPct: number;
};

// Connects the manually-entered Monthly Branch Profit with the operational data this app
// already tracks — Daily Reports (cash, expenses), Product Distribution, and reports-submitted
// counts — for one calendar month, across every active branch. Almost entirely composition, not
// new queries: getBranchComparison(monthStart, monthEnd) already returns revenueCdf/Usd,
// expenseCdf/Usd, productsReceivedQty, reportsSubmitted, performanceScore, trendPct, AND
// monthlyProfit (that last field only populates for a whole-calendar-month range — see
// asWholeMonth above — which this call always is). productsDistributedQty comes from the same
// getDistributionVsReceivedByBranch already used by the Dashboard's Distributed-vs-Received
// chart. Profit itself is never computed — only read back from what an Administrator already
// entered. Deliberately does NOT mix in any Daily-Report-cash-derived opening/closing figure —
// see monthlyProfitOpeningCdf/Usd and totalBalanceCdf/Usd below, both purely Monthly-Profit-
// chain based, never Daily Report cash.
// `branchIds`, when given, narrows to just those branches — see lib/branchAccess.ts. The
// distribution-vs-received lookup below stays a full fetch (a Map keyed by branchId, only
// ever consulted for branches present in the already-narrowed comparisonRows), so nothing
// unauthorized reaches this function's return value.
export async function getBranchMonthlyPerformance(month: number, year: number, branchIds?: string[]): Promise<BranchMonthlyPerformanceRow[]> {
  // UTC-anchored — these feed getBranchComparison/getDistributionVsReceivedByBranch, both of
  // which compare against UTC-midnight-anchored business-date columns; local construction here
  // would shift the query boundary under a non-UTC ambient server timezone.
  const from = new Date(Date.UTC(year, month - 1, 1));
  const to = new Date(Date.UTC(year, month, 1));
  const expectedReports = new Date(Date.UTC(year, month, 0)).getUTCDate(); // days in month

  const [comparisonRows, distributionRows] = await Promise.all([
    getBranchComparison(from, to, branchIds),
    getDistributionVsReceivedByBranch(from, to),
  ]);
  // getDistributionVsReceivedByBranch filters out branches with zero distribution activity that
  // month — a missing map entry here correctly means 0 distributed, not a query gap.
  const distributedByBranch = new Map(distributionRows.map((r) => [r.branchId, r.distributedQty]));
  // Both running chains for every branch from THREE whole-set queries (openings, recorded
  // profits, adjustments) — never one query per branch — folded through the one canonical
  // foldMonthlyProfitChain that getBranchTotalPosition / getBranchAdjustedTotalPosition use, so a
  // row here equals what those single-branch functions return for the same branch/month.
  const ids = comparisonRows.map((r) => r.id);
  const prev = previousMonth(month, year);
  const [openings, profits, adjustments] = await Promise.all([
    prisma.branchOpeningBalance.findMany({ where: { branchId: { in: ids } } }),
    prisma.monthlyBranchProfit.findMany({ where: { branchId: { in: ids }, deletedAt: null }, select: { branchId: true, month: true, year: true, amount: true, currency: true } }),
    getProfitAdjustmentHistoryEntries(ids),
  ]);
  const openingByBranch = new Map(openings.map((o) => [o.branchId, o]));
  const profitsByBranch = new Map<string, MonthlyChainEntry[]>();
  for (const p of profits) profitsByBranch.set(p.branchId, [...(profitsByBranch.get(p.branchId) ?? []), p]);
  const adjustmentsByBranch = new Map<string, typeof adjustments>();
  for (const a of adjustments) adjustmentsByBranch.set(a.branchId, [...(adjustmentsByBranch.get(a.branchId) ?? []), a]);

  return comparisonRows.map((r) => {
    const opening = openingByBranch.get(r.id) ?? null;
    const recordedEntries = profitsByBranch.get(r.id) ?? [];
    const adjustmentEntries = adjustmentsByBranch.get(r.id) ?? [];
    const managementEntries = [...recordedEntries, ...adjustmentEntries];
    const recordedOpening = foldMonthlyProfitChain(opening, recordedEntries, prev.month, prev.year);
    const recordedBalance = foldMonthlyProfitChain(opening, recordedEntries, month, year);
    const adjustedOpening = foldMonthlyProfitChain(opening, managementEntries, prev.month, prev.year);
    const adjustedBalance = foldMonthlyProfitChain(opening, managementEntries, month, year);
    // This month's own adjustments only (month isolation) — the same rows the chain just folded.
    const thisMonth = adjustmentEntries.filter((a) => isForMonth(a, month, year));
    const adjustment = sumProfitAdjustments(thisMonth);
    const adjustedProfit = getAdjustedMonthlyProfit(r.monthlyProfit, adjustment);
    return {
      branchId: r.id, branchName: r.name, branchColor: r.color,
      cashCdf: r.revenueCdf, cashUsd: r.revenueUsd,
      expenseCdf: r.expenseCdf, expenseUsd: r.expenseUsd,
      productsReceivedQty: r.productsReceivedQty, productsDistributedQty: distributedByBranch.get(r.id) ?? 0,
      reportsSubmitted: r.reportsSubmitted, expectedReports,
      completionPct: expectedReports ? Math.round((r.reportsSubmitted / expectedReports) * 100) : 0,
      monthlyProfit: r.monthlyProfit,
      monthlyProfitOpeningCdf: recordedOpening.cdf, monthlyProfitOpeningUsd: recordedOpening.usd,
      totalBalanceCdf: recordedBalance.cdf, totalBalanceUsd: recordedBalance.usd,
      adjustmentCdf: adjustment.cdf, adjustmentUsd: adjustment.usd, adjustmentCount: thisMonth.length,
      adjustedProfitCdf: adjustedProfit.cdf, adjustedProfitUsd: adjustedProfit.usd,
      adjustedOpeningCdf: adjustedOpening.cdf, adjustedOpeningUsd: adjustedOpening.usd,
      adjustedBalanceCdf: adjustedBalance.cdf, adjustedBalanceUsd: adjustedBalance.usd,
      performanceScore: r.performanceScore, trendPct: r.trendPct,
    };
  });
}

// getBranchComparison already sorts descending by cash collected (CDF) and ranks accordingly,
// so rows[0] is the period's cash leader — this just attaches how far behind (or, for the
// leader, "0") each branch is, for the ranking panel's "percentage difference" column. Shared
// by the dashboard's initial server-rendered load and the /api/dashboard-data route so the
// figure is computed exactly once, the same way, everywhere it's shown.
export function withPctDiffVsTop<T extends { revenueCdf: number }>(rows: T[]): (T & { pctDiffVsTop: number })[] {
  const topCdf = rows[0]?.revenueCdf ?? 0;
  return rows.map((r) => ({ ...r, pctDiffVsTop: topCdf ? ((r.revenueCdf - topCdf) / topCdf) * 100 : 0 }));
}

// Nulls the two cash figures on each branch-comparison row for a caller who lacks "finance"
// view permission — used by the Dashboard's Branch Comparison panel (both the initial
// server-rendered load and /api/dashboard-data) so a restricted user never receives the real
// numbers in the response at all; the UI renders null as a masked placeholder instead of a "0"
// (which would misleadingly look like genuine zero revenue).
export function maskRevenue<T extends { revenueCdf: number; revenueUsd: number }>(rows: T[]): (Omit<T, "revenueCdf" | "revenueUsd"> & { revenueCdf: number | null; revenueUsd: number | null })[] {
  return rows.map((r) => ({ ...r, revenueCdf: null, revenueUsd: null }));
}


// ============================================================================
// CASH CALCULATION SERVICE — the single, canonical source for every cash figure
// shown anywhere in the app (dashboard cards, reports, exports). Nothing outside
// this block should independently re-derive Overall Cash Collected or Available
// Cash — always call these functions instead, so there is exactly one place that
// can ever be wrong.
//
// Two distinct figures, never to be confused:
//   - Overall Cash Collected Since System Started (getOverallCashCollected): a
//     pure, historical sum of approved Daily Report revenue. It ONLY grows, as
//     new reports are approved. Expenses, purchases, and supplier payments must
//     NEVER be subtracted from it, anywhere, under any circumstance.
//   - Available Cash (getAvailableCash): current spendable cash. Computed FROM
//     Overall Cash Collected, minus approved supplier payments, approved Branch
//     Payments, and approved expenses — this is the only figure money leaving
//     the business reduces.
// ============================================================================

// Approved Branch Payments that have NO Daily Report link, grouped per branch (2026-08-28 fix,
// extracted 2026-08-28 as the ONE shared calculation — see the "consistency across the system"
// requirement this satisfies). Every per-branch AND company-wide "approved cash collected"
// figure in this file goes through this one function, so none of them can ever disagree about
// which payments count as orphaned or double-count one that's actually already represented by a
// linked Daily Report: getOverallCashCollected/getCashCollectedInRange (company-wide, via
// orphanedBranchPaymentsTotal below), getBranchComparison (Dashboard's Branch Cash Collection
// chart + Top Performing Branches), and getBranchMetrics (/branches, /inventory) all call this
// directly instead of re-deriving their own "which payments are orphaned" logic.
//
// Two genuinely different reasons a payment ends up unlinked (see resolveBranchPaymentLink in
// lib/branchDailyLink.ts), and they need OPPOSITE treatment here:
//   1. A manual/other Daily Report already exists for that branch+date — that report's own
//      cashCdf/cashUsd (a human-entered figure) already represents what was collected that day.
//      Adding the payment's amount here too would silently blend an unrelated transaction into
//      someone's real, independently-typed report. Per resolveBranchPaymentLink's own comment,
//      this was always the deliberate design ("stays standalone... doesn't ALSO become part of
//      that day's reporting total") — left untouched.
//   2. No Daily Report exists for that branch+date at all — most commonly because the payment's
//      own auto-created report was later deleted (DailyReport.onDelete: SetNull unlinks the
//      payment rather than corrupting it — see BranchPayment.dailyReportId's schema comment).
//      Nothing else represents that day's collection, so this really was cash collected and
//      approved that never got counted anywhere — this is the actual bug being fixed. Included
//      here, once, directly.
// Distinguishing the two only needs currently-derivable state (does ANY report exist for that
// branch+date, regardless of ITS OWN status), never a stored flag — consistent with every other
// calculation in this file never caching what it can recompute. `branchIds` narrows the query
// (every per-branch caller already knows its own branch set); omitted means every branch.
// Exported (not just used internally by getOverallCashCollected/getCashCollectedInRange/
// getBranchComparison/getAllTimeBranchPerformance below) so any OTHER caller needing "cash
// collected, correctly including orphaned Branch Payments" — e.g. lib/goals.ts's Goal
// auto-tracking — can reuse this exact function instead of re-deriving its own, inevitably
// incomplete copy of the same logic.
export async function orphanedBranchPaymentsByBranch(branchIds?: string[], range?: { from: Date; to: Date }): Promise<Map<string, { cdf: number; usd: number }>> {
  const unlinked = await prisma.branchPayment.findMany({
    where: {
      status: "approved", dailyReportId: null,
      ...(branchIds ? { branchId: { in: branchIds } } : {}),
      ...(range ? { date: { gte: range.from, lt: range.to } } : {}),
    },
    select: { branchId: true, date: true, amountCdf: true, amountUsd: true },
  });
  const result = new Map<string, { cdf: number; usd: number }>();
  if (unlinked.length === 0) return result;
  // deletedAt: null — a soft-deleted report (see softDeleteReport) still occupies its
  // branchId+date slot (never hard-removed) but must never "occupy" this check: it's already
  // excluded from every cash-collected figure itself, so a payment this trashed report used to
  // link to (unlinked back to dailyReportId: null on the same delete) must still count here as
  // genuinely orphaned — without this filter, that already-approved payment's cash silently
  // vanishes from Available Cash/Cash Collected/Branch Comparison the moment its report is
  // trashed, the opposite failure mode from double-counting but just as real a violation of
  // "one source of truth."
  const existingReports = await prisma.dailyReport.findMany({
    where: { OR: unlinked.map((p) => ({ branchId: p.branchId, date: p.date })), deletedAt: null },
    select: { branchId: true, date: true },
  });
  const occupied = new Set(existingReports.map((r) => `${r.branchId}|${r.date.getTime()}`));
  for (const p of unlinked) {
    if (occupied.has(`${p.branchId}|${p.date.getTime()}`)) continue; // a manual/other report already represents this day
    const cur = result.get(p.branchId) ?? { cdf: 0, usd: 0 };
    cur.cdf += p.amountCdf; cur.usd += p.amountUsd;
    result.set(p.branchId, cur);
  }
  return result;
}

// Company-wide total — thin sum over the same shared per-branch calculation above, so this can
// never drift from what the per-branch figures (which must add up to it, per the "sum of
// branches equals the company-wide KPI" requirement) individually show.
async function getOrphanedBranchPaymentsTotal(range?: { from: Date; to: Date }): Promise<{ cdf: number; usd: number }> {
  const byBranch = await orphanedBranchPaymentsByBranch(undefined, range);
  let cdf = 0, usd = 0;
  for (const v of byBranch.values()) { cdf += v.cdf; usd += v.usd; }
  return { cdf, usd };
}

// All-time cash collected across every approved (locked) report on record, PLUS every approved
// Branch Payment that never got a chance to be represented by any Daily Report (see
// getOrphanedBranchPaymentsTotal) — the "Overall" half of the dashboard's cash card.
// Pending/missing reports don't count as collected yet, and soft-deleted reports are excluded
// like everywhere else.
export const getOverallCashCollected = cache(async (): Promise<{ cashCdf: number; cashUsd: number }> => {
  const [agg, orphaned] = await Promise.all([
    prisma.dailyReport.aggregate({
      where: { status: "approved", deletedAt: null },
      _sum: { cashCdf: true, cashUsd: true },
    }),
    getOrphanedBranchPaymentsTotal(),
  ]);
  return { cashCdf: (agg._sum.cashCdf ?? 0) + orphaned.cdf, cashUsd: (agg._sum.cashUsd ?? 0) + orphaned.usd };
});

// Same boundary as getOverallCashCollected (approved reports + orphaned Branch Payments), just
// scoped to an arbitrary [from,to) range instead of all-time — the Dashboard's "Cash Collected"
// KPI, which moves with the global date filter (unlike Available Cash, a running balance that
// never does).
// `restrictToBranchIds` (2026-09-23 "Dashboard permissions audit") — scopes both the reports and
// the orphaned-payment term to the caller's own branches (orphanedBranchPaymentsByBranch, the same
// per-branch calculation getBranchComparison already uses); undefined = company-wide, as before.
export async function getCashCollectedInRange(from: Date, to: Date, restrictToBranchIds?: string[]): Promise<{ cashCdf: number; cashUsd: number }> {
  const [agg, orphaned] = await Promise.all([
    prisma.dailyReport.aggregate({
      where: { status: "approved", deletedAt: null, date: { gte: from, lt: to }, ...(restrictToBranchIds ? { branchId: { in: restrictToBranchIds } } : {}) },
      _sum: { cashCdf: true, cashUsd: true },
    }),
    restrictToBranchIds
      ? orphanedBranchPaymentsByBranch(restrictToBranchIds, { from, to }).then((m) => { let cdf = 0, usd = 0; for (const v of m.values()) { cdf += v.cdf; usd += v.usd; } return { cdf, usd }; })
      : getOrphanedBranchPaymentsTotal({ from, to }),
  ]);
  return { cashCdf: (agg._sum.cashCdf ?? 0) + orphaned.cdf, cashUsd: (agg._sum.cashUsd ?? 0) + orphaned.usd };
}

// Range-scoped supplier payment total — approved SupplierPayments only, dated within [from,to).
// Used by Faraj AI's business context (lib/aiContext.ts) for "payments made this period"; never
// duplicates getSupplierPaymentSummary's all-time totals, this is a distinct, narrower window.
export async function getPaymentsMadeInRange(from: Date, to: Date): Promise<{ cdf: number; usd: number; count: number }> {
  const [agg, count] = await Promise.all([
    prisma.supplierPayment.aggregate({ where: { status: "approved", kind: "payment", date: { gte: from, lt: to } }, _sum: { amountCdf: true, amountUsd: true } }),
    prisma.supplierPayment.count({ where: { status: "approved", kind: "payment", date: { gte: from, lt: to } } }),
  ]);
  return { cdf: agg._sum.amountCdf ?? 0, usd: agg._sum.amountUsd ?? 0, count };
}

// Range-scoped Goods Settlement aggregate — no such reader existed before (only per-supplier
// balance folding in getSuppliersWithBalances/getSupplierPaymentSummary). Sums the settlement's
// own real amountCdf/amountUsd (2026-09-08 dual-currency redesign — each is the actual amount
// paid in that currency, not a converted equivalent), falling back to the legacy totalValue/
// currency reading for pre-redesign rows (amountCdf === amountUsd === 0, their column default).
// Approved only. Deliberately NOT cross-converted via exchangeRate here — this is a raw "how much
// was actually settled in each currency" total for Faraj AI context, not a balance-impact figure.
export async function getGoodsSettlementsSummary(from: Date, to: Date): Promise<{ count: number; totalCdf: number; totalUsd: number; supplierNames: string[] }> {
  const rows = await prisma.supplierGoodsSettlement.findMany({
    where: { status: "approved", date: { gte: from, lt: to } },
    select: { totalValue: true, currency: true, amountCdf: true, amountUsd: true, supplier: { select: { name: true } } },
  });
  let totalCdf = 0, totalUsd = 0;
  const suppliers = new Set<string>();
  for (const r of rows) {
    if (r.amountCdf === 0 && r.amountUsd === 0) {
      if (r.currency === "USD") totalUsd += r.totalValue; else totalCdf += r.totalValue;
    } else {
      totalCdf += r.amountCdf;
      totalUsd += r.amountUsd;
    }
    suppliers.add(r.supplier.name);
  }
  return { count: rows.length, totalCdf, totalUsd, supplierNames: [...suppliers] };
}

// The equivalent-length period immediately preceding [from,to) — same "compare against the
// prior period of the same length" convention already used for each branch's trendPct in
// getBranchComparison, applied here to whole-company KPI cards.
export function previousPeriod(from: Date, to: Date): { from: Date; to: Date } {
  const lengthMs = to.getTime() - from.getTime();
  return { from: new Date(from.getTime() - lengthMs), to: from };
}

// Buckets rows with a `date` field into a 7-length array (oldest -> newest) covering
// [start, start+7 days) — the shared grouping helper behind every KPI sparkline, so "recent
// trend" means the same trailing calendar window everywhere on the Dashboard.
export function bucketByDay<T extends { date: Date }>(rows: T[], start: Date, valueOf: (r: T) => number): number[] {
  const byDay = new Map<number, number>();
  for (const r of rows) {
    const key = dayStart(r.date).getTime();
    byDay.set(key, (byDay.get(key) ?? 0) + valueOf(r));
  }
  const series: number[] = [];
  for (let i = 0; i < 7; i++) series.push(byDay.get(addDays(start, i).getTime()) ?? 0);
  return series;
}

// The trailing 7 calendar days ending today (inclusive) — the one fixed window every KPI
// sparkline reads from, independent of whatever range the main dashboard filter is set to (a
// sparkline is a "recent history" glance, not a resample of an arbitrary custom range).
export async function trailingWeekRange(): Promise<{ start: Date; end: Date }> {
  const today = startOfToday(await getConfiguredTimezone());
  return { start: addDays(today, -6), end: addDays(today, 1) };
}

// 7-day trailing daily series of approved cash collected, per currency — the Cash Collected
// KPI's two sparklines (CDF and USD are two separate cards with two separate trends, never
// combined into one number — same convention as everywhere else in this app).
export async function getCashCollectedSeries(restrictToBranchIds?: string[]): Promise<{ cdf: number[]; usd: number[] }> {
  const { start, end } = await trailingWeekRange();
  const reports = await prisma.dailyReport.findMany({
    where: { status: "approved", deletedAt: null, date: { gte: start, lt: end }, ...(restrictToBranchIds ? { branchId: { in: restrictToBranchIds } } : {}) },
    select: { date: true, cashCdf: true, cashUsd: true },
  });
  return { cdf: bucketByDay(reports, start, (r) => r.cashCdf), usd: bucketByDay(reports, start, (r) => r.cashUsd) };
}

export type BranchDetail = {
  id: string; name: string; manager: string; color: string; notes: string;
  status: "approved" | "pending" | "missing";
  revenueCdf: number; revenueUsd: number;
  expenseCdf: number; expenseUsd: number;
  profitCdf: number;
  productsReceivedQty: number;
  inventoryWeeklyUsd: number | null;
  inventoryMonthlyUsd: number | null;
  weekly: { revenueCdf: number; expenseCdf: number; profitCdf: number };
  monthly: { revenueCdf: number; expenseCdf: number; profitCdf: number };
  lastReportAt: Date | null;
  history: { label: string; revenueCdf: number }[];
  activity: { id: string; action: string; entity: string; detail: string; userName: string; createdAt: Date }[];
};

// Full drill-down for one branch, fetched on demand when the admin opens a branch's detail
// drawer from the dashboard's compact ranking cards (deliberately not prefetched for every
// branch — the ranking cards only need 4 numbers each, this is a lot more work per branch).
export async function getBranchDetail(branchId: string): Promise<BranchDetail | null> {
  const branch = await prisma.branch.findUnique({ where: { id: branchId } });
  if (!branch) return null;

  const today = startOfToday(await getConfiguredTimezone());
  // Independent of each other — run in parallel instead of two sequential round-trips.
  const [todayReport, lastReport] = await Promise.all([
    prisma.dailyReport.findUnique({ where: { branchId_date: { branchId, date: today }, deletedAt: null }, include: { expenses: true } }),
    prisma.dailyReport.findFirst({ where: { branchId, deletedAt: null }, orderBy: { date: "desc" } }),
  ]);
  // "Today" money is gated to approved only, same "confirmed money" boundary getBranchMetrics
  // (the ranking cards this drawer opens FROM) already uses — status above still reflects the
  // report's own submission state regardless of approval, only these figures are gated.
  const approvedTodayReport = todayReport?.status === "approved" ? todayReport : null;
  const exp = approvedTodayReport ? sumExpenses(approvedTodayReport.expenses) : { cdf: 0, usd: 0 };
  const orphanToday = (await orphanedBranchPaymentsByBranch([branchId], { from: today, to: addDays(today, 1) })).get(branchId) ?? { cdf: 0, usd: 0 };
  const todayRevenueCdf = (approvedTodayReport?.cashCdf ?? 0) + orphanToday.cdf;
  const todayRevenueUsd = (approvedTodayReport?.cashUsd ?? 0) + orphanToday.usd;

  const receipts = await prisma.stockReceipt.findMany({ where: { branchId, date: { gte: today, lt: addDays(today, 1) } } });

  const monthStart = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
  // Each of these 4 is independent of the others — run in parallel.
  const [weeklyRange, monthlyRange, weeklyVal, monthlyVal] = await Promise.all([
    branchRevenueBetween(branchId, addDays(today, -6), addDays(today, 1)),
    branchRevenueBetween(branchId, monthStart, addDays(today, 1)),
    prisma.inventoryValuation.findFirst({ where: { branchId, periodType: "weekly" }, orderBy: { periodEnding: "desc" } }),
    prisma.inventoryValuation.findFirst({ where: { branchId, periodType: "monthly" }, orderBy: { periodEnding: "desc" } }),
  ]);

  const history: { label: string; revenueCdf: number }[] = [];
  for (let i = 6; i >= 0; i--) {
    const d = addDays(today, -i);
    const r = await branchRevenueBetween(branchId, d, addDays(d, 1));
    history.push({ label: WEEKDAY_ABBR[d.getUTCDay()], revenueCdf: r.revenueCdf });
  }

  const activityRows = await prisma.auditLog.findMany({ where: { branchName: branch.name }, orderBy: { createdAt: "desc" }, take: 8, include: { user: true } });

  return {
    id: branch.id, name: branch.name, manager: branch.manager, color: branch.color, notes: branch.notes,
    status: todayReport ? (todayReport.status === "approved" ? "approved" : "pending") : "missing",
    revenueCdf: todayRevenueCdf, revenueUsd: todayRevenueUsd,
    // Reporting-only (2026-09-22 "Branch Expenses must be reporting-only") — shown for context,
    // never subtracted from profitCdf.
    expenseCdf: exp.cdf, expenseUsd: exp.usd,
    profitCdf: todayRevenueCdf,
    productsReceivedQty: receipts.reduce((a, r) => a + r.quantity, 0),
    inventoryWeeklyUsd: weeklyVal?.valueUsd ?? null,
    inventoryMonthlyUsd: monthlyVal?.valueUsd ?? null,
    weekly: { revenueCdf: weeklyRange.revenueCdf, expenseCdf: weeklyRange.expenseCdf, profitCdf: weeklyRange.revenueCdf },
    monthly: { revenueCdf: monthlyRange.revenueCdf, expenseCdf: monthlyRange.expenseCdf, profitCdf: monthlyRange.revenueCdf },
    lastReportAt: lastReport?.createdAt ?? null,
    history,
    activity: activityRows.map((a) => ({ id: a.id, action: a.action, entity: a.entity, detail: a.detail, userName: a.user?.name ?? "System", createdAt: a.createdAt })),
  };
}

// ---- Suppliers ----

// A plain per-currency sum with NO cross-currency conversion — correct only for domains that are
// genuinely single-currency-only by design (Expense/CompanyExpense totals). Supplier Purchases
// used to fold through here too, which was the root cause of a purchase never touching Supplier
// Outstanding's OTHER currency — see settlePurchases below, the dedicated cross-currency fold
// Purchases use instead now.
export function sumByCurrency(rows: { amount?: number; totalAmount?: number; currency: string }[]): { cdf: number; usd: number } {
  let cdf = 0, usd = 0;
  for (const r of rows) {
    const v = r.amount ?? r.totalAmount ?? 0;
    if (r.currency === "USD") usd += v; else cdf += v;
  }
  return { cdf, usd };
}

// SupplierPayment rows carry both currencies at once (see schema comment) rather than a single
// amount+currency pair, so they sum differently from purchases/expenses above — each payment's
// two fields are independent and simply added into their own running total, never converted.
// This is the raw cash total (what actually left Available CDF/USD Cash) — used for Available
// Cash accounting (getSupplierPaymentsTotal), which never cares which of the supplier's own
// balances a payment was meant to settle. For THAT, see settleSupplierPayments below.
function sumPayments(rows: { amountCdf: number; amountUsd: number }[]): { cdf: number; usd: number } {
  let cdf = 0, usd = 0;
  for (const r of rows) { cdf += r.amountCdf; usd += r.amountUsd; }
  return { cdf, usd };
}

// How much of a supplier's OWN Balance CDF / Balance USD a set of payments settled — distinct
// from sumPayments above (which just totals cash out, regardless of which balance it paid down).
// Per payment: usdSettlesCdf/cdfSettlesUsd both false (default — every payment before these
// fields existed) settles each currency against its own balance, unconverted, exactly like
// sumPayments. usdSettlesCdf (only) converts the USD portion via the payment's own stored
// exchangeRate and applies the result to Balance CDF instead (Balance USD untouched); cdfSettlesUsd
// (only) is the reverse. Both true together (2026-09-06) is the current, only-user-facing payment
// model — see applyCurrencySettlementDirection's own "both" direction comment: amountCdf and
// amountUsd are both real portions of the SAME payment, each also converting into the other
// currency, so both balances move. This reuses the two existing booleans rather than adding a
// third field — "both true" was never a legitimate state before this (mutually exclusive was
// enforced in createSupplierPayment/updateSupplierPayment), so no existing historical row is
// reinterpreted.
export function settleSupplierPayments(rows: { amountCdf: number; amountUsd: number; usdSettlesCdf: boolean; cdfSettlesUsd: boolean; exchangeRate: number | null }[]): { cdf: number; usd: number } {
  let cdf = 0, usd = 0;
  for (const r of rows) {
    // Shared math with Branch Payment's own settlement (see foldBranchGoodsBalance below) — the
    // exact same applyCurrencySettlementDirection, just derived from two booleans here instead of
    // Branch Payment's single settlementDirection string.
    const direction = r.usdSettlesCdf && r.cdfSettlesUsd ? "both" : r.usdSettlesCdf ? "usd_to_cdf" : r.cdfSettlesUsd ? "cdf_to_usd" : "none";
    const applied = applyCurrencySettlementDirection(r.amountCdf, r.amountUsd, direction, r.exchangeRate);
    cdf += applied.cdf;
    usd += applied.usd;
  }
  return { cdf, usd };
}

// THE canonical "opening − purchases + payments + goods settlements = outstanding" composition —
// mirrors foldBranchGoodsBalance's own "opening − dispatched + paid" shape exactly (2026-09-07
// sign fix — see this function's own history: it used to ADD purchased and SUBTRACT paid/settled,
// which was backward under the confirmed convention below). Every supplier-balance function below
// (getSuppliersWithBalances, getSupplierBalanceOnly, getSupplierPaymentSummary, getSupplierDetail)
// calls this instead of re-deriving the formula, so they can never disagree.
//
// SIGN CONVENTION (confirmed 2026-09-07): NEGATIVE = NAMDAI = Faraj owes the supplier. POSITIVE =
// ANANDAI = the supplier owes Faraj / credit in our favor. Zero = fully settled. A purchase/goods
// receipt increases what we owe (moves the balance negative — SUBTRACTED here, exactly like a
// Branch Dispatch deepens that branch's debt); a payment or goods settlement reduces what we owe,
// so it moves the balance toward/through zero — ADDED here, regardless of the balance's current
// sign (paying a supplier we're already in credit with pushes the balance further positive, which
// is correct: more cash sent to them can only ever move the balance in their favor, never make us
// owe more). This mirrors the already-correct, protected foldBranchGoodsBalance's own direction —
// never re-derive a different formula for Supplier than the one proven correct for Branch.
//
// Purchases/payments/settlements dated BEFORE the opening balance's effectiveDate are excluded —
// they're assumed already included in that opening figure (same convention as
// BranchOpeningBalance; a supplier with no opening balance row has no such cutoff, so its full
// history counts exactly as it always has). The opening balance's OWN stored value is read as-is,
// coefficient +1, unchanged by this fix — it is never reinterpreted or renegated; it already
// carries whatever sign the person who entered it intended under this exact convention.
// `settlements` must already be filtered to approved-only by the caller, same convention as
// `payments` (only approved rows reduce the balance; draft/submitted/rejected/cancelled don't).
// Goods Settlement's dual-currency reduction (2026-09-08 redesign — mirrors
// settleSupplierPayments' own "both" treatment of amountCdf/amountUsd exactly, not a second
// formula). amountCdf/amountUsd are the settlement's REAL, independently-entered amounts (a
// settlement can genuinely carry both at once, e.g. $350 + 1,450,000 CDF, neither a converted
// equivalent of the other) — always folded via "both", so each also cross-converts into the
// other currency through the shared rate. Every settlement created BEFORE this redesign has
// amountCdf/amountUsd at their column default of 0 (see the schema's own migration comment) —
// for exactly those legacy rows this falls back to the ORIGINAL single-currency+totalValue
// reading (passed through the same "both" formula as amountCdf OR amountUsd, whichever matches
// the settlement's own currency, with the other forced to 0), so no historical row needs
// rewriting and its balance effect never changes. Degrades to single-currency-only whenever
// exchangeRate is null (never fabricates one).
function settleGoodsSettlements(rows: { totalValue: number; currency: string; amountCdf: number; amountUsd: number; exchangeRate: number | null }[]): { cdf: number; usd: number } {
  let cdf = 0, usd = 0;
  for (const s of rows) {
    const isLegacyRow = s.amountCdf === 0 && s.amountUsd === 0;
    const amountCdf = isLegacyRow ? (s.currency === "CDF" ? s.totalValue : 0) : s.amountCdf;
    const amountUsd = isLegacyRow ? (s.currency === "USD" ? s.totalValue : 0) : s.amountUsd;
    const applied = applyCurrencySettlementDirection(amountCdf, amountUsd, "both", s.exchangeRate);
    cdf += applied.cdf;
    usd += applied.usd;
  }
  return { cdf, usd };
}

// Purchase's cross-currency reduction (2026-09-09) — mirrors settleGoodsSettlements'/
// settleSupplierPayments' own "both" treatment exactly, never a second formula. A purchase
// carries ONE real native amount (totalAmount/currency — SupplierPurchase has no separate
// amountCdf/amountUsd fields, unlike Payment/GoodsSettlement), so it's passed through
// applyCurrencySettlementDirection's "both" formula as amountCdf OR amountUsd (whichever matches
// its own currency) with the other forced to 0 — the exact same treatment foldBranchGoodsBalance
// already gives a Branch Goods Dispatch's own single-currency totalValue. Degrades to the
// original single-currency-only behavior whenever exchangeRate is null (every historical
// purchase recorded with no rate, and any new one where none was entered) — never fabricates one.
// Previously this used the generic sumByCurrency helper (still used for CompanyExpense
// totals, which genuinely stay single-currency by design) — that silently dropped a purchase's
// cross-currency effect entirely, the root cause of a USD purchase never touching Supplier
// Outstanding CDF (and vice versa).
function settlePurchases(rows: { totalAmount: number; currency: string; exchangeRate: number | null }[]): { cdf: number; usd: number } {
  let cdf = 0, usd = 0;
  for (const p of rows) {
    const applied = applyCurrencySettlementDirection(p.currency === "CDF" ? p.totalAmount : 0, p.currency === "USD" ? p.totalAmount : 0, "both", p.exchangeRate);
    cdf += applied.cdf;
    usd += applied.usd;
  }
  return { cdf, usd };
}

// Plain sum of an already-computed list of per-entity balances (each entity's own balanceCdf/
// balanceUsd, from whichever canonical fold produced it — foldOpeningBalance/
// foldBranchGoodsBalance/foldCustomerBalance/foldDeclarerBalance) into one dashboard-level total.
// Never a formula of its own — the composition layer (ManagementSummary/DashboardOverview) uses
// this identical reduce for Suppliers/Branches/Customers/Declarers instead of each re-typing it.
export function sumBalances<T extends { balanceCdf: number; balanceUsd: number }>(rows: T[]): { cdf: number; usd: number } {
  return rows.reduce((a, r) => ({ cdf: a.cdf + r.balanceCdf, usd: a.usd + r.balanceUsd }), { cdf: 0, usd: 0 });
}

export function foldOpeningBalance(
  purchases: { totalAmount: number; currency: string; exchangeRate?: number | null; date: Date }[],
  // `kind` is deliberately REQUIRED (not `?:`): a SupplierPayment row is either a payment (+) or a
  // Receive Cash (−), and a caller that forgot to select it would silently fold cash received as
  // if it had been paid out. Making it required turns that mistake into a compile error.
  payments: { amountCdf: number; amountUsd: number; usdSettlesCdf: boolean; cdfSettlesUsd: boolean; exchangeRate: number | null; date: Date; kind: string | null }[],
  settlements: { totalValue: number; currency: string; amountCdf?: number; amountUsd?: number; exchangeRate?: number | null; date: Date }[],
  opening: { amountCdf: number; amountUsd: number; effectiveDate: Date } | null,
): { balanceCdf: number; balanceUsd: number; paidCdf: number; paidUsd: number; purchasedCdf: number; purchasedUsd: number; settledCdf: number; settledUsd: number; receivedCdf: number; receivedUsd: number; unconvertedCdf: number; unconvertedUsd: number } {
  const relevantPurchases = eligibleSinceOpening(purchases, opening);
  const relevantPayments = eligibleSinceOpening(payments, opening);
  const relevantSettlements = eligibleSinceOpening(settlements, opening);
  const purchased = settlePurchases(relevantPurchases.map((p) => ({ totalAmount: p.totalAmount, currency: p.currency, exchangeRate: p.exchangeRate ?? null })));
  // THE Supplier account convention (2026-09-21 "fix transaction direction") — signed balance,
  // negative = Faraj owes the supplier, positive = the supplier owes Faraj:
  //   Purchases = −   Payment = +   Receive Cash = −   Goods Settlement = +
  // e.g. 0 − 10,000,000 + 3,000,000 − 2,000,000 + 1,000,000 = −8,000,000.
  // Receive Cash (kind "receive_cash") is the supplier handing cash TO Faraj, so it moves the
  // account the same way a purchase does. `paid` is genuine payments only.
  // The sign itself comes from supplierPaymentAccountSign (lib/accountSigns.ts) — the one place it is defined.
  const paid = settleSupplierPayments(relevantPayments.filter((p) => !isSupplierReceiveCash(p.kind)));
  const received = settleSupplierPayments(relevantPayments.filter((p) => isSupplierReceiveCash(p.kind)));
  const paidSign = supplierPaymentAccountSign("payment"), receivedSign = supplierPaymentAccountSign(SUPPLIER_RECEIVE_CASH);
  const purchaseSign = supplierPurchaseAccountSign(), settlementSign = supplierGoodsSettlementAccountSign();
  const settled = settleGoodsSettlements(relevantSettlements.map((s) => ({ totalValue: s.totalValue, currency: s.currency, amountCdf: s.amountCdf ?? 0, amountUsd: s.amountUsd ?? 0, exchangeRate: s.exchangeRate ?? null })));
  // unconvertedCdf/Usd (2026-10-01): the signed part of balanceCdf with no USD counterpart (and
  // vice versa) — the opening balance (it carries no rate) plus every row whose own stored rate is
  // missing, through the SAME direction rules the sums above used (sumUnconverted). Reported, never
  // estimated with another rate.
  const unconverted = sumUnconverted([
    ...relevantPurchases.map((p) => ({ amountCdf: p.currency === "CDF" ? p.totalAmount : 0, amountUsd: p.currency === "USD" ? p.totalAmount : 0, direction: "both" as const, rate: p.exchangeRate ?? null, sign: purchaseSign })),
    ...relevantPayments.map((p) => ({ amountCdf: p.amountCdf, amountUsd: p.amountUsd, direction: paymentSettlementDirection(p), rate: p.exchangeRate, sign: isSupplierReceiveCash(p.kind) ? receivedSign : paidSign })),
    ...relevantSettlements.map((s) => {
      const legacy = (s.amountCdf ?? 0) === 0 && (s.amountUsd ?? 0) === 0;
      return { amountCdf: legacy ? (s.currency === "CDF" ? s.totalValue : 0) : (s.amountCdf ?? 0), amountUsd: legacy ? (s.currency === "USD" ? s.totalValue : 0) : (s.amountUsd ?? 0), direction: "both" as const, rate: s.exchangeRate ?? null, sign: settlementSign };
    }),
  ]);
  return {
    balanceCdf: (opening?.amountCdf ?? 0) + purchaseSign * purchased.cdf + paidSign * paid.cdf + receivedSign * received.cdf + settlementSign * settled.cdf,
    balanceUsd: (opening?.amountUsd ?? 0) + purchaseSign * purchased.usd + paidSign * paid.usd + receivedSign * received.usd + settlementSign * settled.usd,
    paidCdf: paid.cdf, paidUsd: paid.usd,
    receivedCdf: received.cdf, receivedUsd: received.usd,
    purchasedCdf: purchased.cdf, purchasedUsd: purchased.usd,
    settledCdf: settled.cdf, settledUsd: settled.usd,
    unconvertedCdf: (opening?.amountCdf ?? 0) + unconverted.cdf, unconvertedUsd: (opening?.amountUsd ?? 0) + unconverted.usd,
  };
}

// lastPurchaseAt/openingEffectiveDate are "YYYY-MM-DD" strings, never Date — this crosses into
// SuppliersTable/SupplierRowActions/SupplierDetailModal ("use client") via getSuppliersWithBalances,
// and a raw Date re-formatted in the viewer's own browser can shift by a day depending on the
// browser's timezone (see lib/format.ts's fmtDate comment).
export type SupplierBalance = {
  id: string; name: string; company: string; contactPerson: string; phone: string; status: string; notes: string;
  balanceCdf: number; balanceUsd: number; paidCdf: number; paidUsd: number; lastPurchaseAt: string | null;
  openingCdf: number; openingUsd: number; openingEffectiveDate: string | null; openingNote: string;
  // True lifetime purchase totals (never includes the opening balance) — needed by reports that
  // show Opening + Purchases − Payments − Goods Settlements = Outstanding as 5 distinct figures.
  // Do not reverse-derive "purchases" as balance + paid once an opening balance exists — that
  // would silently fold the opening amount back into "purchases", which it isn't.
  purchasedCdf: number; purchasedUsd: number;
  // Goods physically taken by the supplier instead of being paid cash — reduces the balance the
  // same as a cash payment does, but is its own figure, never merged into paidCdf/paidUsd (a
  // report that shows Cash Payments alone must not silently include goods settlements in it).
  settledCdf: number; settledUsd: number;
  // The signed part of balanceCdf that has no counterpart in balanceUsd (and vice versa): the
  // opening balance plus every row with no stored exchange rate — see foldOpeningBalance.
  unconvertedCdf: number; unconvertedUsd: number;
};

// The exact field set foldOpeningBalance's own args need, nothing more (mirrors
// getSupplierBalanceOnly's own lean selects) — shared by every bulk caller below. Previously
// these two functions used a bare `include: { purchases: true, payments: true,
// goodsSettlements: true }` with no select, pulling every column (including SupplierPurchase's
// base64 `attachment` and free-text `notes`) for EVERY purchase/payment/settlement of EVERY
// supplier, all-time, on every Dashboard load, just to sum a handful of numeric fields — the
// worst-scaling query in the app as purchase history/attachments grow. `status` is selected here
// (unlike getSupplierBalanceOnly's versions, which already filter to status:"approved" in the
// `where` clause) because these two callers need every status to compute lastPaymentAt/
// avgPaymentDays over approved rows specifically while still counting purchases regardless.
const SUPPLIER_PURCHASE_BULK_FOLD_SELECT = { totalAmount: true, currency: true, exchangeRate: true, date: true } as const;
const SUPPLIER_PAYMENT_BULK_FOLD_SELECT = { amountCdf: true, amountUsd: true, usdSettlesCdf: true, cdfSettlesUsd: true, exchangeRate: true, date: true, status: true, kind: true } as const;
const SUPPLIER_GOODS_SETTLEMENT_BULK_FOLD_SELECT = { totalValue: true, currency: true, amountCdf: true, amountUsd: true, exchangeRate: true, date: true, status: true } as const;

export async function getSuppliersWithBalances(): Promise<SupplierBalance[]> {
  const suppliers = await prisma.supplier.findMany({
    orderBy: { name: "asc" },
    select: {
      id: true, name: true, company: true, contactPerson: true, phone: true, status: true, notes: true,
      // A voided purchase (see voidSupplierPurchase) is excluded here — its financial effect is
      // reversed, not just its record hidden; the row itself stays in the database untouched.
      purchases: { where: { voidedAt: null }, select: SUPPLIER_PURCHASE_BULK_FOLD_SELECT },
      payments: { select: SUPPLIER_PAYMENT_BULK_FOLD_SELECT },
      goodsSettlements: { select: SUPPLIER_GOODS_SETTLEMENT_BULK_FOLD_SELECT },
      openingBalance: true,
    },
  });
  // LIVE = a balance closing on today's business day: an opening counts only once in force by
  // the end of today (openingAmountsAsOf with businessDayEndNow) — the same rule every "as of"
  // balance, ranged balance and statement applies (2026-10-01 "Final accounting consistency").
  const liveEnd = await businessDayEndNow();
  return suppliers.map((s) => {
    // Only approved payments/settlements reduce the balance — draft/submitted/rejected/cancelled
    // rows don't count until approved.
    const { balanceCdf, balanceUsd, paidCdf, paidUsd, purchasedCdf, purchasedUsd, settledCdf, settledUsd, unconvertedCdf, unconvertedUsd } = foldOpeningBalance(
      s.purchases, s.payments.filter((p) => p.status === "approved"), s.goodsSettlements.filter((g) => g.status === "approved"), openingAmountsAsOf(s.openingBalance, liveEnd),
    );
    const lastPurchase = s.purchases.reduce<Date | null>((latest, p) => (!latest || p.date > latest ? p.date : latest), null);
    return {
      id: s.id, name: s.name, company: s.company, contactPerson: s.contactPerson, phone: s.phone, status: s.status, notes: s.notes,
      balanceCdf, balanceUsd, paidCdf, paidUsd, purchasedCdf, purchasedUsd, settledCdf, settledUsd, unconvertedCdf, unconvertedUsd,
      lastPurchaseAt: lastPurchase ? fmtDateInput(lastPurchase) : null,
      openingCdf: s.openingBalance?.amountCdf ?? 0, openingUsd: s.openingBalance?.amountUsd ?? 0,
      openingEffectiveDate: s.openingBalance?.effectiveDate ? fmtDateInput(s.openingBalance.effectiveDate) : null, openingNote: s.openingBalance?.notes ?? "",
    };
  });
}

// Historical point-in-time supplier balance — "what was Congo Trading's balance on August 15?"
// (Faraj AI). Reuses the exact same canonical foldOpeningBalance formula as getSuppliersWithBalances
// above (never a second formula); the only difference is that purchases/payments/settlements dated
// on-or-after `asOf` are excluded before folding, so the result is the balance as it stood at the
// end of `asOf`, not today's live balance. Mirrors getBranchesWithGoodsBalances' own `range`
// parameter (below) — same "fetch once, filter by date, fold locally" shape, just supplier-side.
export async function getSupplierBalancesAsOf(asOf: Date, supplierIds?: string[]): Promise<SupplierBalance[]> {
  const suppliers = await prisma.supplier.findMany({
    where: supplierIds ? { id: { in: supplierIds } } : undefined,
    orderBy: { name: "asc" },
    include: { purchases: { where: { voidedAt: null } }, payments: true, goodsSettlements: true, openingBalance: true },
  });
  return suppliers.map((s) => {
    // The opening balance counts only once in force by `asOf` (openingAmountsAsOf) — a balance as
    // at a date before its effective date has no recorded opening yet; rows before the effective
    // date stay excluded either way.
    const { balanceCdf, balanceUsd, paidCdf, paidUsd, purchasedCdf, purchasedUsd, settledCdf, settledUsd, unconvertedCdf, unconvertedUsd } = foldOpeningBalance(
      s.purchases.filter((p) => p.date < asOf),
      s.payments.filter((p) => p.status === "approved" && p.date < asOf),
      s.goodsSettlements.filter((g) => g.status === "approved" && g.date < asOf),
      openingAmountsAsOf(s.openingBalance, asOf),
    );
    return {
      id: s.id, name: s.name, company: s.company, contactPerson: s.contactPerson, phone: s.phone, status: s.status, notes: s.notes,
      balanceCdf, balanceUsd, paidCdf, paidUsd, purchasedCdf, purchasedUsd, settledCdf, settledUsd, unconvertedCdf, unconvertedUsd,
      lastPurchaseAt: (() => {
        const d = s.purchases.filter((p) => p.date < asOf).reduce<Date | null>((latest, p) => (!latest || p.date > latest ? p.date : latest), null);
        return d ? fmtDateInput(d) : null;
      })(),
      openingCdf: s.openingBalance?.amountCdf ?? 0, openingUsd: s.openingBalance?.amountUsd ?? 0,
      openingEffectiveDate: s.openingBalance?.effectiveDate ? fmtDateInput(s.openingBalance.effectiveDate) : null, openingNote: s.openingBalance?.notes ?? "",
    };
  });
}

// Lean, single-supplier version of getSuppliersWithBalances — fetches only the
// currency/status/amount columns needed for the balance math, not the full purchase-line/goods-
// receipt detail getSupplierDetail loads. Used by the Pay Supplier form's live "current balance"
// display and by approveSupplierPayment's audit log (before/after figures, re-read inside its
// advisory lock via the `client` param — see LOCK.SUPPLIER_BALANCE in lib/txRetry.ts). A payment
// is never blocked or clamped for exceeding this balance — overpaying (or paying while already in
// credit) is valid and simply produces a more positive balanceCdf/balanceUsd (negative = Faraj
// owes the supplier, positive = the supplier owes Faraj — see foldOpeningBalance's own
// sign-convention comment; a payment always ADDS, moving the balance toward/through/past zero).
export async function getSupplierBalanceOnly(supplierId: string, client: PrismaOrTx = prisma): Promise<{ balanceCdf: number; balanceUsd: number }> {
  const [purchases, payments, settlements, opening] = await Promise.all([
    client.supplierPurchase.findMany({ where: { supplierId, voidedAt: null }, select: { totalAmount: true, currency: true, exchangeRate: true, date: true } }),
    client.supplierPayment.findMany({ where: { supplierId, status: "approved" }, select: { amountCdf: true, amountUsd: true, usdSettlesCdf: true, cdfSettlesUsd: true, exchangeRate: true, date: true, kind: true } }),
    client.supplierGoodsSettlement.findMany({ where: { supplierId, status: "approved" }, select: { totalValue: true, currency: true, amountCdf: true, amountUsd: true, exchangeRate: true, date: true } }),
    client.supplierOpeningBalance.findUnique({ where: { supplierId } }),
  ]);
  const { balanceCdf, balanceUsd } = foldOpeningBalance(purchases, payments, settlements, openingAmountsAsOf(opening, await businessDayEndNow()));
  return { balanceCdf, balanceUsd };
}

// The single categorization rule behind the Dashboard's Supplier Payment Summary widget AND the
// Suppliers page's payment-status filter — defined once here so the two can never disagree
// about which bucket a given supplier falls into (clicking a widget row opens that exact
// supplier; the filter lets a user browse a whole bucket the same way).
// "Paid" = no outstanding balance in either currency. "Unpaid" = has a balance and has never
// paid or settled anything (ever, all-time — paidCdf/paidUsd/settledCdf/settledUsd are running
// totals). "Partial" = everything else (has an outstanding balance but has paid or settled
// something toward it in the past) — a goods settlement counts exactly like a cash payment here,
// since both reduce the same balance.
export type SupplierPaymentStatus = "paid" | "partial" | "unpaid";

export function supplierPaymentStatus(s: Pick<SupplierBalance, "balanceCdf" | "balanceUsd" | "paidCdf" | "paidUsd"> & Partial<Pick<SupplierBalance, "settledCdf" | "settledUsd">>): SupplierPaymentStatus {
  // "No outstanding balance" now means balance >= 0 in both currencies (zero, or a positive
  // credit) — negative means we still owe (see foldOpeningBalance's own sign-convention comment).
  if (s.balanceCdf >= 0 && s.balanceUsd >= 0) return "paid";
  if (s.paidCdf <= 0 && s.paidUsd <= 0 && (s.settledCdf ?? 0) <= 0 && (s.settledUsd ?? 0) <= 0) return "unpaid";
  return "partial";
}

export type SupplierPaymentSummaryRow = {
  id: string; name: string;
  totalPurchaseCdf: number; totalPurchaseUsd: number;
  totalPaidCdf: number; totalPaidUsd: number;
  balanceCdf: number; balanceUsd: number;
  status: SupplierPaymentStatus;
  purchaseCount: number;
  lastPurchaseAt: Date | null;
  lastPaymentAt: Date | null;
  // Average days between a purchase and the supplier's next approved payment on/after it —
  // payments are never allocated to a specific invoice (see SupplierPurchase's schema comment),
  // so this is a supplier-level approximation of "how long this supplier typically takes to pay
  // after buying," not a per-invoice figure. Null when there's no payment to pair against any
  // purchase yet.
  avgPaymentDays: number | null;
};

export type SupplierPaymentSummary = {
  totalSuppliers: number;
  paidCount: number; partialCount: number; unpaidCount: number;
  totalOutstandingCdf: number; totalOutstandingUsd: number;
  totalPaidCdf: number; totalPaidUsd: number;
  // The 5 suppliers with the largest outstanding balance, descending — not filtered to only
  // suppliers who owe something, matching how every other "Top N" ranking in this app (e.g.
  // TopBranchesTable) ranks the full set rather than silently returning fewer than N rows.
  topOutstanding: SupplierPaymentSummaryRow[];
};

function averagePaymentDays(purchaseDates: Date[], paymentDates: Date[]): number | null {
  const sortedPurchases = [...purchaseDates].sort((a, b) => a.getTime() - b.getTime());
  const gaps: number[] = [];
  for (const paymentDate of paymentDates) {
    let mostRecentPurchase: Date | null = null;
    for (const pd of sortedPurchases) {
      if (pd.getTime() <= paymentDate.getTime()) mostRecentPurchase = pd; else break;
    }
    if (mostRecentPurchase) gaps.push((paymentDate.getTime() - mostRecentPurchase.getTime()) / 86_400_000);
  }
  return gaps.length ? gaps.reduce((a, b) => a + b, 0) / gaps.length : null;
}

// Point-in-time supplier payment-health snapshot for the Dashboard's Supplier Payment Summary
// widget — same "running balance, never a per-date-range figure" treatment as Available
// Cash/Warehouse Stock (see DashboardFilteredSection's comment), so it's fetched once per page
// load, not refetched when the Dashboard's date-range filter changes. Queries purchases/payments
// directly (rather than delegating to getSuppliersWithBalances) since the widget needs the raw
// per-purchase/per-payment dates for purchaseCount/lastPaymentAt/avgPaymentDays, not just the
// aggregated balance that function returns.
export async function getSupplierPaymentSummary(): Promise<SupplierPaymentSummary> {
  const suppliers = await prisma.supplier.findMany({
    select: {
      id: true, name: true,
      purchases: { where: { voidedAt: null }, select: SUPPLIER_PURCHASE_BULK_FOLD_SELECT },
      payments: { select: SUPPLIER_PAYMENT_BULK_FOLD_SELECT },
      goodsSettlements: { select: SUPPLIER_GOODS_SETTLEMENT_BULK_FOLD_SELECT },
      openingBalance: true,
    },
  });

  const liveEnd = await businessDayEndNow();
  const rows: SupplierPaymentSummaryRow[] = suppliers.map((s) => {
    const approvedPayments = s.payments.filter((p) => p.status === "approved");
    const approvedSettlements = s.goodsSettlements.filter((g) => g.status === "approved");
    const { balanceCdf, balanceUsd, paidCdf, paidUsd, purchasedCdf, purchasedUsd, settledCdf, settledUsd } = foldOpeningBalance(s.purchases, approvedPayments, approvedSettlements, openingAmountsAsOf(s.openingBalance, liveEnd));
    return {
      id: s.id, name: s.name,
      totalPurchaseCdf: purchasedCdf, totalPurchaseUsd: purchasedUsd,
      totalPaidCdf: paidCdf, totalPaidUsd: paidUsd,
      balanceCdf, balanceUsd,
      status: supplierPaymentStatus({ balanceCdf, balanceUsd, paidCdf, paidUsd, settledCdf, settledUsd }),
      purchaseCount: s.purchases.length,
      lastPurchaseAt: s.purchases.reduce<Date | null>((latest, p) => (!latest || p.date > latest ? p.date : latest), null),
      lastPaymentAt: approvedPayments.reduce<Date | null>((latest, p) => (!latest || p.date > latest ? p.date : latest), null),
      avgPaymentDays: averagePaymentDays(s.purchases.map((p) => p.date), approvedPayments.map((p) => p.date)),
    };
  });

  let paidCount = 0, partialCount = 0, unpaidCount = 0, totalOutstandingCdf = 0, totalOutstandingUsd = 0, totalPaidCdf = 0, totalPaidUsd = 0;
  for (const r of rows) {
    if (r.status === "paid") paidCount++;
    else if (r.status === "partial") partialCount++;
    else unpaidCount++;
    // Outstanding (what we owe) is now the NEGATIVE side of the balance — accumulated as a
    // positive magnitude here, same "Total Outstanding" figure the widget has always shown, just
    // sourced from the correct sign (see foldOpeningBalance's own comment).
    if (r.balanceCdf < 0) totalOutstandingCdf += -r.balanceCdf;
    if (r.balanceUsd < 0) totalOutstandingUsd += -r.balanceUsd;
    totalPaidCdf += r.totalPaidCdf;
    totalPaidUsd += r.totalPaidUsd;
  }

  // Ascending — the most NEGATIVE balance (what we owe the most) sorts first now that debt is
  // negative (see foldOpeningBalance's own sign-convention comment).
  const topOutstanding = [...rows].sort((a, b) => (a.balanceCdf - b.balanceCdf) || (a.balanceUsd - b.balanceUsd)).slice(0, 5);

  return { totalSuppliers: rows.length, paidCount, partialCount, unpaidCount, totalOutstandingCdf, totalOutstandingUsd, totalPaidCdf, totalPaidUsd, topOutstanding };
}

// Lightweight sibling of getSuppliersWithBalances for callers that only need to know WHICH
// suppliers currently have an outstanding balance (e.g. the Purchases list's overdue badge) —
// aggregates in the database instead of loading every purchase/payment row into memory, so it
// stays cheap as purchase/payment history grows (unlike calling getSuppliersWithBalances on
// every paginated "Load more" click).
// Deliberately delegates to getSuppliersWithBalances (the one canonical balance formula) rather
// than re-summing purchases/payments here — a prior version used groupBy._sum directly on
// SupplierPayment.amountCdf/amountUsd, which skips settleSupplierPayments' usdSettlesCdf/
// exchangeRate conversion entirely. That silently under-counted how much a mixed-currency
// payment (USD cash settling a CDF debt) actually paid off, so a fully-settled supplier could
// still show up here as carrying a balance. Reusing the canonical function costs a heavier
// query (full purchase/payment rows instead of a grouped aggregate) but guarantees this can
// never again disagree with the Suppliers page's own numbers — worth it at this app's scale.
export async function getSupplierIdsWithBalance(): Promise<Set<string>> {
  const balances = await getSuppliersWithBalances();
  const result = new Set<string>();
  // "Has a balance" here means "we still owe them something" (negative — see foldOpeningBalance's
  // own sign-convention comment), not a positive credit in our favor.
  for (const b of balances) if (b.balanceCdf < 0 || b.balanceUsd < 0) result.add(b.id);
  return result;
}

export type SupplierDetail = {
  id: string; name: string; company: string; contactPerson: string; phone: string; status: string; notes: string;
  balanceCdf: number; balanceUsd: number;
  openingCdf: number; openingUsd: number; openingEffectiveDate: Date | null; openingNote: string;
  purchases: {
    id: string; date: Date; invoiceNumber: string; totalAmount: number; currency: string; notes: string;
    dueDate: Date | null; hasAttachment: boolean;
    // Purely informational (2026-09-03, exposed here 2026-09-08) — the purchase's own snapshotted
    // rate, never today's current rate. Never touches totalAmount/currency or Supplier
    // Outstanding, which stay derived from those two exactly as before; only lets the UI show the
    // OTHER currency's equivalent via convertOneWay (lib/currencySettlementMath.ts), same as
    // PurchasesTable's own equivalent column already does.
    exchangeRate: number | null;
    linkedGoodsReceipt: { id: string; date: Date; branchName: string } | null;
    lines: { productName: string; quantity: number; unitCost: number; lineTotal: number }[];
    voided: boolean; voidReason: string;
  }[];
  payments: { id: string; seq: number; kind: string; date: Date; amountUsd: number; amountCdf: number; usdSettlesCdf: boolean; cdfSettlesUsd: boolean; exchangeRate: number | null; method: string; referenceNumber: string; notes: string; status: string; locked: boolean; branchName: string | null; createdByName: string }[];
  goodsSettlements: {
    id: string; seq: number; date: Date; branchName: string | null; currency: string; totalValue: number; notes: string; status: string;
    // amountCdf/amountUsd (2026-09-08 dual-currency redesign) are the settlement's REAL,
    // independently-entered effect — mirrors payments.amountUsd/amountCdf above exactly. Legacy
    // rows (created before this redesign) carry 0/0 here; UI falls back to currency/totalValue.
    amountCdf: number; amountUsd: number;
    // Purely informational — never today's current rate. Used for the "both" cross-conversion.
    exchangeRate: number | null;
    lines: { productName: string; quantity: number; unitValue: number; lineTotal: number }[];
  }[];
  goodsReceipts: {
    id: string; date: Date; branchName: string; note: string; status: string; hasAttachment: boolean;
    linkedPurchaseIds: string[];
    lines: { productName: string; quantity: number }[];
  }[];
};

export async function getSupplierDetail(supplierId: string): Promise<SupplierDetail | null> {
  const s = await prisma.supplier.findUnique({
    where: { id: supplierId },
    include: {
      purchases: { orderBy: { date: "desc" }, include: { goodsReceipt: { include: { branch: true } }, lines: true } },
      payments: { orderBy: { date: "desc" }, include: { branch: true, createdBy: true } },
      goodsSettlements: { orderBy: { date: "desc" }, include: { branch: true, lines: true } },
      goodsReceipts: { orderBy: { date: "desc" }, include: { branch: true, receipts: { include: { product: true } }, purchases: true } },
      openingBalance: true,
    },
  });
  if (!s) return null;
  // Only approved payments/settlements reduce the balance — pending ones still show in history
  // below. A voided purchase (see voidSupplierPurchase) is excluded from the balance the same
  // way, but stays in the `purchases` list returned below — voiding must never erase it from
  // this page's history, only from what it currently owes.
  const { balanceCdf, balanceUsd } = foldOpeningBalance(
    s.purchases.filter((p) => !p.voidedAt), s.payments.filter((p) => p.status === "approved"), s.goodsSettlements.filter((g) => g.status === "approved"), openingAmountsAsOf(s.openingBalance, await businessDayEndNow()),
  );
  return {
    id: s.id, name: s.name, company: s.company, contactPerson: s.contactPerson, phone: s.phone, status: s.status, notes: s.notes,
    balanceCdf, balanceUsd,
    openingCdf: s.openingBalance?.amountCdf ?? 0, openingUsd: s.openingBalance?.amountUsd ?? 0,
    openingEffectiveDate: s.openingBalance?.effectiveDate ?? null, openingNote: s.openingBalance?.notes ?? "",
    purchases: s.purchases.map((p) => ({
      id: p.id, date: p.date, invoiceNumber: p.invoiceNumber, totalAmount: p.totalAmount, currency: p.currency, notes: p.notes,
      dueDate: p.dueDate, hasAttachment: !!p.attachment, exchangeRate: p.exchangeRate,
      linkedGoodsReceipt: p.goodsReceipt ? { id: p.goodsReceipt.id, date: p.goodsReceipt.date, branchName: p.goodsReceipt.branch.name } : null,
      lines: p.lines.map((l) => ({ productName: l.productName, quantity: l.quantity, unitCost: l.unitCost, lineTotal: l.lineTotal })),
      voided: !!p.voidedAt, voidReason: p.voidReason,
    })),
    payments: s.payments.map((p) => ({ id: p.id, seq: p.seq, kind: p.kind, date: p.date, amountUsd: p.amountUsd, amountCdf: p.amountCdf, usdSettlesCdf: p.usdSettlesCdf, cdfSettlesUsd: p.cdfSettlesUsd, exchangeRate: p.exchangeRate, method: p.method, referenceNumber: p.referenceNumber, notes: p.notes, status: p.status, locked: p.locked, branchName: p.branch?.name ?? null, createdByName: p.createdBy?.name ?? "—" })),
    goodsSettlements: s.goodsSettlements.map((g) => ({
      id: g.id, seq: g.seq, date: g.date, branchName: g.branch?.name ?? null, currency: g.currency, totalValue: g.totalValue, notes: g.notes, status: g.status,
      amountCdf: g.amountCdf, amountUsd: g.amountUsd, exchangeRate: g.exchangeRate,
      lines: g.lines.map((l) => ({ productName: l.productName, quantity: l.quantity, unitValue: l.unitValue, lineTotal: l.lineTotal })),
    })),
    goodsReceipts: s.goodsReceipts.map((g) => ({
      id: g.id, date: g.date, branchName: g.branch.name, note: g.note, status: g.status, hasAttachment: !!g.attachment,
      linkedPurchaseIds: g.purchases.map((p) => p.id),
      lines: g.receipts.map((r) => ({ productName: r.product.name, quantity: r.quantity })),
    })),
  };
}

// ============================================================================
// BRANCH GOODS DISPATCH / PAYMENT — a branch's outstanding balance for goods received from the
// warehouse, reduced by what it has paid back. Deliberately separate from
// getBranchTotalPosition/BranchOpeningBalance above (Monthly Branch Profit's own cash-P&L
// running balance) — that model is one row per branch already load-bearing for a different
// feature; this is its own ledger, own opening-balance model (BranchGoodsOpeningBalance), own
// canonical fold function, mirroring foldOpeningBalance's Supplier-side shape but intentionally
// NOT sharing code with it (different business domain, would couple two unrelated features to
// one shared function that either could need to change independently of the other).
// ============================================================================

// THE canonical Branch goods-account balance — every branch-goods-balance function below calls
// this instead of re-deriving the formula, so they can never disagree. CURRENT RULE (2026-09-21,
// authoritative — see the dated note further down): POSITIVE = the branch owes Faraj, ZERO =
// settled, NEGATIVE = Faraj owes the branch; outstanding = opening + dispatched + cash given −
// payments − goods settlements. Never ABS()'d or clamped — the sign IS the meaning. Transactions
// dated BEFORE the opening balance's effectiveDate are excluded (eligibleSinceOpening) — already
// included in that opening figure; a branch with no opening balance row has no such cutoff.
//
// (History, superseded — kept so the next reader knows this has flipped before:)
// Fixed 2026-08-28, then REVERTED 2026-08-29: the 2026-08-28 change flipped this to
// `opening + dispatched - paid` (positive = owed), reasoning that the opening-balance form's own
// instruction text said "positive = owed." That reasoning was backwards — the form's own code
// comment (BranchGoodsOpeningBalanceForm.tsx's parseNum) already documented negative-as-owed as
// the legitimate case, and the business confirmed explicitly, with worked examples, that negative
// = owed is the correct, original convention. Restored to the pre-2026-08-28 formula; the
// on-screen instruction text (which had it backwards independently of the 08-28 bug) is corrected
// alongside this. Every caller of this function already reuses its output as-is (see this file's
// own "one authoritative calculation" design), so fixing the arithmetic here corrects every
// consumer at once; the handful of call sites that separately re-derived the per-line direction (a
// payment/dispatch form's own live preview, a statement report's running balance, and sign-based
// color/badge logic, plus Faraj AI's own narration rules) are reverted alongside this in the same
// change — see their own updated comments.
//
// 2026-09-21 — AUTHORITATIVE, supersedes every sign statement above: the Branch account is now
// POSITIVE = the branch OWES Faraj (the same direction as Customer): Goods Dispatched +, Give
// Cash +, Branch Payment −, Goods Settlement −. Every sign comes from lib/accountSigns.ts. The
// stored BranchGoodsOpeningBalance ROW keeps its original "negative = owes" format and is
// translated once, here, through storedOpeningBalanceSign() — no row is rewritten. A synthetic
// opening that is ALREADY an account-convention balance (the ranged mode's carried-forward figure)
// says so with `carriedForward: true` and is used as-is. Magnitudes, conversions and eligibility
// are untouched: every existing balance becomes exactly −1 × what it was.
//
// 2026-09-07: a dispatch now reduces BOTH currency balances, not just its own native currency —
// same "both" cross-conversion applyCurrencySettlementDirection already gives a "both"-direction
// Branch/Supplier Payment (each currency's real amount ALSO converts into the other via the
// transaction's OWN stored exchangeRate, so the two effects sum independently). A dispatch only
// ever carries a single-currency totalValue (never two real amounts like a Payment), so it's
// passed through as amountCdf OR amountUsd (whichever matches its own currency) with the other
// forced to 0 — "both" then degrades to exactly this dispatch's native effect on its own currency
// plus its converted equivalent on the other, using THIS dispatch's own snapshotted exchangeRate,
// never today's rate (a dispatch with no stored rate simply has no cross-currency effect — same
// "hasRate" guard the payment case already relies on). dispatchedCdf/dispatchedUsd below now mean
// "the CDF/USD effect of every dispatch, cross-converted" — the exact same generalization
// paidCdf/paidUsd already represents for payments — so balanceCdf/balanceUsd stay a pure
// `opening − dispatched + paid` per currency, byte-for-byte the same formula shape as before.
export function foldBranchGoodsBalance(
  dispatches: { totalValue: number; currency: string; date: Date; exchangeRate?: number | null }[],
  payments: { amountCdf: number; amountUsd: number; date: Date; settlementDirection?: string | null; exchangeRate?: number | null; flowDirection?: string | null }[],
  // `unconvertedCdf/Usd` travel with a carried-forward opening (the ranged mode's own period
  // opening, already a folded balance) so its unconverted part is passed through, never recounted.
  opening: { amountCdf: number; amountUsd: number; effectiveDate: Date; carriedForward?: boolean; convention?: string | null; unconvertedCdf?: number; unconvertedUsd?: number } | null,
  // Branch Goods Settlement's own financial effect (2026-09-14 — a branch settling what it owes
  // with physical goods instead of cash; see BranchGoodsSettlement.amountCdf's own schema
  // comment). Optional/defaulted to `[]` so every pre-existing caller that hasn't been updated to
  // fetch settlements yet keeps compiling and behaving exactly as before (0 settlements = 0
  // effect) — every REAL caller (getBranchesWithGoodsBalances, getBranchGoodsBalanceOnly,
  // getBranchGoodsDetail, buildBranchStatement, getBranchGoodsOutstandingTrend, Branch Payment's
  // own balance-context helper) has been updated to pass the branch's real approved settlements.
  // totalValue/currency (2026-09-19, optional — "make Branch Goods Settlement match Supplier
  // Goods Settlement") mirror settleGoodsSettlements' own legacy-row fallback below; omitted by
  // any caller that only ever deals with post-2026-09-14 rows (amountCdf/amountUsd already
  // populated), in which case a genuinely legacy zero-amount row simply contributes 0, same as
  // before this fallback existed.
  settlements: { amountCdf: number; amountUsd: number; date: Date; exchangeRate?: number | null; totalValue?: number; currency?: string }[] = [],
  // "Give Cash" (2026-09-21, BranchCashGiven) — Faraj handing cash TO the branch. It INCREASES what
  // the branch owes, exactly like goods dispatched: outstanding = opening + dispatched + cash given
  // − payments − settlements. Optional/defaulted to `[]` for the same reason `settlements` is.
  cashGiven: { amountCdf: number; amountUsd: number; date: Date; exchangeRate?: number | null }[] = [],
  // Branch-to-Branch Payments (2026-09-23, BranchToBranchPayment) — ONE transaction seen from
  // this branch's own side: `transfersOut` are the rows where this branch is the FROM branch (it
  // handed value over — what it owes goes DOWN, −), `transfersIn` where it is the TO branch (+).
  // Same "both" cross-conversion at each row's own stored rate as every other term here. Callers
  // pass only APPROVED rows, exactly as they do for payments/dispatches. Optional/defaulted to
  // `[]` for the same reason `settlements`/`cashGiven` are.
  transfersOut: { amountCdf: number; amountUsd: number; date: Date; exchangeRate?: number | null }[] = [],
  transfersIn: { amountCdf: number; amountUsd: number; date: Date; exchangeRate?: number | null }[] = [],
  // Expenses Faraj paid on the branch's behalf (2026-09-27 "Expense Settlement", CompanyExpense
  // rows with branchId = this branch, status approved AND affectsBranchBalance = true — callers
  // pass exactly that set). ONE amount in ONE currency, like a dispatch's totalValue/currency,
  // cross-converted at the row's own stored rate; INCREASES what the branch owes (same direction
  // as Give Cash). Optional/defaulted to `[]` for the same reason `settlements` is.
  expenses: { amount: number; currency: string; date: Date; exchangeRate?: number | null }[] = [],
): { balanceCdf: number; balanceUsd: number; dispatchedCdf: number; dispatchedUsd: number; paidCdf: number; paidUsd: number; settledCdf: number; settledUsd: number; givenCdf: number; givenUsd: number; expensedCdf: number; expensedUsd: number; transferredOutCdf: number; transferredOutUsd: number; transferredInCdf: number; transferredInUsd: number; openingCdf: number; openingUsd: number; unconvertedCdf: number; unconvertedUsd: number } {
  // The opening figure in the ACCOUNT convention (positive = the branch owes Faraj). `|| 0` keeps a
  // zero opening a plain 0, never −0.
  // Each stored row is read by ITS OWN `convention` marker (business = as-is, legacy = translated).
  const openingSign = opening?.carriedForward ? 1 : openingBalanceSign(opening?.convention);
  const openingCdf = openingSign * (opening?.amountCdf ?? 0) || 0, openingUsd = openingSign * (opening?.amountUsd ?? 0) || 0;
  const dispatchSign = branchGoodsDispatchAccountSign(), giveSign = branchGiveCashAccountSign(), settlementSign = branchGoodsSettlementAccountSign(), expenseSign = branchExpenseAccountSign();
  const paymentSign = branchPaymentAccountSign("branch_to_us");
  const outSign = branchTransferOutAccountSign(), inSign = branchTransferInAccountSign();
  const relevantDispatches = eligibleSinceOpening(dispatches, opening);
  const relevantPayments = eligibleSinceOpening(payments, opening);
  const relevantSettlements = eligibleSinceOpening(settlements, opening);
  let dispatchedCdf = 0, dispatchedUsd = 0;
  for (const d of relevantDispatches) {
    const amountCdf = d.currency === "CDF" ? d.totalValue : 0;
    const amountUsd = d.currency === "USD" ? d.totalValue : 0;
    const applied = applyCurrencySettlementDirection(amountCdf, amountUsd, "both", d.exchangeRate ?? null);
    dispatchedCdf += applied.cdf;
    dispatchedUsd += applied.usd;
  }
  // Cross-currency settlement, mirroring settleSupplierPayments above — a payment with
  // settlementDirection set folds its whole amount (both legs) into ONE currency, never both, so
  // a settled payment can never reduce two balances for the same cash. "none" (the default for
  // every historical payment, since the column didn't exist before) reduces to the exact prior
  // behavior: amountCdf/amountUsd apply directly to their own currency.
  let paidCdf = 0, paidUsd = 0;
  for (const p of relevantPayments) {
    const applied = applyCurrencySettlementDirection(p.amountCdf, p.amountUsd, (p.settlementDirection ?? "none") as SettlementDirection, p.exchangeRate ?? null);
    // flowDirection (2026-09-14 fix, see its own schema comment) — "us_to_branch" (the company
    // paying the branch back, e.g. paying down a credit the branch had built up) subtracts, the
    // same mathematical direction as a Goods Dispatch; the default/historical "branch_to_us"
    // (branch paying the company) keeps adding exactly as before. A FIXED fact per payment, never
    // inferred from the running total at fold time — see the field's own comment for why that
    // would make the final balance depend on transaction order.
    // paidCdf/paidUsd stay "how much the payments REDUCED what is owed" (positive for a normal
    // payment, exactly as before); the account sign itself is applied once, in the return below. A
    // stored "us_to_branch" row carries the opposite sign, so it nets off here.
    const reduces = branchPaymentAccountSign(p.flowDirection) === paymentSign ? 1 : -1;
    paidCdf += reduces * applied.cdf;
    paidUsd += reduces * applied.usd;
  }
  // Branch Goods Settlement's own financial effect (2026-09-14, direction corrected 2026-09-18 —
  // see "FIX BRANCH & CUSTOMER SETTLEMENT REPORT DIRECTIONS") — a branch settling what it owes
  // with physical goods instead of cash. Deliberately reuses Branch Payment's own rule rather
  // than inventing a second formula (see BranchGoodsSettlement.amountCdf's own schema comment):
  // ADDS to the balance unconditionally, regardless of the balance's sign — the SAME direction
  // deriveBranchPaymentFlowDirection's corrected "branch_to_us" default now applies to every
  // Branch Payment (reduces debt), and the SAME direction getBranchGoodsSettlementBalanceContext
  // (app/actions.ts) already used via computeBranchPaymentEffect for its own "Before/After"
  // display — this term previously SUBTRACTED (deepened debt), a leftover of the superseded
  // 2026-09-14 "FINAL CORRECTION" that was never updated when Branch Payment's own direction was
  // fixed on 2026-09-17, so a Goods Settlement silently disagreed with its own Settlement Detail
  // screen's before/after figures until now. No per-row direction field exists on
  // BranchGoodsSettlement at all (unlike BranchPayment's historical flowDirection) — there has
  // only ever been one correct direction for this feature, so there was nothing to make a fixed
  // per-row fact out of.
  // Legacy-row fallback (2026-09-19, mirrors settleGoodsSettlements' own identical fallback for
  // Supplier exactly — see that function's own comment) — a settlement recorded before the
  // amountCdf/amountUsd financial-effect fields existed (BranchGoodsSettlement itself was created
  // 2026-09-13, one day before those fields were added 2026-09-14) would otherwise carry
  // amountCdf===amountUsd===0 and silently contribute nothing; falling back to its own
  // totalValue/currency (when a caller provides them) makes any such row behave exactly like
  // Supplier's identical legacy case, never a Branch-only special case.
  let settledCdf = 0, settledUsd = 0;
  for (const s of relevantSettlements) {
    const isLegacyRow = s.amountCdf === 0 && s.amountUsd === 0;
    const amountCdf = isLegacyRow ? (s.currency === "CDF" ? (s.totalValue ?? 0) : 0) : s.amountCdf;
    const amountUsd = isLegacyRow ? (s.currency === "USD" ? (s.totalValue ?? 0) : 0) : s.amountUsd;
    const applied = applyCurrencySettlementDirection(amountCdf, amountUsd, "both", s.exchangeRate ?? null);
    settledCdf += applied.cdf;
    settledUsd += applied.usd;
  }
  // Cash given — same "both" cross-conversion (each currency's real amount also converts into the
  // other via THIS record's own stored rate) a Branch Payment uses, applied in the dispatch
  // direction: it INCREASES the signed balance (positive = owes Faraj), i.e. the debt grows.
  let givenCdf = 0, givenUsd = 0;
  for (const g of eligibleSinceOpening(cashGiven, opening)) {
    const applied = applyCurrencySettlementDirection(g.amountCdf, g.amountUsd, "both", g.exchangeRate ?? null);
    givenCdf += applied.cdf;
    givenUsd += applied.usd;
  }
  // Expense paid for the branch — the same single-currency + "both" conversion a dispatch gets
  // (amount in its own currency, plus its equivalent in the other at the row's own stored rate; no
  // rate = no equivalent, never fabricated), applied in the Give Cash direction: the debt grows.
  let expensedCdf = 0, expensedUsd = 0;
  for (const e of eligibleSinceOpening(expenses, opening)) {
    const applied = applyCurrencySettlementDirection(e.currency === "CDF" ? e.amount : 0, e.currency === "USD" ? e.amount : 0, "both", e.exchangeRate ?? null);
    expensedCdf += applied.cdf;
    expensedUsd += applied.usd;
  }
  // Branch-to-Branch — the ONE transfer row contributes here on the FROM side (−) and, in the
  // other branch's own fold, on the TO side (+): one transaction, two balances, counted once each.
  let transferredOutCdf = 0, transferredOutUsd = 0, transferredInCdf = 0, transferredInUsd = 0;
  for (const t of eligibleSinceOpening(transfersOut, opening)) {
    const applied = applyCurrencySettlementDirection(t.amountCdf, t.amountUsd, "both", t.exchangeRate ?? null);
    transferredOutCdf += applied.cdf; transferredOutUsd += applied.usd;
  }
  for (const t of eligibleSinceOpening(transfersIn, opening)) {
    const applied = applyCurrencySettlementDirection(t.amountCdf, t.amountUsd, "both", t.exchangeRate ?? null);
    transferredInCdf += applied.cdf; transferredInUsd += applied.usd;
  }
  // unconvertedCdf/Usd (2026-10-01): the signed part of the balance with no counterpart in the
  // other currency — the opening (a carried-forward one passes its own figure through) plus every
  // row with no stored rate, through the SAME direction and sign each term above used.
  const unconverted = sumUnconverted([
    ...relevantDispatches.map((d) => ({ amountCdf: d.currency === "CDF" ? d.totalValue : 0, amountUsd: d.currency === "USD" ? d.totalValue : 0, direction: "both" as const, rate: d.exchangeRate ?? null, sign: dispatchSign })),
    ...relevantPayments.map((p) => ({ amountCdf: p.amountCdf, amountUsd: p.amountUsd, direction: (p.settlementDirection ?? "none") as SettlementDirection, rate: p.exchangeRate ?? null, sign: (paymentSign * (branchPaymentAccountSign(p.flowDirection) === paymentSign ? 1 : -1)) as 1 | -1 })),
    ...relevantSettlements.map((x) => {
      const legacy = x.amountCdf === 0 && x.amountUsd === 0;
      return { amountCdf: legacy ? (x.currency === "CDF" ? (x.totalValue ?? 0) : 0) : x.amountCdf, amountUsd: legacy ? (x.currency === "USD" ? (x.totalValue ?? 0) : 0) : x.amountUsd, direction: "both" as const, rate: x.exchangeRate ?? null, sign: settlementSign };
    }),
    ...eligibleSinceOpening(cashGiven, opening).map((g) => ({ amountCdf: g.amountCdf, amountUsd: g.amountUsd, direction: "both" as const, rate: g.exchangeRate ?? null, sign: giveSign })),
    ...eligibleSinceOpening(expenses, opening).map((e) => ({ amountCdf: e.currency === "CDF" ? e.amount : 0, amountUsd: e.currency === "USD" ? e.amount : 0, direction: "both" as const, rate: e.exchangeRate ?? null, sign: expenseSign })),
    ...eligibleSinceOpening(transfersOut, opening).map((t) => ({ amountCdf: t.amountCdf, amountUsd: t.amountUsd, direction: "both" as const, rate: t.exchangeRate ?? null, sign: outSign })),
    ...eligibleSinceOpening(transfersIn, opening).map((t) => ({ amountCdf: t.amountCdf, amountUsd: t.amountUsd, direction: "both" as const, rate: t.exchangeRate ?? null, sign: inSign })),
  ]);
  const openingUnconvertedCdf = opening?.carriedForward ? (opening.unconvertedCdf ?? 0) : openingCdf;
  const openingUnconvertedUsd = opening?.carriedForward ? (opening.unconvertedUsd ?? 0) : openingUsd;
  return {
    unconvertedCdf: openingUnconvertedCdf + unconverted.cdf, unconvertedUsd: openingUnconvertedUsd + unconverted.usd,
    balanceCdf: openingCdf + dispatchSign * dispatchedCdf + giveSign * givenCdf + expenseSign * expensedCdf + paymentSign * paidCdf + settlementSign * settledCdf + outSign * transferredOutCdf + inSign * transferredInCdf,
    balanceUsd: openingUsd + dispatchSign * dispatchedUsd + giveSign * givenUsd + expenseSign * expensedUsd + paymentSign * paidUsd + settlementSign * settledUsd + outSign * transferredOutUsd + inSign * transferredInUsd,
    dispatchedCdf, dispatchedUsd, paidCdf, paidUsd, settledCdf, settledUsd, givenCdf, givenUsd, expensedCdf, expensedUsd,
    transferredOutCdf, transferredOutUsd, transferredInCdf, transferredInUsd,
    openingCdf, openingUsd,
  };
}

// openingEffectiveDate is a "YYYY-MM-DD" string, never Date — this crosses into
// BranchGoodsOpeningBalanceForm ("use client") via the Branch Accounts list page, and a raw Date
// re-formatted in the viewer's own browser can shift by a day depending on the browser's
// timezone (see lib/format.ts's fmtDate comment).
export type BranchGoodsBalance = {
  id: string; name: string; manager: string;
  balanceCdf: number; balanceUsd: number;
  dispatchedCdf: number; dispatchedUsd: number; paidCdf: number; paidUsd: number;
  // Cash given to the branch ("Give Cash") — increases outstanding, like dispatchedCdf/Usd.
  givenCdf: number; givenUsd: number;
  // Expenses Faraj paid on the branch's behalf (2026-09-27) — increase outstanding, like Give Cash.
  expensedCdf: number; expensedUsd: number;
  // Goods Settlements (reduce outstanding) — straight from the fold, exposed (2026-09-23 Branch
  // Manager Dashboard's "Branch Performance" panel) so no caller has to re-sum settlements itself.
  settledCdf: number; settledUsd: number;
  openingCdf: number; openingUsd: number; openingEffectiveDate: string | null; openingNote: string;
  // The signed part of balanceCdf with no counterpart in balanceUsd (and vice versa) — see foldBranchGoodsBalance.
  unconvertedCdf: number; unconvertedUsd: number;
};

// `range`, when given, scopes this to a period instead of the live all-time balance — Opening
// becomes the branch's real running balance as of just before `range.from` (same
// foldBranchGoodsBalance fold, just restricted to dispatches/payments dated before it),
// Dispatched/Paid become PERIOD-ONLY totals (only transactions inside [from,to)), and the
// returned balanceCdf/Usd is the period's Closing Balance — Opening − Period Dispatched + Period
// Paid. This is the exact same opening/period/closing derivation buildBranchStatement
// (lib/statementReport.ts) already uses for the Branch Statement of Account, so a ranged call
// here can never disagree with a Branch Statement for the same branch+range. Omitting `range`
// (every caller except branchSettlementTable) keeps today's exact all-time behavior.
// includeInactive defaults to false, so every existing caller (Branch module, Dashboard, every
// report except the opt-in checkbox below) keeps today's "active branches only" behavior
// byte-for-byte. When true, a deactivated branch's goods/payment history — real, saved
// The exact field set foldBranchGoodsBalance's 3 array args need, nothing more — shared by every
// caller below so the same select can never again silently drift out of sync between call sites
// (that drift, specifically totalValue/currency being dropped from one copy, is what caused the
// 2026-09-19 Critical Fix — getBranchGoodsBalanceOnly's legacy-settlement balance silently
// disagreeing with getBranchesWithGoodsBalances/getBranchGoodsOutstandingTrend for the exact same
// rows). Never inline a hand-typed copy of these three shapes again.
const BRANCH_GOODS_DISPATCH_FOLD_SELECT = { totalValue: true, currency: true, date: true, exchangeRate: true } as const;
const BRANCH_PAYMENT_FOLD_SELECT = { amountCdf: true, amountUsd: true, date: true, settlementDirection: true, flowDirection: true, exchangeRate: true } as const;
const BRANCH_GOODS_SETTLEMENT_FOLD_SELECT = { amountCdf: true, amountUsd: true, date: true, exchangeRate: true, totalValue: true, currency: true } as const;
const BRANCH_CASH_GIVEN_FOLD_SELECT = { amountCdf: true, amountUsd: true, date: true, exchangeRate: true } as const;
// Expenses paid for the branch (2026-09-27) — approved AND saved under the branch-balance rule only
// (affectsBranchBalance); a historical branch-tagged expense stays out of the fold exactly as before.
const BRANCH_EXPENSE_FOLD_SELECT = { amount: true, currency: true, date: true, exchangeRate: true } as const;
export const BRANCH_EXPENSE_FOLD_WHERE = { status: "approved", affectsBranchBalance: true } as const;
export const BRANCH_EXPENSE_FOLD_INCLUDE = { companyExpenses: { where: BRANCH_EXPENSE_FOLD_WHERE, select: BRANCH_EXPENSE_FOLD_SELECT } } as const;
// Branch-to-Branch Payment rows, approved only — the same shape on both sides (out/in).
const BRANCH_TRANSFER_FOLD_SELECT = { amountCdf: true, amountUsd: true, date: true, exchangeRate: true } as const;
export const BRANCH_TRANSFER_FOLD_INCLUDE = {
  transfersOut: { where: { status: "approved" }, select: BRANCH_TRANSFER_FOLD_SELECT },
  transfersIn: { where: { status: "approved" }, select: BRANCH_TRANSFER_FOLD_SELECT },
} as const;

// BRANCH-PAID PAYMENTS (owner decision 2026-11-29, corrects the 2026-11-28 version): an approved Supplier / Declarer payment saved with a branch (affectsBranchBalance)
// was paid WITH THAT BRANCH'S MONEY on Faraj's behalf. It reduces the supplier / declarer balance (as every payment does) and the branch's outstanding balance —
// exactly like a Branch Payment received, at the payment's own stored rate ("both"; no rate = its own currency only) — and it moves NO company cash: getCashLedger
// (hence Available Cash) leaves it out (COMPANY_CASH_PAYMENT_WHERE). One payment = one asset reduced, never cash AND the branch. No branch cash account exists.
// A payment with affectsBranchBalance = false (no branch, Receive Cash, or saved before this rule) is a company-cash movement as always.
export const COMPANY_CASH_PAYMENT_WHERE = { affectsBranchBalance: false } as const;
// 2026-12-03: the SAME rule for the rest of what the company pays — Transport payments, "Other" driver payments (both carry affectsBranchBalance + branchId) and General
// Expenses (CompanyExpense.paidByBranchId). An expense paid with a branch's money is left out of company cash exactly as a branch-paid payment is.
export const COMPANY_CASH_EXPENSE_WHERE = { paidByBranchId: null } as const;
const BRANCH_ATTRIBUTED_SELECT = { amountCdf: true, amountUsd: true, date: true, exchangeRate: true } as const;
const BRANCH_ATTRIBUTED_SINGLE_SELECT = { amount: true, currency: true, date: true, exchangeRate: true } as const; // Transport / Driver payments: one amount, one currency, the rate saved on the payment (null on older rows)
const BRANCH_PAID_EXPENSE_SELECT = { amount: true, currency: true, date: true, exchangeRate: true } as const;
export const BRANCH_ATTRIBUTED_WHERE = { status: "approved", affectsBranchBalance: true } as const;
export const BRANCH_PAID_EXPENSE_WHERE = { status: "approved", paidByBranchId: { not: null } } as const;
export const BRANCH_ATTRIBUTED_FOLD_INCLUDE = {
  supplierPayments: { where: { ...BRANCH_ATTRIBUTED_WHERE, kind: "payment" }, select: BRANCH_ATTRIBUTED_SELECT },
  declarerPayments: { where: BRANCH_ATTRIBUTED_WHERE, select: BRANCH_ATTRIBUTED_SELECT },
  transportPayments: { where: BRANCH_ATTRIBUTED_WHERE, select: BRANCH_ATTRIBUTED_SINGLE_SELECT },
  driverPayments: { where: BRANCH_ATTRIBUTED_WHERE, select: BRANCH_ATTRIBUTED_SINGLE_SELECT },
  paidExpenses: { where: BRANCH_PAID_EXPENSE_WHERE, select: BRANCH_PAID_EXPENSE_SELECT },
} as const;
type AttributedPayment = { amountCdf: number; amountUsd: number; date: Date; exchangeRate: number | null };
type SingleCurrencyPaid = { amount: number; currency: string; date: Date; exchangeRate?: number | null };
// One amount in one currency (Transport / Driver payment, branch-paid expense) as the two-leg shape the fold reads; a stored rate (expenses) lets it reduce both legs, no rate = its own currency only.
export function singleCurrencyAttributed(rows: SingleCurrencyPaid[]): AttributedPayment[] {
  return rows.map((r) => ({ amountCdf: r.currency === "CDF" ? r.amount : 0, amountUsd: r.currency === "USD" ? r.amount : 0, date: r.date, exchangeRate: r.exchangeRate ?? null }));
}
// The one shape foldBranchGoodsBalance reads them as — every caller adds these to the branch's own payments.
export function branchAttributedRows(...lists: AttributedPayment[][]) {
  return lists.flat().map((p) => ({ amountCdf: p.amountCdf, amountUsd: p.amountUsd, date: p.date, exchangeRate: p.exchangeRate, settlementDirection: "both", flowDirection: "branch_to_us" }));
}
// Everything a branch paid with its own money, from a branch row loaded with BRANCH_ATTRIBUTED_FOLD_INCLUDE — the one call every include-based reader makes.
export function branchPaidRows(b: { supplierPayments: AttributedPayment[]; declarerPayments: AttributedPayment[]; transportPayments: SingleCurrencyPaid[]; driverPayments: SingleCurrencyPaid[]; paidExpenses: SingleCurrencyPaid[] }) {
  return branchAttributedRows(b.supplierPayments, b.declarerPayments, singleCurrencyAttributed(b.transportPayments), singleCurrencyAttributed(b.driverPayments), singleCurrencyAttributed(b.paidExpenses));
}
// Every kind for a set of branches (optionally dated up to `cutoff`) — for the callers that query the tables directly.
export async function loadBranchAttributedPayments(branchIds: string[], client: PrismaOrTx = prisma, cutoff?: Date) {
  const dated = cutoff ? { date: { lte: cutoff } } : {};
  const where = { ...BRANCH_ATTRIBUTED_WHERE, branchId: { in: branchIds }, ...dated };
  const [supplier, declarer, transport, driver, expenses] = await Promise.all([
    client.supplierPayment.findMany({ where: { ...where, kind: "payment" }, select: { branchId: true, ...BRANCH_ATTRIBUTED_SELECT } }),
    client.declarerPayment.findMany({ where, select: { branchId: true, ...BRANCH_ATTRIBUTED_SELECT } }),
    client.transportPayment.findMany({ where, select: { branchId: true, ...BRANCH_ATTRIBUTED_SINGLE_SELECT } }),
    client.driverPayment.findMany({ where, select: { branchId: true, ...BRANCH_ATTRIBUTED_SINGLE_SELECT } }),
    client.companyExpense.findMany({ where: { ...BRANCH_PAID_EXPENSE_WHERE, paidByBranchId: { in: branchIds }, ...dated }, select: { paidByBranchId: true, ...BRANCH_PAID_EXPENSE_SELECT } }),
  ]);
  return [
    ...supplier, ...declarer,
    ...transport.map((p) => ({ branchId: p.branchId, ...singleCurrencyAttributed([p])[0] })),
    ...driver.map((p) => ({ branchId: p.branchId, ...singleCurrencyAttributed([p])[0] })),
    ...expenses.map((p) => ({ branchId: p.paidByBranchId, ...singleCurrencyAttributed([p])[0] })),
  ].map((p) => ({ branchId: p.branchId as string, ...branchAttributedRows([p])[0] }));
}

// transactions foldBranchGoodsBalance itself is never touched or re-derived differently — is
// still included, so a closed branch that still owes money doesn't silently vanish from the
// Branch Settlement Report the moment someone deactivates it (Phase 3 Item 11).
export async function getBranchesWithGoodsBalances(branchIds?: string[], range?: { from: Date; to: Date }, includeInactive = false): Promise<BranchGoodsBalance[]> {
  const branches = await prisma.branch.findMany({
    where: { type: "branch", ...(includeInactive ? {} : { active: true }), ...(branchIds ? { id: { in: branchIds } } : {}) },
    orderBy: { sortOrder: "asc" },
    include: {
      goodsDispatches: { where: { status: "approved" }, select: BRANCH_GOODS_DISPATCH_FOLD_SELECT },
      payments: { where: { status: "approved" }, select: BRANCH_PAYMENT_FOLD_SELECT },
      branchGoodsSettlements: { where: { status: "approved" }, select: BRANCH_GOODS_SETTLEMENT_FOLD_SELECT },
      cashGiven: { where: { status: "approved" }, select: BRANCH_CASH_GIVEN_FOLD_SELECT },
      ...BRANCH_TRANSFER_FOLD_INCLUDE,
      ...BRANCH_EXPENSE_FOLD_INCLUDE,
      ...BRANCH_ATTRIBUTED_FOLD_INCLUDE,
      goodsOpeningBalance: true,
    },
  });
  // LIVE (no range) closes on today's business day — the opening counts only once in force by
  // the end of today, exactly as the ranged mode does for its own period end.
  const liveEnd = await businessDayEndNow();
  return branches.map((b) => {
    if (!range) {
      const { balanceCdf, balanceUsd, dispatchedCdf, dispatchedUsd, paidCdf, paidUsd, givenCdf, givenUsd, expensedCdf, expensedUsd, settledCdf, settledUsd, openingCdf, openingUsd, unconvertedCdf, unconvertedUsd } = foldBranchGoodsBalance(b.goodsDispatches, [...b.payments, ...branchPaidRows(b)], openingAmountsAsOf(b.goodsOpeningBalance, liveEnd), b.branchGoodsSettlements, b.cashGiven, b.transfersOut, b.transfersIn, b.companyExpenses);
      return {
        id: b.id, name: b.name, manager: b.manager,
        balanceCdf, balanceUsd, dispatchedCdf, dispatchedUsd, paidCdf, paidUsd, givenCdf, givenUsd, expensedCdf, expensedUsd, settledCdf, settledUsd, unconvertedCdf, unconvertedUsd,
        openingCdf, openingUsd, // account convention (positive = owes), straight from the fold
        openingEffectiveDate: b.goodsOpeningBalance?.effectiveDate ? fmtDateInput(b.goodsOpeningBalance.effectiveDate) : null, openingNote: b.goodsOpeningBalance?.notes ?? "",
      };
    }
    // 2026-10-01 accounting accuracy: (1) the SAME opening cut-off the live fold and the branch
    // statement apply — every row dated before the opening's effective date is out, even when
    // that date falls inside the selected period (the carried-forward opening below has no such
    // cut-off of its own); (2) the opening balance counts only once in force by the period's end
    // (openingAmountsAsOf) — a period closing before its effective date has no recorded opening.
    const eligible = <T extends { date: Date }>(rows: T[]) => eligibleSinceOpening(rows, b.goodsOpeningBalance);
    const rows = {
      dispatches: eligible(b.goodsDispatches), payments: eligible([...b.payments, ...branchPaidRows(b)]), settlements: eligible(b.branchGoodsSettlements), cashGiven: eligible(b.cashGiven),
      transfersOut: eligible(b.transfersOut), transfersIn: eligible(b.transfersIn), expenses: eligible(b.companyExpenses),
    };
    const opening = foldBranchGoodsBalance(
      rows.dispatches.filter((d) => d.date < range.from),
      rows.payments.filter((p) => p.date < range.from),
      openingAmountsAsOf(b.goodsOpeningBalance, range.to),
      rows.settlements.filter((s) => s.date < range.from),
      rows.cashGiven.filter((c) => c.date < range.from),
      rows.transfersOut.filter((t) => t.date < range.from),
      rows.transfersIn.filter((t) => t.date < range.from),
      rows.expenses.filter((e) => e.date < range.from),
    );
    const closing = foldBranchGoodsBalance(
      rows.dispatches.filter((d) => d.date >= range.from && d.date < range.to),
      rows.payments.filter((p) => p.date >= range.from && p.date < range.to),
      { amountCdf: opening.balanceCdf, amountUsd: opening.balanceUsd, effectiveDate: range.from, carriedForward: true, unconvertedCdf: opening.unconvertedCdf, unconvertedUsd: opening.unconvertedUsd },
      rows.settlements.filter((s) => s.date >= range.from && s.date < range.to),
      rows.cashGiven.filter((c) => c.date >= range.from && c.date < range.to),
      rows.transfersOut.filter((t) => t.date >= range.from && t.date < range.to),
      rows.transfersIn.filter((t) => t.date >= range.from && t.date < range.to),
      rows.expenses.filter((e) => e.date >= range.from && e.date < range.to),
    );
    return {
      id: b.id, name: b.name, manager: b.manager,
      balanceCdf: closing.balanceCdf, balanceUsd: closing.balanceUsd,
      dispatchedCdf: closing.dispatchedCdf, dispatchedUsd: closing.dispatchedUsd,
      paidCdf: closing.paidCdf, paidUsd: closing.paidUsd, givenCdf: closing.givenCdf, givenUsd: closing.givenUsd,
      expensedCdf: closing.expensedCdf, expensedUsd: closing.expensedUsd,
      settledCdf: closing.settledCdf, settledUsd: closing.settledUsd, unconvertedCdf: closing.unconvertedCdf, unconvertedUsd: closing.unconvertedUsd,
      openingCdf: opening.balanceCdf, openingUsd: opening.balanceUsd,
      openingEffectiveDate: fmtDateInput(range.from), openingNote: b.goodsOpeningBalance?.notes ?? "",
    };
  });
}

// Branch balances "as of" a cutoff, for a whole set of branches at once (2026-09-23, Branch-to-Branch
// Payment's "From/To Balance After" columns) — the SAME rows and the SAME foldBranchGoodsBalance as
// getBranchGoodsBalanceOnly, fetched once per branch set instead of once per row. `excludeTransferId`
// leaves one transfer's own effect out so a caller can compute that transfer's "before"; approved
// rows only, exactly like every other fold here. THE only place outside getBranchGoodsBalanceOnly
// that assembles a branch's ledger — never copied into a list loader.
export async function getBranchBalanceSnapshotter(branchIds: string[]): Promise<{ balanceAsOf: (branchId: string, cutoff: Date, excludeTransferId?: string) => ReturnType<typeof foldBranchGoodsBalance> } | null> {
  const ids = [...new Set(branchIds)];
  if (ids.length === 0) return null;
  const [dispatches, branchPayments, settlements, cashGiven, transfers, openings, expenses, attributed] = await Promise.all([
    prisma.branchGoodsDispatch.findMany({ where: { branchId: { in: ids }, status: "approved" }, select: { branchId: true, ...BRANCH_GOODS_DISPATCH_FOLD_SELECT } }),
    prisma.branchPayment.findMany({ where: { branchId: { in: ids }, status: "approved" }, select: { branchId: true, ...BRANCH_PAYMENT_FOLD_SELECT } }),
    prisma.branchGoodsSettlement.findMany({ where: { branchId: { in: ids }, status: "approved" }, select: { branchId: true, ...BRANCH_GOODS_SETTLEMENT_FOLD_SELECT } }),
    prisma.branchCashGiven.findMany({ where: { branchId: { in: ids }, status: "approved" }, select: { branchId: true, ...BRANCH_CASH_GIVEN_FOLD_SELECT } }),
    prisma.branchToBranchPayment.findMany({ where: { status: "approved", OR: [{ fromBranchId: { in: ids } }, { toBranchId: { in: ids } }] }, select: { id: true, fromBranchId: true, toBranchId: true, ...BRANCH_TRANSFER_FOLD_SELECT } }),
    prisma.branchGoodsOpeningBalance.findMany({ where: { branchId: { in: ids } } }),
    prisma.companyExpense.findMany({ where: { branchId: { in: ids }, ...BRANCH_EXPENSE_FOLD_WHERE }, select: { branchId: true, ...BRANCH_EXPENSE_FOLD_SELECT } }),
    loadBranchAttributedPayments(ids),
  ]);
  const payments = [...branchPayments, ...attributed];
  const openingByBranch = new Map(openings.map((o) => [o.branchId, o]));
  return {
    balanceAsOf(branchId, cutoff, excludeTransferId) {
      const upTo = <T extends { date: Date }>(rows: T[]) => rows.filter((r) => r.date <= cutoff);
      return foldBranchGoodsBalance(
        upTo(dispatches.filter((d) => d.branchId === branchId)),
        upTo(payments.filter((p) => p.branchId === branchId)),
        openingAmountsAsOf(openingByBranch.get(branchId) ?? null, new Date(cutoff.getTime() + 1)),
        upTo(settlements.filter((s) => s.branchId === branchId)),
        upTo(cashGiven.filter((c) => c.branchId === branchId)),
        upTo(transfers.filter((t) => t.fromBranchId === branchId && t.id !== excludeTransferId)),
        upTo(transfers.filter((t) => t.toBranchId === branchId && t.id !== excludeTransferId)),
        upTo(expenses.filter((e) => e.branchId === branchId)),
      );
    },
  };
}

// Balance only, for the Goods Dispatch/Payment forms' live display and for the authoritative
// re-check inside approveBranchPayment's advisory lock (re-read via the `client` param — see
// LOCK.BRANCH_GOODS_BALANCE in lib/txRetry.ts).
export async function getBranchGoodsBalanceOnly(branchId: string, client: PrismaOrTx = prisma): Promise<{ balanceCdf: number; balanceUsd: number }> {
  const [dispatches, branchPayments, opening, settlements, cashGiven, transfersOut, transfersIn, expenses, attributed] = await Promise.all([
    client.branchGoodsDispatch.findMany({ where: { branchId, status: "approved" }, select: BRANCH_GOODS_DISPATCH_FOLD_SELECT }),
    client.branchPayment.findMany({ where: { branchId, status: "approved" }, select: BRANCH_PAYMENT_FOLD_SELECT }),
    client.branchGoodsOpeningBalance.findUnique({ where: { branchId } }),
    client.branchGoodsSettlement.findMany({ where: { branchId, status: "approved" }, select: BRANCH_GOODS_SETTLEMENT_FOLD_SELECT }),
    client.branchCashGiven.findMany({ where: { branchId, status: "approved" }, select: BRANCH_CASH_GIVEN_FOLD_SELECT }),
    client.branchToBranchPayment.findMany({ where: { fromBranchId: branchId, status: "approved" }, select: BRANCH_TRANSFER_FOLD_SELECT }),
    client.branchToBranchPayment.findMany({ where: { toBranchId: branchId, status: "approved" }, select: BRANCH_TRANSFER_FOLD_SELECT }),
    client.companyExpense.findMany({ where: { branchId, ...BRANCH_EXPENSE_FOLD_WHERE }, select: BRANCH_EXPENSE_FOLD_SELECT }),
    loadBranchAttributedPayments([branchId], client),
  ]);
  const { balanceCdf, balanceUsd } = foldBranchGoodsBalance(dispatches, [...branchPayments, ...attributed], openingAmountsAsOf(opening, await businessDayEndNow()), settlements, cashGiven, transfersOut, transfersIn, expenses);
  return { balanceCdf, balanceUsd };
}

// Every date field here is a "YYYY-MM-DD" string, never a Date — this whole shape crosses into
// BranchGoodsDetailModal ("use client") via getBranchGoodsDetailAction, and a raw Date object
// re-formatted in the viewer's own browser can shift by a day depending on the browser's
// timezone (see lib/format.ts's fmtDate comment). Converted once, here, via fmtDateInput —
// itself safe because it always runs server-side, in the same process the Date was read from.
export type BranchGoodsDetail = {
  id: string; name: string; manager: string;
  balanceCdf: number; balanceUsd: number;
  openingCdf: number; openingUsd: number; openingEffectiveDate: string | null; openingNote: string;
  dispatches: {
    id: string; seq: number; date: string; currency: string; totalValue: number; notes: string; status: string;
    // This dispatch's OWN stored rate — the transaction history converts a cross-currency dispatch
    // with it, exactly as foldBranchGoodsBalance does; never the company's current rate.
    exchangeRate: number | null;
    lines: { productName: string; quantity: number; lineTotal: number }[];
  }[];
  payments: {
    id: string; seq: number; date: string; amountCdf: number; amountUsd: number;
    settlementDirection: string; flowDirection: string; exchangeRate: number | null;
    method: string; referenceNumber: string; notes: string; status: string; locked: boolean; createdByName: string;
  }[];
  // Goods Settlements (2026-09-14) — a branch settling what it owes with physical goods, same
  // Branch Profile visibility payments/dispatches already have. `lines` (2026-09-19 — "make
  // Branch Goods Settlement match Supplier Goods Settlement") mirrors `dispatches.lines` above and
  // SupplierDetailModal's own goodsSettlements[].lines exactly — the real per-product goods a
  // settlement covers must be visible here too, same as a Dispatch's own lines already are.
  settlements: {
    id: string; seq: number; date: string; amountCdf: number; amountUsd: number; exchangeRate: number | null;
    // The legacy single-currency fields — a settlement from before amountCdf/amountUsd existed
    // carries only these (see goodsSettlementNativeAmounts, lib/currencySettlementMath.ts).
    currency: string; totalValue: number;
    notes: string; status: string;
    lines: { productName: string; quantity: number; unitCost: number; lineTotal: number }[];
  }[];
  // "Give Cash" records — cash Faraj handed to this branch (increases what it owes).
  cashGiven: {
    id: string; seq: number; date: string; amountCdf: number; amountUsd: number; exchangeRate: number | null;
    method: string; referenceNumber: string; notes: string; createdByName: string; status: string;
  }[];
  // Supplier / Declarer payments attributed to this branch (2026-11-28) — every status for the history; only approved ones reduce the balance.
  attributedPayments: { id: string; reference: string; date: string; amountCdf: number; amountUsd: number; exchangeRate: number | null; description: string; status: string }[];
  // Expenses Faraj paid on this branch's behalf (2026-09-27) — only rows saved under the
  // branch-balance rule (affectsBranchBalance), every status, so the pop-up's history can show a
  // pending one as pending while the running balance (buildLedger) counts approved ones only.
  expenses: {
    id: string; seq: number; date: string; amount: number; currency: string; exchangeRate: number | null;
    categoryName: string; description: string; status: string;
  }[];
};

export async function getBranchGoodsDetail(branchId: string): Promise<BranchGoodsDetail | null> {
  const b = await prisma.branch.findUnique({
    where: { id: branchId },
    include: {
      goodsDispatches: { orderBy: { date: "desc" }, include: { lines: true } },
      payments: { orderBy: { date: "desc" }, include: { createdBy: true } },
      branchGoodsSettlements: { orderBy: { date: "desc" }, include: { lines: true } },
      cashGiven: { orderBy: { date: "desc" }, include: { createdBy: true } },
      ...BRANCH_TRANSFER_FOLD_INCLUDE,
      companyExpenses: { where: { affectsBranchBalance: true }, orderBy: { date: "desc" }, include: { category: { select: { name: true } } } },
      supplierPayments: { where: { affectsBranchBalance: true, kind: "payment" }, orderBy: { date: "desc" }, include: { supplier: { select: { name: true } } } },
      declarerPayments: { where: { affectsBranchBalance: true }, orderBy: { date: "desc" }, include: { declarer: { select: { name: true } } } },
      transportPayments: { where: { affectsBranchBalance: true }, orderBy: { date: "desc" }, include: { driver: { select: { name: true } }, transport: { select: { seq: true, transporterName: true } } } },
      driverPayments: { where: { affectsBranchBalance: true }, orderBy: { date: "desc" }, include: { driver: { select: { name: true } } } },
      paidExpenses: { orderBy: { date: "desc" }, include: { category: { select: { name: true } } } },
      goodsOpeningBalance: true,
    },
  });
  if (!b) return null;
  const legs = (r: SingleCurrencyPaid) => { const x = singleCurrencyAttributed([r])[0]; return { amountCdf: x.amountCdf, amountUsd: x.amountUsd }; };
  const approvedOnly = <T extends { status: string }>(rows: T[]) => rows.filter((r) => r.status === "approved");
  const { balanceCdf, balanceUsd, openingCdf, openingUsd } = foldBranchGoodsBalance(
    b.goodsDispatches.filter((d) => d.status === "approved"), [...b.payments.filter((p) => p.status === "approved"), ...branchPaidRows({ supplierPayments: approvedOnly(b.supplierPayments), declarerPayments: approvedOnly(b.declarerPayments), transportPayments: approvedOnly(b.transportPayments), driverPayments: approvedOnly(b.driverPayments), paidExpenses: approvedOnly(b.paidExpenses) })], openingAmountsAsOf(b.goodsOpeningBalance, await businessDayEndNow()),
    b.branchGoodsSettlements.filter((s) => s.status === "approved"), b.cashGiven.filter((g) => g.status === "approved"), b.transfersOut, b.transfersIn,
    b.companyExpenses.filter((e) => e.status === "approved"),
  );
  return {
    id: b.id, name: b.name, manager: b.manager,
    balanceCdf, balanceUsd,
    openingCdf, openingUsd, // account convention (positive = owes), straight from the fold
    openingEffectiveDate: b.goodsOpeningBalance?.effectiveDate ? fmtDateInput(b.goodsOpeningBalance.effectiveDate) : null, openingNote: b.goodsOpeningBalance?.notes ?? "",
    settlements: b.branchGoodsSettlements.map((s) => ({
      id: s.id, seq: s.seq, date: fmtDateInput(s.date), amountCdf: s.amountCdf, amountUsd: s.amountUsd, exchangeRate: s.exchangeRate,
      currency: s.currency, totalValue: s.totalValue,
      notes: s.notes, status: s.status,
      lines: s.lines.map((l) => ({ productName: l.productName, quantity: l.quantity, unitCost: l.unitCost, lineTotal: l.lineTotal })),
    })),
    dispatches: b.goodsDispatches.map((d) => ({
      id: d.id, seq: d.seq, date: fmtDateInput(d.date), currency: d.currency, totalValue: d.totalValue, notes: d.notes, status: d.status,
      exchangeRate: d.exchangeRate,
      lines: d.lines.map((l) => ({ productName: l.productName, quantity: l.quantity, lineTotal: l.lineTotal })),
    })),
    payments: b.payments.map((p) => ({
      id: p.id, seq: p.seq, date: fmtDateInput(p.date), amountCdf: p.amountCdf, amountUsd: p.amountUsd,
      settlementDirection: p.settlementDirection, flowDirection: p.flowDirection, exchangeRate: p.exchangeRate,
      method: p.method, referenceNumber: p.referenceNumber, notes: p.notes,
      status: p.status, locked: p.locked, createdByName: p.createdBy?.name ?? "—",
    })),
    cashGiven: b.cashGiven.map((g) => ({
      id: g.id, seq: g.seq, date: fmtDateInput(g.date), amountCdf: g.amountCdf, amountUsd: g.amountUsd, exchangeRate: g.exchangeRate,
      method: g.method, referenceNumber: g.referenceNumber, notes: g.notes, createdByName: g.createdBy?.name ?? "—", status: g.status,
    })),
    attributedPayments: [
      ...b.supplierPayments.map((p) => ({ id: p.id, reference: p.referenceNumber || paymentNumber(p.seq), date: fmtDateInput(p.date), amountCdf: p.amountCdf, amountUsd: p.amountUsd, exchangeRate: p.exchangeRate, description: `Supplier Payment — ${p.supplier.name}`, status: p.status })),
      ...b.declarerPayments.map((p) => ({ id: p.id, reference: p.referenceNumber || paymentNumber(p.seq), date: fmtDateInput(p.date), amountCdf: p.amountCdf, amountUsd: p.amountUsd, exchangeRate: p.exchangeRate, description: `Declarer Payment — ${p.declarer.name}`, status: p.status })),
      ...b.transportPayments.map((p) => ({ id: p.id, reference: p.referenceNumber || paymentNumber(p.seq), date: fmtDateInput(p.date), ...legs(p), exchangeRate: p.exchangeRate, description: `Transport Payment — ${p.driver?.name || p.transport.transporterName || "Transport"} (${transportNumber(p.transport.seq)})`, status: p.status })),
      ...b.driverPayments.map((p) => ({ id: p.id, reference: p.referenceNumber || paymentNumber(p.seq), date: fmtDateInput(p.date), ...legs(p), exchangeRate: p.exchangeRate, description: `Driver Payment — ${p.driver.name}`, status: p.status })),
      ...b.paidExpenses.map((e) => ({ id: e.id, reference: companyExpenseNumber(e.seq), date: fmtDateInput(e.date), ...legs(e), exchangeRate: e.exchangeRate, description: `General Expense — ${e.category.name}`, status: e.status })),
    ],
    expenses: b.companyExpenses.map((e) => ({
      id: e.id, seq: e.seq, date: fmtDateInput(e.date), amount: e.amount, currency: e.currency, exchangeRate: e.exchangeRate,
      categoryName: e.category.name, description: e.description, status: e.status,
    })),
  };
}

// Company-wide (or access-scoped) Outstanding CDF trend, for the Branches Overview dashboard's
// chart — NOT a new balance formula: every point is the exact same foldBranchGoodsBalance used
// everywhere else, just evaluated "as of" a series of past cutoff dates and summed across
// branches, from the real dispatch/payment/opening rows (nothing fabricated). CDF only, per the
// app-wide rule that CDF and USD are never combined into one chart. Today = a 2-point view
// (yesterday close vs. now — there's no intraday granularity to show); Week = last 7 days;
// Month = last 30 days.
export async function getBranchGoodsOutstandingTrend(branchIds?: string[]): Promise<{ today: number[]; week: number[]; month: number[] }> {
  const branches = await prisma.branch.findMany({ where: { type: "branch", active: true, ...(branchIds ? { id: { in: branchIds } } : {}) }, select: { id: true } });
  const ids = branches.map((b) => b.id);
  if (ids.length === 0) return { today: [0, 0], week: Array(7).fill(0), month: Array(30).fill(0) };

  const [dispatches, branchPayments, settlements, openings, cashGivenRows, transferRows, expenseRows, attributed] = await Promise.all([
    prisma.branchGoodsDispatch.findMany({ where: { branchId: { in: ids }, status: "approved" }, select: { branchId: true, ...BRANCH_GOODS_DISPATCH_FOLD_SELECT } }),
    prisma.branchPayment.findMany({ where: { branchId: { in: ids }, status: "approved" }, select: { branchId: true, ...BRANCH_PAYMENT_FOLD_SELECT } }),
    prisma.branchGoodsSettlement.findMany({ where: { branchId: { in: ids }, status: "approved" }, select: { branchId: true, ...BRANCH_GOODS_SETTLEMENT_FOLD_SELECT } }),
    prisma.branchGoodsOpeningBalance.findMany({ where: { branchId: { in: ids } } }),
    prisma.branchCashGiven.findMany({ where: { branchId: { in: ids }, status: "approved" }, select: { branchId: true, ...BRANCH_CASH_GIVEN_FOLD_SELECT } }),
    prisma.branchToBranchPayment.findMany({ where: { status: "approved", OR: [{ fromBranchId: { in: ids } }, { toBranchId: { in: ids } }] }, select: { fromBranchId: true, toBranchId: true, ...BRANCH_TRANSFER_FOLD_SELECT } }),
    prisma.companyExpense.findMany({ where: { branchId: { in: ids }, ...BRANCH_EXPENSE_FOLD_WHERE }, select: { branchId: true, ...BRANCH_EXPENSE_FOLD_SELECT } }),
    loadBranchAttributedPayments(ids),
  ]);
  const payments = [...branchPayments, ...attributed];
  const openingByBranch = new Map(openings.map((o) => [o.branchId, o]));
  const dispatchesByBranch = new Map<string, typeof dispatches>();
  const paymentsByBranch = new Map<string, typeof payments>();
  const settlementsByBranch = new Map<string, typeof settlements>();
  for (const id of ids) { dispatchesByBranch.set(id, []); paymentsByBranch.set(id, []); settlementsByBranch.set(id, []); }
  for (const d of dispatches) dispatchesByBranch.get(d.branchId)?.push(d);
  for (const p of payments) paymentsByBranch.get(p.branchId)?.push(p);
  for (const s of settlements) settlementsByBranch.get(s.branchId)?.push(s);

  function totalAsOf(cutoff: Date): number {
    let total = 0;
    for (const id of ids) {
      const bDispatches = dispatchesByBranch.get(id)!.filter((d) => d.date <= cutoff);
      const bPayments = paymentsByBranch.get(id)!.filter((p) => p.date <= cutoff);
      const bSettlements = settlementsByBranch.get(id)!.filter((s) => s.date <= cutoff);
      const bCashGiven = cashGivenRows.filter((c) => c.branchId === id && c.date <= cutoff);
      const bOut = transferRows.filter((t) => t.fromBranchId === id && t.date <= cutoff);
      const bIn = transferRows.filter((t) => t.toBranchId === id && t.date <= cutoff);
      const bExpenses = expenseRows.filter((e) => e.branchId === id && e.date <= cutoff);
      // `cutoff` is inclusive (date <= cutoff), so the opening is in force when effective on that day.
      total += foldBranchGoodsBalance(bDispatches, bPayments, openingAmountsAsOf(openingByBranch.get(id) ?? null, new Date(cutoff.getTime() + 1)), bSettlements, bCashGiven, bOut, bIn, bExpenses).balanceCdf;
    }
    return total;
  }

  // Anchored on startOfToday(tz) — the configured COMPANY TIMEZONE's business-date "today" — never
  // a fresh `new Date()` read through local setters, which resolved "today" and "end of day N
  // days ago" against the server's own ambient timezone (2026-09-17 "Fix and Standardize All Date
  // Handling"). endOfBusinessDate gives the exact same "23:59:59.999 UTC of that calendar day"
  // cutoff every other business-date range boundary in this app already uses.
  const today = startOfToday(await getConfiguredTimezone());
  const now = endOfBusinessDate(fmtDateInput(today));
  const endOfDaysAgo = (n: number) => endOfBusinessDate(fmtDateInput(addDays(today, -n)));

  return {
    today: [endOfDaysAgo(1), now].map(totalAsOf),
    week: Array.from({ length: 7 }, (_, i) => endOfDaysAgo(6 - i)).map(totalAsOf),
    month: Array.from({ length: 30 }, (_, i) => endOfDaysAgo(29 - i)).map(totalAsOf),
  };
}

// SupplierPayment.kind value for "Receive Cash" — defined once in lib/accountSigns.ts, re-exported
// here for the callers that already import it from this module.
export { SUPPLIER_RECEIVE_CASH };

// Total supplier payments in a scope — "today" for the dashboard's Today figure, "all" for
// Overall. Used to deduct from Total Cash Collected when computing Available Cash. Only
// *approved* payments count — a pending payment hasn't actually left the till yet.
export const getSupplierPaymentsTotal = cache(async (scope: "today" | "all"): Promise<{ cdf: number; usd: number }> => {
  const where = { status: "approved", ...(scope === "today" ? { date: startOfToday(await getConfiguredTimezone()) } : {}) };
  // NET cash out to suppliers: Pay Supplier rows minus Receive Cash rows (kind "receive_cash",
  // 2026-09-21 — the supplier handing cash TO Faraj, a real inflow). getAvailableCash subtracts this
  // figure, so a Receive Cash raises Available Cash by exactly its own amounts and its formula
  // needed no change. This is CASH only — the account-balance sign is supplierPaymentAccountSign's.
  const rows = await prisma.supplierPayment.findMany({ where: { ...where, ...COMPANY_CASH_PAYMENT_WHERE }, select: { amountCdf: true, amountUsd: true, kind: true } });
  const paid = sumPayments(rows.filter((r) => !isSupplierReceiveCash(r.kind)));
  const received = sumPayments(rows.filter((r) => isSupplierReceiveCash(r.kind)));
  return { cdf: paid.cdf - received.cdf, usd: paid.usd - received.usd };
});

// Total branch payments, all-time, approved only — ADDED to Available Cash (getAvailableCash
// below). 2026-09-14 "Cash FROM Branch must increase cash" fix: a Branch Payment is money a
// branch pays TO Head Office (the "Receive Payment" form — see RecordBranchPaymentForm.tsx's own
// title) — a real cash INFLOW to Head Office, never an outflow. This function's role changed from
// "deducted from Available Cash" to "added to Available Cash"; the query/exclusion logic below is
// completely unchanged (still the exact same set of payments, for the exact same double-counting
// reason), only the SIGN it's applied with in getAvailableCash flipped from `-` to `+` to match.
// Deliberately uses sumPayments (the plain, unconverted amountCdf/amountUsd sum), NOT
// foldBranchGoodsBalance's settlement-aware fold — a payment's amountCdf/amountUsd always
// represent the actual physical cash the branch paid, regardless of settlementDirection (see
// applyCurrencySettlementDirection in lib/currencySettlementMath.ts): settlementDirection only
// decides which currency's OUTSTANDING BALANCE the payment settles, never which currency's cash
// physically moved. So a 1,000 USD payment with settlementDirection "usd_to_cdf" (settling the
// branch's CDF debt) still hands Head Office 1,000 real USD — Available Cash USD rises by 1,000,
// never by the converted 2,500,000 CDF equivalent, and Available Cash CDF is untouched by that
// same payment.
//
// EXCLUDES payments whose linked Daily Report is itself already approved AND already covered by
// reportsNet's own date window (2026-08-28 fix, found during a full cash-flow audit) — see
// lib/branchDailyLink.ts's own header comment for the full linking design. When a Branch Payment
// auto-creates or rolls into a Daily Report (the common case: no report existed yet for that
// branch/date), that report's cashCdf/cashUsd are the exact sum of its linked payments' own
// amounts (recomputeLinkedDailyReportTotals) — so the moment that report is approved (in
// lockstep with its payments, see syncApprovalToLinkedReport), the SAME cash already flows into
// Available Cash via reportsNet/branchNetApprovedCash (reportsNet already ADDS a report's
// cashCdf/cashUsd — this was always correctly additive, which is exactly why a LINKED payment
// never showed this bug). Also adding it here would double-count one real cash event as
// "+collected" twice — the exact "must not be counted twice" failure mode.
//
// `reportsNetFloor` must be the EXACT SAME cutoff getAvailableCash computes for reportsNet
// (Opening Cash Balance's effectiveDate when set and already active, else null for "no floor,
// every approved report counts"). A linked-and-approved payment whose OWN date falls before that
// floor is NOT excluded — reportsNet's own date filter already skips that report, so this is the
// only place left to add that payment's cash; excluding it too would drop it from Available
// Cash entirely. Passing null here (no Opening Balance active) means reportsNet is fully
// unbounded, so every linked-and-approved payment is excluded regardless of date, matching it
// exactly.
//
// A payment whose linked report ISN'T approved yet (a sibling payment on the same report is
// still pending) is NOT excluded either way — that cash hasn't reached reportsNet yet, so it
// must still be added directly here; excluding it too would silently drop it from Available
// Cash until the sibling gets approved. A genuinely UNLINKED payment (dailyReportId null — a
// manual report already existed for that branch/date) always adds normally: it represents
// real cash never reflected in any Daily Report at all.
export const getBranchPaymentsTotal = cache(async (reportsNetFloor: Date | null): Promise<{ cdf: number; usd: number }> => {
  const rows = await prisma.branchPayment.findMany({
    where: {
      status: "approved",
      OR: [
        { dailyReportId: null },
        { dailyReport: { status: { not: "approved" } } },
        ...(reportsNetFloor ? [{ date: { lt: reportsNetFloor } }] : []),
      ],
    },
    select: { amountCdf: true, amountUsd: true },
  });
  const total = sumPayments(rows);
  if (reportsNetFloor) return total;
  // 2026-09-14 "apply the Branch-inflow fix everywhere, verify reconciliation" audit — found a
  // real double-count this uncovered specifically in the no-Opening-Balance fallback: when no
  // floor is set, getAvailableCash's reportsNet falls back to
  // `overallCash.cashCdf - allTimeExpenses.cdf`, and overallCash (getOverallCashCollected) ALREADY
  // folds in every TRUE ORPHAN Branch Payment's cash via getOrphanedBranchPaymentsTotal (an
  // unlinked payment whose branch+date has NO Daily Report at all — see that function's own
  // "occupied" check). That set is a STRICT SUBSET of this function's own `rows` above (which
  // includes every unlinked payment regardless of whether some OTHER report happens to exist for
  // that day) — before this fix, subtracting the full `total` here against that already-orphan-
  // inclusive reportsNet happened to net to roughly zero for the overlapping subset (the old, now-
  // corrected "outflow" sign masked this), but adding both now double-counts it instead. Subtract
  // exactly that overlapping subset back out so it's counted once, via reportsNet, exactly like
  // the with-a-floor path never counts it here at all (branchNetApprovedCash only reads Daily
  // Report cashCdf/expenses, never BranchPayment, so it never overlaps with this function).
  // Non-orphan unlinked payments (a report exists but this payment isn't linked to it) and
  // not-yet-approved-linked payments are untouched by this subtraction — reportsNet/overallCash
  // never includes their cash at all, so they still need to flow through this function in full.
  const orphaned = await getOrphanedBranchPaymentsTotal();
  return { cdf: total.cdf - orphaned.cdf, usd: total.usd - orphaned.usd };
});

// Total Declarer payments, all-time, approved only — SUBTRACTED from Available Cash below
// (2026-09-17 "Cash Flow — Declarer Payments Missing"): a Declarer Payment is Faraj paying cash TO
// a Declarer to settle declaration fees (foldDeclarerBalance's own sign convention, lib/declarers.ts
// — a payment REDUCES what the Declarer owes us), the same direction as a Supplier Payment, never
// an inflow like Branch/Customer Payment. No linked-Daily-Report double-count concern exists for
// this model (that mechanism is specific to BranchPayment — see getBranchPaymentsTotal's own
// comment), so a plain all-time approved sum is correct and complete.
export const getDeclarerPaymentsTotal = cache(async (): Promise<{ cdf: number; usd: number }> => {
  const rows = await prisma.declarerPayment.findMany({ where: { status: "approved", ...COMPANY_CASH_PAYMENT_WHERE }, select: { amountCdf: true, amountUsd: true } });
  return sumPayments(rows);
});

// Total Customer payments, all-time, approved only — ADDED to Available Cash below (2026-09-17
// "Cash Flow — Customer Payments Missing"): a Customer Payment is a customer paying Faraj cash
// (foldCustomerBalance's own sign convention, lib/customers.ts — a payment REDUCES the customer's
// receivable), the same direction as a Branch Payment. No linked-Daily-Report double-count concern
// here either — same reasoning as getDeclarerPaymentsTotal above.
export const getCustomerPaymentsTotal = cache(async (): Promise<{ cdf: number; usd: number }> => {
  const rows = await prisma.customerPayment.findMany({ where: { status: "approved" }, select: { amountCdf: true, amountUsd: true } });
  return sumPayments(rows);
});

// Total Transport payments, all-time — SUBTRACTED from Available Cash below (2026-09-20 "Correct
// Transport Workflow"): a Transport Payment is Faraj paying cash to a transporter, the same
// outflow direction as a Supplier/Declarer Payment. Recording a Transport itself (the obligation)
// has ZERO cash effect — only TransportPayment rows are read here, exactly matching the ticket's
// own rule ("Recording transport creates an obligation. Paying transport creates the cash
// transaction."). Unlike sumPayments' rows (dual amountCdf/amountUsd), each TransportPayment row
// carries a SINGLE amount+currency (Transport is deliberately single-currency — see Transport's
// own schema comment), so this buckets by that currency directly instead of reusing sumPayments.
// TransportPayment follows the SupplierPayment lifecycle (2026-10-01): a saved payment is pending
// and moves no cash until approved, so only APPROVED rows count here. Rows saved before the
// lifecycle existed are approved by migration, so historical cash is unchanged.
export const getTransportPaymentsTotal = cache(async (): Promise<{ cdf: number; usd: number }> => {
  const [rows, driverRows] = await Promise.all([
    prisma.transportPayment.findMany({ where: { status: "approved", ...COMPANY_CASH_PAYMENT_WHERE }, select: { amount: true, currency: true } }),
    // "Other" payments to a driver (DriverPayment, 2026-10-29): cash out for the FULL approved amount, exactly like a transport payment
    // (how it is split between the driver's outstanding and an amount owed to the driver never changes the cash that left).
    prisma.driverPayment.findMany({ where: { status: "approved", ...COMPANY_CASH_PAYMENT_WHERE }, select: { amount: true, currency: true } }),
  ]);
  let cdf = 0, usd = 0;
  for (const r of [...rows, ...driverRows]) { if (r.currency === "USD") usd += r.amount; else cdf += r.amount; }
  return { cdf, usd };
});

// Total cash GIVEN to branches ("Give Cash", BranchCashGiven), all-time — SUBTRACTED from
// Available Cash below: Faraj handing cash to a branch is a real outflow, the opposite direction
// of a Branch Payment. The CASH effect is always the real amounts paid out (amountCdf/amountUsd) —
// never the cross-converted "both" figure, which exists only for the branch's OUTSTANDING balance.
// Pending/approved lifecycle (2026-11-02): only APPROVED records count (a pending one moves nothing); every row saved before the lifecycle is approved + locked.
export const getBranchCashGivenTotal = cache(async (): Promise<{ cdf: number; usd: number }> => {
  const sum = await prisma.branchCashGiven.aggregate({ where: { status: "approved" }, _sum: { amountCdf: true, amountUsd: true } });
  return { cdf: sum._sum.amountCdf ?? 0, usd: sum._sum.amountUsd ?? 0 };
});

// All-time approved Expense Management expenses — the EXPENSE-REPORTING total (the Dashboard /
// General Report "Expenses" figure and the Expenses page's own all-time KPI). It is NOT a cash
// figure: Available Cash is the canonical cash ledger's closing balance (getCashAtHand →
// getCashLedger), and since 2026-09-27 that ledger EXCLUDES branch expenses (affectsBranchBalance —
// they change the branch's outstanding balance, never company cash), so this total can be larger
// than the expense outflow the cash ledger shows. A CompanyExpense only counts once approved (see
// approveCompanyExpense in app/actions.ts) — draft/submitted/rejected/cancelled rows contribute nothing.
export async function getApprovedCompanyExpensesTotal(): Promise<{ cdf: number; usd: number }> {
  const rows = await prisma.companyExpense.findMany({
    where: { status: "approved" },
    select: { amount: true, currency: true },
  });
  return sumByCurrency(rows);
}

export type OpeningBalance = {
  id: string; amountUsd: number; amountCdf: number; effectiveDate: Date; notes: string;
  // The historical CDF-per-USD snapshot entered with the CDF opening, or null when none was recorded (every opening saved before 2026-11-04).
  exchangeRate: number | null;
  createdByName: string; updatedByName: string | null; updatedAt: Date;
};

// The company's one-time starting cash position (see schema comment on OpeningCashBalance) —
// null until an admin sets one. Deliberately NOT included in getOverallCashCollected or any
// "today" figure; it only ever feeds into getAvailableCash below.
export const getOpeningCashBalance = cache(async (): Promise<OpeningBalance | null> => {
  const row = await prisma.openingCashBalance.findFirst({
    orderBy: { createdAt: "asc" },
    include: { createdBy: true, updatedBy: true },
  });
  if (!row) return null;
  return {
    id: row.id, amountUsd: row.amountUsd, amountCdf: row.amountCdf, effectiveDate: row.effectiveDate, notes: row.notes, exchangeRate: row.exchangeRate,
    createdByName: row.createdBy?.name ?? "—", updatedByName: row.updatedBy?.name ?? null, updatedAt: row.updatedAt,
  };
});

// Currency Exchange only ever runs one direction — Available CDF Cash is always the source,
// 2026-09-17 "Currency Exchange — both sides" — the reverse direction (USD -> CDF) is now
// supported alongside the original CDF -> USD (physically taking CDF to a bureau de change and
// coming back with USD, or vice versa). `amount`/`exchangeRate`/`convertedAmount` on
// CurrencyConversion already store both sides explicitly regardless of direction — only which
// currency is the SOURCE vs the DESTINATION changes per `type`.
export type ConversionType = "CDF_TO_USD" | "USD_TO_CDF";

export const CONVERSION_RATE_TOLERANCE = 0.10; // 10% — generous enough for real bureau-de-change fees/rounding
export const DEFAULT_CONVERSION_TYPE: ConversionType = "CDF_TO_USD";

export function conversionDirectionLabel(type: ConversionType): string {
  return type === "USD_TO_CDF" ? "USD → CDF" : "CDF → USD";
}

// Rejects two distinct kinds of bad data: amounts that aren't positive numbers, and an
// amount/rate/convertedAmount combination that's mathematically inconsistent (e.g. a stray digit
// on one field) — checked against the expected converted amount, within a tolerance that still
// allows for real exchange fees. `exchangeRate` is always CDF-per-1-USD regardless of direction,
// so the expected converted amount is amount/rate for CDF->USD (dividing CDF by the CDF-per-USD
// rate gives USD) and amount*rate for USD->CDF (multiplying USD by the same rate gives CDF) — the
// mirror-image of the same formula, never a second independent one. Lives here (not
// app/actions.ts, a "use server" module whose exports must all be async) so it's directly
// unit-testable and importable by both the create/update server actions and their client-side
// form previews without duplicating the rule.
export function validateConversionAmounts(type: ConversionType, amount: number, exchangeRate: number, convertedAmount: number): string | null {
  if (!Number.isFinite(amount) || amount <= 0) return "Enter the amount to convert.";
  if (!Number.isFinite(exchangeRate) || exchangeRate <= 0) return "Enter the exchange rate used.";
  if (!Number.isFinite(convertedAmount) || convertedAmount <= 0) return "Enter the converted amount.";
  // convertOneWay (lib/currencySettlementMath.ts) — amount/exchangeRate already validated > 0
  // above, so this can never fall back to its null case.
  const expected = convertOneWay(amount, type === "USD_TO_CDF" ? "USD" : "CDF", exchangeRate) ?? 0;
  if (Math.abs(convertedAmount - expected) / expected > CONVERSION_RATE_TOLERANCE) {
    return `This doesn't add up — converting ${fmt(amount)} at that rate should give about ${fmt(expected, 2)}, not ${fmt(convertedAmount, 2)}. Double-check the figures.`;
  }
  return null;
}

// Gross USD received via recorded conversions — optionally scoped to a date range. Purely
// informational (used by report summaries to show "how much was converted this period") and is
// deliberately NOT the figure that feeds Available Cash — see getCurrencyConversionCashImpact
// below for that. A conversion only counts once it's been approved (see
// approveCurrencyConversion in app/actions.ts) — a pending conversion sits in the History table
// but does not yet affect anything, same convention as DailyReport/SupplierPayment.
export async function getCurrencyConversionsTotal(from?: Date, to?: Date): Promise<{ usd: number }> {
  const dateWhere = from && to ? { date: { gte: from, lt: to } } : {};
  const agg = await prisma.currencyConversion.aggregate({ where: { ...dateWhere, type: "CDF_TO_USD", status: "approved", deletedAt: null }, _sum: { convertedAmount: true } });
  return { usd: agg._sum.convertedAmount ?? 0 };
}

// The NET effect every approved conversion has on Available Cash — a real currency exchange:
// the entered CDF amount leaves Available CDF Cash and the converted amount arrives in Available
// USD Cash, exactly like handing CDF to a bureau de change and walking out with USD. All-time
// only (Available Cash is never scoped to a date range). A pending conversion contributes
// nothing to either side until approved; deleting/unapproving an approved one reverses cleanly
// since this is recomputed live from whatever rows are currently approved and not soft-deleted —
// no separate "reversal" bookkeeping needed.
//
// Optionally scoped to a date range (used by the Daily Report's Executive Summary to show
// "Currency Conversions" for just that one day) — with no range, this is the all-time figure
// that feeds getAvailableCash below. Conversions aren't tied to any branch in the schema, so a
// date-scoped call here is always company-wide, never per-branch.
//
// 2026-09-17 "Currency Exchange — both sides" — now folds BOTH directions: a CDF_TO_USD row
// deducts `amount` (CDF) and credits `convertedAmount` (USD), exactly as before; a USD_TO_CDF row
// is the mirror image (deducts `amount` as USD, credits `convertedAmount` as CDF). Every existing
// CDF_TO_USD row folds through the exact same arithmetic as before this change — see
// tests/currencyConversionReverse.test.ts's byte-identical regression check.
export async function getCurrencyConversionCashImpact(from?: Date, to?: Date): Promise<{ cdf: number; usd: number }> {
  const dateWhere = from && to ? { date: { gte: from, lt: to } } : {};
  const rows = await prisma.currencyConversion.findMany({
    where: { ...dateWhere, status: "approved", deletedAt: null },
    select: { type: true, amount: true, convertedAmount: true },
  });
  let cdf = 0, usd = 0;
  for (const r of rows) {
    if (r.type === "USD_TO_CDF") { usd -= r.amount; cdf += r.convertedAmount; } else { cdf -= r.amount; usd += r.convertedAmount; }
  }
  return { cdf, usd };
}

// date is a "YYYY-MM-DD" string, never Date — this crosses into CurrencyConversionHistory/
// EditConversionForm ("use client"), and a raw Date re-formatted in the viewer's own browser can
// shift by a day depending on the browser's timezone (see lib/format.ts's fmtDate comment).
// createdAt/updatedAt/approvedAt are genuine timestamps and stay as Date.
export type CurrencyConversionRow = {
  id: string; version: number; date: string; type: ConversionType; amount: number; exchangeRate: number; convertedAmount: number; notes: string;
  status: "pending" | "approved"; locked: boolean;
  createdByName: string; createdAt: Date;
  updatedByName: string | null; updatedAt: Date | null;
  approvedByName: string | null; approvedAt: Date | null;
};

// Full audit trail for the Currency Conversion History table — newest first. Editing is
// allowed (see updateCurrencyConversion), so updatedByName/updatedAt surface who last changed
// a record and when, alongside the original createdByName/createdAt and (once approved)
// approvedByName/approvedAt.
export const getCurrencyConversionHistory = cache(async (): Promise<CurrencyConversionRow[]> => {
  const rows = await prisma.currencyConversion.findMany({ where: { deletedAt: null }, orderBy: { date: "desc" }, include: { createdBy: true, updatedBy: true, approvedBy: true } });
  return rows.map((r) => ({
    id: r.id, version: r.version, date: fmtDateInput(r.date), type: r.type as ConversionType, amount: r.amount, exchangeRate: r.exchangeRate, convertedAmount: r.convertedAmount, notes: r.notes,
    status: r.status as "pending" | "approved", locked: r.locked,
    createdByName: r.createdBy?.name ?? "—", createdAt: r.createdAt,
    updatedByName: r.updatedBy?.name ?? null, updatedAt: r.updatedAt,
    approvedByName: r.approvedBy?.name ?? null, approvedAt: r.approvedAt,
  }));
});

export type AvailableCash = { cdf: number; usd: number };

// Available Cash — the company's current spendable cash. There is exactly ONE such figure;
// it is NOT split into a "today" and an "overall" version the way Total Cash Collected is.
//
// Available Cash = Opening Cash Balance + Overall Cash Collected + every approved Branch Payment
// ever − every approved Supplier Payment ever − every approved Expense ever + the net effect of
// every approved currency conversion ever (see getCurrencyConversionCashImpact — each conversion
// deducts its entered amount from the source currency and adds the converted amount to the
// destination currency, exactly like a real currency exchange). Without an opening balance set,
// this is the closed-form equivalent of the day-by-day recursive definition (previous Available
// Cash + today's collected + today's branch payments − today's supplier payments − today's
// expenses +/− today's conversions) unrolled all the way back to day one: the running total
// telescopes down to exactly "all cash collected minus all cash paid out," so computing it this
// way instead of maintaining a running balance is deliberate, not a shortcut — same result, no
// stored state that could drift out of sync with the underlying reports/payments/expenses/
// conversions. The opening balance is the one true exception — a real starting point that isn't
// derived from any report/expense/payment — added in as its own term.
//
// Branch Payments (2026-08-28 fix, sign corrected 2026-09-14 — "Cash FROM Branch must increase
// cash"): use getBranchPaymentsTotal — the RAW, unconverted amountCdf/amountUsd sum (see that
// function's own comment for why settlementDirection never changes which currency actually
// moved). A Branch Payment is a branch paying cash TO Head Office (the "Receive Payment" form),
// so it ADDS to Available Cash, mirroring Supplier Payments' own role but in the opposite
// direction (Faraj pays suppliers, branches pay Faraj). This is entirely separate from Cash
// Collected Today (Daily Report cashCdf/cashUsd, folded into reportsNet below) — approving/
// unapproving a Branch Payment never touches its linked Daily Report's own cashCdf/cashUsd
// totals, so Cash Collected Today is unaffected by this term.
//
// "Other Company Expenses" = all-time approved Expense Management spend (see
// getApprovedCompanyExpensesTotal above) — Head Office costs like rent/salaries/utilities that
// don't belong to any one branch's Daily Report. "Cash Adjustments" still has no input
// mechanism (no page requested for it), so it stays a reserved, hardcoded 0.
// THE canonical cash window (2026-09-22). Cash at hand is a fact "as of the end of today's business
// date, counted from the Opening Cash Balance":
//   from = the Opening Cash Balance's effective date, once it has arrived (null = no opening, or one
//          dated in the future → every transaction counts, exactly as before one existed). The
//          opening figure is the cash physically counted ON that date, so ANY cash movement dated
//          before it — a Daily Report, but equally a supplier payment, an expense, a conversion —
//          is already inside that figure and must not be counted again.
//   to   = tomorrow's business date (exclusive): a transaction dated in the future has not moved
//          any cash yet.
// Business dates are UTC-midnight-anchored and "today" is startOfToday(Africa/Lubumbashi) — the
// existing canonical date logic, no offsets.
export type CashWindow = { from: Date | null; to: Date };
export async function getCanonicalCashWindow(): Promise<CashWindow> {
  const [opening, tz] = await Promise.all([getOpeningCashBalance(), getConfiguredTimezone()]);
  const today = startOfToday(tz);
  return { from: opening && opening.effectiveDate <= today ? opening.effectiveDate : null, to: addDays(today, 1) };
}

// THE one cash-balance calculation: the closing balance of the canonical cash ledger
// (getCashLedger) over the canonical window. The Dashboard's Available Cash / Financial Position,
// the General Report, Faraj AI, the before/after figures in the audit log AND the Cash Report's
// "Cash at Hand" all read this — there is no second formula to drift from it.
//
// Until 2026-09-22 getAvailableCash summed its own aggregates instead, flooring ONLY Daily Reports
// at the opening date while supplier/declarer/transport payments, company expenses, conversions,
// customer payments and cash given stayed all-time — so a non-report transaction dated before the
// Opening Cash Balance (or in the future) moved the Dashboard but not the Cash Report. That was the
// production USD 1,001 difference.
export async function getCashAtHand(): Promise<AvailableCash & { window: CashWindow }> {
  const window = await getCanonicalCashWindow();
  const ledger = await getCashLedger({ from: window.from ?? undefined, to: window.to });
  const last = ledger[ledger.length - 1];
  return { cdf: last?.balanceCdf ?? 0, usd: last?.balanceUsd ?? 0, window };
}

// `overallCash` is no longer read (kept so every existing caller compiles unchanged) — the ledger
// derives revenue from the Daily Reports themselves.
export async function getAvailableCash(overallCash?: { cashCdf: number; cashUsd: number }): Promise<AvailableCash> {
  void overallCash;
  const { cdf, usd } = await getCashAtHand();
  return { cdf, usd };
}

// Available Cash and how much of its CDF can be valued in USD (2026-11-04, extended 2026-11-05) — the ONE cash calculation behind both the Cash Report and the General
// Report's Cash row. It walks the SAME canonical ledger as getCashAtHand (same window, same approved / eligible rules, every movement exactly once), so `balance`
// IS Available Cash and the Cash Report's "Cash at Hand". USD stays USD and is never converted. Every CDF movement is valued by the central rule (lib/rateResolution.ts):
//   1. the rate stored on ITS OWN source record (CashLedgerRow.rate) / the Opening Cash Balance's own optional snapshot — never today's rate when one exists; else
//   2. the ACTIVE Finance rate (`financeRate`) — a FALLBACK, listed in `fallback` (record by record), for a movement that stored no rate; else
//   3. nothing: the movement is NOT converted and NOT guessed — listed in `missing` and summed in `unconvertedCdf`.
// balance.cdf = convertedCdf + unconvertedCdf always.
//
// `generalReportUsd` (2026-11-28, owner decision) is what the General Report and the Dashboard Financial Position show for Cash: lib/cashAtHand.ts — native USD + the CDF
// CASH BALANCE ÷ the ACTIVE Finance rate. `usdEquivalent` / `fallback` / `missing` remain the movement-by-movement historical analysis described above; they no longer feed that figure.
// `valuation` = "native-usd" when CDF cash exists and no Finance rate is set (NOT CONVERTED). Read-only.
export type CashHistoricalBreakdown = {
  balance: AvailableCash; usdEquivalent: number; convertedCdf: number; unconvertedCdf: number;
  missing: { type: string; description: string; date: string; cdf: number }[];
  fallback: { type: string; description: string; date: string; cdf: number; usd: number }[]; financeRate: number | null;
  valuation: "full" | "native-usd"; generalReportUsd: number;
};
// The pure valuation: `ledger` is the canonical windowed ledger (its first row is the balance brought forward when `hasCarry`), `openingRate` the Opening Cash Balance's own
// optional snapshot, `financeRate` the active Finance rate (optional — omitted means no fallback). Exported so the rule is testable on synthetic ledgers without a database.
export function valueCashLedger(ledger: CashLedgerRow[], hasCarry: boolean, openingRate: number | null | undefined, financeRate: number | null = null): CashHistoricalBreakdown {
  const last = ledger[ledger.length - 1];
  const balance = { cdf: last?.balanceCdf ?? 0, usd: last?.balanceUsd ?? 0 };
  const ok = (r: number | null | undefined): r is number => !!r && r > 0 && Number.isFinite(r);
  const fin = ok(financeRate) ? financeRate : null;
  let converted = 0, convertedCdf = 0;
  const missing: CashHistoricalBreakdown["missing"] = [], fallback: CashHistoricalBreakdown["fallback"] = [];
  for (const row of ledger) {
    // The first row of a windowed ledger is the balance brought forward = the stored Opening Cash Balance, valued only by ITS OWN optional snapshot (else the Finance fallback).
    const isCarry = hasCarry && row === ledger[0] && row.type === "Opening Balance";
    const net = isCarry ? row.balanceCdf : row.inCdf - row.outCdf;
    if (net === 0) continue;
    const own = isCarry ? openingRate : row.rate;
    if (ok(own)) { converted += net / own; convertedCdf += net; }
    else if (fin) { converted += net / fin; convertedCdf += net; fallback.push({ type: row.type, description: row.description, date: fmtDateInput(row.date), cdf: net, usd: net / fin }); }
    else missing.push({ type: row.type, description: row.description, date: fmtDateInput(row.date), cdf: net });
  }
  const usdEquivalent = balance.usd + converted;
  const atHand = cashAtHandUsd(balance, fin);
  return { balance, usdEquivalent, convertedCdf, unconvertedCdf: balance.cdf - convertedCdf, missing, fallback, financeRate: fin, valuation: atHand.convertedUsd === null ? "native-usd" : "full", generalReportUsd: atHand.total };
}

export async function getCashHistorical(): Promise<CashHistoricalBreakdown> {
  const [window, opening, financeRate] = await Promise.all([getCanonicalCashWindow(), getOpeningCashBalance(), getActiveFinanceRate()]);
  const ledger = await getCashLedger({ from: window.from ?? undefined, to: window.to });
  return valueCashLedger(ledger, !!window.from, opening?.exchangeRate, financeRate);
}

// `branchId` narrows to one branch (branchRunningBalanceBefore below); omitted, this sums approved
// Daily Report revenue (cashCdf/cashUsd) across EVERY branch. Branch Expenses are deliberately
// NOT subtracted here (2026-09-22 "Branch Expenses must be reporting-only") — they're the
// branch's own reported spending, reporting data only, never a real cash outflow this function
// (or anything it feeds — branchRunningBalanceBefore, the daily Branch Statement's opening/closing
// cash) is allowed to net off.
async function branchNetApprovedCash(branchId: string | undefined, dateWhere: { gte?: Date; lt?: Date }): Promise<{ cdf: number; usd: number }> {
  const reports = await prisma.dailyReport.findMany({ where: { ...(branchId ? { branchId } : {}), status: "approved", deletedAt: null, date: dateWhere }, select: { cashCdf: true, cashUsd: true } });
  let cdf = 0, usd = 0;
  for (const r of reports) { cdf += r.cashCdf; usd += r.cashUsd; }
  return { cdf, usd };
}

// A branch's running CASH balance strictly BEFORE the given date, derived purely from Daily
// Report history — the "Opening Balance" a single day's CASH statement (lib/reports.ts's
// buildDailyBranchStatement) carries forward.
//
// TWO DIFFERENT BALANCES, DELIBERATELY NOT MERGED (2026-09-23 Branch Transaction Connection Audit):
//   - foldBranchGoodsBalance (above) = the branch's GOODS/ACCOUNT balance — what the branch owes
//     Faraj: Opening + Goods Dispatched + Give Cash − Branch Payments − Goods Settlements (± Branch-
//     to-Branch). This is "Branch Balance" everywhere: Branch List, Settlement Report, popup,
//     Dashboard, General Report, Branch Statement.
//   - branchRunningBalanceBefore (this) = the branch's own reported CASH position across its
//     approved Daily Reports — cash collected, never goods. It is not a duplicate of the fold and
//     must never be read as "Branch Balance".
// This is also separate from getAvailableCash (a single company-wide figure, never per-branch):
// it sums every APPROVED day's cash collected for this one branch across all history before
// `asOf`. Branch Expenses are reporting-only and never subtracted (see branchNetApprovedCash).
// Only approved money counts, matching the "confirmed money" convention used everywhere else in
// this file. Supplier Payments are
// deliberately NOT subtracted here even when tagged with this branchId — a payment's branchId
// records which branch's supplier relationship it relates to, but the cash itself is always
// disbursed from Head Office's central Available Cash (getAvailableCash already deducts every
// approved SupplierPayment company-wide, via getSupplierPaymentsTotal), never from a branch's own
// collected cash. EXCEPT (owner decision 2026-11-29) a BRANCH-PAID Supplier / Declarer payment (affectsBranchBalance): it was paid with this branch's money, so it
// is subtracted HERE (in its own currency, never converted) and is not in company cash at all (COMPANY_CASH_PAYMENT_WHERE) — each payment leaves exactly one of the two.
// A branch-paid payment's charge follows it (a CompanyExpense with paidByBranchId, lib/paymentCharges.ts chargeFunding); every other charge is a company-cash expense. lib/reports.ts's buildBranchStatement (one
// calendar day) calls this directly and is unaffected by BranchOpeningBalance below — the daily
// branch statement's own opening figure is deliberately left exactly as it always was.
export async function branchRunningBalanceBefore(branchId: string, asOf: Date): Promise<{ cdf: number; usd: number }> {
  const [collected, paid] = await Promise.all([branchNetApprovedCash(branchId, { lt: asOf }), loadBranchAttributedPayments([branchId], prisma, new Date(asOf.getTime() - 1))]);
  return paid.reduce((a, p) => ({ cdf: a.cdf - p.amountCdf, usd: a.usd - p.amountUsd }), collected);
}

// A running balance, not a single-month combination: the branch's Opening Balance plus every
// submitted Monthly Profit result from the Opening Balance's effective month through the
// selected month (inclusive), summed by currency. A month's result is added or subtracted
// exactly as entered — MonthlyBranchProfit.amount is signed and never clamped or abs()'d here,
// so a loss (a negative amount, now allowed at entry — see validateMonthlyBranchProfitInput in
// app/actions.ts) genuinely reduces the running total, several consecutive losses keep
// reducing it, and the result is allowed to go negative if losses exceed what came before.
// Reuses the same BranchOpeningBalance record getBranchOpeningPositionForMonthlyProfit reads
// rather than a second opening-balance concept, and MonthlyBranchProfit.amount directly rather than
// re-deriving a competing profit figure. Without a recorded BranchOpeningBalance, the running
// total simply starts from whatever Monthly Profit history exists, with no assumed starting
// point — the same "no manual balance → fall back to derived-from-history" shape used
// throughout this file. MonthlyBranchProfit is a small, bounded-by-real-time table (one row per
// branch per month, @@unique enforced) — fetching a branch's entire history and summing in JS
// is cheap and avoids a fragile compound (year,month) range condition in SQL.
//
// 2026-09-24 "Monthly Branch Profit Adjustment": the summing itself now lives in
// foldMonthlyProfitChain below, so the MANAGEMENT chain (recorded profit + profit adjustments —
// getBranchAdjustedTotalPosition) folds through the exact same code with the adjustments simply
// appended as extra signed entries. This function's own result (the RECORDED chain, adjustments
// excluded) is unchanged.
export type MonthlyChainEntry = { month: number; year: number; amount: number; currency: string };
export type MonthlyChainOpening = { amountCdf: number; amountUsd: number; effectiveDate: Date } | null;

export function foldMonthlyProfitChain(opening: MonthlyChainOpening, entries: readonly MonthlyChainEntry[], month: number, year: number): { cdf: number; usd: number } {
  const selectedPeriod = year * 12 + month;
  // effectiveDate is UTC-midnight-anchored (parseBusinessDate's own convention) — UTC getters,
  // never local ones, which would re-interpret it through the server's own ambient timezone and
  // can shift the resolved month/year by one (2026-09-17 "Master Date Architecture" audit).
  const startPeriod = opening ? opening.effectiveDate.getUTCFullYear() * 12 + (opening.effectiveDate.getUTCMonth() + 1) : -Infinity;
  let cdf = opening?.amountCdf ?? 0;
  let usd = opening?.amountUsd ?? 0;
  for (const p of entries) {
    const period = p.year * 12 + p.month;
    if (period < startPeriod || period > selectedPeriod) continue;
    if (p.currency === "USD") usd += p.amount; else cdf += p.amount;
  }
  return { cdf, usd };
}

export async function getBranchTotalPosition(branchId: string, month: number, year: number): Promise<{ cdf: number; usd: number }> {
  const [opening, allProfits] = await Promise.all([
    prisma.branchOpeningBalance.findUnique({ where: { branchId } }),
    prisma.monthlyBranchProfit.findMany({ where: { branchId, deletedAt: null }, select: { month: true, year: true, amount: true, currency: true } }),
  ]);
  return foldMonthlyProfitChain(opening, allProfits, month, year);
}

// The MANAGEMENT running balance (2026-09-24 "Monthly Branch Profit Adjustment"): the same
// Opening Balance, the same recorded MonthlyBranchProfit entries, folded by the same
// foldMonthlyProfitChain — plus every live BranchProfitAdjustment (signed, exactly as stored)
// appended as further entries, so Balance After = Opening + Adjusted Monthly Profit/Loss where
// Adjusted = Recorded + Σ adjustments. With no adjustments anywhere in a branch's history this
// is numerically identical to getBranchTotalPosition. Only Monthly Branch Performance's own
// management chain reads this; no cash/goods/inventory figure does.
export async function getBranchAdjustedTotalPosition(branchId: string, month: number, year: number): Promise<{ cdf: number; usd: number }> {
  const [opening, allProfits, allAdjustments] = await Promise.all([
    prisma.branchOpeningBalance.findUnique({ where: { branchId } }),
    prisma.monthlyBranchProfit.findMany({ where: { branchId, deletedAt: null }, select: { month: true, year: true, amount: true, currency: true } }),
    getProfitAdjustmentHistoryEntries([branchId]),
  ]);
  return foldMonthlyProfitChain(opening, [...allProfits, ...allAdjustments], month, year);
}

// The Branch Performance "Opening Balance" for a given month — the SAME running Monthly
// Profit/Loss chain getBranchTotalPosition computes, evaluated at the PREVIOUS month, because a
// running balance's opening figure for month M is, by definition, month M-1's closing figure
// (Balance After). Deliberately not a second calculation: this just resolves the previous
// (month, year) and delegates straight to getBranchTotalPosition — no independent summing here.
// For the very first reporting month (the month the Branch Opening Balance's own effectiveDate
// falls in, or earlier), no MonthlyBranchProfit entry has a period before it, so
// getBranchTotalPosition(prevMonth) correctly resolves to exactly the manually configured
// BranchOpeningBalance.amount, with nothing added — matching "first month's Opening Balance IS
// the configured Branch Opening Balance" exactly, with no special-casing needed here.
//
// Deliberately never reads Daily Report cash — a branch's Monthly-Profit-based Cash Closing
// Balance display was removed from Branch Performance for exactly this reason (it read a
// different, cash-derived opening figure that could diverge from this chain and confuse the
// two). branchRunningBalanceBefore (above) remains the cash-based figure lib/reports.ts's daily
// branch statement uses — unrelated, untouched, never read by this chain either.
export async function getBranchOpeningPositionForMonthlyProfit(branchId: string, month: number, year: number): Promise<{ cdf: number; usd: number }> {
  const prevMonth = month === 1 ? 12 : month - 1;
  const prevYear = month === 1 ? year - 1 : year;
  return getBranchTotalPosition(branchId, prevMonth, prevYear);
}

// Previous calendar month, the one place that arithmetic lives for both chains.
export function previousMonth(month: number, year: number): { month: number; year: number } {
  return month === 1 ? { month: 12, year: year - 1 } : { month: month - 1, year };
}

// The management chain's Opening Balance for a month = the previous month's management Balance
// After (getBranchAdjustedTotalPosition, evaluated one month earlier) — the same delegation
// shape as getBranchOpeningPositionForMonthlyProfit above, for the adjusted chain.
export async function getBranchAdjustedOpeningPosition(branchId: string, month: number, year: number): Promise<{ cdf: number; usd: number }> {
  const prev = previousMonth(month, year);
  return getBranchAdjustedTotalPosition(branchId, prev.month, prev.year);
}
// ============================================================================
// END CASH CALCULATION SERVICE
// ============================================================================

// ---- Cash Ledger ----

export type CashLedgerRow = {
  date: Date; type: "Opening Balance" | "Revenue" | "Supplier Payment" | "Branch Payment" | "Company Expense" | "Currency Conversion" | "Declarer Payment" | "Customer Payment" | "Transport Payment" | "Give Cash" | "Receive Cash"; description: string;
  inCdf: number; outCdf: number; inUsd: number; outUsd: number;
  balanceCdf: number; balanceUsd: number;
  // The exchange rate (CDF per 1 USD) stored on the SOURCE record of this movement — the historical snapshot taken when it was entered — or null when that
  // record stores none (Daily Report revenue, Transport / Other driver payments, the Opening Cash Balance, or a payment / expense entered without one).
  // Read only by getCashHistorical (the General Report's Cash row); never part of any balance.
  rate?: number | null;
};

// A chronological "cash book" combining EVERY cash-affecting event on record, with a running
// balance. Deliberately live-computed rather than a stored ledger table: approving/unapproving a
// payment, expense, report, or conversion immediately changes what shows up here next time it's
// generated, with no separate write path that could fall out of sync (same philosophy as
// Outstanding Balance and Available Cash elsewhere in this file). `branchId` narrows the
// revenue/expense/branch-payment/company-expense side; `supplierId` narrows the supplier-payment
// side — the two dimensions don't overlap in the schema. Currency Conversions, Declarer Payments,
// and Customer Payments have neither dimension in the schema (company/party-wide only) and only
// appear in the fully unfiltered view — same convention for all three.
//
// 2026-09-14 "canonical cash movements" fix — this is now the EXACT SAME universe of real
// transactions getAvailableCash (Dashboard/General Report) reads, not a narrower four-source
// subset of it. Before this fix, Branch Payments, Company Expenses, and Currency Conversions were
// entirely invisible here even though getAvailableCash already deducted/added them — so Cash Flow
// Report's closing balance could disagree with Dashboard Available Cash by exactly the net of
// whatever of those three categories existed, with no way to explain the gap from this report
// alone. Every added source below reuses the SAME approved/status/exclusion rules its Available
// Cash counterpart already uses (getBranchPaymentsTotal, getApprovedCompanyExpensesTotal,
// getCurrencyConversionCashImpact) — never a second, competing definition of "counts" or
// "double-counted" — so this ledger's closing Balance CDF/USD now telescopes to exactly the same
// figure getAvailableCash computes (Opening Balance + every real inflow − every real outflow,
// unrolled day by day instead of collapsed into one closed-form sum).
// The rate a Currency Conversion row actually converted at: the two amounts it stored (exact by construction) — falling back to its own stored exchangeRate.
function conversionRate(amount: number, convertedAmount: number, stored: number | null | undefined, type: "CDF_TO_USD" | "USD_TO_CDF"): number | null {
  const derived = type === "CDF_TO_USD" ? amount / convertedAmount : convertedAmount / amount;
  if (Number.isFinite(derived) && derived > 0) return derived;
  return stored && stored > 0 ? stored : null;
}

export async function getCashLedger(filtersIn: { from?: Date; to?: Date; branchId?: string; supplierId?: string; backCalc?: boolean }): Promise<CashLedgerRow[]> {
  // Fetched once, up front — feeds both the Opening Balance row below (unfiltered view only) and
  // the Branch Payment exclusion window (reportsNetFloor) a few lines down. `cache()`-wrapped, so
  // this is free even though getAvailableCash also calls it in the same request.
  const opening = await getOpeningCashBalance();
  // Same startOfToday(tz) comparison as getAvailableCash's own identical reportsNetFloor — see
  // that function's comment for why a raw `new Date()` instant here is wrong.
  const reportsNetFloor = opening && opening.effectiveDate <= startOfToday(await getConfiguredTimezone()) ? opening.effectiveDate : null;
  // PERIODS STARTING BEFORE THE OPENING CASH BALANCE'S EFFECTIVE DATE (2026-10-30, reconstructed BACKWARD). The stored Opening Cash Balance is the company's
  // actual cash on its effective date ("we started with this much cash on this date" — schema; Available Cash counts only from that date), so it ALREADY
  // includes everything that happened earlier: earlier transactions must never be added on top of it (that double-counts them). A period that starts
  // earlier keeps its own start date and every eligible transaction in it appears once; its opening is the stored amount rolled BACK over the
  // eligible transactions dated in [From, effective date): opening = stored − net(those). Hence opening + the period's net movement = stored + net since the
  // effective date = the same closing the canonical window/Available Cash gives. From == effective date → exactly the stored amount; From after it →
  // stored + eligible movements since (forward). The Opening Cash Balance is never a movement row in a period that has a brought-forward row.
  // `backCalc` marks an internal rows-only call over [From, effective date): no brought-forward row, and the same "already covered by an approved
  // Daily Report" Branch Payment exclusion as the outer period. A branch/supplier-scoped book has no opening and is never rolled back.
  const scoped = !!(filtersIn.branchId || filtersIn.supplierId);
  const rollBack = !scoped && !filtersIn.backCalc && !!reportsNetFloor && !!filtersIn.from && filtersIn.from < reportsNetFloor;
  const carryOpeningIntoPeriod = !scoped && !filtersIn.backCalc && !!opening && !!filtersIn.from && !!reportsNetFloor && filtersIn.from.getTime() <= reportsNetFloor.getTime();
  const exclusionFloor = rollBack || filtersIn.backCalc ? null : reportsNetFloor;
  const filters = filtersIn;
  // Either bound may be given on its own (the canonical window has no lower bound when there is no
  // Opening Cash Balance).
  const dateWhere = filters.from || filters.to ? { date: { ...(filters.from ? { gte: filters.from } : {}), ...(filters.to ? { lt: filters.to } : {}) } } : {};

  const reports = await prisma.dailyReport.findMany({
    where: { status: "approved", deletedAt: null, ...dateWhere, ...(filters.branchId ? { branchId: filters.branchId } : {}) },
    include: { branch: true },
  });
  const payments = await prisma.supplierPayment.findMany({
    where: { status: "approved", ...COMPANY_CASH_PAYMENT_WHERE, ...dateWhere, ...(filters.supplierId ? { supplierId: filters.supplierId } : {}) }, // a branch-paid payment moved no company cash
    include: { supplier: true },
  });
  // Same exact exclusion logic as getBranchPaymentsTotal (this file, above) — a payment already
  // reflected via its linked, approved Daily Report's own cashCdf/cashUsd (the Revenue row above)
  // is excluded here so it is never counted twice. Never queried when scoped to a single supplier
  // — a supplier-scoped cash book has nothing to do with Branch Payments, same as it has nothing
  // to do with Daily Report revenue/expenses (those aren't supplier-filtered either, see `reports`
  // above).
  const branchPayments = filters.supplierId ? [] : await prisma.branchPayment.findMany({
    where: {
      status: "approved",
      ...dateWhere,
      ...(filters.branchId ? { branchId: filters.branchId } : {}),
      OR: [
        { dailyReportId: null },
        { dailyReport: { status: { not: "approved" } } },
        ...(exclusionFloor ? [{ date: { lt: exclusionFloor } }] : []),
      ],
    },
    include: { branch: true },
  });
  // Approved company (cash) expenses only. 2026-09-27 "Correct Branch Expense accounting": a BRANCH
  // expense (affectsBranchBalance — every expense created since the form became branch-only) is NOT a
  // company cash movement: it increases the branch's outstanding balance and is reported in the
  // branch statement and the Expenses Report, but it never reduces Available Cash and never appears
  // in this ledger (so not in Cash Flow, its totals, running balance, exports or any figure derived
  // from them). Every expense saved before that rule (affectsBranchBalance false — Head Office ones
  // and branch-tagged historical ones) keeps its original cash-outflow behaviour untouched. branchId
  // is nullable on CompanyExpense — a branch-scoped ledger only shows the ones actually tagged to that branch.
  const companyExpenses = filters.supplierId ? [] : await prisma.companyExpense.findMany({
    where: { status: "approved", affectsBranchBalance: false, ...dateWhere, ...COMPANY_CASH_EXPENSE_WHERE, ...(filters.branchId ? { branchId: filters.branchId } : {}) },
    include: { category: true },
  });
  // Currency Conversions have no branchId/supplierId in the schema (see CurrencyConversion model
  // — company-wide only) — same approved/not-deleted rule as getCurrencyConversionCashImpact,
  // and only pulled into a branch- or supplier-scoped ledger's view when neither filter is set,
  // mirroring how the Opening Balance row below is also whole-company-only.
  // Both conversion directions (2026-09-17 "Currency Exchange — both sides") — no longer filtered
  // to type: "CDF_TO_USD" only; each row's own `type` decides which way it moves cash below.
  const conversions = (filters.branchId || filters.supplierId) ? [] : await prisma.currencyConversion.findMany({
    where: { status: "approved", deletedAt: null, ...dateWhere },
  });
  // Declarer/Customer Payment (2026-09-17 "Cash Flow — Declarer/Customer Payments Missing") —
  // neither model has a branchId or supplierId in the schema (company/party-wide only, same as
  // Currency Conversion above), so both are only pulled into a fully unfiltered ledger view,
  // exactly mirroring the conversions convention right above.
  const declarerPayments = (filters.branchId || filters.supplierId) ? [] : await prisma.declarerPayment.findMany({
    where: { status: "approved", ...COMPANY_CASH_PAYMENT_WHERE, ...dateWhere },
    include: { declarer: true },
  });
  const customerPayments = (filters.branchId || filters.supplierId) ? [] : await prisma.customerPayment.findMany({
    where: { status: "approved", ...dateWhere },
    include: { customer: true },
  });
  // Transport Payments — the SAME rows getTransportPaymentsTotal sums for getAvailableCash (approved
  // only — a pending payment moves no cash), so this ledger keeps telescoping to Available Cash once
  // a transport is paid. Party-wide like the two above: unfiltered view only. A Transport record
  // itself (the obligation) is never a row here — it moves no cash.
  const transportPayments = (filters.branchId || filters.supplierId) ? [] : await prisma.transportPayment.findMany({
    where: { status: "approved", ...COMPANY_CASH_PAYMENT_WHERE, ...dateWhere },
    include: { driver: { select: { name: true } }, transport: { select: { seq: true, transporterName: true, dispatch: { select: { driverName: true, driverNo: true, driver: { select: { id: true, name: true, driverNo: true } } } } } } },
  });
  // "Other" driver payments (2026-10-29) — the SAME approved rows getTransportPaymentsTotal adds, so the ledger keeps telescoping to Available Cash.
  const driverPayments = (filters.branchId || filters.supplierId) ? [] : await prisma.driverPayment.findMany({
    where: { status: "approved", ...COMPANY_CASH_PAYMENT_WHERE, ...dateWhere },
    include: { driver: { select: { name: true } } },
  });

  // Give Cash — the SAME rows getBranchCashGivenTotal sums for getAvailableCash, so this ledger
  // keeps telescoping to Available Cash. Belongs to one branch, so it appears in the unfiltered
  // view and in that branch's own view; never in a supplier-filtered view.
  const branchCashGiven = filters.supplierId ? [] : await prisma.branchCashGiven.findMany({
    where: { status: "approved", ...dateWhere, ...(filters.branchId ? { branchId: filters.branchId } : {}) },
    include: { branch: { select: { name: true } } },
  });

  type RawEntry = Omit<CashLedgerRow, "balanceCdf" | "balanceUsd">;
  const entries: RawEntry[] = [];

  // The opening balance is a company-wide fact, not attributable to one branch or supplier —
  // only surface it in the unfiltered, whole-company view, and only if its date actually falls
  // inside the requested window (so a ledger scoped to "this week" doesn't show a balance dated
  // last year, same as any other entry would be excluded).
  // 2026-09-14 "Faraj Cash Flow presentation" — description wording only (never the type union,
  // amounts, or direction below): each row's own already-real source now reads as a plain
  // accounting cash-book sentence ("Cash from Branch — X", "Cash to Supplier — Y") instead of a
  // bare entity/method pair. Never invents a direction a row doesn't already have — "Cash
  // from"/"Cash to" always matches this function's own real inCdf/outCdf/inUsd/outUsd split,
  // never guessed.
  if (!filters.branchId && !filters.supplierId) {
    if (opening && !carryOpeningIntoPeriod && !filtersIn.backCalc && (!filters.from || opening.effectiveDate >= filters.from) && (!filters.to || opening.effectiveDate < filters.to)) {
      entries.push({
        date: opening.effectiveDate, type: "Opening Balance", description: "Opening Cash Balance",
        inCdf: opening.amountCdf, outCdf: 0, inUsd: opening.amountUsd, outUsd: 0, rate: opening.exchangeRate,
      });
    }
  }

  // Branch Expenses (r.expenses — BranchExpense rows) are deliberately NEVER a ledger row here
  // (2026-09-22 "Branch Expenses must be reporting-only") — they're the branch's own reported
  // spending, not a real cash movement, so Cash Flow must not show them as a cash-out. See
  // BranchExpense's own schema comment; the Branch Expenses reporting view (lib/branchExpenses.ts)
  // is the correct place to see this data.
  for (const r of reports) {
    entries.push({ date: r.date, type: "Revenue", description: `Cash from Branch — ${r.branch.name}`, inCdf: r.cashCdf, outCdf: 0, inUsd: r.cashUsd, outUsd: 0, rate: r.exchangeRate });
  }
  for (const p of payments) {
    // One payment can move both currencies at once — a single ledger row with both outCdf
    // and outUsd set (rather than splitting into two rows) mirrors it being one transaction.
    // Receive Cash (kind "receive_cash") is the same table read the other way: cash IN from the
    // supplier — the SAME rows getSupplierPaymentsTotal nets off, so the ledger still telescopes.
    if (isSupplierReceiveCash(p.kind)) {
      entries.push({
        date: p.date, type: "Receive Cash", description: `Cash from Supplier — ${p.supplier.name}`,
        inCdf: p.amountCdf, outCdf: 0, inUsd: p.amountUsd, outUsd: 0, rate: p.exchangeRate,
      });
      continue;
    }
    entries.push({
      date: p.date, type: "Supplier Payment", description: `Cash to Supplier — ${p.supplier.name}`,
      inCdf: 0, outCdf: p.amountCdf, inUsd: 0, outUsd: p.amountUsd, rate: p.exchangeRate,
    });
  }
  for (const bp of branchPayments) {
    // 2026-09-14 "Cash FROM Branch must increase cash" fix — a Branch Payment is a branch paying
    // cash TO Head Office (the "Receive Payment" form), a real INFLOW, so this row ADDS
    // (inCdf/inUsd), never subtracts. Same unconditional-inflow sign getBranchPaymentsTotal/
    // getAvailableCash now use — never re-derived from flowDirection (see BranchPayment.
    // flowDirection's own schema comment: it governs the separate Outstanding Goods Balance fold
    // only, not cash), so this row can never disagree with the exact figure already added to
    // Available Cash.
    entries.push({
      date: bp.date, type: "Branch Payment", description: `Cash Collection — ${bp.branch.name}`,
      inCdf: bp.amountCdf, outCdf: 0, inUsd: bp.amountUsd, outUsd: 0, rate: bp.exchangeRate,
    });
  }
  for (const ce of companyExpenses) {
    entries.push({
      date: ce.date, type: "Company Expense", description: `Company Expense — ${ce.category.name}`,
      inCdf: 0, outCdf: ce.currency === "CDF" ? ce.amount : 0, inUsd: 0, outUsd: ce.currency === "USD" ? ce.amount : 0, rate: ce.exchangeRate,
    });
  }
  for (const cc of conversions) {
    // Uses the conversion's own stored amount/convertedAmount — the historical rate it was
    // actually recorded at, never today's rate (see getCurrencyConversionCashImpact's own
    // comment). 2026-09-17 "Currency Exchange — both sides": direction now comes from the row's
    // own `type`, never assumed — a USD_TO_CDF row is the mirror image of CDF_TO_USD.
    if (cc.type === "USD_TO_CDF") {
      entries.push({
        date: cc.date, type: "Currency Conversion", description: "Currency Conversion — USD to CDF",
        inCdf: cc.convertedAmount, outCdf: 0, inUsd: 0, outUsd: cc.amount, rate: conversionRate(cc.amount, cc.convertedAmount, cc.exchangeRate, "USD_TO_CDF"),
      });
    } else {
      entries.push({
        date: cc.date, type: "Currency Conversion", description: "Currency Conversion — CDF to USD",
        inCdf: 0, outCdf: cc.amount, inUsd: cc.convertedAmount, outUsd: 0, rate: conversionRate(cc.amount, cc.convertedAmount, cc.exchangeRate, "CDF_TO_USD"),
      });
    }
  }
  for (const dp of declarerPayments) {
    // Outflow — same direction as Supplier Payment above (see getDeclarerPaymentsTotal's own
    // comment: a Declarer Payment is Faraj paying cash TO the Declarer).
    entries.push({
      date: dp.date, type: "Declarer Payment", description: `Cash to Declarer — ${dp.declarer.name}`,
      inCdf: 0, outCdf: dp.amountCdf, inUsd: 0, outUsd: dp.amountUsd, rate: dp.exchangeRate,
    });
  }
  for (const cp of customerPayments) {
    // Inflow — same direction as Branch Payment above (see getCustomerPaymentsTotal's own
    // comment: a Customer Payment is the customer paying cash TO Faraj).
    entries.push({
      date: cp.date, type: "Customer Payment", description: `Cash from Customer — ${cp.customer.name}`,
      inCdf: cp.amountCdf, outCdf: 0, inUsd: cp.amountUsd, outUsd: 0, rate: cp.exchangeRate,
    });
  }

  for (const g of branchCashGiven) {
    // Outflow — the real amounts handed over, in each currency (never a converted figure).
    entries.push({
      date: g.date, type: "Give Cash", description: `Cash Given to Branch — ${g.branch.name}`,
      inCdf: 0, outCdf: g.amountCdf, inUsd: 0, outUsd: g.amountUsd, rate: g.exchangeRate,
    });
  }

  for (const tp of transportPayments) {
    // Outflow — same direction as Supplier/Declarer Payment. Single-currency row (see
    // TransportPayment.currency), so exactly one of outCdf/outUsd is set.
    entries.push({
      date: tp.date, type: "Transport Payment", description: `Cash to Transporter — ${tp.driver?.name || resolveTransporterName(dispatchDriverSnapshot(tp.transport.dispatch).driverName, tp.transport.transporterName)} (${transportNumber(tp.transport.seq)})`,
      inCdf: 0, outCdf: tp.currency === "CDF" ? tp.amount : 0, inUsd: 0, outUsd: tp.currency === "USD" ? tp.amount : 0, rate: tp.exchangeRate,
    });
  }

  for (const dp of driverPayments) {
    entries.push({
      date: dp.date, type: "Transport Payment", description: `Cash to Driver — ${dp.driver.name} (${driverPaymentNumber(dp.seq)}) · Other payment`,
      inCdf: 0, outCdf: dp.currency === "CDF" ? dp.amount : 0, inUsd: 0, outUsd: dp.currency === "USD" ? dp.amount : 0, rate: dp.exchangeRate,
    });
  }

  entries.sort((a, b) => a.date.getTime() - b.date.getTime());

  // BALANCE BROUGHT FORWARD (2026-10-29): a period that starts after the cash book's own start (the Opening Cash Balance's effective date,
  // or the very beginning when there is none) opens with everything that happened BEFORE its first day — never from zero. The carry is
  // the closing balance of the SAME ledger over [book start, filters.from) (every approved/eligible row, same exclusions, same business
  // dates), so opening + the period's net movement = the closing balance, and moving the start date moves the opening accordingly.
  // `from` is a business-day start (an exclusive boundary for the carry, inclusive for the period), so a transaction dated on `from`
  // is counted once, in the period. No carry when `from` is at/before the book's start (that range already begins at it).
  let balanceCdf = 0, balanceUsd = 0;
  const out: CashLedgerRow[] = [];
  if (filters.from && !filtersIn.backCalc) {
    // ALWAYS one first row, dated the selected From date (never the stored Opening Cash Balance's effective date): the balance immediately before it.
    // Unscoped book: Opening Cash Balance amount + (start-of-books period: every eligible transaction before From | From on the effective date: nothing
    // earlier, the opening is exactly the stored amount | From after it: everything since it). Scoped books carry only their own earlier rows.
    if (carryOpeningIntoPeriod && opening && reportsNetFloor) {
      let rb = { cdf: 0, usd: 0 };
      if (rollBack) {
        const between = await getCashLedger({ from: filters.from, to: reportsNetFloor, backCalc: true });
        rb = between.reduce((acc, r) => ({ cdf: acc.cdf + r.inCdf - r.outCdf, usd: acc.usd + r.inUsd - r.outUsd }), { cdf: 0, usd: 0 });
      }
      balanceCdf = opening.amountCdf - rb.cdf;
      balanceUsd = opening.amountUsd - rb.usd;
    } else {
      const bookStart = scoped ? undefined : (reportsNetFloor ?? undefined);
      if (!bookStart || bookStart < filters.from) {
        const before = await getCashLedger({ from: bookStart, to: filters.from, branchId: filters.branchId, supplierId: filters.supplierId });
        if (before.length > 0) { balanceCdf = before[before.length - 1].balanceCdf; balanceUsd = before[before.length - 1].balanceUsd; }
      }
    }
    out.push({ date: filters.from, type: "Opening Balance", description: CASH_BF_LABEL, inCdf: 0, outCdf: 0, inUsd: 0, outUsd: 0, balanceCdf, balanceUsd });
  }
  for (const e of entries) {
    balanceCdf += e.inCdf - e.outCdf;
    balanceUsd += e.inUsd - e.outUsd;
    out.push({ ...e, balanceCdf, balanceUsd });
  }
  return out;
}

export type MissingBranchRow = { branchId: string; branchName: string; manager: string; missingDates: Date[] };
export type ReportStatusCounts = {
  totalBranches: number;
  expectedReports: number;
  approvedCount: number;
  pendingCount: number;
  missingCount: number;
  missingByBranch: MissingBranchRow[];
};

// Which branches failed to submit a Daily Report on which calendar days across [from,to) — the
// one canonical, range-aware version of "missing reports". Existing per-single-day checks
// elsewhere (getBranchMetrics for today, branchSummaryTable's per-row status in lib/reports.ts,
// the raw scalar count in app/(app)/reports-daily/page.tsx) stay as they are — different
// granularity, different call sites — this is only for report-level Missing Reports panels that
// need a full range breakdown.
export async function getMissingReportsSummary(from: Date, to: Date, branchId?: string, restrictToBranchIds?: string[]): Promise<ReportStatusCounts> {
  const branches = await prisma.branch.findMany({
    where: { type: "branch", active: true, ...(branchId ? { id: branchId } : restrictToBranchIds ? { id: { in: restrictToBranchIds } } : {}) },
    orderBy: { sortOrder: "asc" },
  });
  const branchIds = branches.map((b) => b.id);
  const reports = await prisma.dailyReport.findMany({
    where: { branchId: { in: branchIds }, date: { gte: from, lt: to }, deletedAt: null },
    select: { branchId: true, date: true, status: true },
  });

  const byBranchDay = new Map<string, "approved" | "pending">();
  for (const r of reports) byBranchDay.set(`${r.branchId}:${dayStart(r.date).getTime()}`, r.status === "approved" ? "approved" : "pending");

  const days: Date[] = [];
  for (let d = dayStart(from); d < to; d = addDays(d, 1)) days.push(d);

  let approvedCount = 0, pendingCount = 0;
  const missingByBranch: MissingBranchRow[] = [];
  for (const b of branches) {
    const missingDates: Date[] = [];
    for (const d of days) {
      const status = byBranchDay.get(`${b.id}:${d.getTime()}`);
      if (status === "approved") approvedCount++;
      else if (status === "pending") pendingCount++;
      else missingDates.push(d);
    }
    if (missingDates.length) missingByBranch.push({ branchId: b.id, branchName: b.name, manager: b.manager, missingDates });
  }

  const expectedReports = branches.length * days.length;
  return {
    totalBranches: branches.length,
    expectedReports,
    approvedCount,
    pendingCount,
    missingCount: expectedReports - approvedCount - pendingCount,
    missingByBranch,
  };
}
