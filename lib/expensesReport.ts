// Expenses Report — the read side of /finance/expenses/report. Since the 2026-10-05 "accounting
// statement" redesign the report is an expense STATEMENT per currency: a balance brought forward
// (BBF), the period's approved expenses in date order with a running balance, and a current
// balance. No balance is derived here. Both ends of the statement come from the ONE canonical
// expense-category fold, getExpenseCategoryBalances (lib/expenses.ts — "Opening Balance + this
// period's approved expenses = Ending Balance", the same figures the Reports Center's Expense
// Category Balances section prints):
//   • BBF          = that fold's ending balance just BEFORE the statement's first day
//                    (opening + every approved expense dated earlier) — a true balance brought forward
//   • Current bal  = that fold's ending balance at the END of the statement's last day
// and the lines in between are the approved CompanyExpense rows of that period, read through
// getCompanyExpenses (the Expenses page's own loader) with the same category / branch / date
// filters — so the running balance walks from one canonical figure to the other. Only APPROVED
// expenses are listed, exactly the status that fold counts: a draft / submitted / rejected /
// cancelled record moves no balance and is not a statement line. CDF and USD are separate
// statements, never added together or converted (no exchange rate is read here), and nothing is
// written anywhere.
import { getCompanyExpenses, getExpenseCategoryBalances, expenseBalanceEffect, type CompanyExpenseListRow, type ExpenseCategoryBalanceRow } from "./expenses";
import { parseBusinessDate } from "./businessDate";
import { companyExpenseNumber } from "./format";

export type ExpenseReportType = "all" | "settlement" | "general";
export type ExpenseReportFilters = {
  from: string; to: string; // inclusive "YYYY-MM-DD" business dates
  type: ExpenseReportType;
  branchId?: string; categoryId?: string; currency?: "CDF" | "USD"; status?: string; q?: string;
};
export const EXPENSE_TYPE_LABEL: Record<"settlement" | "general", string> = { settlement: "Expense Settlement", general: "General Expense" };

export function expenseTypeOf(r: { affectsBranchBalance: boolean }): "settlement" | "general" {
  return r.affectsBranchBalance ? "settlement" : "general";
}

// `restrictToBranchIds` is the CALLER's branch access (undefined = all branches); `branchId` is the
// chosen subject branch and is only honoured when it lies inside that access — a branch id typed
// into the URL by a branch-restricted user never widens what they see.
export function resolveSubjectBranch(branchId: string | undefined, restrictToBranchIds?: string[]): string | undefined {
  return branchId && (!restrictToBranchIds || restrictToBranchIds.includes(branchId)) ? branchId : undefined;
}

const dayAfter = (businessDate: string) => new Date(parseBusinessDate(businessDate).getTime() + 24 * 60 * 60 * 1000);

export async function getExpenseReportRows(f: ExpenseReportFilters, restrictToBranchIds?: string[]): Promise<CompanyExpenseListRow[]> {
  const subject = resolveSubjectBranch(f.branchId, restrictToBranchIds);
  const rows = await getCompanyExpenses({
    from: parseBusinessDate(f.from),
    to: dayAfter(f.to),
    ...(subject ? { branchId: subject } : restrictToBranchIds ? { branchIds: restrictToBranchIds } : {}),
    ...(f.categoryId ? { categoryId: f.categoryId } : {}),
    ...(f.currency ? { currency: f.currency } : {}),
    ...(f.status ? { status: f.status } : {}),
    ...(f.type === "settlement" ? { affectsBranchBalance: true } : f.type === "general" ? { affectsBranchBalance: false } : {}),
  });
  const q = (f.q ?? "").trim().toLowerCase();
  if (!q) return rows;
  return rows.filter((r) => `${companyExpenseNumber(r.seq)} ${r.description} ${r.vendorName} ${r.categoryName} ${r.branchName ?? ""} ${r.notes}`.toLowerCase().includes(q));
}

// ---- the statement ------------------------------------------------------------------------------
export type ExpenseStatementFilters = { from: string; to: string; branchId?: string; categoryId?: string; currency?: "CDF" | "USD" };
export type ExpenseStatementLine = { id: string; date: string; description: string; expense: number; balance: number };
export type ExpenseStatementSection = {
  currency: "CDF" | "USD";
  broughtForward: number; // BBF — the canonical category balance at the start of the statement
  lines: ExpenseStatementLine[];
  currentBalance: number; // the canonical category balance at the end of the statement
};

// The line's text is the expense's own stored description. An Expense Settlement is saved without
// one (app/actions.ts validateCompanyExpenseInput), so it reads "Settlement (<its branch>)";
// anything else without a description falls back to its category name. Nothing is made up.
export function expenseStatementDescription(r: Pick<CompanyExpenseListRow, "description" | "affectsBranchBalance" | "branchName" | "categoryName">): string {
  const d = r.description.trim();
  if (d) return d;
  return r.affectsBranchBalance ? `Settlement (${r.branchName ?? "Head Office"})` : r.categoryName;
}

// Pure — also what the tests exercise directly. `rows` are approved expenses of the period,
// `balances` the canonical fold over the same filters. One section per currency, each with its
// own running balance; a currency with neither an opening balance nor an expense gets no section
// unless it was asked for (and an empty report still shows one CDF statement).
export function buildExpenseStatement(
  rows: CompanyExpenseListRow[], balances: Pick<ExpenseCategoryBalanceRow, "currency" | "openingBalance" | "endingBalance">[], currency?: "CDF" | "USD",
): ExpenseStatementSection[] {
  const sections: ExpenseStatementSection[] = [];
  for (const cur of ["CDF", "USD"] as const) {
    if (currency && currency !== cur) continue;
    const bal = balances.filter((b) => b.currency === cur);
    const own = rows.filter((r) => r.currency === cur).sort((a, b) => a.date.localeCompare(b.date) || a.seq - b.seq);
    if (!currency && bal.length === 0 && own.length === 0) continue;
    const broughtForward = bal.reduce((a, b) => a + b.openingBalance, 0);
    let running = broughtForward;
    const lines = own.map((r) => {
      // The Expense column shows the amount as recorded (always positive); the Balance moves by
      // the expense's own direction — the same expenseBalanceEffect the canonical fold applies.
      running += expenseBalanceEffect(r);
      return { id: r.id, date: r.date, description: expenseStatementDescription(r), expense: r.amount, balance: running };
    });
    sections.push({ currency: cur, broughtForward, lines, currentBalance: bal.reduce((a, b) => a + b.endingBalance, 0) });
  }
  if (sections.length === 0) sections.push({ currency: "CDF", broughtForward: 0, lines: [], currentBalance: 0 });
  return sections;
}

// The start of the books — the lower bound of "everything before this statement".
const START_OF_RECORDS = "1970-01-01";

// Per-currency sum of the canonical fold's ENDING balance (opening + approved expenses) over
// [start of records, `untilExclusive`) — i.e. the category balance as it stood at that moment.
async function balanceAsOf(untilExclusive: Date, scope: Parameters<typeof getExpenseCategoryBalances>[2]): Promise<Map<"CDF" | "USD", number>> {
  const rows = await getExpenseCategoryBalances(parseBusinessDate(START_OF_RECORDS), untilExclusive, scope);
  const out = new Map<"CDF" | "USD", number>();
  for (const r of rows) out.set(r.currency, (out.get(r.currency) ?? 0) + r.endingBalance);
  return out;
}

// Why a record of this category / branch / period is NOT a statement line — shown under the
// statement so a BBF-only result explains itself instead of looking like lost data.
export type ExpenseStatementExclusions = {
  // Recorded in the period but not approved — they move no balance (the canonical fold's own rule).
  notApproved: { status: string; count: number }[];
  // Approved in the period, in the currency the Currency control is hiding.
  otherCurrency: { currency: "CDF" | "USD"; count: number } | null;
};

// 2026-10-06 "accounting statement workflow": a true balance brought forward.
//   BBF          = the category balance at the start of `from`  (opening + every approved expense dated before it)
//   lines        = the approved expenses dated `from` … `to`, oldest first, each adding to the balance
//   Current bal  = the category balance at the end of `to`       (opening + every approved expense up to it)
// Both ends are the SAME canonical fold (getExpenseCategoryBalances — opening + approved expenses
// = ending balance) evaluated at two moments, so BBF + the lines shown always arrives at Current
// bal, and Current bal is the figure the Reports Center prints for the period "start of records →
// `to`". Before this, BBF was the stored opening balance alone, so a statement starting after the
// category's earlier expenses silently left them out of both BBF and the balance.
// Direction: each expense carries its own (CompanyExpense.balanceEffect — "increase" by default,
// "decrease" when the user records it so); the fold and the lines both read it through the one
// helper expenseBalanceEffect (lib/expenses.ts). Nothing in this file decides a sign.
export async function getExpenseStatementWithNotes(f: ExpenseStatementFilters, restrictToBranchIds?: string[]): Promise<{ sections: ExpenseStatementSection[]; exclusions: ExpenseStatementExclusions }> {
  const subject = resolveSubjectBranch(f.branchId, restrictToBranchIds);
  const scope = {
    ...(f.categoryId ? { categoryId: f.categoryId } : {}),
    ...(subject ? { branchId: subject } : restrictToBranchIds ? { branchIds: restrictToBranchIds } : {}),
  };
  // ONE read of the period's records in every status and currency: the approved ones of the
  // chosen currency are the lines, the rest are counted as "not shown, and why".
  const [periodRows, before, atEnd] = await Promise.all([
    getExpenseReportRows({ from: f.from, to: f.to, type: "all", branchId: f.branchId, categoryId: f.categoryId }, restrictToBranchIds),
    balanceAsOf(parseBusinessDate(f.from), scope),
    balanceAsOf(dayAfter(f.to), scope),
  ]);
  const approved = periodRows.filter((r) => r.status === "approved");
  const balances = (["CDF", "USD"] as const)
    .filter((cur) => before.has(cur) || atEnd.has(cur))
    .map((cur) => ({ currency: cur, openingBalance: before.get(cur) ?? 0, endingBalance: atEnd.get(cur) ?? 0 }));
  const sections = buildExpenseStatement(approved, balances, f.currency);

  const inCurrency = (r: CompanyExpenseListRow) => !f.currency || r.currency === f.currency;
  const byStatus = new Map<string, number>();
  for (const r of periodRows) if (r.status !== "approved" && inCurrency(r)) byStatus.set(r.status, (byStatus.get(r.status) ?? 0) + 1);
  const hidden = f.currency ? approved.filter((r) => r.currency !== f.currency).length : 0;
  return {
    sections,
    exclusions: {
      notApproved: [...byStatus.entries()].map(([status, count]) => ({ status, count })).sort((a, b) => a.status.localeCompare(b.status)),
      otherCurrency: f.currency && hidden > 0 ? { currency: f.currency === "USD" ? "CDF" : "USD", count: hidden } : null,
    },
  };
}

export async function getExpenseStatement(f: ExpenseStatementFilters, restrictToBranchIds?: string[]): Promise<ExpenseStatementSection[]> {
  return (await getExpenseStatementWithNotes(f, restrictToBranchIds)).sections;
}
