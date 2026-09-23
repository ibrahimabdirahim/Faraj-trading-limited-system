// Branch Expenses — REPORTING DATA ONLY (2026-09-22 "Branch Expenses must be reporting-only").
// This is the read-side counterpart to the BranchExpense model (schema.prisma) and the
// createDailyReport/updateDailyReport actions (app/actions.ts), which are the ONLY place a
// BranchExpense row is ever created — this file only reads what the Daily Report wizard already
// saved, never a second write path (see BranchExpense's own schema comment for the full rule).
// Every function here is pure presentation/aggregation over BranchExpense.amount/currency — none
// of it feeds Available Cash, the Cash Ledger, a Branch/Supplier/Customer Statement balance,
// Branch Balance, or any Profit figure (see lib/metrics.ts's branchNetApprovedCash/getCashLedger/
// getBranchComparison/getBranchDetail, all of which deliberately stop at revenue only since this
// fix). Distinct from CompanyExpense ("General Expenses" — lib/expenses.ts) — never blended
// together (see BranchExpense's own schema comment).
import { prisma } from "./db";
import { fmtDateInput, reportNumber, money, branchExpenseNumber } from "./format";

// The Daily Report Expense step never had a controlled category list before this fix (just a
// free-text description) — this fixed list is new, per the "reporting-only" ticket's own
// suggested categories. Not a DB-managed table like ExpenseCategory (CompanyExpense's own
// category list): that model's approval/accounting workflow belongs to CompanyExpense alone, and
// a lightweight reporting tag has no reason to join into it (see BranchExpense's own comment).
export const BRANCH_EXPENSE_CATEGORIES = ["Transport", "Food", "Loading", "Fuel", "Communication", "Maintenance", "Other"] as const;
export type BranchExpenseCategory = typeof BRANCH_EXPENSE_CATEGORIES[number];

export function normalizeBranchExpenseCategory(category: string): BranchExpenseCategory {
  return (BRANCH_EXPENSE_CATEGORIES as readonly string[]).includes(category) ? (category as BranchExpenseCategory) : "Other";
}

// A raw expense line as the Daily Report wizard/edit modal submits it.
export type BranchExpenseLineInput = { category: string; description?: string; amount: number; currency: string };
export type BranchExpenseLine = { category: BranchExpenseCategory; description: string; amount: number; currency: "CDF" | "USD" };

// THE one rule for which submitted lines become BranchExpense rows — shared by createDailyReport,
// updateDailyReport (app/actions.ts) and the wizard's own Review step, so what the user is shown
// before submitting is exactly what gets saved. A line counts when it has a positive amount; the
// description is OPTIONAL and defaults to the category name (2026-09-23 "Fix Branch Expense
// reporting-only workflow": the previous `description && amount` filter silently dropped every
// line entered as just "Transport · 500" once the category picker made a free-text description
// redundant — the Review total still counted them, the submission saved none). Returns an error
// for an invalid currency instead of guessing one.
export function normalizeBranchExpenseLines(lines: BranchExpenseLineInput[]): { ok: true; lines: BranchExpenseLine[] } | { ok: false; error: string } {
  const out: BranchExpenseLine[] = [];
  for (const l of lines) {
    const amount = Number(l.amount) || 0;
    if (amount <= 0) continue;
    if (l.currency !== "CDF" && l.currency !== "USD") return { ok: false, error: "Expense currency must be CDF or USD." };
    const category = normalizeBranchExpenseCategory(l.category);
    out.push({ category, description: (l.description ?? "").trim() || category, amount, currency: l.currency });
  }
  return { ok: true, lines: out };
}

export type BranchExpenseRow = {
  id: string; seq: number; number: string; date: string; branchId: string; branchName: string;
  dailyReportId: string; dailyReportNumber: string;
  // The parent Daily Report's own status — a Branch Expense has no lifecycle of its own.
  reportStatus: "pending" | "approved";
  category: string; description: string; amount: number; currency: string;
  reportedByName: string;
};

export type BranchExpenseFilters = {
  branchId?: string; branchIds?: string[]; from?: Date; to?: Date; category?: string; currency?: string; q?: string;
};

// THE one query every Branch Expenses view (the sidebar tab, the monthly summary, the per-branch
// detail drill-down, exports) reads from — never a second, competing fetch. Filters are applied
// at the query level where they map directly onto the report (branch/date), and in JS for
// category/currency/search since those live on the BranchExpense row itself and the result set is
// always small (branch daily expense lines, not a high-volume ledger).
export async function getBranchExpenseRows(filters: BranchExpenseFilters = {}): Promise<BranchExpenseRow[]> {
  const rows = await prisma.branchExpense.findMany({
    where: {
      report: {
        deletedAt: null,
        ...(filters.branchId ? { branchId: filters.branchId } : filters.branchIds ? { branchId: { in: filters.branchIds } } : {}),
        ...(filters.from || filters.to ? { date: { ...(filters.from ? { gte: filters.from } : {}), ...(filters.to ? { lt: filters.to } : {}) } } : {}),
      },
    },
    include: { report: { include: { branch: { select: { id: true, name: true } }, createdBy: { select: { name: true } } } } },
    orderBy: { report: { date: "desc" } },
  });
  return rows
    .filter((e) => !filters.category || e.category === filters.category)
    .filter((e) => !filters.currency || e.currency === filters.currency)
    .filter((e) => !filters.q || `${e.description} ${e.report.branch.name} ${e.category}`.toLowerCase().includes(filters.q.toLowerCase()))
    .map((e) => ({
      id: e.id, seq: e.seq, number: branchExpenseNumber(e.seq), date: fmtDateInput(e.report.date), branchId: e.report.branchId, branchName: e.report.branch.name,
      dailyReportId: e.reportId, dailyReportNumber: reportNumber(e.report.branch.name, e.report.date),
      reportStatus: e.report.status === "approved" ? "approved" : "pending",
      category: e.category, description: e.description, amount: e.amount, currency: e.currency,
      reportedByName: e.report.createdBy?.name ?? "—",
    }));
}

export type BranchExpenseCurrencyTotal = { currency: string; amount: number };

// One row per (branch, currency) — never blended (this app's standing "never blend CDF/USD"
// convention, same shape as foldTransportTotals). `rows` is whatever getBranchExpenseRows already
// fetched — never a second query.
export type MonthlyBranchExpenseRow = { branchId: string; branchName: string; totals: BranchExpenseCurrencyTotal[] };

export function foldBranchExpensesByBranch(rows: BranchExpenseRow[]): MonthlyBranchExpenseRow[] {
  const byBranch = new Map<string, { branchName: string; totals: Map<string, number> }>();
  for (const r of rows) {
    let entry = byBranch.get(r.branchId);
    if (!entry) { entry = { branchName: r.branchName, totals: new Map() }; byBranch.set(r.branchId, entry); }
    entry.totals.set(r.currency, (entry.totals.get(r.currency) ?? 0) + r.amount);
  }
  return [...byBranch.entries()]
    .map(([branchId, v]) => ({ branchId, branchName: v.branchName, totals: [...v.totals.entries()].map(([currency, amount]) => ({ currency, amount })) }))
    .sort((a, b) => a.branchName.localeCompare(b.branchName));
}

export function branchExpenseGrandTotals(rows: BranchExpenseRow[]): BranchExpenseCurrencyTotal[] {
  const totals = new Map<string, number>();
  for (const r of rows) totals.set(r.currency, (totals.get(r.currency) ?? 0) + r.amount);
  return [...totals.entries()].map(([currency, amount]) => ({ currency, amount }));
}

export function formatBranchExpenseTotals(totals: BranchExpenseCurrencyTotal[]): string {
  if (totals.length === 0) return money(0, "CDF");
  return totals.map((t) => money(t.amount, t.currency as "CDF" | "USD")).join(" · ");
}

// getMonthlyBranchExpenseSummary/getBranchExpenseMonthDetail below both resolve [from, to) for a
// calendar month the same way lib/reports.ts's resolveProfitPeriod does — UTC-anchored, never the
// server's own local calendar (2026-09-17 "Fix and Standardize All Date Handling").
export function monthRange(month: number, year: number): { from: Date; to: Date } {
  return { from: new Date(Date.UTC(year, month - 1, 1)), to: new Date(Date.UTC(year, month, 1)) };
}

// The monthly "how much did each branch report" summary (§8) — one row per branch, its own
// per-currency totals, over exactly one calendar month. `branchIds` narrows to the caller's
// authorized branches (same branchAccess scoping every other branch-owned report uses).
export async function getMonthlyBranchExpenseSummary(month: number, year: number, filters: { branchIds?: string[]; category?: string; currency?: string } = {}): Promise<MonthlyBranchExpenseRow[]> {
  const { from, to } = monthRange(month, year);
  const rows = await getBranchExpenseRows({ from, to, branchIds: filters.branchIds, category: filters.category, currency: filters.currency });
  return foldBranchExpensesByBranch(rows);
}

// The per-branch drill-down (§9) — every expense line for one branch in one calendar month, plus
// its own monthly total. Reads the SAME getBranchExpenseRows every other view reads — no second
// query, no duplicate figures.
export async function getBranchExpenseMonthDetail(branchId: string, month: number, year: number): Promise<{ branchName: string; rows: BranchExpenseRow[]; totals: BranchExpenseCurrencyTotal[] } | null> {
  const { from, to } = monthRange(month, year);
  const rows = await getBranchExpenseRows({ branchId, from, to });
  const branch = await prisma.branch.findUnique({ where: { id: branchId }, select: { name: true } });
  if (!branch) return null;
  return { branchName: branch.name, rows, totals: branchExpenseGrandTotals(rows) };
}
