// Branch Expense RECORDS (2026-10-01 "Branch Manager screen redesign") — the read side of the
// BranchExpenseRecord model (see its schema comment). Recordkeeping only: this file is the ONLY
// reader of that table, and nothing in lib/metrics.ts, lib/managementSummary.ts, the cash ledger,
// the balance folds, the statement builders or the reports module imports it. A branch manager's
// expense here is information for the branch, never a transaction.
import { convertExpenseAmount, type FinanceRatePoint } from "./expenseCurrency";
import { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { fmtDateInput } from "./format";
import { parseBusinessDate } from "./businessDate";

export type BranchExpenseRecordRow = {
  // `categoryId` is the branch's OWN category (BranchExpenseCategory, 2026-10-02); null only for a
  // historical row the backfill could not link. `categoryName` is the name AS SAVED on the record
  // (snapshot) — never the category's current name, so a later rename/archive leaves history intact.
  id: string; seq: number; date: string; categoryId: string | null; categoryName: string;
  amount: number; currency: "CDF" | "USD"; notes: string; createdByName: string;
};

// ---- Branch expense CATEGORIES (2026-10-02) — the branch's own list, see the model's schema comment.
export type BranchExpenseCategoryRow = { id: string; name: string; status: "Active" | "Archived"; recordCount: number; createdAt: Date; updatedAt: Date };
export const BRANCH_CATEGORY_NAME_MAX = 60;

// Trim + collapse inner whitespace: what is stored as `name`.
export function normalizeBranchCategoryName(name: string): string {
  return String(name ?? "").replace(/\s+/g, " ").trim().slice(0, BRANCH_CATEGORY_NAME_MAX);
}
// The per-branch uniqueness key: the normalized name, case-folded ("Fuel" ≡ "fuel" ≡ " FUEL ").
export function branchCategoryNameKey(name: string): string {
  return normalizeBranchCategoryName(name).toLowerCase();
}

export async function getBranchExpenseCategories(branchId: string, opts?: { includeArchived?: boolean }): Promise<BranchExpenseCategoryRow[]> {
  const rows = await prisma.branchExpenseCategory.findMany({
    where: { branchId, ...(opts?.includeArchived ? {} : { status: "Active" }) },
    include: { _count: { select: { records: true } } },
    orderBy: [{ status: "asc" }, { name: "asc" }],
  });
  return rows.map((c) => ({ id: c.id, name: c.name, status: c.status === "Archived" ? "Archived" : "Active", recordCount: c._count.records, createdAt: c.createdAt, updatedAt: c.updatedAt }));
}
// One record, as stored (the details view): the row above plus its branch and creation instant.
export type BranchExpenseRecordDetail = BranchExpenseRecordRow & { branchId: string; branchName: string; createdAt: Date };

export function branchExpenseRecordNumber(seq: number): string {
  return `BX-${1000 + seq}`;
}

// True when the BranchExpenseRecord table does not exist yet (migration
// 20261001120000_branch_expense_record not applied) — the page shows a notice instead of a crash.
export function isBranchExpenseTableMissing(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && (err.code === "P2021" || err.code === "P2022");
}

// The branch's own records, newest first, optionally bounded to inclusive "YYYY-MM-DD" business
// dates and/or narrowed by a free-text search (`q`, 2026-10-02 mobile redesign: case-insensitive
// match on the category name or the notes — never on amounts, so a search can't be mistaken for
// a filter on money). `branchId` is always the caller's server-resolved branch
// (requireBranchManagerPage → getSingleAssignedBranch), never a client value.
// `categoryId` (2026-10-02) narrows to one of the branch's own categories.
export async function getBranchExpenseRecords(branchId: string, range?: { from?: string; to?: string; q?: string; categoryId?: string }): Promise<BranchExpenseRecordRow[]> {
  const date: Prisma.DateTimeFilter = {};
  if (range?.from) date.gte = parseBusinessDate(range.from);
  if (range?.to) date.lt = new Date(parseBusinessDate(range.to).getTime() + 24 * 60 * 60 * 1000);
  const q = range?.q?.trim().slice(0, 100) ?? "";
  const rows = await prisma.branchExpenseRecord.findMany({
    where: {
      branchId,
      ...(range?.from || range?.to ? { date } : {}),
      ...(range?.categoryId ? { branchCategoryId: range.categoryId } : {}),
      ...(q ? { OR: [{ categoryName: { contains: q, mode: "insensitive" } }, { notes: { contains: q, mode: "insensitive" } }] } : {}),
    },
    orderBy: [{ date: "desc" }, { seq: "desc" }],
    include: { category: { select: { name: true } }, branchCategory: { select: { name: true } }, createdBy: { select: { name: true } } },
    take: 500,
  });
  return rows.map((r) => ({
    id: r.id, seq: r.seq, date: fmtDateInput(r.date), categoryId: r.branchCategoryId, categoryName: recordCategoryName(r),
    amount: r.amount, currency: r.currency === "USD" ? "USD" : "CDF", notes: r.notes, createdByName: r.createdBy?.name ?? "—",
  }));
}

// The saved snapshot first; a row whose snapshot is empty (not yet backfilled) falls back to the
// category it points at — never a fabricated name.
function recordCategoryName(r: { categoryName: string; branchCategory?: { name: string } | null; category?: { name: string } | null }): string {
  return r.categoryName || r.branchCategory?.name || r.category?.name || "—";
}

// The records wholly in ONE reporting currency (2026-12-11) — a branch record stores no rate, so the Finance rate in force on its date applies
// (lib/expenseCurrency.ts). A record with no rate is left out of `rows` and returned in `missing`. Display only: nothing stored changes.
export function branchExpenseRecordsIn(records: BranchExpenseRecordRow[], target: "CDF" | "USD", history: FinanceRatePoint[]): { rows: BranchExpenseRecordRow[]; missing: BranchExpenseRecordRow[]; financeRated: number } {
  const rows: BranchExpenseRecordRow[] = [], missing: BranchExpenseRecordRow[] = [];
  let financeRated = 0;
  for (const r of records) {
    const c = convertExpenseAmount({ amount: r.amount, currency: r.currency, date: r.date }, target, history);
    if (c.value === null) { missing.push(r); continue; }
    if (c.source === "finance-historical") financeRated++;
    rows.push({ ...r, amount: c.value, currency: target });
  }
  return { rows, missing, financeRated };
}

// Per-currency totals of a list — display only (the list page's footer), never a balance.
export function sumBranchExpenseRecords(rows: BranchExpenseRecordRow[]): { cdf: number; usd: number } {
  return rows.reduce((a, r) => (r.currency === "USD" ? { ...a, usd: a.usd + r.amount } : { ...a, cdf: a.cdf + r.amount }), { cdf: 0, usd: 0 });
}

// The branch's Expense Report as statement lines (2026-10-05, the shared statement paper): the
// given records oldest first, one list per currency, each line carrying the running TOTAL of the
// recorded amounts listed so far. Display only, like sumBranchExpenseRecords above — a total of
// what was written down, never a balance: there is no opening figure and nothing is carried
// forward. With a category chosen the line reads its notes (the category is in the header);
// otherwise "Category — notes". CDF and USD are never added together.
export type BranchExpenseStatementSection = {
  currency: "CDF" | "USD";
  lines: { id: string; date: string; description: string; amount: number; running: number }[];
  total: number;
};
export function buildBranchExpenseStatement(rows: BranchExpenseRecordRow[], opts?: { currency?: "CDF" | "USD"; singleCategory?: boolean }): BranchExpenseStatementSection[] {
  const sections: BranchExpenseStatementSection[] = [];
  for (const cur of ["CDF", "USD"] as const) {
    if (opts?.currency && opts.currency !== cur) continue;
    const own = rows.filter((r) => r.currency === cur).sort((a, b) => a.date.localeCompare(b.date) || a.seq - b.seq);
    if (!opts?.currency && own.length === 0) continue;
    let running = 0;
    const lines = own.map((r) => {
      running += r.amount;
      const notes = r.notes.trim();
      return { id: r.id, date: r.date, description: opts?.singleCategory ? notes || r.categoryName : notes ? `${r.categoryName} — ${notes}` : r.categoryName, amount: r.amount, running };
    });
    sections.push({ currency: cur, lines, total: running });
  }
  if (sections.length === 0) sections.push({ currency: "CDF", lines: [], total: 0 });
  return sections;
}

// ONE record of the given branch — null when the id belongs to another branch (or doesn't exist),
// so a details URL with a foreign id shows "not found", never another branch's expense. The amount,
// currency, date and notes are returned exactly as stored.
export async function getBranchExpenseRecord(branchId: string, id: string): Promise<BranchExpenseRecordDetail | null> {
  const r = await prisma.branchExpenseRecord.findFirst({
    where: { id, branchId },
    include: { category: { select: { name: true } }, branchCategory: { select: { name: true } }, createdBy: { select: { name: true } }, branch: { select: { name: true } } },
  });
  if (!r) return null;
  return {
    id: r.id, seq: r.seq, date: fmtDateInput(r.date), categoryId: r.branchCategoryId, categoryName: recordCategoryName(r),
    amount: r.amount, currency: r.currency === "USD" ? "USD" : "CDF", notes: r.notes, createdByName: r.createdBy?.name ?? "—",
    branchId: r.branchId, branchName: r.branch.name, createdAt: r.createdAt,
  };
}
