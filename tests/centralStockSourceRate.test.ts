// 2026-10-30 — Central Stock in USD showed "—" for stock that came in through a Declarer Dispatch that captured no rate of its own (a CDF
// dispatch of a CDF product never needs one), even though the goods were BOUGHT through a Declarer purchase that recorded its rate. The
// loader now values such a dispatch in the other currency at the rates recorded on its SOURCE (declarer purchases / Opening Goods / price
// restart — lib/centralSourceRate.ts), aggregated the way Declarer Stock already does; with no recorded source rate it stays "—".
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../lib/db";
import { getCentralBranch, getWarehouseStockRowsForWarehouses } from "../lib/distribution";
import { impliedPoolRate } from "../lib/centralSourceRate";
import { centralLandedValue, centralFallback, centralTotal } from "../lib/centralStockDisplay";
import { getDeclarerStockRows } from "../lib/declarers";
import type { LandedCostLine } from "../lib/declarerStockCost";

const near = (a: number | null, b: number, eps = 1e-6) => assert.ok(a != null && Math.abs(a - b) < eps, `${a} vs ${b}`);
const L = (quantity: number, unitCost: number, currency: string, exchangeRate: number | null, extra: Partial<LandedCostLine> = {}): LandedCostLine => ({ quantity, unitCost, declarationFee: 0, currency, exchangeRate, ...extra });

describe("impliedPoolRate (pure, hand-calculated)", () => {
  test("one source line → exactly its recorded rate, in either currency", () => {
    near(impliedPoolRate([L(10, 1_000, "CDF", 2_800)], "CDF"), 2_800);
    near(impliedPoolRate([L(5, 20, "USD", 2_900)], "USD"), 2_900);
  });
  test("mixed-rate sources: each line converted at its OWN rate, then aggregated (value-weighted — not the average of the rates)", () => {
    // 10 × 1,000 @2,800 + 10 × 2,000 @3,000 → CDF 30,000 / USD 3.571429 + 6.666667 = 10.238095 → 2,930.23 (a plain average would be 2,900)
    near(impliedPoolRate([L(10, 1_000, "CDF", 2_800), L(10, 2_000, "CDF", 3_000)], "CDF"), 30_000 / (10_000 / 2_800 + 20_000 / 3_000));
  });
  test("declaration fee and transport are part of the landed value; a line in the other currency takes no part", () => {
    near(impliedPoolRate([L(10, 1_000, "CDF", 2_500, { declarationFee: 100, transportCost: 1_000 }), L(99, 1, "USD", null)], "CDF"), 2_500);
  });
  test("ANY pool line without a usable rate → unavailable (null), never estimated; no lines → null", () => {
    assert.equal(impliedPoolRate([L(10, 1_000, "CDF", 2_800), L(10, 1_000, "CDF", null)], "CDF"), null);
    assert.equal(impliedPoolRate([L(10, 1_000, "CDF", 0)], "CDF"), null);
    assert.equal(impliedPoolRate([], "CDF"), null);
  });
});

describe("through the real Central Stock loader (real database, a WRONG company rate of 9,999 present)", () => {
  let ok = false, why = "database not reachable"; const tag = `[test] csr ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
  const ids = { supplier: "", declarer: "", noRateDeclarer: "", products: {} as Record<string, string>, purchases: [] as string[], dispatches: [] as string[], rate: "" };
  before(async () => {
    try { await prisma.$queryRaw`SELECT 1`; } catch (e) { why = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
    const url = process.env.DATABASE_URL ?? ""; if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { why = "not a local test database"; return; }
    if (!(await getCentralBranch())) { why = "no Central branch"; return; }
    ok = true;
    ids.supplier = (await prisma.supplier.create({ data: { name: `${tag} s` } })).id;
    ids.declarer = (await prisma.declarer.create({ data: { name: `${tag} d` } })).id;
    ids.noRateDeclarer = (await prisma.declarer.create({ data: { name: `${tag} d2` } })).id;
    for (const [k, cur] of [["cdfOne", "CDF"], ["mixed", "CDF"], ["usdOrigin", "USD"], ["noRate", "CDF"]] as const) ids.products[k] = (await prisma.product.create({ data: { name: `${tag} ${k}`, baseCost: 1, currency: cur, unit: "Bag", status: "Active" } })).id;
    const buy = async (declarerId: string, k: string, date: string, qty: number, unit: number, currency: string, rate: number | null) => {
      const p = await prisma.supplierPurchase.create({ data: { supplierId: ids.supplier, declarerId, date: new Date(`${date}T00:00:00Z`), currency, exchangeRate: rate, totalAmount: 1, notes: tag, lines: { create: [{ productId: ids.products[k], productName: k, quantity: qty, unitCost: unit, lineTotal: qty * unit }] } } as never });
      ids.purchases.push(p.id);
    };
    const dispatch = async (declarerId: string, k: string, qty: number, unit: number, currency: string) => {
      const d = await prisma.declarerDispatch.create({ data: { declarerId, date: new Date("2026-09-10T00:00:00Z"), status: "approved", locked: true, exchangeRate: null, lines: { create: [{ productId: ids.products[k], quantity: qty, unitCost: unit, currency }] } } as never });
      ids.dispatches.push(d.id);
    };
    await buy(ids.declarer, "cdfOne", "2026-09-01", 10, 1_000, "CDF", 2_800); await dispatch(ids.declarer, "cdfOne", 4, 1_000, "CDF");
    await buy(ids.declarer, "mixed", "2026-09-01", 10, 1_000, "CDF", 2_800); await buy(ids.declarer, "mixed", "2026-09-02", 10, 2_000, "CDF", 3_000); await dispatch(ids.declarer, "mixed", 10, 1_500, "CDF");
    await buy(ids.declarer, "usdOrigin", "2026-09-01", 10, 20, "USD", 2_900); await dispatch(ids.declarer, "usdOrigin", 5, 20, "USD");
    await buy(ids.noRateDeclarer, "noRate", "2026-09-01", 10, 500, "CDF", null); await dispatch(ids.noRateDeclarer, "noRate", 6, 500, "CDF");
    ids.rate = (await prisma.exchangeRate.create({ data: { rate: 9_999, effectiveAt: new Date("2099-01-01T00:00:00Z"), notes: tag } })).id;
  });
  after(async () => {
    if (ok) {
      await prisma.exchangeRate.deleteMany({ where: { notes: tag } });
      await prisma.declarerDispatchLine.deleteMany({ where: { dispatchId: { in: ids.dispatches } } }); await prisma.declarerDispatch.deleteMany({ where: { id: { in: ids.dispatches } } });
      await prisma.supplierPurchaseLine.deleteMany({ where: { purchaseId: { in: ids.purchases } } }); await prisma.supplierPurchase.deleteMany({ where: { id: { in: ids.purchases } } });
      await prisma.product.deleteMany({ where: { id: { in: Object.values(ids.products) } } });
      await prisma.declarer.deleteMany({ where: { id: { in: [ids.declarer, ids.noRateDeclarer] } } }); await prisma.supplier.deleteMany({ where: { id: ids.supplier } });
    }
    await prisma.$disconnect();
  });
  const rows = async () => { const c = (await getCentralBranch())!; const all = (await getWarehouseStockRowsForWarehouses([c.id])).get(c.id)!; const by: Record<string, (typeof all)[number]> = {}; for (const [k, id] of Object.entries(ids.products)) by[k] = all.find((r) => r.productId === id)!; return by; };

  test("CDF-origin stock: the USD view uses the SOURCE purchase's recorded rate (not the company rate of 9,999, not '—')", async (t) => {
    if (!ok) return t.skip(why); const r = await rows();
    assert.equal(r.cdfOne.available, 4); assert.equal(centralLandedValue(r.cdfOne, "CDF"), 4_000); near(centralLandedValue(r.cdfOne, "USD"), 4_000 / 2_800);
  });
  test("mixed-rate sources: the dispatch's USD value follows the value-weighted rate of ITS sources", async (t) => {
    if (!ok) return t.skip(why); const r = await rows();
    // dispatch 10 × 1,500 CDF; sources 10 @1,000/2,800 + 10 @2,000/3,000 → per-unit USD 10.238095/20 = 0.511905 → 5.119048 (NOT 15,000 ÷ 2,900 = 5.1724)
    assert.equal(centralLandedValue(r.mixed, "CDF"), 15_000); near(centralLandedValue(r.mixed, "USD"), 10 * (10_000 / 2_800 + 20_000 / 3_000) / 20);
  });
  test("USD-origin stock: the CDF view converts back at the same recorded rate", async (t) => {
    if (!ok) return t.skip(why); const r = await rows();
    assert.equal(r.usdOrigin.available, 5); near(centralLandedValue(r.usdOrigin, "USD"), 100); near(centralLandedValue(r.usdOrigin, "CDF"), 100 * 2_900);
  });
  test("a source with no recorded rate is valued at the active Finance rate (here 9,999 — 2026-11-17 owner rule), flagged as a fallback, and keeps its real CDF value", async (t) => {
    if (!ok) return t.skip(why); const r = await rows();
    near(centralLandedValue(r.noRate, "USD"), 3_000 / 9_999); assert.equal(centralFallback(r.noRate, "USD"), true); assert.equal(centralLandedValue(r.noRate, "CDF"), 3_000); assert.equal(r.noRate.rateGapUsd, true);
  });
  test("both currency views list the SAME products with the SAME quantities; totals add the saved-rate values plus the flagged Finance-rate fallback ones", async (t) => {
    if (!ok) return t.skip(why); const r = await rows(); const mine = Object.values(r);
    assert.deepEqual(Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v.available])), { cdfOne: 4, mixed: 10, usdOrigin: 5, noRate: 6 });
    const cdf = centralTotal(mine, "CDF"), usd = centralTotal(mine, "USD");
    near(cdf.total, 4_000 + 15_000 + 290_000 + 3_000); assert.equal(cdf.unvalued, 0);
    near(usd.total, 4_000 / 2_800 + 10 * (10_000 / 2_800 + 20_000 / 3_000) / 20 + 100 + 3_000 / 9_999); assert.equal(usd.unvalued, 0); assert.equal(usd.fallback, 1);
  });
  test("Declarer Stock is untouched: its rows for this declarer are the same before and after the Central reader has run", async (t) => {
    if (!ok) return t.skip(why);
    const before = JSON.stringify(await getDeclarerStockRows(ids.declarer)); await rows();
    assert.equal(JSON.stringify(await getDeclarerStockRows(ids.declarer)), before);
  });
});
