// Expenses Report (2026-10-02 "Add a complete Expenses Report") — the read side of
// /finance/expenses/report. ONE query (getCompanyExpenses — the exact loader the Expenses page's
// two tabs already share, scoped by the caller's branch access the same way) returns every
// matching CompanyExpense once; the summaries below are plain sums over that one list, split by
// the existing affectsBranchBalance column (Expense Settlement vs General Expense) and by the
// stored currency. Nothing here is accounting: CDF and USD are never added together or converted,
// "recorded" totals count every status, and the two "approved" figures only RESTATE what the
// canonical readers do elsewhere —
//   • approved General Expense  = a company cash outflow (getCashLedger / getAvailableCash, lib/metrics.ts)
//   • approved Expense Settlement = an increase of that branch's outstanding balance
//     (foldBranchGoodsBalance's `expenses` term), never cash
// — this module reads nothing from those readers and writes nothing anywhere. Opening Expense
// Balances (ExpenseOpeningBalance) are deliberately NOT rows here: they are not current-period
// outflows (they belong to the Reports Center's own balance section).
import { getCompanyExpenses, type CompanyExpenseListRow } from "./expenses";
import { parseBusinessDate } from "./businessDate";
import { companyExpenseNumber } from "./format";

export type ExpenseReportType = "all" | "settlement" | "general";
export type ExpenseReportFilters = {
  from: string; to: string; // inclusive "YYYY-MM-DD" business dates
  type: ExpenseReportType;
  branchId?: string; categoryId?: string; currency?: "CDF" | "USD"; status?: string; q?: string;
};
export const EXPENSE_REPORT_STATUSES = ["draft", "submitted", "approved", "rejected", "cancelled"] as const;
export const EXPENSE_REPORT_STATUS_LABEL: Record<string, string> = { draft: "Draft", submitted: "Submitted", approved: "Approved", rejected: "Rejected", cancelled: "Cancelled" };
export const EXPENSE_TYPE_LABEL: Record<"settlement" | "general", string> = { settlement: "Expense Settlement", general: "General Expense" };

export type ByCurrency = { cdf: number; usd: number; count: number };
export type ExpenseReportSummary = {
  // Approved only — what actually moved a branch balance (settlement) or company cash (general).
  settlementApproved: ByCurrency; generalApproved: ByCurrency;
  // Every matching record, any status — a documentation total, never a cash or balance figure.
  recorded: ByCurrency;
  recordedCdfCount: number; recordedUsdCount: number;
};

export function expenseTypeOf(r: { affectsBranchBalance: boolean }): "settlement" | "general" {
  return r.affectsBranchBalance ? "settlement" : "general";
}

export function sumByCurrency(rows: { amount: number; currency: string }[]): ByCurrency {
  const t: ByCurrency = { cdf: 0, usd: 0, count: 0 };
  for (const r of rows) {
    if (r.currency === "USD") t.usd += r.amount;
    else t.cdf += r.amount;
    t.count += 1;
  }
  return t;
}

// Pure — also what the tests exercise directly.
export function summarizeExpenseReport(rows: CompanyExpenseListRow[]): ExpenseReportSummary {
  const approved = rows.filter((r) => r.status === "approved");
  return {
    settlementApproved: sumByCurrency(approved.filter((r) => r.affectsBranchBalance)),
    generalApproved: sumByCurrency(approved.filter((r) => !r.affectsBranchBalance)),
    recorded: sumByCurrency(rows),
    recordedCdfCount: rows.filter((r) => r.currency !== "USD").length,
    recordedUsdCount: rows.filter((r) => r.currency === "USD").length,
  };
}

// `restrictToBranchIds` is the CALLER's branch access (undefined = all branches); `branchId` is the
// chosen subject branch and is only honoured when it lies inside that access — a branch id typed
// into the URL by a branch-restricted user never widens what they see.
export async function getExpenseReportRows(f: ExpenseReportFilters, restrictToBranchIds?: string[]): Promise<CompanyExpenseListRow[]> {
  const subject = f.branchId && (!restrictToBranchIds || restrictToBranchIds.includes(f.branchId)) ? f.branchId : undefined;
  const rows = await getCompanyExpenses({
    from: parseBusinessDate(f.from),
    to: new Date(parseBusinessDate(f.to).getTime() + 24 * 60 * 60 * 1000),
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
