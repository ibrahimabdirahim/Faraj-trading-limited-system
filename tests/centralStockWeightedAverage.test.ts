// "Fix Central Stock price — weighted average purchase price".
//
// Central Stock is never stored: getWarehouseStockRowsForWarehouses (lib/distribution.ts) computes
// it live, and every screen/report reads that one function. Its price used to be an ALL-TIME
// average per source, capped at what was left — right for back-to-back purchases, wrong as soon as
// stock was dispatched between two purchases, and blind to the price of a purchase linked to a
// Goods Received. It is now a moving weighted average (lib/stockCosting.ts):
//   P_new = (Q_available × P_current + Q_in × P_in) / (Q_available + Q_in)
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { computeMovingAverageCosts, type StockCostEvent } from "../lib/stockCosting";
import { getCentralBranch, getWarehouseStockRowsForWarehouses } from "../lib/distribution";

const near = (actual: number, expected: number, msg?: string) => assert.ok(Math.abs(actual - expected) < 0.01, `${msg ?? ""} expected ${expected}, got ${actual}`);
const DAY = 86_400_000;
let n = 0;
const ev = (productId: string, day: number, quantity: number, price?: number): StockCostEvent =>
  ({ productId, at: day * DAY, order: ++n, quantity, cost: price == null ? undefined : { native: price, cdf: price, usd: price / 2000 } });
const priceOf = (events: StockCostEvent[], productId = "A") => computeMovingAverageCosts(events).get(productId)!;

describe("moving weighted average — the costing rule itself (pure)", () => {
  test("TEST 1: 100 @ 10,000 + 50 @ 14,000 -> 150 units, 1,700,000, 11,333.33", () => {
    const r = priceOf([ev("A", 1, 100, 10_000), ev("A", 2, 50, 14_000)]);
    assert.equal(r.quantity, 150);
    near(r.unitCost.native, 11_333.33);
    near(r.quantity * r.unitCost.native, 1_700_000);
  });

  test("TEST 2: 200 @ 5,000 + 100 @ 8,000 -> 300 units, 1,800,000, 6,000", () => {
    const r = priceOf([ev("A", 1, 200, 5_000), ev("A", 2, 100, 8_000)]);
    assert.equal(r.quantity, 300);
    near(r.unitCost.native, 6_000);
    near(r.quantity * r.unitCost.native, 1_800_000);
  });

  test("TEST 3: same price keeps the average unchanged", () => {
    near(priceOf([ev("A", 1, 100, 10_000), ev("A", 2, 50, 10_000)]).unitCost.native, 10_000);
  });

  test("TEST 4: no existing stock -> the purchase price is the price", () => {
    near(priceOf([ev("A", 1, 50, 14_000)]).unitCost.native, 14_000);
  });

  test("TEST 5: three purchases keep averaging — 200 units, 2,700,000, 13,500 (never just the latest price)", () => {
    const r = priceOf([ev("A", 1, 100, 10_000), ev("A", 2, 50, 14_000), ev("A", 3, 50, 20_000)]);
    assert.equal(r.quantity, 200);
    near(r.unitCost.native, 13_500);
    near(r.quantity * r.unitCost.native, 2_700_000);
  });

  test("TEST 6: partially consumed stock averages against what is AVAILABLE (80), not what was originally bought (100)", () => {
    const r = priceOf([ev("A", 1, 100, 10_000), ev("A", 2, -20), ev("A", 3, 50, 14_000)]);
    assert.equal(r.quantity, 130);
    near(r.unitCost.native, (80 * 10_000 + 50 * 14_000) / 130); // 11,538.46 — not 11,333.33
    near(r.quantity * r.unitCost.native, 1_500_000);
  });

  test("stock leaving does not change the price — it leaves AT the current average (no FIFO/LIFO)", () => {
    const r = priceOf([ev("A", 1, 100, 10_000), ev("A", 2, 50, 14_000), ev("A", 3, -70)]);
    assert.equal(r.quantity, 80);
    near(r.unitCost.native, 11_333.33);
  });

  test("TEST 8: different products are averaged independently", () => {
    const res = computeMovingAverageCosts([ev("AFRICA", 1, 100, 10_000), ev("FROMA", 1, 200, 20_000), ev("AFRICA", 2, 50, 14_000), ev("FROMA", 2, 100, 25_000)]);
    near(res.get("AFRICA")!.unitCost.native, 11_333.33);
    near(res.get("FROMA")!.unitCost.native, (200 * 20_000 + 100 * 25_000) / 300);
  });

  test("edge: zero-quantity event is ignored (no divide-by-zero); fully sold-out or oversold stock restarts at the new purchase price", () => {
    near(priceOf([ev("A", 1, 100, 10_000), ev("A", 2, 0, 99_999)]).unitCost.native, 10_000);
    near(priceOf([ev("A", 1, 100, 10_000), ev("A", 2, -100), ev("A", 3, 50, 14_000)]).unitCost.native, 14_000);
    const oversold = priceOf([ev("A", 1, 100, 10_000), ev("A", 2, -120), ev("A", 3, 50, 14_000)]);
    near(oversold.unitCost.native, 14_000);
    assert.equal(oversold.quantity, 30);
  });

  test("edge: several lines of the same product in one purchase aggregate correctly", () => {
    const r = priceOf([ev("A", 1, 100, 10_000), ev("A", 2, 20, 14_000), ev("A", 2, 30, 14_000)]);
    near(r.unitCost.native, 11_333.33);
  });

  test("events are ordered by business date, not by the order they were entered", () => {
    n = 100;
    const late = ev("A", 3, 50, 14_000), out = ev("A", 2, -20), first = ev("A", 1, 100, 10_000);
    near(priceOf([late, out, first]).unitCost.native, (80 * 10_000 + 50 * 14_000) / 130);
  });

  test("currencies are never averaged against each other — each currency's price is its own weighted average", () => {
    const r = computeMovingAverageCosts([
      { productId: "A", at: DAY, order: 1, quantity: 100, cost: { native: 10_000, cdf: 10_000, usd: 5 } },
      { productId: "A", at: 2 * DAY, order: 2, quantity: 50, cost: { native: 14_000, cdf: 14_000, usd: 5 } },
    ]).get("A")!;
    near(r.unitCost.cdf, 11_333.33);
    near(r.unitCost.usd, 5);
  });
});

let dbAvailable = false;
let dbSkipReason = "database not reachable";
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; dbAvailable = true; } catch (err) { dbSkipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { dbAvailable = false; dbSkipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; }
});
after(async () => { await prisma.$disconnect(); });

describe("Central Stock — through the real canonical function", () => {
  async function fixture(t: { skip: (r: string) => void }) {
    if (!dbAvailable) { t.skip(dbSkipReason); return null; }
    const central = await getCentralBranch();
    if (!central) { t.skip("no Central Branch configured"); return null; }
    const tag = `[test] wavg ${Date.now()}-${Math.random()}`;
    const supplier = await prisma.supplier.create({ data: { name: tag } });
    const productIds: string[] = [];
    const product = async (name: string, baseCost = 0, openingQuantity = 0) => {
      const p = await prisma.product.create({ data: { name: `${tag} ${name}`, unit: "Unit", status: "Active", baseCost, currency: "CDF", openingQuantity } });
      productIds.push(p.id);
      return p.id;
    };
    const buy = (productId: string, quantity: number, unitCost: number, date: string, extra: { goodsReceiptId?: string } = {}) =>
      prisma.supplierPurchase.create({ data: { supplierId: supplier.id, date: new Date(date), totalAmount: quantity * unitCost, currency: "CDF", ...extra, lines: { create: [{ productId, productName: "x", quantity, unitCost, lineTotal: quantity * unitCost }] } }, include: { lines: true } });
    const takeOut = (productId: string, quantity: number, date: string) =>
      prisma.stockMovement.create({ data: { branchId: central.id, productId, type: "adjustment", quantity: -quantity, date: new Date(date) } });
    const row = async (productId: string) => ((await getWarehouseStockRowsForWarehouses([central.id])).get(central.id) ?? []).find((r) => r.productId === productId)!;
    const cleanup = async () => {
      await prisma.stockMovement.deleteMany({ where: { productId: { in: productIds } } });
      await prisma.stockReceipt.deleteMany({ where: { productId: { in: productIds } } });
      await prisma.supplierPurchase.deleteMany({ where: { supplierId: supplier.id } });
      await prisma.goodsReceipt.deleteMany({ where: { supplierId: supplier.id } });
      await prisma.product.deleteMany({ where: { id: { in: productIds } } });
      await prisma.supplier.delete({ where: { id: supplier.id } });
    };
    return { central, supplier, product, buy, takeOut, row, cleanup };
  }

  test("TEST 1 + 5 end to end: the Central Stock row shows 11,333.33 then 13,500 — never the old 10,000, never just the latest price", async (t) => {
    const f = await fixture(t); if (!f) return;
    try {
      const a = await f.product("AFRICA");
      await f.buy(a, 100, 10_000, "2026-01-01");
      near((await f.row(a)).unitCost, 10_000);
      await f.buy(a, 50, 14_000, "2026-01-05");
      let r = await f.row(a);
      assert.equal(r.available, 150); near(r.unitCost, 11_333.33); near(r.stockValue, 1_700_000); near(r.stockValueCdf, 1_700_000);
      await f.buy(a, 50, 20_000, "2026-01-09");
      r = await f.row(a);
      assert.equal(r.available, 200); near(r.unitCost, 13_500); near(r.stockValue, 2_700_000);
    } finally { await f.cleanup(); }
  });

  test("TEST 6 end to end: 100 @ 10,000, 20 leave, then 50 @ 14,000 -> 130 units @ 11,538.46 = 1,500,000", async (t) => {
    const f = await fixture(t); if (!f) return;
    try {
      const a = await f.product("CONSUMED");
      await f.buy(a, 100, 10_000, "2026-01-01");
      await f.takeOut(a, 20, "2026-01-03");
      let r = await f.row(a);
      assert.equal(r.available, 80); near(r.unitCost, 10_000); near(r.stockValue, 800_000);
      await f.buy(a, 50, 14_000, "2026-01-05");
      r = await f.row(a);
      assert.equal(r.available, 130); near(r.unitCost, 11_538.46); near(r.stockValue, 1_500_000);
    } finally { await f.cleanup(); }
  });

  test("existing stock with no purchase history (opening quantity @ catalog cost) averages with a new purchase", async (t) => {
    const f = await fixture(t); if (!f) return;
    try {
      const a = await f.product("OPENING", 10_000, 100);
      near((await f.row(a)).unitCost, 10_000);
      await f.buy(a, 50, 14_000, "2026-01-05");
      const r = await f.row(a);
      assert.equal(r.available, 150); near(r.unitCost, 11_333.33); near(r.stockValue, 1_700_000);
    } finally { await f.cleanup(); }
  });

  test("a purchase received via Goods Received feeds its real price into the average (it used to stay at the catalog price)", async (t) => {
    const f = await fixture(t); if (!f) return;
    try {
      const a = await f.product("VIA-GR", 10_000, 100);
      const gr = await prisma.goodsReceipt.create({ data: { supplierId: f.supplier.id, branchId: f.central.id, date: new Date("2026-01-05"), status: "approved" } });
      await prisma.stockReceipt.create({ data: { branchId: f.central.id, productId: a, quantity: 50, date: new Date("2026-01-05"), goodsReceiptId: gr.id } });
      await f.buy(a, 50, 14_000, "2026-01-05", { goodsReceiptId: gr.id });
      const r = await f.row(a);
      assert.equal(r.available, 150, "quantity is counted once — via the receipt, never again via the linked purchase");
      near(r.unitCost, 11_333.33);
    } finally { await f.cleanup(); }
  });

  test("TEST 7: historical purchase prices are never rewritten — #1 stays 10,000, #2 stays 14,000", async (t) => {
    const f = await fixture(t); if (!f) return;
    try {
      const a = await f.product("HISTORY");
      const p1 = await f.buy(a, 100, 10_000, "2026-01-01");
      const p2 = await f.buy(a, 50, 14_000, "2026-01-05");
      await f.row(a);
      const l1 = await prisma.supplierPurchaseLine.findFirstOrThrow({ where: { purchaseId: p1.id } });
      const l2 = await prisma.supplierPurchaseLine.findFirstOrThrow({ where: { purchaseId: p2.id } });
      assert.equal(l1.unitCost, 10_000); assert.equal(l2.unitCost, 14_000);
      assert.equal((await prisma.product.findUniqueOrThrow({ where: { id: a } })).baseCost, 0, "Product.baseCost is not touched either");
    } finally { await f.cleanup(); }
  });

  test("TEST 8 end to end: two products in Central Stock are priced independently", async (t) => {
    const f = await fixture(t); if (!f) return;
    try {
      const africa = await f.product("AFRICA-2"), froma = await f.product("FROMA-2");
      await f.buy(africa, 100, 10_000, "2026-01-01"); await f.buy(froma, 200, 20_000, "2026-01-01");
      await f.buy(africa, 50, 14_000, "2026-01-05"); await f.buy(froma, 100, 25_000, "2026-01-05");
      near((await f.row(africa)).unitCost, 11_333.33);
      near((await f.row(froma)).unitCost, 6_500_000 / 300);
    } finally { await f.cleanup(); }
  });

  test("a voided purchase drops out of the average, exactly as it drops out of the quantity", async (t) => {
    const f = await fixture(t); if (!f) return;
    try {
      const a = await f.product("VOIDED");
      await f.buy(a, 100, 10_000, "2026-01-01");
      const p2 = await f.buy(a, 50, 14_000, "2026-01-05");
      await prisma.supplierPurchase.update({ where: { id: p2.id }, data: { voidedAt: new Date(), voidReason: "test" } });
      const r = await f.row(a);
      assert.equal(r.available, 100); near(r.unitCost, 10_000);
    } finally { await f.cleanup(); }
  });
});

describe("one authoritative calculation", () => {
  const src = fs.readFileSync(path.join(__dirname, "../lib/distribution.ts"), "utf8");
  test("the canonical Central Stock function prices through computeMovingAverageCosts, and the old per-source bucket blend is gone", () => {
    // 2026-10-01: the events are loaded once into `events` and walked by the engine twice (landed,
    // and transport-portion-only — see tests/dispatchTransportLandedCost.test.ts); still ONE loader,
    // ONE engine, nothing else pricing.
    assert.match(src, /const allEvents = centralRequested \? await getCentralStockCostEvents\(centralBranch\.id, products, rate\) : \[\];\n\s+const events = movement \? allEvents\.filter\(\(e\) => !e\.reprice \|\| \(e\.order <= movement\.recordedAt\.getTime\(\) && e\.at <= movement\.date\.getTime\(\)\)\) : allEvents;\n\s+const averages = centralRequested \? computeMovingAverageCosts\(events\) :/);
    assert.doesNotMatch(src, /purchaseQtyRemaining|declarerQtyRemaining|export async function getPurchaseCostByProductBothCurrencies/);
  });
  test("quantity still comes from getWarehouseStockMaps — stock movement rules are untouched", () => {
    // 2026-09-22: the same arithmetic ((raw map) + openingQuantity on the Central Branch), now
    // through the ONE centralStockQuantity helper the purchase-deletion guard reads too.
    assert.match(src, /const available = isCentral \? centralStockQuantity\(stockMap, p\) : \(stockMap\.get\(p\.id\) \?\? 0\);/);
    assert.match(src, /export function centralStockQuantity\(centralStockMap: Map<string, number>, product: \{ id: string; openingQuantity: number \}\): number \{\n  return \(centralStockMap\.get\(product\.id\) \?\? 0\) \+ product\.openingQuantity;/);
  });
});
