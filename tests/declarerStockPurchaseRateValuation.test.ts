// 2026-10-19 "Declarer Stock valuation at the PURCHASE exchange rates" — real database, known values.
// One declarer, one product: two CDF purchases entered at different recorded rates, a voided CDF
// purchase (excluded), an approved dispatch (partial depletion), then a USD purchase of a second product.
// Every expected figure below is computed independently from the fixture's own numbers.
import { getActiveFinanceRate } from "../lib/rateResolution";
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../lib/db";
import { getDeclarerStockRows, getDeclarerStockByDeclarer } from "../lib/declarers";
import { money } from "../lib/format";
import { valuationCell } from "../lib/declarerStockCost";

let dbAvailable = false; let skipReason = "database not reachable";
const tag = `[test] prv ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
type Fx = { declarerId: string; supplierId: string; cementId: string; dieselId: string; purchaseIds: string[]; dispatchId: string };
let fx: Fx | null = null;
const RATE_A = 2_800, RATE_B = 3_000, RATE_U = 2_500;

before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skipReason = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { skipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; return; }
  dbAvailable = true;
  const supplier = await prisma.supplier.create({ data: { name: `${tag} supplier` } });
  const declarer = await prisma.declarer.create({ data: { name: `${tag} declarer` } });
  const cement = await prisma.product.create({ data: { name: `${tag} cement`, baseCost: 1, currency: "CDF", unit: "bags", status: "Active" } });
  const diesel = await prisma.product.create({ data: { name: `${tag} diesel`, baseCost: 1, currency: "USD", unit: "L", status: "Active" } });
  const buy = (date: string, currency: string, rate: number | null, lines: { productId: string; name: string; qty: number; unitCost: number; fee: number }[], voided = false) =>
    prisma.supplierPurchase.create({ data: { supplierId: supplier.id, declarerId: declarer.id, date: new Date(date), currency, exchangeRate: rate, totalAmount: lines.reduce((a, l) => a + l.qty * l.unitCost, 0), notes: tag, voidedAt: voided ? new Date() : null, voidReason: voided ? "test" : "", lines: { create: lines.map((l) => ({ productId: l.productId, productName: l.name, quantity: l.qty, unitCost: l.unitCost, lineTotal: l.qty * l.unitCost, declarationFee: l.fee })) } }, select: { id: true } });
  const pA = await buy("2026-09-01T00:00:00Z", "CDF", RATE_A, [{ productId: cement.id, name: cement.name, qty: 100, unitCost: 1_500, fee: 100 }]); // landed 1,600 × 100 = 160,000 FC @ 2,800
  const pB = await buy("2026-09-05T00:00:00Z", "CDF", RATE_B, [{ productId: cement.id, name: cement.name, qty: 50, unitCost: 1_800, fee: 0 }]);  // 90,000 FC @ 3,000
  const pV = await buy("2026-09-06T00:00:00Z", "CDF", 9_999, [{ productId: cement.id, name: cement.name, qty: 999, unitCost: 1, fee: 0 }], true); // VOIDED — must not count
  const pU = await buy("2026-09-07T00:00:00Z", "USD", RATE_U, [{ productId: diesel.id, name: diesel.name, qty: 40, unitCost: 1.5, fee: 0 }]);     // 60 $ @ 2,500
  // Approved dispatch of 30 cement (partial depletion) — Declarer Stock quantity = 150 − 30 = 120.
  const dispatch = await prisma.declarerDispatch.create({ data: { declarerId: declarer.id, date: new Date("2026-09-10T00:00:00Z"), status: "approved", lines: { create: [{ productId: cement.id, quantity: 30, unitCost: 1_666.67, currency: "CDF" }] } }, select: { id: true } });
  fx = { declarerId: declarer.id, supplierId: supplier.id, cementId: cement.id, dieselId: diesel.id, purchaseIds: [pA.id, pB.id, pV.id, pU.id], dispatchId: dispatch.id };
});
after(async () => {
  if (fx) {
    await prisma.declarerDispatchLine.deleteMany({ where: { dispatchId: fx.dispatchId } }); await prisma.declarerDispatch.deleteMany({ where: { id: fx.dispatchId } });
    await prisma.supplierPurchaseLine.deleteMany({ where: { purchaseId: { in: fx.purchaseIds } } }); await prisma.supplierPurchase.deleteMany({ where: { id: { in: fx.purchaseIds } } });
    await prisma.stockMovement.deleteMany({ where: { productId: { in: [fx.cementId, fx.dieselId] } } });
    await prisma.product.deleteMany({ where: { id: { in: [fx.cementId, fx.dieselId] } } });
    await prisma.declarer.deleteMany({ where: { id: fx.declarerId } }); await prisma.supplier.deleteMany({ where: { id: fx.supplierId } });
  }
  await prisma.$disconnect();
});

// Independent expectations — FIFO (2026-11-16): the 30 dispatched left the OLDEST layer (A: 100 @ 1,600 landed), so what remains is 70 from A + all 50 from B, each at its own cost and its own rate.
const layerA = { qty: 70, landed: 1_600 }, layerB = { qty: 50, landed: 1_800 };
const remaining = 120; // 150 purchased − 30 dispatched; the voided 999 never counted
const cementLandedValue = layerA.qty * layerA.landed + layerB.qty * layerB.landed; // 112,000 + 90,000 = 202,000 FC
const cementUnit = cementLandedValue / remaining; // 1,683.33 FC — the weighted equivalent of the REMAINING layers only
const cementUnitUsdAtPurchaseRates = (layerA.qty * layerA.landed / RATE_A + layerB.qty * layerB.landed / RATE_B) / remaining; // 40 + 30 = $70 in total, each layer at ITS rate

describe("purchase-rate valuation on persisted records", () => {
  test("FIFO layers (voided excluded, a partial dispatch uses the oldest layer first); the USD value of the CDF pool is quantity × per-purchase-rate weighted landed cost", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const rows = await getDeclarerStockRows(fx!.declarerId);
    const cement = rows.find((r) => r.productId === fx!.cementId)!;
    assert.ok(cement, "cement row present");
    assert.equal(cement.quantity, remaining, "150 purchased − 30 dispatched; the voided 999 never counted"); assert.deepEqual(cement.layers.map((l) => [l.remaining, l.landedUnitCost]), [[70, 1_600], [50, 1_800]], "FIFO: the oldest layer is partly used, the newer one untouched");
    assert.ok(Math.abs(cement.unitCost - cementUnit) < 1e-9); assert.equal(cement.currency, "CDF");
    assert.ok(Math.abs(cement.stockValue - 202_000) < 1e-6, "native value = 70 × 1,600 + 50 × 1,800 = 202,000 FC (not the 200,000 a pooled average would give)");
    assert.equal(cement.valueAtPurchaseRates.CDF, cement.stockValue, "exact in the pool currency");
    const expectedUsd = remaining * cementUnitUsdAtPurchaseRates; // 70 × 1,600 ÷ 2,800 + 50 × 1,800 ÷ 3,000 = 40 + 30 = $70
    assert.ok(Math.abs((cement.valueAtPurchaseRates.USD ?? NaN) - expectedUsd) < 1e-9, `USD at purchase rates: ${cement.valueAtPurchaseRates.USD} vs ${expectedUsd}`);
    assert.equal(money(cement.valueAtPurchaseRates.USD!, "USD"), "$70");
    // NOT what the company rate or any single purchase rate would give.
    assert.notEqual(cement.valueAtPurchaseRates.USD, cement.stockValue / RATE_A); assert.notEqual(cement.valueAtPurchaseRates.USD, cement.stockValue / RATE_B); assert.notEqual(cement.valueAtPurchaseRates.USD, cement.stockValue / 9_999);
  });
  test("a USD pool's CDF value multiplies by its purchase rate; the declarer's group valuation and cells follow in both currencies", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const rows = await getDeclarerStockRows(fx!.declarerId);
    const diesel = rows.find((r) => r.productId === fx!.dieselId)!;
    assert.deepEqual([diesel.quantity, diesel.currency, diesel.stockValue], [40, "USD", 60]);
    assert.equal(diesel.valueAtPurchaseRates.CDF, 60 * RATE_U, "60 $ × 2,500 = 150,000 FC at the purchase's own rate");
    const group = (await getDeclarerStockByDeclarer()).find((g) => g.declarerId === fx!.declarerId)!;
    assert.deepEqual([group.rows.length, group.totalQuantity], [2, 160]);
    const usd = group.valueIn.USD, cdf = group.valueIn.CDF;
    assert.ok(Math.abs(usd.total - (60 + remaining * cementUnitUsdAtPurchaseRates)) < 1e-9); assert.deepEqual([usd.complete, usd.nativeRows, usd.convertedRows], [true, 1, 1]);
    assert.equal(cdf.total, remaining * cementUnit + 150_000); assert.deepEqual([cdf.complete, cdf.convertedRows], [true, 1]);
    assert.equal(valuationCell(cdf, money).text, money(remaining * cementUnit + 150_000, "CDF"));
    assert.equal(valuationCell(cdf, money).note, `includes ${money(150_000, "CDF")} converted at the recorded purchase exchange rates`);
  });
  test("removing the recorded rate from ONE later purchase makes only that pool's other-currency value unavailable — the earlier purchase's own rate is never consulted for it, and the native value never moves", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const before = (await getDeclarerStockRows(fx!.declarerId)).find((r) => r.productId === fx!.cementId)!;
    await prisma.supplierPurchase.update({ where: { id: fx!.purchaseIds[1] }, data: { exchangeRate: null } }); // purchase B loses its rate
    try {
      const after = (await getDeclarerStockRows(fx!.declarerId)).find((r) => r.productId === fx!.cementId)!;
      assert.equal(after.stockValue, before.stockValue, "native CDF valuation unchanged");
      assert.equal(after.valueAtPurchaseRates.USD, null, "a pool line without a rate → unavailable, never A's rate stretched over B");
      const group = (await getDeclarerStockByDeclarer()).find((g) => g.declarerId === fx!.declarerId)!;
      // 2026-11-17: with an active Finance rate the rate-less pool is valued at it (estimated, flagged); with none it is unavailable. The row's own saved-rate value stays null either way.
      const fb = await getActiveFinanceRate();
      if (fb) assert.deepEqual([group.valueIn.USD.complete, group.valueIn.USD.unconvertibleRows, group.valueIn.USD.estimatedRows >= 1], [true, 0, true]);
      else assert.deepEqual([group.valueIn.USD.complete, group.valueIn.USD.unconvertibleRows, valuationCell(group.valueIn.USD, money).text], [false, 1, "—"]);
      assert.equal(group.valueIn.CDF.complete, true, "the CDF view is unaffected — the USD pool still has its own rate");
      // Changing B's rate to a new value re-expresses ONLY B's contribution.
      await prisma.supplierPurchase.update({ where: { id: fx!.purchaseIds[1] }, data: { exchangeRate: 3_500 } });
      const changed = (await getDeclarerStockRows(fx!.declarerId)).find((r) => r.productId === fx!.cementId)!;
      const expected = layerA.qty * layerA.landed / RATE_A + layerB.qty * layerB.landed / 3_500; // FIFO: the 70 left of layer A at its own 2,800, the 50 of layer B at its new 3,500
      assert.ok(Math.abs((changed.valueAtPurchaseRates.USD ?? NaN) - expected) < 1e-9, "A's remaining 112,000 / 2,800 is untouched; B now at 3,500");
    } finally {
      await prisma.supplierPurchase.update({ where: { id: fx!.purchaseIds[1] }, data: { exchangeRate: RATE_B } });
    }
  });
});
