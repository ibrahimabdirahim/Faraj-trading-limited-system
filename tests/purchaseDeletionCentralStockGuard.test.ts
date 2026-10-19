// Regression tests for "Central Stock negative-quantity deletion validation, for EVERY product"
// (2026-09-22).
//
// Root cause: checkPurchaseStockReduction (lib/distribution.ts) read the RAW getWarehouseStockMaps
// figure, while every Central Stock screen (Inventory table, Product Detail, Products low-stock
// list, Dashboard KPI) shows that figure PLUS Product.openingQuantity. A product whose on-screen
// "1 Piece" came from its opening quantity therefore computed 0 − 1 = −1 in the validator and
// blocked deleting a 1-unit purchase, while the screen's own arithmetic said 1 − 1 = 0. The
// validator now reads centralStockQuantity — the ONE helper the screen reads too.
//
// Rule under test:  currentCentralStockQuantity(product) − purchaseQuantityRemoved >= 0 → allow.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getCentralBranch, getWarehouseStockRowsForWarehouses, getProductStockStats, getWarehouseStockMaps, checkPurchaseStockReduction, centralStockQuantity } from "../lib/distribution";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");

let dbAvailable = false;
let dbSkipReason = "database not reachable";
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; dbAvailable = true; } catch (err) { dbSkipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { dbAvailable = false; dbSkipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; }
});
after(async () => { await prisma.$disconnect(); });

type Line = { productId: string | null; quantity: number };
// Exactly what voidSupplierPurchase (app/actions.ts) passes for a purchase with no GoodsReceipt
// and no Declarer: its own lines as the OLD contribution, nothing as the NEW one.
const tryDelete = (lines: Line[]) => checkPurchaseStockReduction(prisma, lines, null, null, [], null, null);

describe("purchase deletion guard — the same Central Stock quantity the screen shows, for every product", () => {
  async function fixture(t: { skip: (r: string) => void }) {
    if (!dbAvailable) { t.skip(dbSkipReason); return null; }
    const central = await getCentralBranch();
    if (!central) { t.skip("no Central Branch configured"); return null; }
    const tag = `[test] delguard ${Date.now()}-${Math.random()}`;
    const supplier = await prisma.supplier.create({ data: { name: tag } });
    const branch = await prisma.branch.create({ data: { name: `${tag} branch`, type: "branch" } });
    const productIds: string[] = [];
    const product = async (name: string, opts: { openingQuantity?: number; baseCost?: number; currency?: string; unit?: string } = {}) => {
      const p = await prisma.product.create({ data: { name: `${tag} ${name}`, unit: opts.unit ?? "Piece", status: "Active", baseCost: opts.baseCost ?? 0, currency: opts.currency ?? "CDF", openingQuantity: opts.openingQuantity ?? 0 } });
      productIds.push(p.id);
      return p;
    };
    const buy = (productId: string, quantity: number, unitCost = 1_000, currency = "CDF", date = "2026-01-01") =>
      prisma.supplierPurchase.create({ data: { supplierId: supplier.id, date: new Date(date), totalAmount: quantity * unitCost, currency, lines: { create: [{ productId, productName: "x", quantity, unitCost, lineTotal: quantity * unitCost }] } }, include: { lines: true } });
    const adjust = (productId: string, quantity: number) =>
      prisma.stockMovement.create({ data: { branchId: central.id, productId, type: "adjustment", quantity, date: new Date("2026-01-02") } });
    // A Branch Goods Dispatch out of Central Stock, exactly as createBranchGoodsDispatch records it:
    // a "dispatch" StockMovement joined to its parent, which only counts once the parent is approved.
    const dispatch = async (productId: string, quantity: number, status: "approved" | "pending") => {
      const d = await prisma.branchGoodsDispatch.create({ data: { branchId: branch.id, warehouseId: central.id, date: new Date("2026-01-03"), currency: "CDF", totalValue: quantity, status } });
      await prisma.stockMovement.create({ data: { branchId: central.id, productId, type: "dispatch", quantity: -quantity, date: new Date("2026-01-03"), dispatchId: d.id } });
    };
    const screen = async (productId: string) => ((await getWarehouseStockRowsForWarehouses([central.id])).get(central.id) ?? []).find((r) => r.productId === productId)!.available;
    const cleanup = async () => {
      await prisma.stockMovement.deleteMany({ where: { productId: { in: productIds } } });
      await prisma.branchGoodsDispatch.deleteMany({ where: { branchId: branch.id } });
      await prisma.supplierPurchase.deleteMany({ where: { supplierId: supplier.id } });
      await prisma.product.deleteMany({ where: { id: { in: productIds } } });
      await prisma.branch.delete({ where: { id: branch.id } });
      await prisma.supplier.delete({ where: { id: supplier.id } });
    };
    return { central, product, buy, adjust, dispatch, screen, cleanup };
  }

  test("A: current = purchase (1 − 1 = 0) → ALLOWED — the reported case: the 1 on screen is the opening quantity", async (t) => {
    const f = await fixture(t); if (!f) return;
    try {
      // Opening 1, purchase 1, then 1 dispatched: the screen shows 1, the raw map alone says 0.
      const a = await f.product("AFRICA", { openingQuantity: 1 });
      const p = await f.buy(a.id, 1);
      await f.dispatch(a.id, 1, "approved");
      assert.equal(await f.screen(a.id), 1, "precondition: Central Stock screen shows 1 Piece");
      assert.equal(await tryDelete(p.lines), null, "1 − 1 = 0 must be allowed");
    } finally { await f.cleanup(); }
  });

  test("the three required products side by side — A (1,1→0 allowed), B (1,2→−1 blocked), C (100,40→60 allowed)", async (t) => {
    const f = await fixture(t); if (!f) return;
    try {
      const a = await f.product("Product A", { openingQuantity: 1 });
      const pa = await f.buy(a.id, 1); await f.dispatch(a.id, 1, "approved");
      const b = await f.product("Product B", { openingQuantity: 1 });
      const pb = await f.buy(b.id, 2); await f.dispatch(b.id, 2, "approved");
      const c = await f.product("Product C", { openingQuantity: 60 });
      const pc = await f.buy(c.id, 40);
      assert.deepEqual([await f.screen(a.id), await f.screen(b.id), await f.screen(c.id)], [1, 1, 100], "preconditions: screen shows 1 / 1 / 100");
      assert.equal(await tryDelete(pa.lines), null, "A: 1 − 1 = 0 → allowed");
      const errB = await tryDelete(pb.lines);
      assert.match(errB ?? "", /Cannot delete this purchase — .*Product B would have -1 Piece in Central Stock \(available: 1, this change would remove 2\)/, "B: 1 − 2 = −1 → blocked, showing the actual resulting quantity");
      assert.equal(await tryDelete(pc.lines), null, "C: 100 − 40 = 60 → allowed");
    } finally { await f.cleanup(); }
  });

  test("B/C/D: strictly more than available blocks; zero on hand blocks; more on hand than the purchase allows", async (t) => {
    const f = await fixture(t); if (!f) return;
    try {
      const gt = await f.product("APPY");
      const pgt = await f.buy(gt.id, 3); await f.buy(gt.id, 5);
      assert.equal(await f.screen(gt.id), 8);
      assert.equal(await tryDelete(pgt.lines), null, "B: 8 − 3 = 5 → allowed");

      const zero = await f.product("CHIBWANTU");
      const pz = await f.buy(zero.id, 4); await f.dispatch(zero.id, 4, "approved");
      assert.equal(await f.screen(zero.id), 0);
      assert.match((await tryDelete(pz.lines)) ?? "", /CHIBWANTU would have -4 Piece in Central Stock \(available: 0/, "D: 0 − 4 = −4 → blocked");
    } finally { await f.cleanup(); }
  });

  test("E: several purchases of one product — removing one keeps every other purchase's quantity in the figure", async (t) => {
    const f = await fixture(t); if (!f) return;
    try {
      const p = await f.product("JIMBO");
      const p1 = await f.buy(p.id, 10), p2 = await f.buy(p.id, 20), p3 = await f.buy(p.id, 30);
      await f.dispatch(p.id, 45, "approved"); // 60 − 45 = 15 on hand
      assert.equal(await f.screen(p.id), 15);
      assert.equal(await tryDelete(p1.lines), null, "15 − 10 = 5 → allowed");
      assert.match((await tryDelete(p2.lines)) ?? "", /would have -5 Piece/, "15 − 20 = −5 → blocked");
      assert.match((await tryDelete(p3.lines)) ?? "", /would have -15 Piece/, "15 − 30 = −15 → blocked");
    } finally { await f.cleanup(); }
  });

  test("F/G: every APPROVED dispatch and adjustment is netted out; a PENDING dispatch counts for neither the screen nor the guard", async (t) => {
    const f = await fixture(t); if (!f) return;
    try {
      const p = await f.product("KOMBAT");
      const pur = await f.buy(p.id, 10);
      await f.dispatch(p.id, 3, "approved");
      await f.dispatch(p.id, 4, "approved");
      await f.adjust(p.id, -1);
      await f.dispatch(p.id, 100, "pending"); // must be ignored, same rule as the screen
      assert.equal(await f.screen(p.id), 2, "10 − 3 − 4 − 1 = 2; the pending 100 is not stock-out yet");
      assert.match((await tryDelete(pur.lines)) ?? "", /KOMBAT would have -8 Piece in Central Stock \(available: 2, this change would remove 10\)/);
      await f.adjust(p.id, 8); // now 10 on hand → deleting the 10-unit purchase lands on exactly 0
      assert.equal(await f.screen(p.id), 10);
      assert.equal(await tryDelete(pur.lines), null);
    } finally { await f.cleanup(); }
  });

  test("H/K/L: currency, base cost and costed history never change the answer — it is quantity only", async (t) => {
    const f = await fixture(t); if (!f) return;
    try {
      const usd = await f.product("KUNGFU", { currency: "USD", baseCost: 0, openingQuantity: 2 });
      const pu = await f.buy(usd.id, 2, 15, "USD"); await f.dispatch(usd.id, 2, "approved");
      assert.equal(await f.screen(usd.id), 2);
      assert.equal(await tryDelete(pu.lines), null, "USD purchase, no base cost: 2 − 2 = 0 → allowed");

      const costed = await f.product("MAHEU PM", { baseCost: 12_345, openingQuantity: 5 });
      const pc1 = await f.buy(costed.id, 5, 10_000); await f.buy(costed.id, 5, 14_000); // a real weighted-average history
      assert.equal(await f.screen(costed.id), 15);
      assert.equal(await tryDelete(pc1.lines), null, "15 − 5 = 10 → allowed, whatever the Central Stock Price is");
      assert.match((await tryDelete([{ productId: costed.id, quantity: 16 }])) ?? "", /would have -1 Piece/, "…and still blocked at −1");
    } finally { await f.cleanup(); }
  });

  test("I: decimal quantities — exact zero is allowed even when the floats do not sum cleanly; a real shortfall still blocks", async (t) => {
    const f = await fixture(t); if (!f) return;
    try {
      const p = await f.product("MILKIT PM", { unit: "Litre" });
      const pur = await f.buy(p.id, 0.1);
      await f.buy(p.id, 0.2);
      await f.adjust(p.id, -0.2); // 0.1 + 0.2 − 0.2 = 0.1 (IEEE: 0.10000000000000003)
      assert.equal(await tryDelete(pur.lines), null, "0.1 − 0.1 → exactly zero, never a false negative from float residue");
      assert.match((await tryDelete([{ productId: p.id, quantity: 0.35 }])) ?? "", /would have -0\.25 Litre in Central Stock \(available: 0\.10, this change would remove 0\.35\)/);
    } finally { await f.cleanup(); }
  });

  test("the guard reads THE SAME canonical figure as the Inventory Central Stock table and the Product Detail modal, product by product", async (t) => {
    const f = await fixture(t); if (!f) return;
    try {
      const names = ["MOJO", "NO.1", "SNS GM", "SNS PM", "YOBEST"];
      const rows = await Promise.all(names.map((n, i) => f.product(n, { openingQuantity: i * 3 })));
      for (const [i, p] of rows.entries()) { await f.buy(p.id, 7 + i); await f.dispatch(p.id, i, "approved"); }
      const map = (await getWarehouseStockMaps([f.central.id])).get(f.central.id)!;
      for (const p of rows) {
        const canonical = centralStockQuantity(map, p);
        assert.equal(await f.screen(p.id), canonical, `${p.name}: Inventory table`);
        assert.equal((await getProductStockStats(p.id)).totalWarehouseQty, canonical, `${p.name}: Product Detail`);
        // Removing exactly what is on hand → 0 → allowed; one more → blocked. For EVERY product.
        assert.equal(await tryDelete([{ productId: p.id, quantity: canonical }]), null, `${p.name}: to zero`);
        assert.match((await tryDelete([{ productId: p.id, quantity: canonical + 1 }])) ?? "", /would have -1 Piece/, `${p.name}: one past zero`);
      }
    } finally { await f.cleanup(); }
  });

  test("a purchase that is not a Central Stock contributor (linked Goods Received / Declarer) is never judged by the Central Stock figure", async (t) => {
    const f = await fixture(t); if (!f) return;
    try {
      const p = await f.product("VIA-GR");
      assert.equal(await checkPurchaseStockReduction(prisma, [{ productId: p.id, quantity: 999 }], "some-goods-receipt-id", null, [], null, null), null);
    } finally { await f.cleanup(); }
  });
});

describe("source inspection — one canonical quantity, no cost in the guard", () => {
  test("checkPurchaseStockReduction and getWarehouseStockRowsForWarehouses both read centralStockQuantity; the guard body has no price/cost/currency", () => {
    const src = read("lib/distribution.ts");
    const guard = src.slice(src.indexOf("export async function checkPurchaseStockReduction("));
    const body = guard.slice(0, guard.indexOf("\n}\n"));
    assert.match(body, /const onHand = centralStockQuantity\(current, product\);/);
    assert.match(body, /select: \{ id: true, name: true, unit: true, openingQuantity: true \}/, "opening quantity is part of the figure");
    assert.doesNotMatch(body, /baseCost|unitCost|stockValue|exchangeRate|convertOneWay|calculateCentralStockPrice|computeMovingAverageCosts/, "quantity only");
    const rows = src.slice(src.indexOf("export async function getWarehouseStockRowsForWarehouses("));
    assert.match(rows.slice(0, rows.indexOf("\n}\n")), /const available = isCentral \? centralStockQuantity\(stockMap, p\) : \(stockMap\.get\(p\.id\) \?\? 0\);/, "the screen reads the same helper");
    assert.equal(src.split("+ product.openingQuantity").length - 1, 1, "the opening-quantity addition for Central Stock is written exactly once");
  });

  test("voidSupplierPurchase (the UI's 'Delete purchase') still runs the guard under the stock lock, with the purchase's own lines and no replacement lines", () => {
    const actions = read("app/actions.ts");
    const fn = actions.slice(actions.indexOf("export async function voidSupplierPurchase("));
    const body = fn.slice(0, fn.indexOf("\n}\n"));
    assert.match(body, /checkPurchaseStockReduction\(tx, existing\.lines, existing\.goodsReceiptId, existing\.declarerId, \[\], null, null\)/);
    assert.match(body, /if \(centralBranch\) locks\.push\(\[LOCK\.WAREHOUSE_STOCK, centralBranch\.id\]\);\s*if \(locks\.length > 0\) await withAdvisoryLocks\(locks, runVoid\);/);
    assert.match(read("components/suppliers/PurchasesTable.tsx"), /return voidSupplierPurchase\(row\.id, "Deleted via Purchases page", password\);/);
  });
});
