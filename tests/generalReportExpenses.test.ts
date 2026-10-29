// 2026-10-29 — the General Report's Expenses row reconciles with the Expenses module's own records:
// APPROVED only (pending/draft/rejected/cancelled never count), inside the selected period, branch scope respected, each
// expense converted on its own stored rate (else the current company rate), one pass so nothing is counted twice.
// Real database; [test]-tagged fixtures removed after; skipped unless DATABASE_URL is a local test DB.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../lib/db";
import { getGeneralReportExpenses } from "../lib/managementSummary";
import { getCurrentExchangeRate } from "../lib/currencySettlement";

let ready = false, skip = "database not reachable";
const tag = `[test] gre ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
let categoryId = "", branchA = "", branchB = "";
const D = (s: string) => new Date(`${s}T00:00:00.000Z`);
const RANGE = { from: D("2031-03-01"), to: D("2031-04-01") }; // far-future window: no real data lives here

before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skip = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) { skip = "not a local test database"; return; }
  categoryId = (await prisma.expenseCategory.create({ data: { name: `${tag} cat` } })).id;
  branchA = (await prisma.branch.create({ data: { name: `${tag} A`, type: "branch" } as never })).id;
  branchB = (await prisma.branch.create({ data: { name: `${tag} B`, type: "branch" } as never })).id;
  ready = true;
});
after(async () => {
  await prisma.companyExpense.deleteMany({ where: { description: { startsWith: tag } } });
  if (categoryId) await prisma.expenseCategory.delete({ where: { id: categoryId } }).catch(() => {});
  await prisma.branch.deleteMany({ where: { id: { in: [branchA, branchB].filter(Boolean) } } }).catch(() => {});
  await prisma.$disconnect();
});
const mk = (n: string, o: { status: string; currency: string; amount: number; date: string; branchId?: string; exchangeRate?: number }) =>
  prisma.companyExpense.create({ data: { description: `${tag} ${n}`, categoryId, status: o.status, currency: o.currency, amount: o.amount, date: D(o.date), branchId: o.branchId ?? null, exchangeRate: o.exchangeRate ?? null } });

describe("General Report Expenses", () => {
  test("counts approved only, inside the period, each on its own terms; pending/draft/rejected/cancelled and out-of-period never count", async (t) => {
    if (!ready) return t.skip(skip);
    const before = await getGeneralReportExpenses({ range: RANGE });
    const rate = (await getCurrentExchangeRate())?.rate ?? null;
    await mk("usd", { status: "approved", currency: "USD", amount: 100, date: "2031-03-10" });
    await mk("cdf-stored", { status: "approved", currency: "CDF", amount: 280_000, date: "2031-03-11", branchId: branchA, exchangeRate: 2_800 });
    for (const status of ["draft", "submitted", "rejected", "cancelled"]) await mk(status, { status, currency: "USD", amount: 9_999, date: "2031-03-12" });
    await mk("before", { status: "approved", currency: "USD", amount: 7_777, date: "2031-02-28" });
    await mk("after", { status: "approved", currency: "USD", amount: 7_777, date: "2031-04-01" }); // exclusive end
    const r = await getGeneralReportExpenses({ range: RANGE });
    assert.ok(Math.abs(r.usd - before.usd - (100 + 100)) < 1e-6, `approved USD 100 + CDF 280,000 @2,800 = 100 → +200, got ${r.usd - before.usd}`);
    assert.equal(r.unconvertedCdf, before.unconvertedCdf);
    // a CDF expense with NO stored rate follows the current company rate, or is reported as unconverted
    await mk("cdf-live", { status: "approved", currency: "CDF", amount: 560_000, date: "2031-03-13" });
    const r2 = await getGeneralReportExpenses({ range: RANGE });
    if (rate) assert.ok(Math.abs(r2.usd - r.usd - 560_000 / rate) < 1e-6);
    else assert.equal(r2.unconvertedCdf - r.unconvertedCdf, 560_000);
  });

  test("branch scope: a restricted caller sees only their branches' expenses; a repeat read changes nothing", async (t) => {
    if (!ready) return t.skip(skip);
    await mk("a", { status: "approved", currency: "USD", amount: 40, date: "2031-03-20", branchId: branchA });
    await mk("b", { status: "approved", currency: "USD", amount: 60, date: "2031-03-21", branchId: branchB });
    const onlyA = await getGeneralReportExpenses({ range: RANGE, branchIds: [branchA] });
    const onlyB = await getGeneralReportExpenses({ range: RANGE, branchIds: [branchB] });
    const both = await getGeneralReportExpenses({ range: RANGE, branchIds: [branchA, branchB] });
    assert.ok(Math.abs(both.usd - onlyA.usd - onlyB.usd) < 1e-6, "scopes partition the records — nothing counted twice");
    assert.ok(Math.abs(onlyB.usd - 60) < 1e-6 && Math.abs(onlyA.usd - (40 + 100)) < 1e-6, "A = 40 + the earlier 280,000 CDF @2,800; B = 60");
    assert.deepEqual(await getGeneralReportExpenses({ range: RANGE, branchIds: [branchA] }), onlyA);
  });

  test("an Expense Settlement SUBTRACTS (the Expenses page statement's rule); a General Expense adds", async (t) => {
    if (!ready) return t.skip(skip);
    const r0 = await getGeneralReportExpenses({ range: RANGE });
    await prisma.companyExpense.create({ data: { description: `${tag} settlement`, categoryId, status: "approved", currency: "USD", amount: 5_000, date: D("2031-03-15"), branchId: branchA, exchangeRate: 2_800, affectsBranchBalance: true } });
    assert.ok(Math.abs((await getGeneralReportExpenses({ range: RANGE })).usd - r0.usd + 5_000) < 1e-6);
  });

  test("no period → all approved expenses; the total equals the independent raw sum of the records", async (t) => {
    if (!ready) return t.skip(skip);
    const rows = await prisma.companyExpense.findMany({ where: { status: "approved" }, select: { amount: true, currency: true, exchangeRate: true, affectsBranchBalance: true, balanceEffect: true } });
    const rate = (await getCurrentExchangeRate())?.rate ?? null;
    let usd = 0, left = 0;
    for (const e of rows) {
      const sg = e.affectsBranchBalance || e.balanceEffect === "decrease" ? -1 : 1;
      if (e.currency === "USD") usd += sg * e.amount;
      else { const r = e.exchangeRate && e.exchangeRate > 0 ? e.exchangeRate : rate; if (r) usd += sg * e.amount / r; else left += sg * e.amount; }
    }
    const got = await getGeneralReportExpenses({});
    assert.ok(Math.abs(got.usd - usd) < 1e-6 && Math.abs(got.unconvertedCdf - left) < 1e-6);
  });
});
