// 2026-11-04 — Central exchange rate management. Finance → Exchange Rate (FC per $1) is the ONE active rate; forms prefill it; each saved record keeps the rate it was recorded with;
// reports resolve a CDF amount's rate in this order: the transaction's own rate → its source transaction's rate → the active Finance rate (a labelled FALLBACK) → none (unconverted).
// Real server actions on the local test DB (mocked session); every figure compared against the live valuation functions. [test] fixtures removed after.
import { todayInZone } from "../lib/format";
import { getConfiguredTimezone } from "../lib/timezone";
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import fs from "node:fs";
import bcrypt from "bcryptjs";
import { prisma } from "../lib/db";
import { resolveRate, validRate, cdfToUsd, RATE_SOURCE_LABEL } from "../lib/rateResolution";
import { getExpenseEndingBalanceBreakdown } from "../lib/expenses";
import { getTransportOutstandingHistorical } from "../lib/transport";
import { getActiveFinanceRate } from "../lib/rateResolution";
import { fmtDateInput } from "../lib/format";

let token = "";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const M = Module as any;
const origLoad = M._load;
M._load = function (request: string, ...rest: unknown[]) {
  if (request === "next/headers") return { cookies: async () => ({ get: (n: string) => (n === "faraj_session" && token ? { value: token } : undefined), set() {}, delete() {}, getAll: () => [] }), headers: async () => ({ get: () => null }) };
  if (request === "next/cache") return { revalidatePath() {}, revalidateTag() {}, unstable_cache: (f: unknown) => f };
  if (request === "next/navigation") return { redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); }, notFound: () => { throw new Error("NOT_FOUND"); } };
  return origLoad.call(this, request, ...rest);
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const A = () => require("../app/actions") as typeof import("../app/actions");

let ready = false, skip = "database not reachable";
const tag = `[test] cer ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
let userId = "", declarerId = "", driverId = "", supplierId = "", productId = "", branchId = "", catId = "";
const dispatchIds: string[] = [];
const day = () => { const d = new Date(); d.setUTCDate(d.getUTCDate() - 1); d.setUTCHours(0, 0, 0, 0); return fmtDateInput(d); };
const near = (a: number, b: number, m = "") => assert.ok(Math.abs(a - b) < 0.005, `${m} ${a} vs ${b}`);

before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skip = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) { skip = "not a local test database"; return; }
  const role = await prisma.role.findUniqueOrThrow({ where: { key: "viewer" } });
  userId = (await prisma.user.create({ data: { name: `${tag} admin`, email: `${tag.replace(/[^a-z0-9]/gi, "")}@test.invalid`, passwordHash: await bcrypt.hash("pw-test-1234", 4), roleId: role.id, allBranches: true } })).id;
  for (const [module, action] of [["finance", "view"], ["finance", "create"], ["expense-management", "view"], ["expense-management", "create"], ["inventory", "view"], ["inventory", "edit"], ["inventory", "approve"], ["suppliers", "view"], ["suppliers", "create"]]) await prisma.userPermission.create({ data: { userId, module, action, allowed: true } });
  token = `${tag}-tok`;
  await prisma.session.create({ data: { token, userId, expiresAt: new Date(Date.now() + 3_600_000) } });
  declarerId = (await prisma.declarer.create({ data: { name: `${tag} decl` } })).id;
  driverId = (await prisma.driver.create({ data: { name: `${tag} drv`, driverNo: `T-${Date.now()}` } })).id;
  supplierId = (await prisma.supplier.create({ data: { name: `${tag} sup` } })).id;
  productId = (await prisma.product.create({ data: { name: `${tag} prod`, unit: "bags", baseCost: 10, currency: "CDF", openingQuantity: 0 } as never })).id;
  branchId = (await prisma.branch.create({ data: { name: `${tag} B`, type: "branch" } as never })).id;
  catId = (await prisma.expenseCategory.create({ data: { name: `${tag} cat` } })).id;
  const p = await prisma.supplierPurchase.create({ data: { supplierId, declarerId, date: new Date("2026-09-01T00:00:00Z"), totalAmount: 100_000, currency: "CDF" } });
  await prisma.supplierPurchaseLine.create({ data: { purchaseId: p.id, productId, productName: `${tag} prod`, quantity: 1000, unitCost: 100, lineTotal: 100_000 } as never });
  ready = true;
});
after(async () => {
  M._load = origLoad;
  await prisma.companyExpense.deleteMany({ where: { categoryId: catId } }).catch(() => {});
  await prisma.transportPayment.deleteMany({ where: { transport: { dispatchId: { in: dispatchIds } } } }).catch(() => {});
  await prisma.transport.deleteMany({ where: { dispatchId: { in: dispatchIds } } }).catch(() => {});
  await prisma.declarerDispatch.deleteMany({ where: { id: { in: dispatchIds } } }).catch(() => {});
  await prisma.supplierPurchase.deleteMany({ where: { supplierId } }).catch(() => {});
  await prisma.exchangeRate.deleteMany({ where: { createdById: userId } }).catch(() => {});
  if (userId) { await prisma.auditLog.deleteMany({ where: { userId } }); await prisma.session.deleteMany({ where: { userId } }); await prisma.userPermission.deleteMany({ where: { userId } }); await prisma.user.delete({ where: { id: userId } }).catch(() => {}); }
  for (const [m, id] of [["declarer", declarerId], ["driver", driverId], ["supplier", supplierId], ["product", productId], ["branch", branchId], ["expenseCategory", catId]] as const) if (id) await (prisma as never as Record<string, { delete: (a: unknown) => Promise<unknown> }>)[m].delete({ where: { id } }).catch(() => {});
  await prisma.$disconnect();
});

describe("rate resolution priority (pure)", () => {
  test("transaction rate → source rate → active Finance fallback → none; invalid values are skipped, never used", () => {
    assert.deepEqual(resolveRate({ own: 2300, source: 2400, fallback: 2500 }), { rate: 2300, source: "transaction" });
    assert.deepEqual(resolveRate({ own: null, source: 2400, fallback: 2500 }), { rate: 2400, source: "source" });
    assert.deepEqual(resolveRate({ own: 0, source: -1, fallback: 2500 }), { rate: 2500, source: "finance-fallback" });
    assert.deepEqual(resolveRate({ own: NaN, source: undefined, fallback: null }), { rate: null, source: "none" });
    for (const bad of [0, -3, NaN, Infinity, "", null, undefined, "x"]) assert.equal(validRate(bad), null, String(bad));
    assert.equal(cdfToUsd(230_000, resolveRate({ own: 2300 })), 100); assert.equal(cdfToUsd(230_000, resolveRate({})), null, "no rate → unconvertible, never 0");
    assert.match(RATE_SOURCE_LABEL["finance-fallback"], /fallback/i);
  });
});

describe("Finance → Exchange Rate, expenses, dispatches, transport", () => {
  test("1/8 updating the Finance rate: validated (> 0), stored append-only with who/when, previous kept, audited", async (t) => {
    if (!ready) return t.skip(skip);
    for (const bad of [0, -5, NaN]) assert.equal((await A().setExchangeRate(bad, "")).ok, false);
    assert.equal(await prisma.exchangeRate.count({ where: { createdById: userId } }), 0, "an invalid rate writes nothing");
    assert.equal((await A().setExchangeRate(2_300, "first")).ok, true);
    assert.equal((await A().setExchangeRate(2_450, "second")).ok, true);
    const rows = await prisma.exchangeRate.findMany({ where: { createdById: userId }, orderBy: { effectiveAt: "asc" } });
    assert.deepEqual(rows.map((r) => r.rate), [2_300, 2_450], "both rows kept — history, nothing overwritten");
    assert.ok(rows.every((r) => r.createdById === userId && r.effectiveAt instanceof Date));
    assert.equal(await getActiveFinanceRate(), 2_450); assert.equal((await A().getActiveExchangeRateAction()).rate, 2_450);
    const audit = await prisma.auditLog.findMany({ where: { userId, entity: "ExchangeRate" }, orderBy: { createdAt: "asc" } });
    assert.match(audit[1].detail, /2,450/); assert.match(audit[1].detail, /previous: 2,300/);
  });

  test("2 expenses capture the rate in force on their date; later Finance changes never touch them; USD stays native", async (t) => {
    if (!ready) return t.skip(skip);
    const today = todayInZone(await getConfiguredTimezone());
    const mk = (o: object) => A().createCompanyExpense({ type: "general", date: today, categoryId: catId, branchId: "", currency: "CDF", amount: 230_000, paymentMethod: "Cash", receiptImage: "", notes: "", ...o } as never) as Promise<{ ok: boolean; id: string; error?: string }>;
    const g1 = await mk({ amount: 230_001 });                                            // no rate sent → the Finance rate in force today (2,450) captured
    const st = await mk({ type: "settlement", branchId, amount: 240_000, exchangeRate: 2_400 }); // settlement keeps the rate it was given
    const usd = await mk({ currency: "USD", amount: 50 });                               // USD: native, no rate invented
    for (const r of [g1, st, usd]) assert.equal(r.ok, true, r.error);
    const row = (id: string) => prisma.companyExpense.findUniqueOrThrow({ where: { id } });
    assert.equal((await row(g1.id)).exchangeRate, 2_450); assert.equal((await row(st.id)).exchangeRate, 2_400); assert.equal((await row(usd.id)).exchangeRate, null);
    assert.equal((await A().setExchangeRate(2_600, "third")).ok, true);
    assert.equal((await row(g1.id)).exchangeRate, 2_450, "the saved rate survives a Finance update"); assert.equal((await row(st.id)).exchangeRate, 2_400);
    const g2 = await mk({ amount: 230_002 });
    assert.equal((await row(g2.id)).exchangeRate, 2_600, "a new expense captures the NEW active rate");
    const old = await mk({ amount: 230_004, date: "1990-01-02" });
    assert.equal(old.ok, true, old.error); assert.equal((await row(old.id)).exchangeRate, null, "Finance had no rate on that date: none is invented, and today's is not substituted");
    assert.equal((await mk({ amount: 230_003, exchangeRate: -4 })).ok, false, "an invalid rate is refused");
  });

  test("5/9/12 expense valuation: each CDF expense at its OWN rate; USD native; an expense with no rate uses the Finance rate in force on ITS date and is labelled — a later rate never moves it", async (t) => {
    if (!ready) return t.skip(skip);
    const asOf = "1992-01-31";
    const historical = await prisma.exchangeRate.create({ data: { rate: 2_060, effectiveAt: new Date("1992-01-01T12:00:00Z"), createdById: userId } });
    try {
      const b0 = await getExpenseEndingBalanceBreakdown(asOf);
      await prisma.companyExpense.create({ data: { description: `${tag} legacy`, categoryId: catId, status: "approved", currency: "CDF", amount: 260_000, date: new Date("1992-01-15T00:00:00Z"), exchangeRate: null, affectsBranchBalance: false } as never });
      await prisma.companyExpense.create({ data: { description: `${tag} own`, categoryId: catId, status: "approved", currency: "CDF", amount: 245_000, date: new Date("1992-01-15T00:00:00Z"), exchangeRate: 2_450, affectsBranchBalance: false } as never });
      const b1 = await getExpenseEndingBalanceBreakdown(asOf);
      near(b1.usdEquivalent - b0.usdEquivalent, 260_000 / 2_060 + 245_000 / 2_450, "legacy at the 1992 rate + own at 2,450");
      const fb = b1.fallback.filter((f) => f.cdf === 260_000); assert.equal(fb.length, 1, "the rate-less expense is identified"); near(fb[0].usd, 260_000 / 2_060); assert.equal(fb[0].rate, 2_060);
      assert.ok(!b1.fallback.some((f) => f.cdf === 245_000), "an expense with its own rate is never a fallback");
      near(b1.convertedCdf + b1.unconvertedCdf, b1.balance.CDF, "converted + unconverted = the CDF balance"); assert.equal(b1.unconvertedCdf, b0.unconvertedCdf);
      // changing the Finance rate TODAY moves nothing that is dated in the past
      assert.equal((await A().setExchangeRate(2_000, "fourth")).ok, true);
      assert.deepEqual(await getExpenseEndingBalanceBreakdown(asOf), b1);
    } finally {
      await prisma.companyExpense.deleteMany({ where: { categoryId: catId, date: new Date("1992-01-15T00:00:00Z") } });
      await prisma.exchangeRate.delete({ where: { id: historical.id } });
    }
  });

  test("3/4 a Declarer Dispatch saves its own rate; transport is valued at it, not at today's rate", async (t) => {
    if (!ready) return t.skip(skip);
    const make = (o: object, quantity = 10) => A().createDeclarerDispatch({ declarerId, driverId, date: day(), lines: [{ productId, quantity, unitCost: 0, currency: "CDF", transportPerUnit: 23_500 }], transport: { transporterName: tag, currency: "CDF" }, reference: "", notes: tag, ...o } as never) as Promise<{ ok: boolean; id: string; error?: string }>;
    const active = (await getActiveFinanceRate())!;                                // 2,000 from the previous test
    const d1 = await make({}); const d2 = await make({ exchangeRate: 2_350, reference: "second" }, 11);
    for (const r of [d1, d2]) { assert.equal(r.ok, true, r.error); dispatchIds.push(r.id); }
    const rate = (id: string) => prisma.declarerDispatch.findUniqueOrThrow({ where: { id } }).then((d) => d.exchangeRate);
    assert.equal(await rate(d1.id), active, "no rate sent → the active Finance rate captured on the dispatch"); assert.equal(await rate(d2.id), 2_350);
    assert.equal((await make({ exchangeRate: -1, reference: "bad" }, 12)).ok, false, "invalid rate refused");
    assert.equal((await A().setExchangeRate(3_000, "fifth")).ok, true);
    assert.equal(await rate(d1.id), active, "a Finance update never changes a saved dispatch rate"); assert.equal(await rate(d2.id), 2_350);
    const base = await getTransportOutstandingHistorical();
    for (const id of [d1.id, d2.id]) assert.equal((await A().approveDeclarerDispatch(id)).ok, true);
    assert.equal(await rate(d1.id), active, "approval keeps the dispatch's own saved rate"); assert.equal(await rate(d2.id), 2_350);
    const h = await getTransportOutstandingHistorical();
    // d1's 235,000 CDF (10 × 23,500) at ITS OWN saved 2,000 and d2's 258,500 (11 × 23,500) at ITS OWN 2,350 — while the current Finance rate is 3,000
    near(h.usdEquivalent - base.usdEquivalent, 235_000 / active + 258_500 / 2_350, "transport valued at each dispatch's own rate, not 3,000");
    assert.ok(!h.fallback.some((f) => f.cdf === 235_000 || f.cdf === 258_500), "a dispatch with a saved rate is a SOURCE rate, not a fallback");
    near(h.convertedCdf + h.unconvertedCdf, h.outstanding.CDF, "converted + unconverted = the report's CDF outstanding");
  });

  test("6/7 a rate-less / unlinked transport obligation falls back to the active Finance rate and is labelled; USD obligations are never converted", async (t) => {
    if (!ready) return t.skip(skip);
    const base = await getTransportOutstandingHistorical(), fin = (await getActiveFinanceRate())!;
    const d = await prisma.declarerDispatch.create({ data: { declarerId, driverName: tag, date: new Date(), status: "approved", locked: true, exchangeRate: null } as never }); dispatchIds.push(d.id);
    await prisma.transport.create({ data: { transporterName: tag, amount: 90_000, currency: "CDF", date: new Date(), dispatchId: d.id } });
    await prisma.transport.create({ data: { transporterName: tag, amount: 45, currency: "USD", date: new Date(), dispatchId: d.id } });
    const h = await getTransportOutstandingHistorical();
    near(h.usdEquivalent - base.usdEquivalent, 90_000 / fin + 45, "rate-less dispatch at the active rate (labelled) + the USD obligation untouched");
    const f = h.fallback.find((x) => x.cdf === 90_000 && x.kind === "obligation"); assert.ok(f && /no saved rate/.test(f.why));
    assert.equal(h.unconvertedCdf, base.unconvertedCdf, "nothing is unconverted while a Finance rate exists");
  });
});

describe("source pins", () => {
  const src = (p: string) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
  test("forms prefill from the one active rate; reports resolve through the shared service; no second rate setting", () => {
    assert.match(src("components/expenses/NewExpenseForm.tsx"), /getExpenseRateForDateAction\(date\)/); assert.match(src("components/suppliers/DeclarerDispatchForm.tsx"), /Exchange Rate \(FC per \$1\)/);
    assert.match(src("lib/expenses.ts"), /convertExpenseAmount\(\{ amount: cdf, currency: "CDF", date, savedRate \}, "USD", history\)/); assert.match(src("lib/transport.ts"), /resolveRate\(\{ source: r\.sourceExchangeRate, fallback: financeRate \}\)/);
    assert.equal((src("database/prisma/schema.prisma").match(/^model ExchangeRate\b/gm) ?? []).length, 1, "ONE exchange-rate table");
  });
});
