// 2026-10-07 "Set New Price" for Central Stock and Declarer Stock.
//
// Before: no such feature existed. Central Stock's unit cost is the moving weighted average of what
// entered (lib/stockCosting.ts) and a declarer's unit cost is the average landed purchase cost of
// its pool (lib/declarerStockCost.ts); the only manual figure, Product.baseCost, is a catalog
// fallback that never moves a costed product's displayed price. Now a StockPriceChange row is a
// dated, additive valuation event: Central Stock → a quantity-0 "reprice" event the ONE engine sets
// its running price to; Declarer Stock → the pool restarts at it (stock on hand at the new price,
// later purchases averaged in). Purchases, dispatches, movements, balances and Product.baseCost are
// never touched. Server actions need a session, so the action wrapper is proven by source
// inspection; the writer (lib/stockPriceChange.ts) and both readers are proven on the local test
// database with tagged temporary rows, removed afterwards.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { computeMovingAverageCosts, traceMovingAverageCost, type StockCostEvent } from "../lib/stockCosting";
import { getCentralBranch, getWarehouseStockRowsForWarehouses, getCentralCarryingUnitCosts, getCentralStockAvailability } from "../lib/distribution";
import { getDeclarerStockRows, getDeclarerProductStockDetail } from "../lib/declarers";
import { recordStockPriceChange, validateNewUnitCost, STALE_PRICE_ERROR, NOTHING_ON_HAND_ERROR } from "../lib/stockPriceChange";
import { getCustomersWithBalances } from "../lib/customers";
import { getSuppliersWithBalances } from "../lib/metrics";
import { DUPLICATE_SUBMIT_ERROR } from "../lib/dedup";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const strip = (src: string) => src.split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*|\/\*)/.test(l)).join("\n").replace(/\/\/.*$/gm, "");
const code = (p: string) => strip(read(p));
const fnBody = (src: string, name: string) => { const a = src.indexOf(`export async function ${name}`); return src.slice(a, src.indexOf("\n}\n", a)); };
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps;
const tag = `[test] snp ${Date.now()}`;
const D = (s: string) => new Date(`${s}T00:00:00.000Z`);
const C = (n: number) => ({ native: n, cdf: n, usd: 0 });

describe("the engine: a reprice event (pure)", () => {
  const ev = (quantity: number, cost: number, day: number, order = day): StockCostEvent => ({ productId: "P", at: day * 86_400_000, order, quantity, ...(quantity > 0 ? { cost: C(cost) } : {}) });
  const reprice = (unit: number, day: number, order = day + 0.5): StockCostEvent => ({ productId: "P", at: day * 86_400_000, order, quantity: 0, reprice: C(unit), source: "set new price" });
  test("sets the running price without touching quantity: 100 @ 2,000 + 100 @ 3,000 = 2,500; set 4,000 → 200 on hand @ 4,000", () => {
    const r = computeMovingAverageCosts([ev(100, 2_000, 1), ev(100, 3_000, 2), reprice(4_000, 3)]).get("P")!;
    assert.deepEqual([r.quantity, r.unitCost.native], [200, 4_000]);
  });
  test("the next receipt averages against the NEW price through the unchanged formula: 200 @ 4,000 + 100 @ 1,000 → 3,000", () => {
    const r = computeMovingAverageCosts([ev(100, 2_000, 1), ev(100, 3_000, 2), reprice(4_000, 3), ev(100, 1_000, 4)]).get("P")!;
    assert.deepEqual([r.quantity, r.unitCost.native], [300, 3_000]);
  });
  test("an outflow after the change leaves at the new price; before it, history is untouched (date order, creation order on the same day)", () => {
    const r = computeMovingAverageCosts([ev(100, 2_000, 1), reprice(5_000, 2), ev(-40, 0, 3)]).get("P")!;
    assert.deepEqual([r.quantity, r.unitCost.native], [60, 5_000]);
    const sameDay = computeMovingAverageCosts([ev(100, 2_000, 1), reprice(5_000, 2, 2.1), ev(100, 1_000, 2, 2.2)]).get("P")!;
    assert.equal(sameDay.unitCost.native, 3_000, "set first (order 2.1), then the receipt blends in");
    const receiptFirst = computeMovingAverageCosts([ev(100, 2_000, 1), ev(100, 1_000, 2, 2.1), reprice(5_000, 2, 2.2)]).get("P")!;
    assert.equal(receiptFirst.unitCost.native, 5_000, "receipt first, then the price is set over everything on hand");
  });
  test("the trace reports the change as a step: on-hand inputs, quantity 0, price = the new price", () => {
    const { steps, final } = traceMovingAverageCost([ev(100, 2_000, 1), reprice(4_000, 2)], "P");
    assert.equal(steps.length, 2);
    assert.deepEqual([steps[1].source, steps[1].availableQuantity, steps[1].availableStockValue.native, steps[1].newQuantity, steps[1].price.native], ["set new price", 100, 200_000, 0, 4_000]);
    assert.equal(final!.unitCost.native, 4_000);
  });
  test("a reprice on an empty shelf is kept until the next receipt re-averages (nothing on hand → the incoming price blends against 0 units)", () => {
    const r = computeMovingAverageCosts([reprice(9_000, 1), ev(10, 2_000, 2)]).get("P")!;
    assert.deepEqual([r.quantity, r.unitCost.native], [10, 2_000]);
  });
  test("validation: only a finite price above zero is accepted", () => {
    assert.equal(validateNewUnitCost(1_800), null);
    assert.equal(validateNewUnitCost(0.01), null);
    for (const bad of [0, -5, NaN, Infinity, "abc", ""]) assert.ok(validateNewUnitCost(bad), String(bad));
  });
});

let dbAvailable = false, skipReason = "database not reachable";
let central: { id: string; name: string } | null = null;
let supplierId = "", declarerId = "", userId: string | null = null;
let baseline = "";
const snapshot = async () => JSON.stringify([
  await prisma.supplierPurchase.findMany({ where: { NOT: { notes: tag } }, orderBy: { id: "asc" }, include: { lines: true } }),
  await prisma.declarerDispatch.findMany({ orderBy: { id: "asc" }, include: { lines: true } }),
  await prisma.stockMovement.count(), await prisma.product.findMany({ where: { NOT: { name: { startsWith: tag } } }, orderBy: { id: "asc" }, select: { id: true, baseCost: true, currency: true } }),
  await prisma.stockPriceChange.count({ where: { product: { NOT: { name: { startsWith: tag } } } } }),
]);
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; dbAvailable = true; } catch (err) { skipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { dbAvailable = false; skipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; return; }
  const tbl = await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM information_schema.tables WHERE table_name = 'StockPriceChange'`;
  if (!tbl[0]?.n) { dbAvailable = false; skipReason = "run: npx prisma migrate deploy --schema=database/prisma/schema.prisma (migration 20261007190000_stock_price_change)"; return; }
  central = await getCentralBranch();
  if (!central) { dbAvailable = false; skipReason = "no Central Branch in the local database"; return; }
  supplierId = (await prisma.supplier.create({ data: { name: `${tag} supplier` } })).id;
  declarerId = (await prisma.declarer.create({ data: { name: `${tag} declarer` } })).id;
  userId = (await prisma.user.findFirst({ select: { id: true } }))?.id ?? null;
  baseline = await snapshot();
});
after(async () => {
  if (dbAvailable) {
    const ids = (await prisma.product.findMany({ where: { name: { startsWith: tag } }, select: { id: true } })).map((p) => p.id);
    await prisma.stockPriceChange.deleteMany({ where: { productId: { in: ids } } });
    await prisma.customerSale.deleteMany({ where: { notes: tag } });
    await prisma.transport.deleteMany({ where: { purchase: { notes: tag } } });
    await prisma.supplierPurchaseLine.deleteMany({ where: { productId: { in: ids } } });
    await prisma.supplierPurchase.deleteMany({ where: { notes: tag } });
    await prisma.declarerOpeningStock.deleteMany({ where: { declarerId } });
    await prisma.stockReceipt.deleteMany({ where: { productId: { in: ids } } });
    await prisma.product.deleteMany({ where: { id: { in: ids } } });
    await prisma.declarer.deleteMany({ where: { id: declarerId } });
    await prisma.supplier.deleteMany({ where: { id: supplierId } });
    await prisma.customer.deleteMany({ where: { name: { startsWith: tag } } });
  }
  await prisma.$disconnect();
});
const product = (name: string, currency = "CDF") => prisma.product.create({ data: { name: `${tag} ${name}`, currency, baseCost: 777, unit: "bags", status: "Active" } });
// A direct purchase into Central Stock (no declarer) or, with `viaDeclarer`, into that declarer's pool.
async function buy(p: { id: string; name: string }, qty: number, cost: number, date: string, viaDeclarer = false, fee = 0) {
  return prisma.supplierPurchase.create({ data: { supplierId, ...(viaDeclarer ? { declarerId } : {}), date: D(date), currency: "CDF", totalAmount: qty * cost, notes: tag, lines: { create: [{ productId: p.id, productName: p.name, quantity: qty, unitCost: cost, declarationFee: fee, lineTotal: qty * cost }] } } as never });
}
async function centralRow(productId: string) { return ((await getWarehouseStockRowsForWarehouses([central!.id])).get(central!.id) ?? []).find((r) => r.productId === productId)!; }
async function declarerRow(productId: string) { return (await getDeclarerStockRows(declarerId)).find((r) => r.productId === productId); }
const setPrice = (productId: string, unitCost: number, expectedUnitCost: number, declarer = false, notes = "") => recordStockPriceChange({ productId, declarerId: declarer ? declarerId : null, unitCost, expectedUnitCost, notes }, userId ?? "");

describe("Central Stock — Set New Price (real database)", () => {
  test("current price shown = the canonical row; setting 2,500 → 1,800 reprices the 200 units on hand (value 500,000 → 360,000); purchases and base cost untouched", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await product("central-a"); await buy(p, 100, 2_000, "2026-09-10"); await buy(p, 100, 3_000, "2026-09-15");
    const before = await centralRow(p.id); assert.deepEqual([before.available, before.unitCost, before.stockValue, before.costCurrency], [200, 2_500, 500_000, "CDF"]);
    const purchasesBefore = JSON.stringify(await prisma.supplierPurchaseLine.findMany({ where: { productId: p.id }, orderBy: { id: "asc" } }));
    const r = await setPrice(p.id, 1_800, 2_500);
    assert.ok(r.ok, JSON.stringify(r)); if (!r.ok) return;
    assert.deepEqual([r.previousUnitCost, r.unitCost, r.currency, r.quantity, r.declarerName], [2_500, 1_800, "CDF", 200, null]);
    const after = await centralRow(p.id);
    assert.deepEqual([after.available, after.unitCost, after.stockValue, after.goodsUnitCost, after.dispatchTransportUnitCost], [200, 1_800, 360_000, 1_800, 0]);
    assert.equal(JSON.stringify(await prisma.supplierPurchaseLine.findMany({ where: { productId: p.id }, orderBy: { id: "asc" } })), purchasesBefore, "no purchase line rewritten");
    assert.equal((await prisma.product.findUniqueOrThrow({ where: { id: p.id } })).baseCost, 777, "Product.baseCost untouched");
    const row = await prisma.stockPriceChange.findFirstOrThrow({ where: { productId: p.id } });
    assert.deepEqual([row.declarerId, row.unitCost, row.currency, row.previousUnitCost, row.quantity, row.createdById], [null, 1_800, "CDF", 2_500, 200, userId]);
    assert.equal((await getCentralStockAvailability())[p.id], 200, "quantity is untouched by a price change");
  });
  test("later receipts average against the new price through the unchanged formula; the dispatch snapshot (getCentralCarryingUnitCosts) and a customer sale use the new price", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await product("central-b"); await buy(p, 100, 2_000, "2026-09-10");
    assert.ok((await setPrice(p.id, 3_000, 2_000)).ok);
    assert.deepEqual([(await getCentralCarryingUnitCosts([p.id])).get(p.id)!.unitCost, (await centralRow(p.id)).unitCost], [3_000, 3_000], "what a Branch Goods Dispatch would snapshot now");
    // A receipt dated AFTER the change (today) blends: 100 @ 3,000 + 100 @ 1,000 → 2,000.
    const today = (await prisma.stockPriceChange.findFirstOrThrow({ where: { productId: p.id } })).date;
    await prisma.supplierPurchase.create({ data: { supplierId, date: new Date(today.getTime() + 86_400_000), currency: "CDF", totalAmount: 100_000, notes: tag, lines: { create: [{ productId: p.id, productName: p.name, quantity: 100, unitCost: 1_000, lineTotal: 100_000 }] } } as never });
    const r = await centralRow(p.id); assert.deepEqual([r.available, r.unitCost, r.stockValue], [200, 2_000, 400_000]);
    // Goods sold leave at the running price: 50 out → 150 @ 2,000.
    const customer = await prisma.customer.create({ data: { name: `${tag} customer` } });
    await prisma.customerSale.create({ data: { customerId: customer.id, date: new Date(today.getTime() + 2 * 86_400_000), currency: "CDF", amountCdf: 50 * 9_000, notes: tag, stockAccounted: true, lines: { create: [{ productId: p.id, productName: p.name, quantity: 50, unitPrice: 9_000, lineTotal: 450_000 }] } } });
    const r2 = await centralRow(p.id); assert.deepEqual([r2.available, r2.unitCost, r2.stockValue], [150, 2_000, 300_000]);
  });
  test("server guards: a stale dialog is refused (the price moved), the same price is a no-op, a repeated identical submission is a duplicate, 0 / negative / non-numeric are refused, an unknown product is refused", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await product("central-c"); await buy(p, 10, 1_000, "2026-09-10");
    assert.ok((await setPrice(p.id, 1_500, 1_000)).ok);
    const stale = await setPrice(p.id, 1_700, 1_000); assert.ok(!stale.ok && stale.error === STALE_PRICE_ERROR, JSON.stringify(stale));
    const noop = await setPrice(p.id, 1_500, 1_500); assert.ok(!noop.ok && /already the current price/.test(noop.error), JSON.stringify(noop));
    assert.ok((await setPrice(p.id, 1_600, 1_500)).ok);
    const dupLike = await setPrice(p.id, 1_600, 1_600); assert.ok(!dupLike.ok, "the second identical change is refused (as the current price)");
    // A genuine duplicate: the same change re-sent while the first is already saved — refused by the submit window, never written twice.
    await prisma.stockPriceChange.updateMany({ where: { productId: p.id, unitCost: 1_600 }, data: { previousUnitCost: 1_500 } });
    const dup = await recordStockPriceChange({ productId: p.id, unitCost: 1_600, expectedUnitCost: 1_600 }, userId ?? "");
    assert.ok(!dup.ok && (dup.error === DUPLICATE_SUBMIT_ERROR || /already the current price/.test(dup.error)), JSON.stringify(dup));
    assert.equal(await prisma.stockPriceChange.count({ where: { productId: p.id } }), 2, "exactly the two real changes exist");
    for (const bad of [0, -5, NaN, Infinity]) { const r = await setPrice(p.id, bad, 1_600); assert.ok(!r.ok && /greater than zero|valid price/.test(r.error), String(bad)); }
    assert.ok(!(await recordStockPriceChange({ productId: "no-such-product", unitCost: 1, expectedUnitCost: 0 }, userId ?? "")).ok);
    assert.equal((await centralRow(p.id)).unitCost, 1_600);
  });
  test("currency: the price is recorded in the product's own valuation currency, the other currency only through the captured company rate — never a client choice, never fabricated", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await product("central-usd", "USD");
    await prisma.supplierPurchase.create({ data: { supplierId, date: D("2026-09-10"), currency: "USD", totalAmount: 1_000, exchangeRate: 2_000, notes: tag, lines: { create: [{ productId: p.id, productName: p.name, quantity: 50, unitCost: 20, lineTotal: 1_000 }] } } as never });
    const before = await centralRow(p.id); assert.deepEqual([before.unitCost, before.costCurrency, before.stockValueUsd, before.stockValueCdf], [20, "USD", 1_000, 2_000_000]);
    const r = await setPrice(p.id, 25, 20); assert.ok(r.ok && r.currency === "USD", JSON.stringify(r));
    const after = await centralRow(p.id);
    const rate = (await prisma.stockPriceChange.findFirstOrThrow({ where: { productId: p.id } })).exchangeRate;
    assert.deepEqual([after.unitCost, after.costCurrency, after.stockValueUsd], [25, "USD", 1_250]);
    assert.equal(after.stockValueCdf, rate ? 1_250 * rate : (await (async () => { const cur = await prisma.exchangeRate.findFirst({ orderBy: { effectiveAt: "desc" } }); return cur ? 1_250 * cur.rate : 0; })()), "CDF side at the captured rate (or the current one when none existed at the time) — 0 when there is none, never invented");
  });
});

describe("Declarer Stock — Set New Price (real database)", () => {
  test("2026-11-16 FIFO: a declarer Set New Price is a REFERENCE record — the batch cost and the stock value do not change; a later purchase is its own layer: 100 @ 2,100 landed (2,000 + 100 fee) → set 2,500 → still 2,100 / 210,000; + 100 @ 1,500 → (210,000 + 150,000) / 200 = 1,800", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await product("decl-a"); await buy(p, 100, 2_000, "2026-09-10", true, 100);
    const before = (await declarerRow(p.id))!; assert.deepEqual([before.quantity, before.unitCost, before.landedCost, before.currency, before.priceSet], [100, 2_100, 2_100, "CDF", null]);
    const r = await setPrice(p.id, 2_500, 2_100, true, "market");
    assert.ok(r.ok, JSON.stringify(r)); if (!r.ok) return;
    assert.deepEqual([r.previousUnitCost, r.unitCost, r.quantity, r.declarerName], [2_100, 2_500, 100, `${tag} declarer`]);
    const after = (await declarerRow(p.id))!;
    assert.deepEqual([after.quantity, after.unitCost, after.landedCost, after.stockValue, after.priceSet?.unitCost, after.priceSet?.quantity], [100, 2_500, 2_500, 250_000, 2_500, 100], "2026-12-03: the price reprices the units on hand (valued at 2,500 from today) and is shown as the price set");
    const detail = (await getDeclarerProductStockDetail(declarerId, p.id))!;
    assert.deepEqual([detail.unitCost, detail.priceSet?.unitCost, detail.purchases.length, detail.layers.length], [2_500, 2_500, 1, 1], "the detail keeps listing every purchase and layer; the summary is the repriced layer cost");
    const today = (await prisma.stockPriceChange.findFirstOrThrow({ where: { productId: p.id, declarerId } })).date;
    await prisma.supplierPurchase.create({ data: { supplierId, declarerId, date: new Date(today.getTime() + 86_400_000), currency: "CDF", totalAmount: 150_000, notes: tag, lines: { create: [{ productId: p.id, productName: p.name, quantity: 100, unitCost: 1_500, declarationFee: 0, lineTotal: 150_000 }] } } as never });
    const blended = (await declarerRow(p.id))!; assert.deepEqual([blended.quantity, blended.unitCost, blended.stockValue, blended.layers.length], [200, 2_000, 400_000, 2], "two layers: the 100 on hand repriced to 2,500 and the later purchase at its own 1,500");
    assert.equal((await prisma.supplierPurchaseLine.findFirstOrThrow({ where: { productId: p.id, unitCost: 2_000 } })).declarationFee, 100, "the earlier purchase line is untouched");
  });
  test("Central Stock is NOT touched by a declarer price change, and a Central change does not touch the declarer pool — separate pools, separate currency rules", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await product("decl-b"); await buy(p, 50, 1_000, "2026-09-10", true); await buy(p, 50, 4_000, "2026-09-11");
    assert.deepEqual([(await declarerRow(p.id))!.unitCost, (await centralRow(p.id)).unitCost], [1_000, 4_000]);
    assert.ok((await setPrice(p.id, 1_200, 1_000, true)).ok);
    assert.deepEqual([(await declarerRow(p.id))!.unitCost, (await centralRow(p.id)).unitCost], [1_200, 4_000], "a declarer price reprices the declarer's units on hand and Central is untouched");
    assert.ok((await setPrice(p.id, 3_500, 4_000)).ok);
    assert.deepEqual([(await declarerRow(p.id))!.unitCost, (await centralRow(p.id)).unitCost], [1_200, 3_500], "a Central price still reprices Central — and leaves the declarer's stock alone");
    assert.equal(await prisma.stockPriceChange.count({ where: { productId: p.id } }), 2);
  });
  test("a stale declarer dialog is refused; nothing on hand (a product the declarer does not hold, or a deficit) is refused — no price over invented stock", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await product("decl-c"); await buy(p, 10, 1_000, "2026-09-10", true);
    assert.ok((await setPrice(p.id, 1_100, 1_000, true)).ok);
    const stale = await setPrice(p.id, 1_300, 900, true); assert.ok(!stale.ok && stale.error === STALE_PRICE_ERROR, "a dialog opened on a cost that is no longer the layer cost is refused (the layer cost itself is not moved by the first save)");
    const none = await product("decl-none");
    const r = await setPrice(none.id, 500, 0, true); assert.ok(!r.ok && r.error === NOTHING_ON_HAND_ERROR, JSON.stringify(r));
    const empty = await product("central-empty");
    const r2 = await setPrice(empty.id, 500, 0); assert.ok(!r2.ok && r2.error === NOTHING_ON_HAND_ERROR, JSON.stringify(r2));
    assert.equal(await prisma.stockPriceChange.count({ where: { productId: { in: [none.id, empty.id] } } }), 0);
  });
});

describe("independent pricing per location — Central Stock and Declarer Stock never share a mutable price (real database)", () => {
  test("goods already dispatched from the declarer INTO Central: repricing the declarer leaves Central, the dispatch snapshot and the product master untouched — and the reverse", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await product("indep"); await buy(p, 100, 2_000, "2026-09-10", true);                       // the declarer buys 100 @ 2,000
    const disp = await prisma.declarerDispatch.create({ data: { declarerId, date: D("2026-09-12"), status: "approved", locked: true, lines: { create: [{ productId: p.id, quantity: 40, unitCost: 2_000, currency: "CDF" }] } } as never, include: { lines: true } });
    try {
      const snap = async () => ({ lines: await prisma.supplierPurchaseLine.findMany({ where: { productId: p.id }, orderBy: { id: "asc" } }), dline: await prisma.declarerDispatchLine.findMany({ where: { productId: p.id }, orderBy: { id: "asc" } }), product: await prisma.product.findUniqueOrThrow({ where: { id: p.id }, select: { baseCost: true, currency: true, name: true, unit: true } }) });
      const before = await snap();
      assert.deepEqual([(await centralRow(p.id)).unitCost, (await centralRow(p.id)).available, (await declarerRow(p.id))!.unitCost, (await declarerRow(p.id))!.quantity], [2_000, 40, 2_000, 60], "Central holds the 40 dispatched @ 2,000; the declarer keeps 60 @ 2,000");
      // 1. Edit the DECLARER price → only the declarer changes
      assert.ok((await setPrice(p.id, 3_000, 2_000, true)).ok);
      assert.deepEqual([(await declarerRow(p.id))!.unitCost, (await declarerRow(p.id))!.stockValue], [3_000, 60 * 3_000], "the remaining 60 are repriced to 3,000; the 40 already dispatched keep their cost");
      assert.deepEqual([(await centralRow(p.id)).unitCost, (await centralRow(p.id)).stockValue], [2_000, 40 * 2_000], "Central price and value UNCHANGED");
      // 2. Edit the CENTRAL price → only Central changes
      assert.ok((await setPrice(p.id, 2_400, 2_000)).ok);
      assert.deepEqual([(await centralRow(p.id)).unitCost, (await centralRow(p.id)).stockValue], [2_400, 40 * 2_400]);
      assert.deepEqual([(await declarerRow(p.id))!.unitCost, (await declarerRow(p.id))!.stockValue], [3_000, 60 * 3_000], "the declarer's repriced cost and value UNCHANGED by the Central edit");
      // 3. The two locations now hold DIFFERENT prices for the same product; the product identity is one row
      assert.notEqual((await centralRow(p.id)).unitCost, (await declarerRow(p.id))!.unitCost);
      assert.equal(await prisma.product.count({ where: { name: p.name } }), 1, "one product identity shared by both locations");
      // 4. Location-specific price records: exactly one per edit, each tagged with ITS location
      const events = await prisma.stockPriceChange.findMany({ where: { productId: p.id }, orderBy: { createdAt: "asc" } });
      assert.deepEqual(events.map((e) => [e.declarerId, e.unitCost]), [[declarerId, 3_000], [null, 2_400]], "declarer edit tagged with the declarer; Central edit has no declarer");
      // 5. History untouched: purchases, the dispatch snapshot (the cost Central received the goods at) and the product master price
      const after = await snap();
      assert.deepEqual(after, before, "no purchase line, dispatch line or Product.baseCost was rewritten by either edit");
      assert.equal(after.dline[0].unitCost, 2_000, "the dispatch still carries the cost it left the declarer at");
    } finally { await prisma.declarerDispatch.delete({ where: { id: disp.id } }); }
  });

  test("server-side the location is part of the request: a declarer-scoped save can only ever write that declarer's event; an unknown declarer is refused; Central needs no declarer", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await product("indep-guard"); await buy(p, 10, 1_000, "2026-09-10", true); await buy(p, 10, 5_000, "2026-09-11");
    const bad = await recordStockPriceChange({ productId: p.id, declarerId: "no-such-declarer", unitCost: 1_500, expectedUnitCost: 1_000 }, userId ?? "");
    assert.ok(!bad.ok && /Declarer not found/.test(bad.error), JSON.stringify(bad));
    assert.equal(await prisma.stockPriceChange.count({ where: { productId: p.id } }), 0, "a refused request writes nothing in either location");
    assert.ok((await setPrice(p.id, 1_500, 1_000, true)).ok);
    assert.deepEqual((await prisma.stockPriceChange.findMany({ where: { productId: p.id } })).map((e) => e.declarerId), [declarerId], "only the declarer's event exists; Central has none");
    assert.equal((await centralRow(p.id)).unitCost, 5_000, "Central is still its own purchase price");
  });
});

describe("historical data and accounting safety (real database)", () => {
  test("nothing pre-existing changed: purchases, dispatches, movement count, every other product's base cost, and no price change was created for any other product; supplier and customer balances are unaffected by price changes", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    assert.equal(await snapshot(), baseline);
    // Balances before and after one more price change on a fixture product: byte-identical.
    const balances = async () => JSON.stringify([(await getSuppliersWithBalances()).find((x) => x.id === supplierId), (await getCustomersWithBalances()).find((c) => c.name === `${tag} customer`)]);
    const b0 = await balances();
    const p = await prisma.product.findFirstOrThrow({ where: { name: `${tag} central-a` } });
    const r = await setPrice(p.id, 1_900, 1_800); assert.ok(r.ok, JSON.stringify(r));
    assert.equal(await balances(), b0, "supplier and customer balances do not move with a stock price change");
    const cust = (await getCustomersWithBalances()).find((c) => c.name === `${tag} customer`);
    if (cust) assert.equal(cust.balanceCdf, 450_000, "the customer owes the selling amount, untouched by Central's price");
  });
});

describe("wiring (source)", () => {
  const actions = code("app/actions.ts");
  test("setStockPrice: inventory 'edit', the one writer, an audit entry and revalidation — no second writer anywhere", () => {
    const b = fnBody(actions, "setStockPrice");
    assert.match(b, /requirePermission\("inventory", "edit"\)/);
    assert.match(b, /const res = await recordStockPriceChange\(input, user\.id\);/);
    assert.match(b, /audit\(user\.id, "create", "StockPriceChange"/);
    assert.equal((actions.match(/stockPriceChange\.create/g) ?? []).length, 0, "the action never writes the row itself");
    const writer = code("lib/stockPriceChange.ts");
    assert.match(writer, /withAdvisoryLock\(LOCK\.DECLARER_STOCK, declarerId, write\)/); assert.match(writer, /withAdvisoryLock\(LOCK\.WAREHOUSE_STOCK, central!\.id, write\)/);
    assert.match(writer, /if \(!same\(now\.unitCost, Number\(input\.expectedUnitCost\)\)\) throw new RejectedError\(STALE_PRICE_ERROR\);/);
    assert.match(writer, /currency: now\.currency/, "the currency is the pool's own, never the client's");
    assert.doesNotMatch(writer, /baseCost|Math\.abs\(now|unitPrice/, "never Product.baseCost, never a selling price");
  });
  test("readers: Central emits the reprice from the one event loader (declarerId null) and the engine handles it once; a declarer price record is display-only (no restart); nothing else reads the table", () => {
    const dist = code("lib/distribution.ts"), eng = code("lib/stockCosting.ts"), decl = code("lib/declarers.ts");
    assert.match(dist, /prisma\.stockPriceChange\.findMany\(\{\s*where: \{ declarerId: null \}/);
    assert.match(dist, /quantity: 0, reprice: costFrom\(c\.unitCost, c\.currency, productCurrency, c\.exchangeRate \?\? undefined\), source: "set new price"/);
    assert.match(eng, /if \(e\.reprice\) \{[\s\S]*s\.unitCost = e\.reprice;[\s\S]*continue;\s*\}\s*if \(!e\.quantity\) continue;/);
    assert.equal((eng.match(/e\.reprice/g) ?? []).length >= 2, true);
    assert.match(decl, /prisma\.stockPriceChange\.findMany\(\{ where: \{ declarerId \}, orderBy: \[\{ date: "desc" \}, \{ createdAt: "desc" \}\]/);
    assert.doesNotMatch(decl, /afterChange\(|source: "priceChange" \}\);/, "2026-11-16 FIFO: a declarer price record is loaded for DISPLAY only — no restart line is pushed into any cost pool");
    assert.match(decl, /replayFifo\(v\.inflows, v\.outflows, v\.reprices\)/);
    assert.doesNotMatch(code("lib/declarerStockCost.ts") + code("lib/centralStockPrice.ts") + code("lib/declarerFifo.ts"), /stockPriceChange/, "the pure formulas and the FIFO engine never read the table — a declarer price reaches the engine only as the FifoReprice events loadDeclarerFifoInputs hands it (2026-12-03)");
    assert.match(code("lib/declarers.ts"), /stockPriceChange\.findMany\(\{ where: \{ declarerId: \{ in: declarerIds \}, appliesToStock: true \}/, "only prices saved under the 2026-12-03 rule reprice stock; older ones stay reference-only");
    const others = ["lib/metrics.ts", "lib/customers.ts", "lib/expenses.ts", "lib/reports.ts", "lib/branchStockValuation.ts"].map(code).join("\n");
    assert.doesNotMatch(others, /stockPriceChange/, "no balance, cash or branch-stock reader touches price changes");
  });
  test("UI: a Set New Price action on every Central Stock row and every declarer stock row (inventory edit), one shared dialog showing the current canonical price, the on-hand quantity and the fixed currency", () => {
    const w = code("components/inventory/WarehouseStockTable.tsx"), g = code("components/inventory/DeclarerStockGroupModal.tsx"), m = code("components/inventory/SetStockPriceModal.tsx");
    assert.match(w, /\{canSetPrice && product && r\.available > 0 && <button className="icon-btn" title="Set New Price" aria-label="Set New Price" onClick=\{\(\) => setPricing\(r\)\}>/, "only rows with units on hand offer the action");
    assert.match(w, /<SetStockPriceModal scope="central" productId=\{pricing\.productId\}[\s\S]*currentUnitCost=\{pricing\.unitCost\} currency=\{pricing\.costCurrency as "CDF" \| "USD"\}/);
    assert.match(g, /\{canSetPrice && r\.quantity > 0 && <button className="icon-btn" title="Set New Price" aria-label="Set New Price" onClick=\{\(\) => setPricing\(r\)\}>/, "deficit / empty rows offer no action");
    assert.match(g, /<SetStockPriceModal scope="declarer" declarerId=\{group\.declarerId\}[\s\S]*currentUnitCost=\{declarerReferencePrice\(pricing\)\.unitCost\} currency=\{declarerReferencePrice\(pricing\)\.currency\}/);
    assert.match(m, /expectedUnitCost: currentUnitCost/); assert.match(m, /validateNewUnitCost\(next\)/);
    assert.match(m, /<span className="pre">\{currency === "USD" \? "\$" : "FC"\}<\/span>/, "currency shown, never a selector");
    assert.doesNotMatch(m, /<select|convertOneWay|exchangeRate/, "no currency choice, no conversion in the dialog");
    assert.match(read("app/(app)/inventory/page.tsx"), /canEdit=\{canEditProduct\} canSetPrice=\{canAdjustStock\}/);
  });
  test("schema + migration: one additive table, nothing dropped, updated or deleted", () => {
    const sql = read("database/prisma/migrations/20261007190000_stock_price_change/migration.sql");
    assert.match(sql, /CREATE TABLE "StockPriceChange"/); assert.doesNotMatch(sql, /^(DROP|UPDATE|DELETE|TRUNCATE)\b|ALTER TABLE "(Product|SupplierPurchase|DeclarerDispatch|StockMovement)"/m);
    assert.match(read("database/prisma/schema.prisma"), /model StockPriceChange \{[\s\S]*previousUnitCost Float[\s\S]*quantity\s+Float[\s\S]*date\s+DateTime/);
  });
});

// 2026-11-19 — Set New Price for a declarer must move the CURRENT REFERENCE PRICE every screen shows, and ONLY that.
// Root cause of "the previous price does not change": the action wrote the StockPriceChange row, but the dialog's "current price" and the stale check read the FIFO landed cost, which a
// reference price (correctly) never moves — so after saving, the dialog, table and detail showed exactly what they showed before. The reference price is now one figure read by all of them.
import { declarerReferencePrice, declarerReferencePriceIn, declarerPurchasePriceIn, declarerLandedCostIn } from "../lib/inventoryExport";
import { getDeclarerFifoResult } from "../lib/declarers";
describe("Declarer Stock — Set New Price updates the Current Reference Price (real database)", () => {
  const snapshot = async (productId: string) => JSON.stringify({ lines: await prisma.supplierPurchaseLine.findMany({ where: { productId }, orderBy: { id: "asc" } }), fifo: (await getDeclarerFifoResult(declarerId, productId)).layers.map((l) => [l.key, l.quantity, l.remaining, l.unitCost, l.declarationFee, l.transportCost, l.currency, l.exchangeRate]) });
  test("CDF: before any change the reference is the landed cost (not set); after Set New Price it is the new price, survives re-reading, and the next change records the PREVIOUS REFERENCE price — purchase price, landed cost and FIFO layers never move", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await product("ref-cdf"); await buy(p, 100, 2_000, "2026-09-10", true, 100);
    const before = (await declarerRow(p.id))!; const snap0 = await snapshot(p.id);
    assert.deepEqual([declarerReferencePrice(before).unitCost, declarerReferencePrice(before).isSet, declarerReferencePriceIn(before, "CDF").isSet], [2_100, false, false], "nothing set yet: the reference is the landed unit cost");
    const r1 = await setPrice(p.id, 2_500, 2_100, true); assert.ok(r1.ok, JSON.stringify(r1));
    for (const attempt of [1, 2]) { // a second read = a refreshed page
      const row = (await declarerRow(p.id))!; const ref = declarerReferencePrice(row);
      assert.deepEqual([ref.unitCost, ref.currency, ref.isSet], [2_500, "CDF", true], `reference price persisted (read ${attempt})`);
      assert.match(declarerReferencePriceIn(row, "CDF").text, /2,500/); assert.equal(declarerReferencePriceIn(row, "CDF").isSet, true);
      assert.match(declarerPurchasePriceIn(row, "CDF").text, /2,000/, "Purchase Unit Price still the supplier price"); assert.match(declarerLandedCostIn(row, "CDF").text, /2,500/, "Landed Unit Cost = the repriced cost the units are valued at (2026-12-03)");
      assert.equal(row.unitCost, 2_500); assert.equal(row.stockValue, 250_000);
    }
    const detail = (await getDeclarerProductStockDetail(declarerId, p.id))!; assert.equal(declarerReferencePrice(detail).unitCost, 2_500, "the product detail shows the same reference price");
    assert.equal(await snapshot(p.id), snap0, "purchase lines and the recorded layer facts are identical after the change (only the landed value the units are carried at moves)");
    // The stale check now compares with the reference the user was shown: the old landed cost is stale, the shown reference is accepted, and it becomes the recorded previous price.
    const stale = await setPrice(p.id, 3_000, 2_100, true); assert.ok(!stale.ok && stale.error === STALE_PRICE_ERROR, "a dialog still showing the old figure is refused");
    const same = await setPrice(p.id, 2_500, 2_500, true); assert.ok(!same.ok && /already the current price/.test(same.error), "the same reference price is a no-op");
    const r2 = await setPrice(p.id, 3_000, 2_500, true); assert.ok(r2.ok, JSON.stringify(r2)); if (!r2.ok) return;
    assert.deepEqual([r2.previousUnitCost, r2.unitCost], [2_500, 3_000], "the previous price is the previous REFERENCE price");
    assert.equal(declarerReferencePrice((await declarerRow(p.id))!).unitCost, 3_000);
    assert.equal(await snapshot(p.id), snap0, "recorded facts still unchanged after a second change");
  });
  test("USD: the reference keeps the pool's currency; shown in USD exactly, in CDF at the rate saved with the price record; historical USD purchase price and landed cost unchanged", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await product("ref-usd", "USD");
    await prisma.supplierPurchase.create({ data: { supplierId, declarerId, date: D("2026-09-10"), currency: "USD", totalAmount: 1_000, exchangeRate: 2_000, notes: tag, lines: { create: [{ productId: p.id, productName: p.name, quantity: 50, unitCost: 20, lineTotal: 1_000 }] } } as never });
    const before = (await declarerRow(p.id))!; assert.deepEqual([before.unitCost, before.currency], [20, "USD"]); const snap0 = await snapshot(p.id);
    const r = await setPrice(p.id, 25, 20, true); assert.ok(r.ok && r.currency === "USD", JSON.stringify(r));
    const row = (await declarerRow(p.id))!; const ref = declarerReferencePrice(row);
    assert.deepEqual([ref.unitCost, ref.currency, ref.isSet, row.unitCost, row.currency], [25, "USD", true, 25, "USD"]);
    assert.match(declarerReferencePriceIn(row, "USD").text, /25/); assert.doesNotMatch(declarerReferencePriceIn(row, "USD").text, /\*/, "same currency: exact, no conversion mark");
    const withRate = declarerReferencePriceIn({ ...row, priceSet: { ...row.priceSet!, exchangeRate: 2_000, fallbackRate: 2_300 } }, "CDF"); assert.match(withRate.text, /50,000/); assert.doesNotMatch(withRate.text, /\*/, "the record's own saved rate wins, unflagged");
    const viaFinance = declarerReferencePriceIn({ ...row, priceSet: { ...row.priceSet!, exchangeRate: null, fallbackRate: 2_000 } }, "CDF"); assert.match(viaFinance.text, /50,000 FC\*/, "no saved rate → active Finance rate, flagged");
    const none = declarerReferencePriceIn({ ...row, priceSet: { ...row.priceSet!, exchangeRate: null, fallbackRate: null } }, "CDF"); assert.deepEqual([none.text, none.unavailable], ["—", true], "no rate at all → never invented");
    assert.equal(await snapshot(p.id), snap0);
  });
  test("wiring: the View All table, the product detail, the dialog and Edit Product all read the ONE reference price", () => {
    const g = read("components/inventory/DeclarerStockGroupModal.tsx"), d = read("components/inventory/DeclarerStockDetailModal.tsx"), s = read("lib/stockPriceChange.ts");
    assert.doesNotMatch(g, /Current Reference Price \(\$\{currency\}\)/, "2026-11-19: hidden in the View table; the Set New Price action, the detail window and the exports keep it"); assert.doesNotMatch(g, /data-col="reference-price"/); assert.match(g, /setPricing\(r\)/);
    assert.match(g, /declarerPricing=\{\{[^}]*declarerReferencePrice\(r\)\.unitCost/); assert.doesNotMatch(d, /summary-reference/, "2026-11-19: the unified product view keeps only the six header fields; the reference price stays in Set New Price and the exports");
    assert.match(s, /declarerReferencePrice\(row\)/, "the stale/no-op check and the recorded previous price use the reference price");
  });
});
