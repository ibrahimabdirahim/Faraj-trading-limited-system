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
//
// ONE TABLE, EVERY TRANSACTION (owner decision, 2026-10-07). The Currency control no longer hides
// anything — it chooses how the amounts are EXPRESSED:
//   • CDF          → every approved expense in one table with one CDF running balance; a USD
//                    expense is expressed in CDF at ITS OWN stored exchange rate
//   • USD          → the mirror image
//   • CDF & USD    → still one table, each expense once, with an Expense and a Balance column per
//                    currency; nothing is converted and the two balances are never added together
// Rate (2026-12-11): the ONE expense conversion, lib/expenseCurrency.ts — the rate saved on that
// expense; otherwise the Finance rate that was in force on the expense's own date (an opening
// balance: on its effective date). Never today's rate. With neither, the expense is still listed as
// "Missing exchange rate", leaves the balance untouched, and its original amount is listed
// separately under the statement — no amount of the other currency is ever shown as a figure here.
import { getCompanyExpenses, getExpenseCategoryBalances, expenseBalanceEffect, type CompanyExpenseListRow, type ExpenseCategoryBalanceRow } from "./expenses";
import { parseBusinessDate } from "./businessDate";
import { convertExpenseAmount, getFinanceRateHistory, addMoney, type FinanceRatePoint, type ExpenseRateSource, type MissingRateItem } from "./expenseCurrency";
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
  return rows.filter((r) => `${companyExpenseNumber(r.seq)} ${r.description} ${r.vendorName} ${r.categoryName} ${r.branchName ?? ""} ${r.paidByBranchName ?? ""} ${r.notes}`.toLowerCase().includes(q));
}

// ---- the statement ------------------------------------------------------------------------------
export type ExpenseStatementFilters = { from: string; to: string; branchId?: string; categoryId?: string; currency?: "CDF" | "USD" };
type Cur = "CDF" | "USD";
export type ExpenseStatementLine = {
  id: string; date: string; description: string;
  // The transaction's amount in the statement's currency. null = recorded in the other currency
  // with no applicable exchange rate, so it cannot be expressed here (see `original`).
  expense: number | null;
  balance: number;
  // Present when the expense was recorded in the OTHER currency: what was recorded, the rate
  // (CDF per 1 USD) it was expressed at — null when there is none — and where that rate came from.
  original?: { amount: number; currency: Cur; rate: number | null };
  rateSource?: ExpenseRateSource;
};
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

// Pure — the NATIVE per-currency fold (no conversion): `rows` are approved expenses of the period,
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

type Convertible = Pick<CompanyExpenseListRow, "amount" | "currency" | "exchangeRate"> & { date?: string };
const converted = (r: Convertible, target: Cur, history: FinanceRatePoint[]) =>
  convertExpenseAmount({ amount: r.amount, currency: r.currency, date: r.date ?? "", savedRate: r.exchangeRate }, target, history);

// A transaction's amount expressed in `target` (lib/expenseCurrency.ts). null = no applicable rate — nothing is guessed.
export function statementAmountIn(r: Convertible, target: Cur, history: FinanceRatePoint[] = []): number | null {
  return converted(r, target, history).value;
}

const byDateThenSeq = (a: CompanyExpenseListRow, b: CompanyExpenseListRow) => a.date.localeCompare(b.date) || a.seq - b.seq;

// Pure. ONE statement in ONE currency over EVERY approved row, whatever currency it was recorded
// in. The direction is statementEffect applied to the expressed amount, so a converted row keeps
// the sign its own type gives it.
export function buildConvertedStatement(rows: CompanyExpenseListRow[], broughtForward: number, currency: Cur, history: FinanceRatePoint[] = []): ExpenseStatementSection {
  let running = broughtForward;
  const lines = [...rows].sort(byDateThenSeq).map((r): ExpenseStatementLine => {
    const c = converted(r, currency, history);
    const original = r.currency === currency ? {} : { original: { amount: r.amount, currency: r.currency as Cur, rate: c.rate }, rateSource: c.source };
    if (c.value !== null) running = addMoney(running, statementEffect({ ...r, amount: c.value }));
    return { id: r.id, date: r.date, description: expenseStatementDescription(r), expense: c.value, balance: running, ...original };
  });
  return { currency, broughtForward, lines, currentBalance: running };
}

// Pure. "CDF & USD": ONE table, each approved row exactly once, in date order. A row fills the
// Expense cell of its own currency and moves only that currency's balance; the other balance is
// carried forward unchanged. No conversion, and the two balances are never combined.
export type ExpenseStatementUnified = {
  broughtForward: Record<Cur, number>;
  lines: { id: string; date: string; description: string; currency: Cur; expense: number; balance: Record<Cur, number> }[];
  currentBalance: Record<Cur, number>;
};
export function buildUnifiedStatement(rows: CompanyExpenseListRow[], broughtForward: Record<Cur, number>): ExpenseStatementUnified {
  const running = { ...broughtForward };
  const lines = [...rows].sort(byDateThenSeq).map((r) => {
    const currency = r.currency as Cur;
    running[currency] += statementEffect(r);
    return { id: r.id, date: r.date, description: expenseStatementDescription(r), currency, expense: r.amount, balance: { ...running } };
  });
  return { broughtForward, lines, currentBalance: { ...running } };
}

// The start of the books — the lower bound of "everything before this statement".
const START_OF_RECORDS = "1970-01-01";

// What stood before `untilExclusive`: the stored opening balances per currency (read through the
// canonical reader over an EMPTY period, so only its openingBalance figures are used) and every
// approved expense dated earlier.
async function statementHistoryBefore(untilExclusive: Date, scope: Parameters<typeof getExpenseCategoryBalances>[2]): Promise<{ openings: Record<Cur, number>; openingRows: ExpenseCategoryBalanceRow[]; earlier: CompanyExpenseListRow[] }> {
  const start = parseBusinessDate(START_OF_RECORDS);
  const [openingRows, earlier] = await Promise.all([
    getExpenseCategoryBalances(start, start, scope),
    getCompanyExpenses({ from: start, to: untilExclusive, status: "approved", ...scope }),
  ]);
  const openings: Record<Cur, number> = { CDF: 0, USD: 0 };
  for (const o of openingRows) openings[o.currency] += o.openingBalance;
  return { openings, openingRows, earlier };
}

// Why a record of this category / branch / period is NOT a statement line — shown under the
// statement so a BBF-only result explains itself instead of looking like lost data.
export type ExpenseStatementExclusions = {
  // Recorded in the period but not approved — they move no balance.
  notApproved: { status: string; count: number }[];
  // One-currency statements only: what could NOT be expressed in the statement's currency because
  // no exchange rate applies to it — listed lines, earlier expenses left out of BBF, and the other
  // currency's opening balances. `items` names every one of them with its date and original amount.
  unconverted: { lines: number; broughtForward: number; opening: { amount: number; currency: Cur } | null; items: MissingRateItem[] } | null;
  // How many converted amounts used the historical Finance rate because no rate is saved on the record.
  financeRated?: number;
};

// 2026-10-06 "accounting statement workflow": a true balance brought forward.
//   BBF          = this report's balance at the start of `from` (opening + every approved expense dated before it)
//   lines        = EVERY approved expense dated `from` … `to`, oldest first, each exactly once
//   Current bal  = BBF + the lines shown
// so BBF + the lines always arrives at Current bal, and moving `from` only moves rows between BBF
// and the lines. Every figure uses statementEffect — this report's own rule, isolated from the
// canonical category balance (see ISOLATION at the top of the file).
// `sections` is what a one-currency statement shows (one section, every row expressed in that
// currency); for "CDF & USD" it holds the two native per-currency folds and `unified` is the one
// table the report shows.
export async function getExpenseStatementWithNotes(f: ExpenseStatementFilters, restrictToBranchIds?: string[]): Promise<{ sections: ExpenseStatementSection[]; unified: ExpenseStatementUnified | null; exclusions: ExpenseStatementExclusions }> {
  const subject = resolveSubjectBranch(f.branchId, restrictToBranchIds);
  const scope = {
    ...(f.categoryId ? { categoryId: f.categoryId } : {}),
    ...(subject ? { branchId: subject } : restrictToBranchIds ? { branchIds: restrictToBranchIds } : {}),
  };
  // ONE read of the period's records in every status and currency: the approved ones are the
  // lines, the rest are counted as "not listed, and why".
  const [periodRows, { openings, openingRows, earlier }, history] = await Promise.all([
    getExpenseReportRows({ from: f.from, to: f.to, type: "all", branchId: f.branchId, categoryId: f.categoryId }, restrictToBranchIds),
    statementHistoryBefore(parseBusinessDate(f.from), scope),
    getFinanceRateHistory(),
  ]);
  const approved = periodRows.filter((r) => r.status === "approved");
  const byStatus = new Map<string, number>();
  for (const r of periodRows) if (r.status !== "approved") byStatus.set(r.status, (byStatus.get(r.status) ?? 0) + 1);
  const notApproved = [...byStatus.entries()].map(([status, count]) => ({ status, count })).sort((a, b) => a.status.localeCompare(b.status));

  if (f.currency) {
    const target = f.currency, other: Cur = target === "USD" ? "CDF" : "USD";
    const items: MissingRateItem[] = [];
    let financeRated = 0;
    // BBF in the statement's currency: every opening balance (at the rate on its effective date) + every
    // earlier approved expense (each at its own rate).
    let broughtForward = openings[target], missingOpening = 0;
    for (const o of openingRows) {
      if (o.currency === target || o.openingBalance === 0) continue;
      const date = o.effectiveDate ?? f.from;
      const c = convertExpenseAmount({ amount: o.openingBalance, currency: o.currency, date }, target, history);
      if (c.value === null) { missingOpening = addMoney(missingOpening, o.openingBalance); items.push({ kind: "opening", ref: `Opening balance — ${o.categoryName} · ${o.branchName}`, date, amount: o.openingBalance, currency: o.currency }); }
      else { broughtForward = addMoney(broughtForward, c.value); financeRated++; }
    }
    let leftOut = 0;
    for (const e of earlier) {
      const c = converted(e, target, history);
      if (c.source === "finance-historical") financeRated++;
      if (c.value === null) { leftOut++; items.push({ kind: "expense", ref: companyExpenseNumber(e.seq), date: e.date, amount: statementEffect(e), currency: e.currency as Cur }); }
      else broughtForward = addMoney(broughtForward, statementEffect({ ...e, amount: c.value }));
    }
    const section = buildConvertedStatement(approved, broughtForward, target, history);
    financeRated += section.lines.filter((l) => l.rateSource === "finance-historical").length;
    const missingLines = approved.filter((r) => converted(r, target, history).value === null);
    for (const r of missingLines) items.push({ kind: "expense", ref: companyExpenseNumber(r.seq), date: r.date, amount: statementEffect(r), currency: r.currency as Cur });
    items.sort((a, b) => a.date.localeCompare(b.date) || a.ref.localeCompare(b.ref));
    const opening = missingOpening !== 0 ? { amount: missingOpening, currency: other } : null;
    return { sections: [section], unified: null, exclusions: { notApproved, financeRated, unconverted: items.length > 0 ? { lines: missingLines.length, broughtForward: leftOut, opening, items } : null } };
  }

  const before: Record<Cur, number> = { ...openings };
  for (const e of earlier) before[e.currency as Cur] += statementEffect(e);
  const balances = (["CDF", "USD"] as const)
    .filter((cur) => openings[cur] !== 0 || earlier.some((e) => e.currency === cur) || approved.some((r) => r.currency === cur))
    .map((cur) => ({ currency: cur, openingBalance: before[cur], endingBalance: approved.filter((r) => r.currency === cur).reduce((a, r) => a + statementEffect(r), before[cur]) }));
  return { sections: buildExpenseStatement(approved, balances), unified: buildUnifiedStatement(approved, before), exclusions: { notApproved, unconverted: null } };
}

export async function getExpenseStatement(f: ExpenseStatementFilters, restrictToBranchIds?: string[]): Promise<ExpenseStatementSection[]> {
  return (await getExpenseStatementWithNotes(f, restrictToBranchIds)).sections;
}
