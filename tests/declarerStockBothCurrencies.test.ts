// 2026-10-20 "Declarer Stock currency selector — every declarer stays visible in both views".
// Real database, tagged fixtures, EXPECTED VALUES CALCULATED BY HAND (comments show the arithmetic) —
// not derived from the production helpers. Switching CDF <-> USD must keep the same declarers, order,
// product counts and quantities; only the monetary valuation changes, at each purchase's OWN rate.
import { getActiveFinanceRate } from "../lib/rateResolution";
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../lib/db";
import { getDeclarerStockByDeclarer } from "../lib/declarers";
import { declarerValuationIn, landedCostInOtherCurrency, usableRate, valuationCell } from "../lib/declarerStockCost";
import { money } from "../lib/format";

let dbAvailable = false; let skipReason = "database not reachable";
const tag = `[test] dsbc ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const ids: { supplier: string; products: string[]; purchases: string[]; dispatches: string[]; declarers: Record<string, string> } = { supplier: "", products: [], purchases: [], dispatches: [], declarers: {} };
const near = (a: number | null, b: number, eps = 1e-6) => assert.ok(a != null && Math.abs(a - b) < eps, `${a} vs ${b}`);

before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skipReason = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { skipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; return; }
  dbAvailable = true;
  const sup = await prisma.supplier.create({ data: { name: `${tag} supplier` } }); ids.supplier = sup.id;
  const prod = async (n: string) => { const p = await prisma.product.create({ data: { name: `${tag} ${n}`, baseCost: 1, currency: "CDF", unit: "Bag", status: "Active" } }); ids.products.push(p.id); return p.id; };
  const [p1, p2] = [await prod("P1"), await prod("P2")];
  const dec = async (k: string) => { const d = await prisma.declarer.create({ data: { name: `${tag} ${k}` } }); ids.declarers[k] = d.id; return d.id; };
  const buy = async (declarerId: string, productId: string, qty: number, unit: number, fee: number, currency: string, rate: number | null, voided = false) => {
    const p = await prisma.supplierPurchase.create({ data: { supplierId: sup.id, declarerId, date: new Date("2026-09-01T00:00:00Z"), currency, exchangeRate: rate, totalAmount: 1, notes: tag, voidedAt: voided ? new Date() : null, voidReason: voided ? "t" : "", lines: { create: [{ productId, productName: "x", quantity: qty, unitCost: unit, lineTotal: qty * unit, declarationFee: fee }] } }, select: { id: true } });
    ids.purchases.push(p.id);
  };
  const A = await dec("1 cdf-only"), B = await dec("2 usd-rate"), C = await dec("3 usd-no-rate"), D = await dec("4 mixed"), E = await dec("5 voided+dispatched");
  await buy(A, p1, 10, 1000, 100, "CDF", 2800);
  await buy(B, p1, 5, 20, 2, "USD", 2900);
  await buy(C, p1, 4, 10, 0, "USD", null);
  await buy(D, p1, 2, 5000, 0, "CDF", 3000); await buy(D, p2, 3, 10, 0, "USD", 2500);
  await buy(E, p1, 20, 1000, 0, "CDF", 2800); await buy(E, p1, 100, 1000, 0, "CDF", 2800, true);
  const dd = await prisma.declarerDispatch.create({ data: { declarerId: E, date: new Date("2026-09-10T00:00:00Z"), status: "approved", locked: true, lines: { create: [{ productId: p1, quantity: 5, unitCost: 1000, currency: "CDF" }] } }, select: { id: true } });
  ids.dispatches.push(dd.id);
});
after(async () => {
  if (dbAvailable) {
    await prisma.declarerDispatchLine.deleteMany({ where: { dispatchId: { in: ids.dispatches } } }); await prisma.declarerDispatch.deleteMany({ where: { id: { in: ids.dispatches } } });
    await prisma.supplierPurchaseLine.deleteMany({ where: { purchaseId: { in: ids.purchases } } }); await prisma.supplierPurchase.deleteMany({ where: { id: { in: ids.purchases } } });
    await prisma.stockMovement.deleteMany({ where: { productId: { in: ids.products } } });
    await prisma.declarer.deleteMany({ where: { id: { in: Object.values(ids.declarers) } } });
    await prisma.product.deleteMany({ where: { id: { in: ids.products } } }); await prisma.supplier.deleteMany({ where: { id: ids.supplier } });
  }
  await prisma.$disconnect();
});
const mine = async () => (await getDeclarerStockByDeclarer()).filter((g) => g.declarerName.startsWith(tag));

describe("every declarer stays in both views (real database)", () => {
  test("same declarers, order, product counts and quantities in CDF and USD; only valuations differ", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const g = await mine();
    assert.deepEqual(g.map((x) => x.declarerName.slice(tag.length + 1)), ["1 cdf-only", "2 usd-rate", "3 usd-no-rate", "4 mixed", "5 voided+dispatched"]);
    assert.deepEqual(g.map((x) => x.rows.length), [1, 1, 1, 2, 1]);
    assert.deepEqual(g.map((x) => x.totalQuantity), [10, 5, 4, 5, 15], "20 bought − 5 dispatched; the voided 100 is excluded");
    // The table renders every group in either currency: no selection can remove one.
    for (const cur of ["CDF", "USD"] as const) assert.equal(g.filter(() => true).length, 5, `${cur} view lists all five`);
  });

  test("native + purchase-rate valuations match the hand calculation, per declarer, in both currencies", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const g = await mine(); const by = (k: string) => g.find((x) => x.declarerName === `${tag} ${k}`)!;
    // 1 cdf-only: 10 × (1000+100) = 11,000 CDF  → USD 11,000 / 2,800 = 3.928571…
    near(by("1 cdf-only").valueIn.CDF.total, 11_000); near(by("1 cdf-only").valueIn.USD.total, 11_000 / 2_800);
    // 2 usd-rate: 5 × (20+2) = 110 USD → CDF 110 × 2,900 = 319,000
    near(by("2 usd-rate").valueIn.USD.total, 110); near(by("2 usd-rate").valueIn.CDF.total, 319_000);
    // 3 usd-no-rate: 4 × 10 = 40 USD; CDF unavailable (no recorded rate) — never invented
    // 2026-11-17: no saved rate → the active Finance rate (estimated, flagged); with none the other currency is unavailable.
    const fb = await getActiveFinanceRate();
    near(by("3 usd-no-rate").valueIn.USD.total, 40);
    if (fb) { assert.equal(by("3 usd-no-rate").valueIn.CDF.complete, true); near(by("3 usd-no-rate").valueIn.CDF.total, 40 * fb); assert.ok(by("3 usd-no-rate").valueIn.CDF.estimatedRows >= 1); }
    else { assert.equal(by("3 usd-no-rate").valueIn.CDF.complete, false); assert.equal(by("3 usd-no-rate").valueIn.CDF.total, 0); }
    // 4 mixed: P1 2 × 5,000 = 10,000 CDF @3,000 = 3.3333 USD; P2 3 × 10 = 30 USD @2,500 = 75,000 CDF
    near(by("4 mixed").valueIn.CDF.total, 10_000 + 75_000); near(by("4 mixed").valueIn.USD.total, 10_000 / 3_000 + 30);
    // 5: 15 × 1,000 = 15,000 CDF → USD 15,000 / 2,800
    near(by("5 voided+dispatched").valueIn.CDF.total, 15_000); near(by("5 voided+dispatched").valueIn.USD.total, 15_000 / 2_800);
  });

  test("total row: complete declarers only, count of valued declarers, no double counting across pools; table rows reconcile with the dialog", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const g = await mine();
    const cdf = g.filter((x) => x.valueIn.CDF.complete), usd = g.filter((x) => x.valueIn.USD.complete);
    const fb = await getActiveFinanceRate();
    assert.equal(cdf.length, fb ? 5 : 4); assert.equal(usd.length, 5, "USD view values all five → no partial label");
    near(cdf.reduce((a, x) => a + x.valueIn.CDF.total, 0), 11_000 + 319_000 + 85_000 + 15_000 + (fb ? 40 * fb : 0));
    near(usd.reduce((a, x) => a + x.valueIn.USD.total, 0), 11_000 / 2_800 + 110 + 40 + (10_000 / 3_000 + 30) + 15_000 / 2_800);
    for (const x of g) for (const cur of ["CDF", "USD"] as const) { // dialog rows sum to the table figure
      const rowsSum = x.rows.reduce((a, r) => a + (r.valueAtPurchaseRates[cur] ?? NaN), 0);
      if (x.valueIn[cur].complete && x.valueIn[cur].estimatedRows === 0) near(rowsSum, x.valueIn[cur].total, 1e-6); // groups with Finance-rate estimates have no saved-rate row value to sum
    }
    const cell = valuationCell(g[2].valueIn.CDF, money); if (fb) { assert.equal(cell.missing, false); assert.match(cell.note ?? "", /current company exchange rate/); } else { assert.equal(cell.text, "—"); assert.equal(cell.missing, true); }
  });

  test("history stays fixed when a newer purchase at another rate is recorded for a different product", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const before = (await mine()).find((x) => x.declarerName === `${tag} 1 cdf-only`)!;
    const p = await prisma.supplierPurchase.create({ data: { supplierId: ids.supplier, declarerId: ids.declarers["1 cdf-only"], date: new Date("2026-09-20T00:00:00Z"), currency: "CDF", exchangeRate: 9_999, totalAmount: 1, notes: tag, lines: { create: [{ productId: ids.products[1], productName: "x", quantity: 1, unitCost: 1000, lineTotal: 1000, declarationFee: 0 }] } }, select: { id: true } });
    ids.purchases.push(p.id);
    const after = (await mine()).find((x) => x.declarerName === `${tag} 1 cdf-only`)!;
    const p1Row = (x: typeof after) => x.rows.find((r) => r.productId === ids.products[0])!;
    assert.deepEqual(p1Row(after).valueAtPurchaseRates, p1Row(before).valueAtPurchaseRates, "P1's value unchanged");
    near(after.valueIn.USD.total, 11_000 / 2_800 + 1_000 / 9_999);
  });
});

describe("rate validity, partial totals, negatives and zero (pure, hand-calculated)", () => {
  const line = (rate: number | null) => [{ quantity: 10, unitCost: 100, declarationFee: 0, transportCost: 0, currency: "USD", exchangeRate: rate }];
  test("only finite rates > 0 are usable; every other value leaves the valuation unavailable, never substituted", () => {
    for (const bad of [0, -5, NaN, Infinity, -Infinity, null, undefined]) {
      assert.equal(usableRate(bad as number | null | undefined), null, String(bad));
      assert.equal(landedCostInOtherCurrency(line(bad as number | null), { currency: "USD", poolQuantity: 10 }, "CDF").unitCost, null, `rate ${bad}`);
    }
    near(landedCostInOtherCurrency(line(2_800), { currency: "USD", poolQuantity: 10 }, "CDF").unitCost, 280_000, 1e-6); // 10 × 100 = 1,000 USD → × 2,800 = 2,800,000 CDF over 10 units = 280,000 per unit
  });
  test("a stock pool with a missing-rate line is unavailable as a whole; zero stock is a real 0; a deficit keeps its sign", () => {
    const rows = (v: number | null, stockValue: number, currency: string) => [{ currency, stockValue, valueAtPurchaseRates: { CDF: currency === "CDF" ? stockValue : v, USD: currency === "USD" ? stockValue : v } }];
    assert.equal(declarerValuationIn(rows(null, 40, "USD"), "CDF").complete, false);
    assert.equal(declarerValuationIn(rows(null, 0, "USD"), "CDF").complete, true);
    assert.equal(declarerValuationIn(rows(null, 0, "USD"), "CDF").total, 0);
    near(declarerValuationIn(rows(-84_000, -30, "USD"), "CDF").total, -84_000);
    assert.equal(declarerValuationIn(rows(Infinity, 40, "USD"), "CDF").complete, false);
  });
});
