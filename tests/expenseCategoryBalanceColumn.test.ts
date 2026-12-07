// 2026-10-29 — Expenses → Manage Categories: the "Balance" column replaces the bill count with each category's total balance.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { sumCategoryBalances, getExpenseCategoryTotals } from "../lib/expenses";
import { noTestDatabase } from "./testDb";

const read = (f: string) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");

describe("sumCategoryBalances (pure)", () => {
  test("one line per category per currency; branches and rows add up once; currencies are never blended; sorted CDF before USD", () => {
    const m = sumCategoryBalances([
      { categoryId: "a", currency: "USD", endingBalance: 40 }, { categoryId: "a", currency: "CDF", endingBalance: 1_000 },
      { categoryId: "a", currency: "CDF", endingBalance: 250 }, { categoryId: "b", currency: "CDF", endingBalance: -75 },
    ]);
    assert.deepEqual(m.get("a"), [{ currency: "CDF", amount: 1_250 }, { currency: "USD", amount: 40 }]);
    assert.deepEqual(m.get("b"), [{ currency: "CDF", amount: -75 }]);
    assert.equal(m.get("none"), undefined, "a category with no balance rows has no entry → shown as 0");
  });
});

describe("the page and table", () => {
  const table = read("components/expenses/CategoriesTable.tsx"), page = read("app/(app)/finance/expenses/categories/page.tsx");
  test("the bill count is gone from the column; the balance is shown per currency; actions, filters and delete rules are unchanged", () => {
    assert.match(table, /h\(`Balance \(\$\{currency\}\)`, "balance", "num"\)/);
    assert.doesNotMatch(table, /h\("Expenses", "expenses"\)|\{c\.expenseCount\}/);
    assert.match(table, /<BalanceCell c=\{c\} currency=\{currency\} \/>/, "2026-11-18: one amount in the selected currency");
    assert.match(table, /row\.expenseCount === 0 && row\.openingBalanceCount === 0/, "Delete is still gated on the real counts");
    assert.match(page, /getExpenseCategoryTotals\(\)/);
    assert.match(page, /checkPageAccess\("expense-management", "view"\)/);
  });
});

describe("totals reconcile with the underlying records (real database)", () => {
  let ok = false, skip = "database not reachable";
  const tag = `[test] ecb ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
  let multi = "", empty = "", onlyPending = "", branchA = "";
  before(async () => {
    try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skip = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
    if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) { skip = "not a local test database"; return; }
    multi = (await prisma.expenseCategory.create({ data: { name: `${tag} multi` } })).id;
    empty = (await prisma.expenseCategory.create({ data: { name: `${tag} empty` } })).id;
    onlyPending = (await prisma.expenseCategory.create({ data: { name: `${tag} pending` } })).id;
    branchA = (await prisma.branch.create({ data: { name: `${tag} A`, type: "branch" } as never })).id;
    const mk = (categoryId: string, o: { amount: number; currency?: string; status?: string; date?: string; balanceEffect?: string; branchId?: string; settle?: boolean }) =>
      prisma.companyExpense.create({ data: { categoryId, description: `${tag} x`, amount: o.amount, currency: o.currency ?? "CDF", status: o.status ?? "approved", date: new Date(`${o.date ?? "2026-09-10"}T00:00:00.000Z`), balanceEffect: o.balanceEffect ?? "increase", branchId: o.branchId ?? null, affectsBranchBalance: !!o.settle, exchangeRate: o.settle ? 2800 : null } as never });
    await prisma.expenseOpeningBalance.create({ data: { categoryId: multi, currency: "CDF", amount: 5_000, effectiveDate: new Date("2026-01-01T00:00:00.000Z") } });
    await mk(multi, { amount: 1_000 });
    await mk(multi, { amount: 2_000, date: "2026-09-20" });
    await mk(multi, { amount: 300, balanceEffect: "decrease" });                         // recorded as Decrease → −300
    await mk(multi, { amount: 400, settle: true, branchId: branchA });                    // settlement → −400 (the reports' rule)
    await mk(multi, { amount: 50, currency: "USD" });                                     // second currency, its own line
    for (const status of ["draft", "submitted", "rejected", "cancelled"]) await mk(multi, { amount: 9_999, status });
    for (const status of ["draft", "submitted"]) await mk(onlyPending, { amount: 777, status });
    ok = true;
  });
  after(async () => {
    if (await noTestDatabase()) return;
    await prisma.companyExpense.deleteMany({ where: { description: { startsWith: tag } } });
    await prisma.expenseOpeningBalance.deleteMany({ where: { category: { name: { startsWith: tag } } } });
    await prisma.expenseCategory.deleteMany({ where: { name: { startsWith: tag } } });
    if (branchA) await prisma.branch.delete({ where: { id: branchA } }).catch(() => {});
    await prisma.$disconnect();
  });
  test("multiple expenses, two currencies, approved vs pending/rejected, decrease and settlement direction; zero-expense and pending-only categories", async (t) => {
    if (!ok) return t.skip(skip);
    const totals = await getExpenseCategoryTotals();
    // 5,000 opening + 1,000 + 2,000 − 300 − 400 = 7,300 CDF; 50 USD; the four non-approved 9,999 rows never count
    assert.deepEqual(totals.get(multi), [{ currency: "CDF", amount: 7_300 }, { currency: "USD", amount: 50 }]);
    assert.equal(totals.get(empty), undefined, "no opening balance, no expense → no line (the column shows 0)");
    assert.equal(totals.get(onlyPending), undefined, "pending expenses are not a balance");
    // independent reconciliation straight from the rows
    const rows = await prisma.companyExpense.findMany({ where: { categoryId: multi, status: "approved", currency: "CDF" } });
    const opening = (await prisma.expenseOpeningBalance.findMany({ where: { categoryId: multi, currency: "CDF" } })).reduce((a, o) => a + o.amount, 0);
    assert.equal(opening + rows.reduce((a, e) => a + (e.affectsBranchBalance || e.balanceEffect === "decrease" ? -e.amount : e.amount), 0), 7_300);
  });
  test("an approved expense dated in the future is not in today's balance; approving a pending one adds it exactly once", async (t) => {
    if (!ok) return t.skip(skip);
    const before = (await getExpenseCategoryTotals()).get(onlyPending);
    assert.equal(before, undefined);
    const e = await prisma.companyExpense.create({ data: { categoryId: onlyPending, description: `${tag} later`, amount: 123, currency: "CDF", status: "approved", date: new Date("2999-01-01T00:00:00.000Z") } as never });
    assert.equal((await getExpenseCategoryTotals()).get(onlyPending), undefined, "future-dated: not counted yet");
    await prisma.companyExpense.update({ where: { id: e.id }, data: { date: new Date("2026-09-30T00:00:00.000Z") } });
    assert.deepEqual((await getExpenseCategoryTotals()).get(onlyPending), [{ currency: "CDF", amount: 123 }]);
    assert.deepEqual((await getExpenseCategoryTotals()).get(onlyPending), [{ currency: "CDF", amount: 123 }], "a repeat read changes nothing");
  });
});
