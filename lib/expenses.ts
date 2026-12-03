// Expense Management — Head Office / company expenses recorded outside the Daily Report.
// Mirrors lib/distribution.ts's style: everything here is a plain read helper; the actual
// Available Cash deduction lives in lib/metrics.ts's getApprovedCompanyExpensesTotal/
// getAvailableCash (the single canonical source — nothing here re-derives that figure).
import { cache } from "react";
import { prisma } from "./db";
import { startOfToday, addDays, getApprovedCompanyExpensesTotal, trailingWeekRange, bucketByDay } from "./metrics";
import { getConfiguredTimezone } from "./timezone";
import { fmtDateInput, companyExpenseNumber } from "./format";
import { parseBusinessDate } from "./businessDate";
import { resolveRate, getActiveFinanceRate, emptyRateUsage, tallyRate, type RateUsage } from "./rateResolution";

export type ExpenseCategoryRow = {
  id: string; name: string; code: string | null; description: string;
  icon: string | null; color: string | null; status: string;
  createdByName: string; createdAt: Date; expenseCount: number; openingBalanceCount: number;
};

export async function getExpenseCategories(includeInactive = true): Promise<ExpenseCategoryRow[]> {
  const rows = await prisma.expenseCategory.findMany({
    where: includeInactive ? {} : { status: "Active" },
    include: { createdBy: true, _count: { select: { expenses: true, openingBalances: true } } },
    orderBy: { name: "asc" },
  });
  return rows.map((c) => ({
    id: c.id, name: c.name, code: c.code, description: c.description,
    icon: c.icon, color: c.color, status: c.status,
    createdByName: c.createdBy?.name ?? "—", createdAt: c.createdAt, expenseCount: c._count.expenses,
    // ExpenseOpeningBalance is onDelete: Restrict on ExpenseCategory (unlike expenses' own
    // Cascade) — the Delete button must be hidden whenever either exists, not just expenseCount,
    // or deleteExpenseCategory's own defensive check (see app/actions.ts) is the only thing
    // standing between a click and a raw FK-constraint error.
    openingBalanceCount: c._count.openingBalances,
  }));
}

// THE one place an expense's direction is read (2026-10-06 "Expense statement workflow").
// CompanyExpense.balanceEffect says which way the expense moves ITS CATEGORY's balance:
// "increase" (the default — and every expense recorded before the column existed) adds its
// amount, "decrease" takes it away. The stored amount is always positive; the sign comes only
// from here. This is the category-balance direction ONLY — cash (General Expense) and branch
// balance (Expense Settlement) are decided by the expense type exactly as before and never read it.
export type ExpenseBalanceEffect = "increase" | "decrease";
export const EXPENSE_BALANCE_EFFECTS: readonly ExpenseBalanceEffect[] = ["increase", "decrease"];
export function expenseBalanceEffect(e: { amount: number; balanceEffect?: string | null }): number {
  return e.balanceEffect === "decrease" ? -e.amount : e.amount;
}
// The REPORTS' direction (settlementSubtracts): an Expense Settlement always subtracts; a General Expense keeps the direction it was recorded with.
// THE one definition — getExpenseCategoryBalances (the Expense Report's balances) and the General Report's rate breakdown both read it.
export function expenseReportEffect(e: { amount: number; balanceEffect?: string | null; affectsBranchBalance: boolean }): number {
  return e.affectsBranchBalance ? -e.amount : expenseBalanceEffect(e);
}

// The "Balance" column of Expenses → Manage Categories (2026-10-29, replacing the bill count): each category's TOTAL balance, one
// figure per currency (CDF and USD are never added together). It is the canonical category balance — the stored Opening Balance(s) +
// every APPROVED expense up to and including today (draft/submitted/rejected/cancelled never count; CompanyExpense has no separate
// payment status, approval is what makes it count) — folded by getExpenseCategoryBalances in ONE pass over the expense rows, so
// nothing is joined and nothing can be counted twice. Direction = the Reports' rule (an Expense Settlement subtracts, an expense
// recorded as Decrease subtracts, everything else adds), so this equals the category's "Current bal" in the Expenses Report.
export type CategoryBalanceLine = { currency: "CDF" | "USD"; amount: number };
export function sumCategoryBalances(rows: Pick<ExpenseCategoryBalanceRow, "categoryId" | "currency" | "endingBalance">[]): Map<string, CategoryBalanceLine[]> {
  const byKey = new Map<string, number>();
  for (const r of rows) byKey.set(`${r.categoryId}|${r.currency}`, (byKey.get(`${r.categoryId}|${r.currency}`) ?? 0) + r.endingBalance);
  const out = new Map<string, CategoryBalanceLine[]>();
  for (const [key, amount] of byKey) {
    const [categoryId, currency] = key.split("|");
    out.set(categoryId, [...(out.get(categoryId) ?? []), { currency: currency as "CDF" | "USD", amount }]);
  }
  for (const lines of out.values()) lines.sort((a, b) => a.currency.localeCompare(b.currency));
  return out;
}
export async function getExpenseCategoryTotals(): Promise<Map<string, CategoryBalanceLine[]>> {
  const today = startOfToday(await getConfiguredTimezone());
  return sumCategoryBalances(await getExpenseCategoryBalances(new Date(Date.UTC(1970, 0, 1)), addDays(today, 1), { settlementSubtracts: true }));
}

export type CompanyExpenseListRow = {
  id: string; seq: number; date: string; categoryName: string; description: string;
  vendorName: string; branchId: string | null; branchName: string | null; currency: string; amount: number;
  paymentMethod: string; status: string; createdByName: string;
  // True when approving this expense increases its branch's outstanding balance (2026-09-27).
  affectsBranchBalance: boolean;
  // Which way it moves its category's balance — see expenseBalanceEffect above.
  balanceEffect: ExpenseBalanceEffect;
  // The rate stored on the expense (never today's) and its notes — carried into the page's exports.
  exchangeRate: number | null; notes: string;
  // 2026-12-03: the branch whose own money paid this General Expense (null = company cash). It never changes the expense's category / report figures.
  paidByBranchId?: string | null; paidByBranchName?: string | null;
};

export async function getCompanyExpenses(filters: {
  status?: string; categoryId?: string; branchId?: string; branchIds?: string[]; currency?: string;
  from?: Date; to?: Date; vendor?: string;
  // Expenses Report (2026-10-02): narrow to ONE accounting type — Expense Settlement
  // (affectsBranchBalance true) or General Expense (false). Omitted = both, as every other caller.
  affectsBranchBalance?: boolean;
} = {}): Promise<CompanyExpenseListRow[]> {
  // `branchId` narrows to one SUBJECT branch; `branchIds` narrows to the CALLER's authorized
  // branches (branch-access enforcement, see lib/branchAccess.ts) — a branch-restricted caller
  // never sees a branchId=null "company-wide" expense either, since `{in: [...]}` doesn't
  // match null on a nullable column, which is the intended exclusion.
  const rows = await prisma.companyExpense.findMany({
    where: {
      ...(filters.status ? { status: filters.status } : {}),
      ...(filters.categoryId ? { categoryId: filters.categoryId } : {}),
      // A branch-paid General Expense keeps branchId null, so a branch filter / a branch-restricted caller reaches it through paidByBranchId too.
      ...(filters.branchId ? { OR: [{ branchId: filters.branchId }, { paidByBranchId: filters.branchId }] } : {}),
      ...(filters.branchIds ? { AND: [{ OR: [{ branchId: { in: filters.branchIds } }, { paidByBranchId: { in: filters.branchIds } }] }] } : {}),
      ...(filters.currency ? { currency: filters.currency } : {}),
      ...(filters.from && filters.to ? { date: { gte: filters.from, lt: filters.to } } : {}),
      ...(filters.vendor ? { vendorName: { contains: filters.vendor, mode: "insensitive" } } : {}),
      ...(filters.affectsBranchBalance === undefined ? {} : { affectsBranchBalance: filters.affectsBranchBalance }),
    },
    include: { category: true, branch: true, paidByBranch: { select: { name: true } }, createdBy: true },
    orderBy: { date: "desc" },
  });
  return rows.map((e) => ({
    id: e.id, seq: e.seq, date: fmtDateInput(e.date), categoryName: e.category.name, description: e.description,
    vendorName: e.vendorName, branchId: e.branchId, branchName: e.branch?.name ?? null, currency: e.currency, amount: e.amount,
    paymentMethod: e.paymentMethod, status: e.status, createdByName: e.createdBy?.name ?? "—",
    affectsBranchBalance: e.affectsBranchBalance, balanceEffect: e.balanceEffect === "decrease" ? "decrease" : "increase",
    exchangeRate: e.exchangeRate, notes: e.notes, paidByBranchId: e.paidByBranchId, paidByBranchName: e.paidByBranch?.name ?? null,
  }));
}

export type CompanyExpenseDetail = {
  id: string; version: number; seq: number; date: string; categoryId: string; categoryName: string; description: string;
  vendorName: string; branchId: string | null; branchName: string | null; currency: string; amount: number;
  paymentMethod: string; receiptImage: string | null; notes: string;
  // Expense Settlement (2026-09-27) — see CompanyExpense.exchangeRate/affectsBranchBalance.
  exchangeRate: number | null; affectsBranchBalance: boolean; balanceEffect: ExpenseBalanceEffect;
  paidByBranchId: string | null; paidByBranchName: string | null; // 2026-12-03 branch-paid General Expense
  status: string;
  createdByName: string; createdAt: Date;
  submittedAt: Date | null;
  approvedByName: string | null; approvedAt: Date | null;
  rejectedByName: string | null; rejectedAt: Date | null; rejectionReason: string;
  cancelledByName: string | null; cancelledAt: Date | null; cancellationReason: string;
};

export async function getCompanyExpenseDetail(id: string): Promise<CompanyExpenseDetail | null> {
  const e = await prisma.companyExpense.findUnique({
    where: { id },
    include: { category: true, branch: true, paidByBranch: { select: { name: true } }, createdBy: true, approvedBy: true, rejectedBy: true, cancelledBy: true },
  });
  if (!e) return null;
  return {
    id: e.id, version: e.version, seq: e.seq, date: fmtDateInput(e.date), categoryId: e.categoryId, categoryName: e.category.name, description: e.description,
    vendorName: e.vendorName, branchId: e.branchId, branchName: e.branch?.name ?? null, currency: e.currency, amount: e.amount,
    paymentMethod: e.paymentMethod, receiptImage: e.receiptImage, notes: e.notes,
    exchangeRate: e.exchangeRate, affectsBranchBalance: e.affectsBranchBalance, balanceEffect: e.balanceEffect === "decrease" ? "decrease" : "increase",
    paidByBranchId: e.paidByBranchId, paidByBranchName: e.paidByBranch?.name ?? null,
    status: e.status,
    createdByName: e.createdBy?.name ?? "—", createdAt: e.createdAt,
    submittedAt: e.submittedAt,
    approvedByName: e.approvedBy?.name ?? null, approvedAt: e.approvedAt,
    rejectedByName: e.rejectedBy?.name ?? null, rejectedAt: e.rejectedAt, rejectionReason: e.rejectionReason,
    cancelledByName: e.cancelledBy?.name ?? null, cancelledAt: e.cancelledAt, cancellationReason: e.cancellationReason,
  };
}

export type ExpenseBreakdownRow = { categoryName: string; color: string | null; cdf: number; usd: number };
export type CompanyExpenseBreakdown = { totalCdf: number; totalUsd: number; byCategory: ExpenseBreakdownRow[] };

// One query serving both the Dashboard's "Today's Expenses" KPI (totalCdf/totalUsd) and the
// Expense Breakdown chart (byCategory) for the same [from,to) range — approved CompanyExpense
// only, same boundary as getExpenseManagementDashboardSummary's fixed-window figures.
// `branchIds` (2026-09-23 "Dashboard permissions audit") — the caller's authorized branches,
// exactly the same `branchId: { in }` scope getCompanyExpenses applies for the Expenses page
// (a branch-restricted user never sees a branchId=null company-wide expense either); undefined =
// company-wide, as before.
export async function getCompanyExpenseBreakdown(from: Date, to: Date, branchIds?: string[]): Promise<CompanyExpenseBreakdown> {
  const rows = await prisma.companyExpense.findMany({
    where: { status: "approved", date: { gte: from, lt: to }, ...(branchIds ? { branchId: { in: branchIds } } : {}) },
    include: { category: true },
  });
  const byCategoryId = new Map<string, ExpenseBreakdownRow>();
  let totalCdf = 0, totalUsd = 0;
  for (const r of rows) {
    const existing = byCategoryId.get(r.categoryId) ?? { categoryName: r.category.name, color: r.category.color, cdf: 0, usd: 0 };
    if (r.currency === "USD") { existing.usd += r.amount; totalUsd += r.amount; } else { existing.cdf += r.amount; totalCdf += r.amount; }
    byCategoryId.set(r.categoryId, existing);
  }
  // CDF and USD are never summed into one figure anywhere else in this app (no stored exchange
  // rate to do it honestly with) — ranked by CDF first, since it's this app's default/primary
  // currency (every dual-currency stat elsewhere shows CDF before USD too), USD only as a
  // tiebreak for categories with no CDF activity in range.
  const byCategory = [...byCategoryId.values()].sort((a, b) => (b.cdf - a.cdf) || (b.usd - a.usd));
  return { totalCdf, totalUsd, byCategory };
}

export type PaymentTypeBreakdownRow = { paymentMethod: string; cdf: number; usd: number };

// Same shape and boundary as getCompanyExpenseBreakdown right above (approved only, [from,to)),
// just grouped by paymentMethod instead of category — a sibling function for the Expenses page's
// "By Payment Type" panel, not a re-derivation of the category breakdown's own math.
export async function getCompanyExpensePaymentTypeBreakdown(from: Date, to: Date): Promise<PaymentTypeBreakdownRow[]> {
  const rows = await prisma.companyExpense.findMany({
    where: { status: "approved", date: { gte: from, lt: to } },
    select: { paymentMethod: true, amount: true, currency: true },
  });
  const byMethod = new Map<string, PaymentTypeBreakdownRow>();
  for (const r of rows) {
    const existing = byMethod.get(r.paymentMethod) ?? { paymentMethod: r.paymentMethod, cdf: 0, usd: 0 };
    if (r.currency === "USD") existing.usd += r.amount; else existing.cdf += r.amount;
    byMethod.set(r.paymentMethod, existing);
  }
  return [...byMethod.values()].sort((a, b) => (b.cdf - a.cdf) || (b.usd - a.usd));
}

// 7-day trailing daily series of approved company-expense CDF totals — the Today's Expenses
// KPI's sparkline. Mirrors getCashCollectedSeries's bucketByDay pattern in lib/metrics.ts.
export async function getCompanyExpenseSeries(branchIds?: string[]): Promise<number[]> {
  const { start, end } = await trailingWeekRange();
  const rows = await prisma.companyExpense.findMany({
    where: { status: "approved", date: { gte: start, lt: end }, ...(branchIds ? { branchId: { in: branchIds } } : {}) },
    select: { date: true, amount: true, currency: true },
  });
  return bucketByDay(rows, start, (r) => (r.currency === "USD" ? 0 : r.amount));
}

export type ExpenseManagementDashboardSummary = {
  todayCdf: number; todayUsd: number;
  weekCdf: number; weekUsd: number;
  monthCdf: number; monthUsd: number; monthCount: number;
  allTimeCdf: number; allTimeUsd: number;
  largestApproved: { description: string; amount: number; currency: string } | null;
  pendingApprovalCount: number;
};

// Fixed today/week/month windows for the Finance page's Expense Management summary —
// historical rollups belong in Reports, not here.
export const getExpenseManagementDashboardSummary = cache(async (): Promise<ExpenseManagementDashboardSummary> => {
  const today = startOfToday(await getConfiguredTimezone());
  const weekStart = addDays(today, -6);
  // UTC getters on `today` (already business-timezone-anchored), never a fresh `new Date()` +
  // local getters — that would silently re-derive "this month" from the server's own ambient
  // timezone instead of the same CAT calendar day `today` already resolved.
  const monthStart = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));

  const [todayRows, weekRows, monthRows, largestRows, pendingApprovalCount, allTime] = await Promise.all([
    prisma.companyExpense.findMany({ where: { status: "approved", date: { gte: today, lt: addDays(today, 1) } }, select: { amount: true, currency: true } }),
    prisma.companyExpense.findMany({ where: { status: "approved", date: { gte: weekStart, lt: addDays(today, 1) } }, select: { amount: true, currency: true } }),
    prisma.companyExpense.findMany({ where: { status: "approved", date: { gte: monthStart, lt: addDays(today, 1) } }, select: { amount: true, currency: true } }),
    prisma.companyExpense.findMany({ where: { status: "approved" }, select: { amount: true, currency: true, description: true }, orderBy: { amount: "desc" }, take: 1 }),
    prisma.companyExpense.count({ where: { status: "submitted" } }),
    getApprovedCompanyExpensesTotal(), // the same all-time figure feeding Available Cash — reused, not re-derived
  ]);

  const sum = (rows: { amount: number; currency: string }[], cur: string) => rows.filter((r) => r.currency === cur).reduce((a, r) => a + r.amount, 0);
  const largest = largestRows[0];

  return {
    todayCdf: sum(todayRows, "CDF"), todayUsd: sum(todayRows, "USD"),
    weekCdf: sum(weekRows, "CDF"), weekUsd: sum(weekRows, "USD"),
    // monthCount feeds the Expenses page's "Expenses Count" and "Average Expense" KPI cards —
    // reuses monthRows (already fetched above for monthCdf/monthUsd), never a second query.
    monthCdf: sum(monthRows, "CDF"), monthUsd: sum(monthRows, "USD"), monthCount: monthRows.length,
    allTimeCdf: allTime.cdf, allTimeUsd: allTime.usd,
    largestApproved: largest ? { description: largest.description, amount: largest.amount, currency: largest.currency } : null,
    pendingApprovalCount,
  };
});

// ---- Expense Opening Balances (balance-oriented view, separate from the transaction-only KPIs
// above) ----
export type ExpenseCategoryBalanceRow = {
  categoryId: string; categoryName: string;
  branchId: string | null; branchName: string;
  currency: "CDF" | "USD";
  openingBalance: number; effectiveDate: string | null;
  periodActivity: number;
  endingBalance: number;
};

// THE canonical Expense Category balance formula — Opening Balance (a real, admin-entered
// starting figure, see ExpenseOpeningBalance's own schema comment) + this PERIOD's own approved
// expense activity = Ending Balance, CDF and USD always independent rows, never combined or
// converted into each other (no exchange rate exists on this model at all). Only APPROVED
// CompanyExpense rows count as "period activity" — the exact same status filter
// getApprovedCompanyExpensesTotal/getExpenseManagementDashboardSummary already use everywhere
// else, so a draft/submitted/rejected/cancelled expense can never silently move this balance.
// Deliberately the SIMPLEST correct model (opening + this period's own activity, full stop) —
// effectiveDate is shown for context but is NOT a roll-forward cutoff the way
// BranchOpeningBalance/branchRunningBalanceBefore's more elaborate "before this month" folding
// is; nothing in this feature's own spec asked for that extra complexity, and inventing it here
// would risk disagreeing with the plain, direct "Opening + Activity = Ending" example this
// feature was built against.
export async function getExpenseCategoryBalances(
  from: Date, to: Date,
  // settlementSubtracts (2026-10-29): the REPORTS' direction rule — an Expense Settlement subtracts, exactly as the Expenses page's
  // statement does (lib/expensesReport.ts statementEffect), so the Reports Center's balances equal that statement. Off by default.
  // rollForward (2026-10-30 expense consistency audit): the Opening Balance ALSO carries every APPROVED expense dated BEFORE `from` (signed by the same
  // direction rule as the period), on top of the stored opening balance — so Ending is the category's true balance at the period's end however the period
  // is chosen, and equals Manage Categories' balance for a period that reaches today. Without it (the default) Opening is the stored row only, as before.
  filters: { categoryId?: string; branchId?: string; branchIds?: string[]; settlementSubtracts?: boolean; rollForward?: boolean } = {},
): Promise<ExpenseCategoryBalanceRow[]> {
  const branchFilter = filters.branchId ? { branchId: filters.branchId } : filters.branchIds ? { branchId: { in: filters.branchIds } } : {};
  const [openings, expenses, earlier] = await Promise.all([
    prisma.expenseOpeningBalance.findMany({
      where: { ...(filters.categoryId ? { categoryId: filters.categoryId } : {}), ...branchFilter },
      include: { category: true, branch: true },
    }),
    prisma.companyExpense.findMany({
      where: {
        status: "approved", date: { gte: from, lt: to },
        ...(filters.categoryId ? { categoryId: filters.categoryId } : {}), ...branchFilter,
      },
      include: { category: true, branch: true },
    }),
    filters.rollForward
      ? prisma.companyExpense.findMany({ where: { status: "approved", date: { lt: from }, ...(filters.categoryId ? { categoryId: filters.categoryId } : {}), ...branchFilter }, include: { category: true, branch: true } })
      : Promise.resolve([]),
  ]);

  type Row = ExpenseCategoryBalanceRow;
  const byKey = new Map<string, Row>();
  const keyOf = (categoryId: string, branchId: string | null, currency: string) => `${categoryId}|${branchId ?? ""}|${currency}`;

  for (const o of openings) {
    const key = keyOf(o.categoryId, o.branchId, o.currency);
    byKey.set(key, {
      categoryId: o.categoryId, categoryName: o.category.name, branchId: o.branchId, branchName: o.branch?.name ?? "Head Office",
      currency: o.currency as "CDF" | "USD", openingBalance: o.amount, effectiveDate: fmtDateInput(o.effectiveDate),
      periodActivity: 0, endingBalance: o.amount,
    });
  }
  // Eligible history before the period (rollForward only): folded into the OPENING, never into the period — each expense is in exactly one of the two.
  const effectOf = (e: { amount: number; balanceEffect: string; affectsBranchBalance: boolean }) => (filters.settlementSubtracts ? expenseReportEffect(e) : expenseBalanceEffect(e));
  for (const e of earlier) {
    const key = keyOf(e.categoryId, e.branchId, e.currency);
    const effect = effectOf(e);
    const existing = byKey.get(key);
    if (existing) { existing.openingBalance += effect; existing.endingBalance += effect; continue; }
    byKey.set(key, {
      categoryId: e.categoryId, categoryName: e.category.name, branchId: e.branchId, branchName: e.branch?.name ?? "Head Office",
      currency: e.currency as "CDF" | "USD", openingBalance: effect, effectiveDate: null,
      periodActivity: 0, endingBalance: effect,
    });
  }
  for (const e of expenses) {
    const key = keyOf(e.categoryId, e.branchId, e.currency);
    const existing = byKey.get(key);
    // Signed by the expense's own direction (expenseBalanceEffect) — an "increase" adds, a "decrease" takes away.
    const effect = effectOf(e);
    if (existing) { existing.periodActivity += effect; existing.endingBalance += effect; continue; }
    byKey.set(key, {
      categoryId: e.categoryId, categoryName: e.category.name, branchId: e.branchId, branchName: e.branch?.name ?? "Head Office",
      currency: e.currency as "CDF" | "USD", openingBalance: 0, effectiveDate: null,
      periodActivity: effect, endingBalance: effect,
    });
  }
  return [...byKey.values()].sort((a, b) => a.categoryName.localeCompare(b.categoryName) || a.branchName.localeCompare(b.branchName) || a.currency.localeCompare(b.currency));
}

// The Expense Report's FINAL TOTAL (Ending Balance, per currency) — the bottom row of Expenses → Reports → Expense Report → All Categories, which
// sums getExpenseCategoryBalances over exactly these options (the Reports' direction rule + roll-forward: stored opening + every approved expense
// through the period's last day). The General Report reads THIS, so its Expenses row cannot differ from that report. `asOf` is an inclusive business
// date; the start of the books is the period start because roll-forward makes the Ending Balance independent of it. Signs are kept.
export async function getExpenseReportEndingBalances(asOf: string, branchIds?: string[]): Promise<{ CDF: number; USD: number }> {
  const rows = await getExpenseCategoryBalances(parseBusinessDate("1970-01-01"), addDays(parseBusinessDate(asOf), 1), { branchIds, settlementSubtracts: true, rollForward: true });
  const total = { CDF: 0, USD: 0 };
  for (const r of rows) total[r.currency] += r.endingBalance;
  return total;
}

// The USD equivalent of that same Ending Balance (2026-11-04, central rate resolution — lib/rateResolution.ts). USD stays USD. Every CDF movement is valued at
//   1. the rate saved on ITS OWN expense (CompanyExpense.exchangeRate — captured when the expense / settlement was created, never recomputed), else
//   2. (an Expense Opening Balance stores no rate and has no source transaction) the ACTIVE Finance rate — a FALLBACK, identified as such in `fallback`, else
//   3. nothing: left unconverted, excluded from the USD figure and listed in `missing` (only possible when no Finance rate is set at all).
// Signed by the Reports' direction rule (expenseReportEffect), so a settlement / Decrease subtracts. balance.CDF = convertedCdf + unconvertedCdf always. Read-only.
export type ExpenseHistoricalBreakdown = {
  balance: { CDF: number; USD: number };
  usdEquivalent: number; convertedCdf: number; unconvertedCdf: number;
  // CDF with no rate at ANY level — excluded from usdEquivalent.
  missing: { kind: "opening" | "expense"; ref: string; cdf: number; reason: string }[];
  // CDF valued at the ACTIVE Finance rate because the record has no rate of its own (counted in usdEquivalent).
  fallback: { kind: "opening" | "expense"; ref: string; cdf: number; usd: number }[];
  financeRate: number | null; rateUsage: RateUsage;
};
export async function getExpenseEndingBalanceBreakdown(asOf: string, branchIds?: string[]): Promise<ExpenseHistoricalBreakdown> {
  const branchFilter = branchIds ? { branchId: { in: branchIds } } : {};
  const [openings, expenses, financeRate] = await Promise.all([
    prisma.expenseOpeningBalance.findMany({ where: branchFilter, include: { category: true, branch: true } }),
    prisma.companyExpense.findMany({ where: { status: "approved", date: { lt: addDays(parseBusinessDate(asOf), 1) }, ...branchFilter }, select: { seq: true, amount: true, currency: true, exchangeRate: true, balanceEffect: true, affectsBranchBalance: true, description: true } }),
    getActiveFinanceRate(),
  ]);
  const balance = { CDF: 0, USD: 0 };
  let convertedCdf = 0, converted = 0;
  const missing: ExpenseHistoricalBreakdown["missing"] = [], fallback: ExpenseHistoricalBreakdown["fallback"] = [], rateUsage = emptyRateUsage();
  const value = (kind: "opening" | "expense", ref: string, cdf: number, own: unknown, noneReason: string) => {
    const r = resolveRate({ own, fallback: financeRate });
    tallyRate(rateUsage, r.source, cdf);
    if (!r.rate) { missing.push({ kind, ref, cdf, reason: noneReason }); return; }
    const usd = cdf / r.rate; converted += usd; convertedCdf += cdf;
    if (r.source === "finance-fallback") fallback.push({ kind, ref, cdf, usd });
  };
  for (const o of openings) {
    balance[o.currency as "CDF" | "USD"] += o.amount;
    if (o.currency === "CDF" && o.amount !== 0) value("opening", `Opening balance — ${o.category.name} · ${o.branch?.name ?? "Head Office"}`, o.amount, null, "an opening balance stores no rate and no Finance exchange rate is set");
  }
  for (const e of expenses) {
    const effect = expenseReportEffect(e);
    balance[e.currency as "CDF" | "USD"] += effect;
    if (e.currency !== "CDF" || effect === 0) continue;
    value("expense", companyExpenseNumber(e.seq), effect, e.exchangeRate, "this expense has no saved rate and no Finance exchange rate is set");
  }
  return { balance, usdEquivalent: balance.USD + converted, convertedCdf, unconvertedCdf: balance.CDF - convertedCdf, missing, fallback, financeRate, rateUsage };
}

// Manage Categories — the Balance column in ONE chosen display currency (2026-11-18, owner request: one amount per category, not two). PURE PRESENTATION of the same canonical balances
// (getExpenseCategoryTotals): amounts already in the chosen currency are exact; an amount in the OTHER currency is converted with the central resolution rule (lib/rateResolution.ts) —
//   1. the rate saved on ITS OWN expense (never recomputed), else 2. (an Opening Balance stores no rate) the ACTIVE Finance → Exchange Rate, flagged `estimated`, else 3. left out and reported in `notConverted`
// (native amount, signed) — never invented, never a silent 0. Same signs as the category balance (expenseReportEffect). Rates are CDF per 1 USD.
export type CategoryDisplayAmount = { amount: number; estimated: boolean; notConverted: number; notConvertedCurrency: "CDF" | "USD" };
export type CategoryDisplayBalances = Map<string, { CDF: CategoryDisplayAmount; USD: CategoryDisplayAmount; native: { CDF: number; USD: number } }>;
export function convertCategoryLines(lines: { categoryId: string; currency: "CDF" | "USD"; amount: number; rate: unknown }[], financeRate: number | null): CategoryDisplayBalances {
  const out: CategoryDisplayBalances = new Map();
  const blank = (c: "CDF" | "USD"): CategoryDisplayAmount => ({ amount: 0, estimated: false, notConverted: 0, notConvertedCurrency: c === "CDF" ? "USD" : "CDF" });
  for (const l of lines) {
    if (!l.amount) continue;
    const cur = out.get(l.categoryId) ?? { CDF: blank("CDF"), USD: blank("USD"), native: { CDF: 0, USD: 0 } };
    out.set(l.categoryId, cur); cur.native[l.currency] += l.amount;
    for (const target of ["CDF", "USD"] as const) {
      const t = cur[target];
      if (l.currency === target) { t.amount += l.amount; continue; }
      const r = resolveRate({ own: l.rate, fallback: financeRate });
      if (!r.rate) { t.notConverted += l.amount; continue; }
      t.amount += l.currency === "CDF" ? l.amount / r.rate : l.amount * r.rate; if (r.source === "finance-fallback") t.estimated = true;
    }
  }
  return out;
}
export async function getExpenseCategoryDisplayBalances(): Promise<CategoryDisplayBalances> {
  const today = startOfToday(await getConfiguredTimezone());
  const [openings, expenses, financeRate] = await Promise.all([
    prisma.expenseOpeningBalance.findMany({ select: { categoryId: true, currency: true, amount: true } }),
    prisma.companyExpense.findMany({ where: { status: "approved", date: { lt: addDays(today, 1) } }, select: { categoryId: true, amount: true, currency: true, exchangeRate: true, balanceEffect: true, affectsBranchBalance: true } }),
    getActiveFinanceRate(),
  ]);
  return convertCategoryLines([
    ...openings.map((o) => ({ categoryId: o.categoryId, currency: o.currency as "CDF" | "USD", amount: o.amount, rate: null })),
    ...expenses.map((e) => ({ categoryId: e.categoryId, currency: e.currency as "CDF" | "USD", amount: expenseReportEffect(e), rate: e.exchangeRate })),
  ], financeRate);
}
