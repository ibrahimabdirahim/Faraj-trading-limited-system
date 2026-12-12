// Expense exchange-rate audit (2026-12-11) — what every stored expense record converts to under the ONE expense rule (lib/expenseCurrency.ts), and which rate it
// would use. Each record is shown converted into the OTHER currency, the only direction that needs a rate. READ ONLY: it only reads; nothing is back-filled.
import type { Prisma } from "@prisma/client";
import { convertExpenseAmount, getFinanceRateHistory, financeRateOn, EXPENSE_RATE_SOURCE_LABEL, type ReportingCurrency } from "./expenseCurrency";
import { fmtDateInput, companyExpenseNumber, branchExpenseNumber } from "./format";

export type ExpenseAuditRow = {
  kind: "Company expense" | "Opening balance" | "Branch expense record" | "Daily report expense";
  expenseId: string; reference: string; date: string; category: string; branch: string; recordStatus: string;
  originalAmount: number; originalCurrency: ReportingCurrency;
  savedRate: number | null; financeRate: number | null;
  reportingCurrency: ReportingCurrency; convertedAmount: number | null;
  status: "Saved Rate" | "Finance Historical Rate" | "Missing Rate";
};

export async function buildExpenseRateAudit(db: Prisma.TransactionClient): Promise<ExpenseAuditRow[]> {
  const history = await getFinanceRateHistory(db);
  const expenses = await db.companyExpense.findMany({ include: { category: true, branch: true }, orderBy: [{ date: "asc" }, { seq: "asc" }] });
  const openings = await db.expenseOpeningBalance.findMany({ include: { category: true, branch: true }, orderBy: { effectiveDate: "asc" } });
  const records = await db.branchExpenseRecord.findMany({ include: { branch: true, branchCategory: true, category: true }, orderBy: [{ date: "asc" }, { seq: "asc" }] });
  const lines = await db.branchExpense.findMany({ include: { report: { include: { branch: true } } }, orderBy: { seq: "asc" } });

  const row = (r: Pick<ExpenseAuditRow, "kind" | "expenseId" | "reference" | "date" | "category" | "branch" | "recordStatus">, amount: number, currency: string, savedRate: number | null): ExpenseAuditRow => {
    const originalCurrency: ReportingCurrency = currency === "USD" ? "USD" : "CDF";
    const reportingCurrency: ReportingCurrency = originalCurrency === "USD" ? "CDF" : "USD";
    const c = convertExpenseAmount({ amount, currency: originalCurrency, date: r.date, savedRate }, reportingCurrency, history);
    return {
      ...r, originalAmount: amount, originalCurrency, savedRate, financeRate: financeRateOn(history, r.date)?.rate ?? null,
      reportingCurrency, convertedAmount: c.value, status: EXPENSE_RATE_SOURCE_LABEL[c.source] as ExpenseAuditRow["status"],
    };
  };

  return [
    ...expenses.map((e) => row({ kind: "Company expense", expenseId: e.id, reference: companyExpenseNumber(e.seq), date: fmtDateInput(e.date), category: e.category.name, branch: e.branch?.name ?? "Head Office", recordStatus: e.status }, e.amount, e.currency, e.exchangeRate)),
    ...openings.map((o) => row({ kind: "Opening balance", expenseId: o.id, reference: "Opening balance", date: fmtDateInput(o.effectiveDate), category: o.category.name, branch: o.branch?.name ?? "Head Office", recordStatus: "—" }, o.amount, o.currency, null)),
    ...records.map((b) => row({ kind: "Branch expense record", expenseId: b.id, reference: `Record ${b.seq}`, date: fmtDateInput(b.date), category: b.categoryName || b.branchCategory?.name || b.category?.name || "—", branch: b.branch.name, recordStatus: "—" }, b.amount, b.currency, null)),
    ...lines.map((l) => row({ kind: "Daily report expense", expenseId: l.id, reference: branchExpenseNumber(l.seq), date: fmtDateInput(l.report.date), category: l.category, branch: l.report.branch.name, recordStatus: l.report.deletedAt ? "deleted report" : l.report.status }, l.amount, l.currency, null)),
  ];
}

const HEADERS = ["Expense ID", "Reference", "Record Type", "Date", "Category", "Branch", "Record Status", "Original Amount", "Original Currency", "Saved Rate", "Finance Rate", "Reporting Currency", "Converted Amount", "Status"];

export function expenseRateAuditCsv(rows: ExpenseAuditRow[]): string {
  // A cell a spreadsheet would run as a formula (a category named "=…") is prefixed; numbers are left as numbers.
  const cell = (v: string | number | null) => {
    const s = v === null ? "" : typeof v === "string" && /^[=+\-@]/.test(v) ? `'${v}` : String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [HEADERS, ...rows.map((r) => [r.expenseId, r.reference, r.kind, r.date, r.category, r.branch, r.recordStatus, r.originalAmount, r.originalCurrency, r.savedRate, r.financeRate, r.reportingCurrency, r.convertedAmount, r.status])]
    .map((line) => line.map(cell).join(",")).join("\n") + "\n";
}
