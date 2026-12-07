// 2026-10-30 — EXPENSE CONSISTENCY AUDIT regressions. One expense, one answer everywhere:
//   • the Expenses Report's Opening Balance now carries eligible history BEFORE the period (rollForward), so Opening + Period = Ending is the category's real
//     balance at the period's end — equal to the Finance → Expenses statement, and to Manage Categories when the period reaches today;
//   • approval / unapproval moves the same expense through every reader exactly once; payment charges follow their payment;
//   • scripts/reconcile-expenses.ts (read-only, also runnable on Render) finds nothing to complain about.
// Real server actions + real DB (local test DB only, [test] fixtures, deltas where the DB holds real data).
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import bcrypt from "bcryptjs";
import { prisma } from "../lib/db";
import { getExpenseCategoryBalances, getExpenseCategoryTotals } from "../lib/expenses";
import { getExpenseStatement } from "../lib/expensesReport";
import { reconcileExpenses } from "../scripts/reconcile-expenses";
import { noTestDatabase } from "./testDb";

let token = "";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const M = Module as any; const origLoad = M._load;
M._load = function (request: string, ...rest: unknown[]) {
  if (request === "next/headers") return { cookies: async () => ({ get: (n: string) => (n === "faraj_session" && token ? { value: token } : undefined), set() {}, delete() {}, getAll: () => [] }), headers: async () => ({ get: () => null }) };
  if (request === "next/cache") return { revalidatePath() {}, revalidateTag() {}, unstable_cache: (f: unknown) => f };
  if (request === "next/navigation") return { redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); }, notFound: () => { throw new Error("NOT_FOUND"); } };
  return origLoad.call(this, request, ...rest);
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const A = () => require("../app/actions") as typeof import("../app/actions");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const report = (f: object) => (require("../lib/reports") as typeof import("../lib/reports")).getReportTable("company-expense" as never, f as never);

const D = (s: string) => new Date(`${s}T00:00:00.000Z`);
let ready = false, why = "database not reachable"; const tag = `[test] eca ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
let catId = "", cat2Id = "", branchId = "", userId = "", supplierId = "";
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { why = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) { why = "not a local test database"; return; }
  catId = (await prisma.expenseCategory.create({ data: { name: `${tag} A` } })).id; cat2Id = (await prisma.expenseCategory.create({ data: { name: `${tag} B` } })).id;
  branchId = (await prisma.branch.create({ data: { name: `${tag} Br`, type: "branch" } as never })).id; supplierId = (await prisma.supplier.create({ data: { name: `${tag} sup` } })).id;
  const role = await prisma.role.findUniqueOrThrow({ where: { key: "viewer" } });
  userId = (await prisma.user.create({ data: { name: `${tag} u`, email: `${tag.replace(/[^a-z0-9]/gi, "")}@test.invalid`, passwordHash: await bcrypt.hash("pw-test-1234", 4), roleId: role.id, allBranches: true } })).id;
  for (const [module, action] of [["expense-management", "view"], ["expense-management", "create"], ["expense-management", "edit"], ["expense-management", "approve"], ["suppliers", "view"], ["suppliers", "create"], ["suppliers", "edit"], ["suppliers", "approve"], ["reports", "view"]]) await prisma.userPermission.create({ data: { userId, module, action, allowed: true } });
  token = `${tag}-tok`; await prisma.session.create({ data: { token, userId, expiresAt: new Date(Date.now() + 3_600_000) } });
  ready = true;
});
after(async () => {
  M._load = origLoad;
  if (await noTestDatabase()) return;
  await prisma.companyExpense.deleteMany({ where: { description: { contains: tag } } }); await prisma.companyExpense.deleteMany({ where: { categoryId: { in: [catId, cat2Id].filter(Boolean) } } });
  const pays = await prisma.supplierPayment.findMany({ where: { supplierId }, select: { id: true } });
  await prisma.companyExpense.deleteMany({ where: { sourceType: "supplierPayment", sourceId: { in: pays.map((p) => p.id) } } }); // the charge expenses go with their payments
  await prisma.supplierPayment.deleteMany({ where: { supplierId } });
  await prisma.expenseOpeningBalance.deleteMany({ where: { categoryId: { in: [catId, cat2Id].filter(Boolean) } } });
  await prisma.expenseCategory.deleteMany({ where: { id: { in: [catId, cat2Id].filter(Boolean) } } }); await prisma.branch.deleteMany({ where: { id: branchId } }); await prisma.supplier.deleteMany({ where: { id: supplierId } });
  if (userId) { await prisma.auditLog.deleteMany({ where: { userId } }); await prisma.notification.deleteMany({ where: { createdAt: { gte: new Date(Date.now() - 3_600_000) }, type: "supplier-payment-pending" } }); await prisma.session.deleteMany({ where: { userId } }); await prisma.userPermission.deleteMany({ where: { userId } }); await prisma.user.deleteMany({ where: { id: userId } }); }
  const charges = await prisma.expenseCategory.findUnique({ where: { name: "Operating Expenses" }, include: { _count: { select: { expenses: true } } } });
  if (charges && charges._count.expenses === 0) await prisma.expenseCategory.delete({ where: { id: charges.id } });
  await prisma.$disconnect();
});
const mk = (categoryId: string, o: { amount: number; date: string; currency?: string; status?: string; settle?: boolean; decrease?: boolean; branch?: boolean }) =>
  prisma.companyExpense.create({ data: { categoryId, description: tag, amount: o.amount, currency: o.currency ?? "CDF", status: o.status ?? "approved", date: D(o.date), branchId: o.branch ? branchId : null, affectsBranchBalance: !!o.settle, exchangeRate: o.settle ? 2_800 : null, balanceEffect: o.decrease ? "decrease" : "increase" } as never });
const rows = async (from: string, to: string, extra: object = {}) => (await getExpenseCategoryBalances(D(from), D(to), { categoryId: catId, settlementSubtracts: true, rollForward: true, ...extra })).map((b) => `${b.currency}|${b.branchName}|${b.openingBalance}|${b.periodActivity}|${b.endingBalance}`).sort();

describe("Opening Balance carries eligible history before the period (rollForward)", () => {
  test("Opening = stored opening + approved activity before the start; Period = only the period; Ending = Opening + Period; nothing counted twice", async (t) => {
    if (!ready) return t.skip(why);
    await prisma.expenseOpeningBalance.create({ data: { categoryId: catId, currency: "CDF", amount: 10_000, effectiveDate: D("2026-01-01") } });
    await mk(catId, { amount: 3_000, date: "2026-02-10" });                       // before March
    await mk(catId, { amount: 400, date: "2026-02-20", settle: true, branch: true }); // before March, a settlement (−) in its own branch row
    await mk(catId, { amount: 1_000, date: "2026-03-05" });                        // in March
    await mk(catId, { amount: 100, date: "2026-03-06", decrease: true });           // in March, recorded as Decrease (−)
    await mk(catId, { amount: 500, date: "2026-05-01" });                          // after March
    await mk(catId, { amount: 7, date: "2026-02-11", currency: "USD" });            // USD kept apart
    await mk(catId, { amount: 9_999, date: "2026-02-12", status: "submitted" }); await mk(catId, { amount: 9_999, date: "2026-03-07", status: "rejected" }); await mk(catId, { amount: 9_999, date: "2026-02-13", status: "cancelled" });
    assert.deepEqual(await rows("2026-03-01", "2026-04-01"), [
      "CDF|Head Office|13000|900|13900",     // 10,000 + 3,000 | 1,000 − 100
      `CDF|${tag} Br|-400|0|-400`,           // only pre-period activity: still a row, Opening carries it
      "USD|Head Office|7|0|7",
    ].sort());
    assert.deepEqual(await rows("2026-04-01", "2026-07-01"), ["CDF|Head Office|13900|500|14400", `CDF|${tag} Br|-400|0|-400`, "USD|Head Office|7|0|7"].sort(), "the next period opens on the previous period's ending");
    // the same expense is in exactly one of Opening / Period: every start date closes on the same balance
    const endings = new Set<string>();
    for (const from of ["2026-01-01", "2026-02-15", "2026-03-01", "2026-03-06", "2026-04-01", "2026-05-01", "2026-06-01"]) {
      const r = await getExpenseCategoryBalances(D(from), D("2026-12-31"), { categoryId: catId, settlementSubtracts: true, rollForward: true });
      endings.add(JSON.stringify(r.map((b) => [b.currency, b.branchName, b.endingBalance]).sort()));
      for (const b of r) assert.equal(b.openingBalance + b.periodActivity, b.endingBalance, `${from}: opening + period = ending`);
    }
    assert.equal(endings.size, 1, "every start date reaches the same ending balance");
  });
  test("the default (no rollForward) is unchanged for every other caller: Opening is the stored row only", async (t) => {
    if (!ready) return t.skip(why);
    const plain = await getExpenseCategoryBalances(D("2026-03-01"), D("2026-04-01"), { categoryId: catId, settlementSubtracts: true });
    assert.deepEqual(plain.map((b) => `${b.currency}|${b.branchName}|${b.openingBalance}|${b.periodActivity}`), ["CDF|Head Office|10000|900"]);
  });
  test("the Expenses Report table, the Finance → Expenses statement and Manage Categories agree on the same category", async (t) => {
    if (!ready) return t.skip(why);
    // Reports Center, March: Ending = the statement's Current bal for CDF (Head Office + branch rows added)
    const march = await report({ from: D("2026-03-01"), to: D("2026-04-01") });
    const mine = march.rows.filter((r) => String(r[0]) === `${tag} A`);
    const cdfEnd = mine.filter((r) => r[2] === "CDF").reduce((a, r) => a + Number(r[5]), 0);
    const st = await getExpenseStatement({ from: "2026-03-01", to: "2026-03-31", categoryId: catId, currency: "CDF" });
    assert.equal(cdfEnd, st[0].currentBalance, "Expenses Report ending = the statement's current balance");
    assert.equal(st[0].broughtForward, mine.filter((r) => r[2] === "CDF").reduce((a, r) => a + Number(r[3]), 0), "…and the statement's brought-forward = the report's Opening");
    // a period that reaches today = Manage Categories' all-time balance
    const toToday = await report({ from: D("2026-03-01"), to: new Date(Date.now() + 2 * 86_400_000) });
    const sumFor = (t2: typeof toToday, c: string) => t2.rows.filter((r) => String(r[0]) === `${tag} A` && r[2] === c).reduce((a, r) => a + Number(r[5]), 0);
    const cats = (await getExpenseCategoryTotals()).get(catId)!;
    assert.equal(sumFor(toToday, "CDF"), cats.find((l) => l.currency === "CDF")!.amount); assert.equal(sumFor(toToday, "USD"), cats.find((l) => l.currency === "USD")!.amount);
    // the default window (last 3 years) reaches the same figure — older history rolls into the Opening
    const dflt = await report({});
    assert.equal(sumFor(dflt, "CDF"), cats.find((l) => l.currency === "CDF")!.amount, "the default 3-year window no longer drops anything");
  });
});

describe("one expense, every reader, exactly once — create → submit → approve → reverse", () => {
  test("draft/submitted count nowhere; approval counts it once in the Expenses Report, Manage Categories and cash; an unapproval takes it out of all three", async (t) => {
    if (!ready) return t.skip(why);
    const before = async () => {
      const cdf = (await getExpenseCategoryTotals()).get(cat2Id)?.find((l) => l.currency === "CDF")?.amount ?? 0;
      const rep = (await report({ from: D("2026-09-01"), to: new Date(Date.now() + 2 * 86_400_000) })).rows.filter((r) => String(r[0]) === `${tag} B` && r[2] === "CDF").reduce((a, r) => a + Number(r[5]), 0);
      const cash = (await prisma.$queryRaw<{ c: number }[]>`SELECT COALESCE(SUM(amount),0)::float AS c FROM "CompanyExpense" WHERE status='approved' AND "affectsBranchBalance"=false AND currency='CDF'`)[0].c;
      return { cdf, rep, cash };
    };
    const b0 = await before();
    const c = await A().createCompanyExpense({ type: "general", date: "2026-09-20", categoryId: cat2Id, branchId: "", currency: "CDF", amount: 2_500, paymentMethod: "Cash", receiptImage: "", notes: "" }) as { ok: boolean; id: string };
    assert.equal(c.ok, true);
    assert.deepEqual(await before(), b0, "draft: nowhere");
    assert.equal((await A().submitCompanyExpense(c.id)).ok, true); assert.deepEqual(await before(), b0, "submitted: nowhere");
    assert.equal((await A().approveCompanyExpense(c.id)).ok, true);
    const b1 = await before();
    assert.deepEqual([b1.cdf - b0.cdf, b1.rep - b0.rep, b1.cash - b0.cash], [2_500, 2_500, 2_500], "approved: +2,500 in Manage Categories, the Expenses Report and cash — once");
    assert.equal((await A().approveCompanyExpense(c.id)).ok, false, "approving again changes nothing"); assert.deepEqual(await before(), b1);
    assert.equal((await A().unapproveCompanyExpense(c.id)).ok, true); assert.deepEqual(await before(), b0, "reversed: every reader is back");
  });
  test("payment charges: pending payment → nothing; approved → ONE charge expense in 'Operating Expenses' visible in the report, categories and cash; unapproved → gone", async (t) => {
    if (!ready) return t.skip(why);
    const reportCharges = async () => {
      const table = await report({ from: D("2026-09-01"), to: new Date(Date.now() + 2 * 86_400_000) });
      return table.rows.filter((r) => r[0] === "Operating Expenses" && r[2] === "CDF").reduce((a, r) => a + Number(r[5]), 0);
    };
    const catsCharges = async () => { const c = await prisma.expenseCategory.findUnique({ where: { name: "Operating Expenses" } }); return c ? ((await getExpenseCategoryTotals()).get(c.id)?.find((l) => l.currency === "CDF")?.amount ?? 0) : 0; };
    const r0 = await reportCharges(), c0 = await catsCharges();
    const p = await A().createSupplierPayment({ supplierId, date: "2026-09-22", amountCdf: 50_000, amountUsd: 0, exchangeRate: 2_500, method: "Bank Transfer", referenceNumber: "REF-ECA", notes: "", charges: 750, chargesCurrency: "CDF" }) as { ok: boolean; id: string };
    assert.equal(p.ok, true); assert.deepEqual([await reportCharges(), await catsCharges()], [r0, c0], "pending: nothing");
    assert.equal((await A().approveSupplierPayment(p.id)).ok, true);
    assert.deepEqual([await reportCharges() - r0, await catsCharges() - c0], [750, 750], "approved: the charge, once, in both");
    assert.equal((await prisma.companyExpense.count({ where: { sourceType: "supplierPayment", sourceId: p.id } })), 1);
    assert.equal((await A().approveSupplierPayment(p.id)).ok, false); assert.equal(await reportCharges() - r0, 750);
    await A().unapproveSupplierPayment(p.id);
    assert.deepEqual([await reportCharges(), await catsCharges()], [r0, c0], "reversed: gone from the report and the categories");
  });
});

describe("the read-only reconciliation script", () => {
  test("finds no mismatch between the raw records, the KPI, the Expenses Report (all history + default window), Manage Categories, the cash ledger and the payment-charge expenses", async (t) => {
    if (!ready) return t.skip(why);
    const r = await reconcileExpenses();
    assert.deepEqual(r.mismatches, [], r.mismatches.join("\n"));
    assert.ok(r.counts.approved >= 6 && r.counts.openings >= 1);
  });
});
