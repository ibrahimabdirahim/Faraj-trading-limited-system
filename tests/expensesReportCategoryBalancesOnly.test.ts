// 2026-10-30 — the Reports Center's Expenses Report is ONLY the Expense Category Balances table (Opening + Period Activity = Ending): the per-expense
// transaction table and its TOTAL (APPROVED) row are gone from the screen, print, PDF, Excel/CSV and history snapshot (every output reads that one table).
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getReportTable } from "../lib/reports";
import { getExpenseCategoryBalances, getExpenseCategoryBalancesIn } from "../lib/expenses";
import { noTestDatabase } from "./testDb";

const read = (f: string) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const D = (s: string) => new Date(`${s}T00:00:00.000Z`);
const COLUMNS = ["Category", "Branch", "Currency", "Opening Balance", "Period Expenses", "Ending Balance", "Effective Date"];

describe("shape (source)", () => {
  test("the report function returns the balance table only; no per-expense query, no TOTAL (APPROVED), no second companion section", () => {
    const src = read("lib/reports.ts");
    const fn = src.slice(src.indexOf("async function companyExpenseTable"), src.indexOf("async function buildExpenseBalanceSection"));
    const code = fn.split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
    assert.match(code, /const section = await buildExpenseBalanceSection\(filters\);/);
    assert.doesNotMatch(code, /companyExpense\.findMany|Total \(approved\)|TOTAL \(APPROVED\)/);
    assert.match(src, /const expenseBalanceSection = undefined;/, "never attached on top of the table");
    assert.equal(/Total \(approved\)/.test(src.split("\n").filter((l) => !l.trim().startsWith("//")).join("\n").slice(src.indexOf("async function companyExpenseTable"), src.indexOf("async function companyExpenseTable") + 2500)), false);
  });
});

describe("the table (real database)", () => {
  let ok = false, why = "database not reachable"; const tag = `[test] ecb ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
  let catA = "", catB = "", branchId = "";
  before(async () => {
    try { await prisma.$queryRaw`SELECT 1`; } catch (e) { why = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
    if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) { why = "not a local test database"; return; }
    catA = (await prisma.expenseCategory.create({ data: { name: `${tag} A` } })).id; catB = (await prisma.expenseCategory.create({ data: { name: `${tag} B` } })).id;
    branchId = (await prisma.branch.create({ data: { name: `${tag} Br`, type: "branch" } as never })).id;
    await prisma.expenseOpeningBalance.create({ data: { categoryId: catA, currency: "CDF", amount: 10_000, effectiveDate: D("2031-01-01") } });
    const mk = (categoryId: string, o: { amount: number; currency?: string; status?: string; date: string; settle?: boolean; branch?: boolean }) =>
      prisma.companyExpense.create({ data: { categoryId, description: `${tag} x`, amount: o.amount, currency: o.currency ?? "CDF", status: o.status ?? "approved", date: D(o.date), branchId: o.branch ? branchId : null, affectsBranchBalance: !!o.settle, exchangeRate: o.settle ? 2_800 : null } as never });
    await mk(catA, { amount: 1_000, date: "2031-03-05" });                         // in period, general → +
    await mk(catA, { amount: 400, date: "2031-03-06", settle: true, branch: true }); // settlement → −
    await mk(catA, { amount: 25, currency: "USD", date: "2031-03-07" });            // USD, its own row
    await mk(catA, { amount: 9_999, date: "2031-03-08", status: "submitted" });     // pending → never counts
    await mk(catA, { amount: 9_999, date: "2031-03-09", status: "rejected" });
    await mk(catA, { amount: 5_000, date: "2031-05-01" });                          // outside the period → not in its activity
    await mk(catB, { amount: 70, date: "2031-03-10" });
    ok = true;
  });
  after(async () => {
    if (await noTestDatabase()) return;
    await prisma.companyExpense.deleteMany({ where: { description: { startsWith: tag } } }); await prisma.expenseOpeningBalance.deleteMany({ where: { categoryId: catA } });
    await prisma.expenseCategory.deleteMany({ where: { id: { in: [catA, catB].filter(Boolean) } } }); if (branchId) await prisma.branch.delete({ where: { id: branchId } }).catch(() => {});
    await prisma.$disconnect();
  });
  const window = { from: D("2031-03-01"), to: D("2031-04-01") };
  const mine = (t: Awaited<ReturnType<typeof getReportTable>>) => t.rows.filter((r) => String(r[0]).startsWith(tag));

  test("columns, title and subtitle: only the Expense Category Balances table — no Reference/Status/Total (approved)", async (t) => {
    if (!ok) return t.skip(why);
    const table = await getReportTable("company-expense", window);
    assert.deepEqual(table.columns, COLUMNS); assert.equal(table.title, "Expenses Report");
    assert.match(table.subtitle, /^Expense Category Balances \(Opening \+ Period Activity = Ending\)/);
    assert.equal(table.expenseBalanceSection, undefined, "no second table"); assert.equal(table.totals![0], "Total", "its own Total row is kept; the TOTAL (APPROVED) row of the old table is gone");
    assert.ok(!JSON.stringify(table).includes("Total (approved)")); assert.ok(!table.columns.includes("Status") && !table.columns.includes("Reference"));
    assert.equal(table.rowIds, undefined, "rows are balances, not expense records — no per-expense links");
    assert.equal(table.tableCaption, "Expense Category Balances (Opening + Period Activity = Ending)", "the table keeps its heading on screen, print and PDF");
  });
  test("balances: opening + period = ending, per category/branch/currency; pending, rejected and out-of-period expenses never count; USD stays its own row", async (t) => {
    if (!ok) return t.skip(why);
    const table = await getReportTable("company-expense", window);
    const rows = Object.fromEntries(mine(table).map((r) => [`${r[0]}|${r[1]}|${r[2]}`, r.slice(3, 7)]));
    assert.deepEqual(rows[`${tag} A|Head Office|CDF`], [10_000, 1_000, 11_000, "2031-01-01"], "opening 10,000 + 1,000");
    assert.deepEqual(rows[`${tag} A|${tag} Br|CDF`], [0, -400, -400, "—"], "the settlement subtracts (the Reports' direction)");
    assert.deepEqual(rows[`${tag} A|Head Office|USD`], [0, 25, 25, "—"]);
    assert.deepEqual(rows[`${tag} B|Head Office|CDF`], [0, 70, 70, "—"]);
    assert.equal(Object.keys(rows).length, 4, "nothing else");
    for (const v of Object.values(rows)) assert.equal(Number(v[0]) + Number(v[1]), Number(v[2]), "opening + period = ending");
  });
  test("identical to the canonical balances (the figures did not change), totals per currency, and the filters", async (t) => {
    if (!ok) return t.skip(why);
    const table = await getReportTable("company-expense", window);
    const canon = (await getExpenseCategoryBalances(window.from, window.to, { settlementSubtracts: true })).filter((b) => b.categoryName.startsWith(tag));
    assert.equal(mine(table).length, canon.length);
    for (const b of canon) { const r = mine(table).find((x) => x[0] === b.categoryName && x[1] === b.branchName && x[2] === b.currency)!; assert.deepEqual([r[3], r[4], r[5]], [b.openingBalance, b.periodActivity, b.endingBalance]); }
    // date filter: a window that includes the May expense changes only the period activity
    const may = await getReportTable("company-expense", { from: D("2031-03-01"), to: D("2031-06-01") });
    assert.equal(mine(may).find((r) => r[0] === `${tag} A` && r[1] === "Head Office" && r[2] === "CDF")![5], 16_000, "11,000 + 5,000");
    // a chosen currency puts every row (and the totals row) in that currency; branch filter narrows to that branch
    const usd = await getReportTable("company-expense", { ...window, currency: "USD" });
    assert.deepEqual(mine(usd).map((r) => `${r[0]}|${r[1]}|${r[2]}`).sort(), [`${tag} A|${tag} Br|USD`, `${tag} A|Head Office|USD`, `${tag} B|Head Office|USD`].sort(), "one row per category and branch, all USD");
    const inUsd = (await getExpenseCategoryBalancesIn(window.from, window.to, "USD")).rows.filter((b) => b.categoryName.startsWith(tag));
    for (const b of inUsd) assert.deepEqual(mine(usd).find((r) => r[0] === b.categoryName && r[1] === b.branchName)!.slice(3, 6), [b.openingBalance, b.periodActivity, b.endingBalance]);
    assert.match(String(usd.totals![5]), /^USD /); assert.ok(!String(usd.totals![5]).includes("CDF"));
    const br = await getReportTable("company-expense", { ...window, branchId });
    assert.deepEqual(mine(br).map((r) => [r[1], r[2]]), [[`${tag} Br`, "CDF"]]);
    assert.match(String(table.totals![5]), /CDF/); assert.match(String(table.totals![5]), /USD/);
  });
});
