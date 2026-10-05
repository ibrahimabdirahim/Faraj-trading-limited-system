// Expenses Report — the read side of /finance/expenses/report. Since the 2026-10-05 "accounting
// statement" redesign the report is an expense STATEMENT per currency: a balance brought forward
// (BBF), the period's approved expenses in date order with a running balance, and a current
// balance. No balance is derived here. Both ends of the statement come from the ONE canonical
// expense-category fold, getExpenseCategoryBalances (lib/expenses.ts — "Opening Balance + this
// period's approved expenses = Ending Balance", the same figures the Reports Center's Expense
// Category Balances section prints):
//   • BBF          = Σ openingBalance of the matching (category, branch) rows of that currency
//   • Current bal  = Σ endingBalance of those same rows
// and the lines in between are the approved CompanyExpense rows of that period, read through
// getCompanyExpenses (the Expenses page's own loader) with the same category / branch / date
// filters — so the running balance walks from one canonical figure to the other. Only APPROVED
// expenses are listed, exactly the status that fold counts: a draft / submitted / rejected /
// cancelled record moves no balance and is not a statement line. CDF and USD are separate
// statements, never added together or converted (no exchange rate is read here), and nothing is
// written anywhere.
import { getCompanyExpenses, getExpenseCategoryBalances, type CompanyExpenseListRow, type ExpenseCategoryBalanceRow } from "./expenses";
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
  broughtForward: number; // BBF — canonical opening balance
  lines: ExpenseStatementLine[];
  currentBalance: number; // canonical ending balance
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
      running += r.amount;
      return { id: r.id, date: r.date, description: expenseStatementDescription(r), expense: r.amount, balance: running };
    });
    sections.push({ currency: cur, broughtForward, lines, currentBalance: bal.reduce((a, b) => a + b.endingBalance, 0) });
  }
  if (sections.length === 0) sections.push({ currency: "CDF", broughtForward: 0, lines: [], currentBalance: 0 });
  return sections;
}

export async function getExpenseStatement(f: ExpenseStatementFilters, restrictToBranchIds?: string[]): Promise<ExpenseStatementSection[]> {
  const subject = resolveSubjectBranch(f.branchId, restrictToBranchIds);
  const [rows, balances] = await Promise.all([
    getExpenseReportRows({ ...f, type: "all", status: "approved" }, restrictToBranchIds),
    getExpenseCategoryBalances(parseBusinessDate(f.from), dayAfter(f.to), {
      ...(f.categoryId ? { categoryId: f.categoryId } : {}),
      ...(subject ? { branchId: subject } : restrictToBranchIds ? { branchIds: restrictToBranchIds } : {}),
    }),
  ]);
  return buildExpenseStatement(rows, balances, f.currency);
}
