// Expenses Report — the read side of /finance/expenses/report. Since the 2026-10-05 "accounting
// statement" redesign the report is an expense STATEMENT per currency: a balance brought forward
// (BBF), the period's approved expenses in date order with a running balance, and a current
// balance.
//
// ISOLATION (owner decision, 2026-10-07): the statement's running balance is a PRESENTATION-LEVEL
// calculation that belongs to this report alone —
//     General Expense    → ADDS      (unless that expense was recorded as a Decrease)
//     Expense Settlement → SUBTRACTS (always, whatever its stored balanceEffect)
// — decided in ONE place, statementEffect below. It is NOT the canonical category balance: the
// canonical fold getExpenseCategoryBalances (lib/expenses.ts), which the Reports Center prints, is
// untouched and is not what the lines or the two ends of this statement are measured by, so this
// report's "Current bal" can differ from the Reports Center's category balance wherever a
// settlement exists. Nothing here feeds cash, the cash ledger, cash flow, branch / supplier /
// customer balances or stock, and nothing is written anywhere.
//   • BBF          = stored opening balance(s) + statementEffect of every approved expense dated
//                    BEFORE the statement's first day — a true balance brought forward
//   • lines        = the approved CompanyExpense rows of the period, read through
//                    getCompanyExpenses (the Expenses page's own loader)
//   • Current bal  = BBF + statementEffect of the lines shown
// Only APPROVED expenses count: a draft / submitted / rejected / cancelled record is not a
// statement line. The stored opening balances are read through the canonical reader (read-only).
// CDF and USD are separate statements, never added together or converted (no exchange rate is
// read here).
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

// The Description of a statement line (final rule, 2026-10-06):
//   • a normal company expense → the exact name of ITS expense category (ExpenseCategory.name,
//     read from the record's own category relation — never from the filter, never a generic
//     "General Expense"); in an "All categories" statement each row therefore names its own category;
//   • an Expense Settlement     → "Settlement — <branch>": the transaction type and the branch
//     stored on that settlement ("Settlement — Luilu 1"). Descriptive only: the report has no
//     branch control and is never filtered by branch. A settlement always has a branch when saved
//     through the app; a record that genuinely has none can only read "Settlement".
// A label only — it decides nothing about amounts, direction, dates or filtering.
const SETTLEMENT_ROW_LABEL = "Settlement";
export function expenseStatementDescription(r: Pick<CompanyExpenseListRow, "affectsBranchBalance" | "branchName" | "categoryName">): string {
  if (!r.affectsBranchBalance) return r.categoryName;
  const branch = r.branchName?.trim();
  return branch ? `${SETTLEMENT_ROW_LABEL} — ${branch}` : SETTLEMENT_ROW_LABEL;
}

// THE one place this report decides a direction (see ISOLATION at the top of the file). Report
// only: no other module imports it. A settlement always subtracts here; a general expense keeps
// the direction it was recorded with (expenseBalanceEffect — "increase" unless saved as Decrease).
export function statementEffect(r: Pick<CompanyExpenseListRow, "amount" | "affectsBranchBalance" | "balanceEffect">): number {
  return r.affectsBranchBalance ? -r.amount : expenseBalanceEffect(r);
}

// Pure — also what the tests exercise directly. `rows` are approved expenses of the period,
// `balances` this report's own balance at the two ends of the period. One section per currency, each with its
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
      // this report's own direction rule (statementEffect).
      running += statementEffect(r);
      return { id: r.id, date: r.date, description: expenseStatementDescription(r), expense: r.amount, balance: running };
    });
    sections.push({ currency: cur, broughtForward, lines, currentBalance: bal.reduce((a, b) => a + b.endingBalance, 0) });
  }
  if (sections.length === 0) sections.push({ currency: "CDF", broughtForward: 0, lines: [], currentBalance: 0 });
  return sections;
}

// The start of the books — the lower bound of "everything before this statement".
const START_OF_RECORDS = "1970-01-01";

// This report's balance as it stood just before `untilExclusive`, per currency: the stored
// opening balances (read through the canonical reader over an EMPTY period, so only its
// openingBalance figures are used) + statementEffect of every approved expense dated earlier.
async function statementBalanceBefore(untilExclusive: Date, scope: Parameters<typeof getExpenseCategoryBalances>[2]): Promise<Map<"CDF" | "USD", number>> {
  const start = parseBusinessDate(START_OF_RECORDS);
  const [openings, earlier] = await Promise.all([
    getExpenseCategoryBalances(start, start, scope),
    getCompanyExpenses({ from: start, to: untilExclusive, status: "approved", ...scope }),
  ]);
  const out = new Map<"CDF" | "USD", number>();
  for (const o of openings) out.set(o.currency, (out.get(o.currency) ?? 0) + o.openingBalance);
  for (const e of earlier) { const cur = e.currency as "CDF" | "USD"; out.set(cur, (out.get(cur) ?? 0) + statementEffect(e)); }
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
//   BBF          = this report's balance at the start of `from` (opening + every approved expense dated before it)
//   lines        = the approved expenses dated `from` … `to`, oldest first
//   Current bal  = BBF + the lines shown
// so BBF + the lines always arrives at Current bal, and moving `from` only moves rows between BBF
// and the lines. Every figure uses statementEffect — this report's own rule, isolated from the
// canonical category balance (see ISOLATION at the top of the file).
export async function getExpenseStatementWithNotes(f: ExpenseStatementFilters, restrictToBranchIds?: string[]): Promise<{ sections: ExpenseStatementSection[]; exclusions: ExpenseStatementExclusions }> {
  const subject = resolveSubjectBranch(f.branchId, restrictToBranchIds);
  const scope = {
    ...(f.categoryId ? { categoryId: f.categoryId } : {}),
    ...(subject ? { branchId: subject } : restrictToBranchIds ? { branchIds: restrictToBranchIds } : {}),
  };
  // ONE read of the period's records in every status and currency: the approved ones of the
  // chosen currency are the lines, the rest are counted as "not shown, and why".
  const [periodRows, before] = await Promise.all([
    getExpenseReportRows({ from: f.from, to: f.to, type: "all", branchId: f.branchId, categoryId: f.categoryId }, restrictToBranchIds),
    statementBalanceBefore(parseBusinessDate(f.from), scope),
  ]);
  const approved = periodRows.filter((r) => r.status === "approved");
  const balances = (["CDF", "USD"] as const)
    .filter((cur) => before.has(cur) || approved.some((r) => r.currency === cur))
    .map((cur) => {
      const openingBalance = before.get(cur) ?? 0;
      return { currency: cur, openingBalance, endingBalance: approved.filter((r) => r.currency === cur).reduce((a, r) => a + statementEffect(r), openingBalance) };
    });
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
