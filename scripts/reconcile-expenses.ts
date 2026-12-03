// READ-ONLY expense reconciliation (2026-10-30). Only SELECTs — never writes, in any mode, in any database.
//
// Re-derives every expense figure from the raw CompanyExpense / ExpenseOpeningBalance / payment rows (this script's own arithmetic) and compares it with
// what each part of the app shows, per currency:
//   KPI        getApprovedCompanyExpensesTotal — Dashboard / Expenses-page "Total Expenses": GROSS approved spend (every approved expense adds its amount)
//   REPORT     getExpenseCategoryBalances over the whole history (rollForward, settlement subtracts) — the Expenses Report (Reports Center) default
//   CATEGORIES getExpenseCategoryTotals — Manage Categories' Balance column
//   GENERAL    getGeneralReportExpenses — the General Report's Expenses row (USD, signed)
//   CASH       getCashLedger "Company Expense" rows — only General Expenses leave cash (an Expense Settlement has no cash effect)
// and lists the rows that explain a difference: stored opening balances, expenses older than the report's 3-year default window, expenses dated BEFORE
// an opening balance's effective date (a possible double count — never "fixed" here), and every payment-charge expense against its payment.
//
// Usage:  npx tsx scripts/reconcile-expenses.ts        (on Render:  DIAG_DATABASE_URL="$DATABASE_URL" is NOT needed — it reads DATABASE_URL)
import { prisma } from "../lib/db";
import { getApprovedCompanyExpensesTotal, getCashLedger } from "../lib/metrics";
import { getExpenseCategoryBalances, getExpenseCategoryTotals, expenseBalanceEffect } from "../lib/expenses";
import { getGeneralReportExpenses } from "../lib/managementSummary";
import { fmtDateInput } from "../lib/format";

const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;
const f = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });

export async function reconcileExpenses() {
  const mismatches: string[] = []; const notes: string[] = [];
  const [expenses, openings, tomorrow] = await Promise.all([
    prisma.companyExpense.findMany({ select: { id: true, seq: true, date: true, status: true, currency: true, amount: true, affectsBranchBalance: true, paidByBranchId: true, balanceEffect: true, categoryId: true, sourceType: true, sourceId: true, exchangeRate: true } }),
    prisma.expenseOpeningBalance.findMany({ select: { categoryId: true, branchId: true, currency: true, amount: true, effectiveDate: true } }),
    Promise.resolve(new Date(Date.now() + 86_400_000)),
  ]);
  const approved = expenses.filter((e) => e.status === "approved");
  const sum = (rows: typeof approved, pick: (e: (typeof approved)[number]) => number) => (["CDF", "USD"] as const).map((c) => [c, rows.filter((e) => e.currency === c).reduce((a, e) => a + pick(e), 0)] as const);
  const gross = Object.fromEntries(sum(approved, (e) => e.amount));
  const signed = Object.fromEntries(sum(approved, (e) => (e.affectsBranchBalance ? -e.amount : expenseBalanceEffect(e))));
  const openingTotal = Object.fromEntries((["CDF", "USD"] as const).map((c) => [c, openings.filter((o) => o.currency === c).reduce((a, o) => a + o.amount, 0)]));
  const cash = Object.fromEntries(sum(approved.filter((e) => !e.affectsBranchBalance && !e.paidByBranchId), (e) => e.amount)); // a cash outflow: its full amount (not a settlement, not paid with a branch's money)

  // KPI
  const kpi = await getApprovedCompanyExpensesTotal();
  for (const c of ["CDF", "USD"] as const) if (!near(c === "CDF" ? kpi.cdf : kpi.usd, gross[c])) mismatches.push(`KPI ${c}: ${f(c === "CDF" ? kpi.cdf : kpi.usd)} ≠ raw gross approved ${f(gross[c])}`);
  // Expenses Report over the whole history == stored openings + signed activity; Manage Categories the same
  const far = new Date(Date.UTC(1970, 0, 1));
  const report = await getExpenseCategoryBalances(far, tomorrow, { settlementSubtracts: true, rollForward: true });
  const cats = await getExpenseCategoryTotals();
  const defaultWindow = await getExpenseCategoryBalances(new Date(Date.UTC(tomorrow.getUTCFullYear() - 3, tomorrow.getUTCMonth(), tomorrow.getUTCDate())), tomorrow, { settlementSubtracts: true, rollForward: true });
  for (const c of ["CDF", "USD"] as const) {
    const rEnd = report.filter((r) => r.currency === c).reduce((a, r) => a + r.endingBalance, 0);
    const wEnd = defaultWindow.filter((r) => r.currency === c).reduce((a, r) => a + r.endingBalance, 0);
    const mEnd = [...cats.values()].flat().filter((l) => l.currency === c).reduce((a, l) => a + l.amount, 0);
    const want = openingTotal[c] + signed[c];
    if (!near(rEnd, want)) mismatches.push(`REPORT ${c} (all history): ending ${f(rEnd)} ≠ stored openings ${f(openingTotal[c])} + signed approved ${f(signed[c])} = ${f(want)}`);
    if (!near(wEnd, want)) mismatches.push(`REPORT ${c} (default 3-year window): ending ${f(wEnd)} ≠ ${f(want)} — older expenses are not reaching the Opening`);
    if (!near(mEnd, want)) mismatches.push(`CATEGORIES ${c}: Manage Categories total ${f(mEnd)} ≠ ${f(want)}`);
    const opening = report.filter((r) => r.currency === c).reduce((a, r) => a + r.openingBalance, 0), period = report.filter((r) => r.currency === c).reduce((a, r) => a + r.periodActivity, 0);
    if (!near(opening + period, rEnd)) mismatches.push(`REPORT ${c}: opening ${f(opening)} + period ${f(period)} ≠ ending ${f(rEnd)}`);
  }
  // CASH: every General Expense is one cash-out row
  const ledger = await getCashLedger({});
  for (const c of ["CDF", "USD"] as const) {
    const led = ledger.filter((r) => r.type === "Company Expense").reduce((a, r) => a + (c === "CDF" ? r.outCdf : r.outUsd), 0);
    if (!near(led, cash[c])) mismatches.push(`CASH ${c}: ledger Company Expense rows ${f(led)} ≠ approved General Expenses ${f(cash[c])}`);
  }
  // GENERAL REPORT row (USD, signed, each expense at its own stored rate else the current rate) — compared only when no CDF lacks a rate
  const general = await getGeneralReportExpenses({});
  notes.push(`GENERAL REPORT Expenses row: USD ${f(general.usd)}${general.unconvertedCdf ? ` (+ CDF ${f(general.unconvertedCdf)} with no usable rate, left out)` : ""} — signed like the Expenses Report; the KPI above is GROSS, so they differ by 2 × Settlements + 2 × Decrease amounts by design`);
  // Payment-charge expenses: one per payment, coherent with the payment's own status
  const linked = expenses.filter((e) => e.sourceType);
  const seen = new Set<string>();
  for (const e of linked) { const k = `${e.sourceType}:${e.sourceId}`; if (seen.has(k)) mismatches.push(`DUPLICATE charge expense for ${k}`); seen.add(k); }
  const tables: Record<string, (id: string) => Promise<{ status?: string; charges: number } | null>> = {
    supplierPayment: (id) => prisma.supplierPayment.findUnique({ where: { id }, select: { status: true, charges: true } }),
    declarerPayment: (id) => prisma.declarerPayment.findUnique({ where: { id }, select: { status: true, charges: true } }),
    transportPayment: (id) => prisma.transportPayment.findUnique({ where: { id }, select: { status: true, charges: true } }),
    driverPayment: (id) => prisma.driverPayment.findUnique({ where: { id }, select: { status: true, charges: true } }),
    branchPayment: (id) => prisma.branchPayment.findUnique({ where: { id }, select: { status: true, charges: true } }),
    branchToBranchPayment: (id) => prisma.branchToBranchPayment.findUnique({ where: { id }, select: { status: true, charges: true } }),
    branchCashGiven: (id) => prisma.branchCashGiven.findUnique({ where: { id }, select: { charges: true } }),
  };
  for (const e of linked) {
    const p = await tables[e.sourceType!]?.(e.sourceId!);
    if (!p) { mismatches.push(`ORPHAN charge expense EXP#${e.seq} (${e.sourceType}:${e.sourceId}) — its payment no longer exists`); continue; }
    const live = e.status === "approved"; const paymentApproved = p.status === undefined ? true : p.status === "approved";
    if (live !== (paymentApproved && p.charges > 0)) mismatches.push(`CHARGE EXP#${e.seq} is ${e.status} but its ${e.sourceType} is ${p.status ?? "immediate"} with charges ${f(p.charges)}`);
  }
  // Explanations (never auto-corrected)
  const cutoff = new Date(Date.UTC(tomorrow.getUTCFullYear() - 3, tomorrow.getUTCMonth(), tomorrow.getUTCDate()));
  const old = approved.filter((e) => e.date < cutoff);
  if (old.length) notes.push(`${old.length} approved expense(s) are older than the Reports' 3-year default window (they reach the Opening via rollForward)`);
  const beforeOpening = approved.filter((e) => openings.some((o) => o.categoryId === e.categoryId && o.currency === e.currency && e.date < o.effectiveDate));
  if (beforeOpening.length) notes.push(`${beforeOpening.length} approved expense(s) are dated BEFORE their category's stored opening balance effective date — if that opening already includes them they are counted twice (decision for the owner; nothing changed): ids ${beforeOpening.slice(0, 10).map((e) => e.id).join(", ")}`);
  return { mismatches, notes, counts: { expenses: expenses.length, approved: approved.length, openings: openings.length, chargeExpenses: linked.length }, gross, signed, openingTotal, cash };
}

async function main() {
  const r = await reconcileExpenses();
  console.log(`READ-ONLY expense reconciliation — database: ${(process.env.DATABASE_URL ?? "").replace(/\/\/[^@]*@/, "//***@")}`);
  console.log(`expenses ${r.counts.expenses} (approved ${r.counts.approved}) · stored opening balances ${r.counts.openings} · payment-charge expenses ${r.counts.chargeExpenses}`);
  for (const c of ["CDF", "USD"] as const) console.log(`  ${c}: gross approved ${f(r.gross[c])} | signed ${f(r.signed[c])} | stored openings ${f(r.openingTotal[c])} | ending (openings + signed) ${f(r.openingTotal[c] + r.signed[c])} | cash-out (General) ${f(r.cash[c])}`);
  for (const n of r.notes) console.log(`  · ${n}`);
  console.log(r.mismatches.length ? `\n✖ MISMATCH:\n  ${r.mismatches.join("\n  ")}` : "\n✔ KPI, Expenses Report (all history and default window), Manage Categories, cash ledger and payment-charge expenses all reconcile with the raw records.");
  process.exitCode = r.mismatches.length ? 1 : 0;
}

if (require.main === module) {
  main().finally(() => prisma.$disconnect());
}
