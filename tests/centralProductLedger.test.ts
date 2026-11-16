// 2026-11-17 S7 + S8. S7: the Central product modal no longer shows "Current branch stock". S8: the product's
// transaction history carries Stock Source / Received From, Quantity Received and a chronological Balance Remaining
// whose newest figure is exactly the current Central Stock quantity (same sources/gates as getWarehouseStockMaps).
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getCentralBranch, getProductTransactionHistoryPage, getWarehouseStockMaps, centralStockQuantity, getProductStockStats, getWarehouseStockRowsForWarehouses } from "../lib/distribution";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const tag = `[test] ledger ${Date.now()}`;
const D = (s: string) => new Date(`${s}T00:00:00.000Z`);
let ok = false, skip = "database not reachable";
let central: { id: string } | null = null; let supplierId = "", declarerId = "", customerId = "";
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; ok = true; } catch { return; }
  if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) { ok = false; skip = "not a local test database"; return; }
  central = await getCentralBranch(); if (!central) { ok = false; skip = "no Central Branch"; return; }
  supplierId = (await prisma.supplier.create({ data: { name: `${tag} supplier` } })).id;
  declarerId = (await prisma.declarer.create({ data: { name: `${tag} declarer` } })).id;
  customerId = (await prisma.customer.create({ data: { name: `${tag} customer` } })).id;
});
after(async () => {
  if (ok) {
    await prisma.branchGoodsSettlement.deleteMany({ where: { notes: tag } }); await prisma.branchGoodsDispatch.deleteMany({ where: { notes: tag } });
    const ids = (await prisma.product.findMany({ where: { name: { startsWith: tag } }, select: { id: true } })).map((p) => p.id);
    await prisma.customerSale.deleteMany({ where: { customerId } });
    await prisma.declarerDispatch.deleteMany({ where: { notes: tag } });
    await prisma.stockMovement.deleteMany({ where: { productId: { in: ids } } });
    await prisma.supplierPurchaseLine.deleteMany({ where: { productId: { in: ids } } });
    await prisma.supplierPurchase.deleteMany({ where: { notes: tag } });
    await prisma.product.deleteMany({ where: { id: { in: ids } } });
    await prisma.declarer.deleteMany({ where: { id: declarerId } }); await prisma.supplier.deleteMany({ where: { id: supplierId } }); await prisma.customer.deleteMany({ where: { id: customerId } });
  }
  await prisma.$disconnect();
});

describe("S7 — Central product modal", () => {
  test("no 'Current branch stock' block is rendered; the Central breakdown and history stay; the data loader is untouched", () => {
    const m = read("components/products/ProductDetailModal.tsx");
    assert.doesNotMatch(m.replace(/\/\/.*$/gm, ""), /Current branch stock|currentBranchStock|lifetime received/i);
    assert.match(m, /warehouseBreakdown/); assert.match(m, /Transaction history/);
    assert.match(read("lib/distribution.ts"), /currentBranchStock = \[/, "stat calculation unchanged");
  });
});

describe("S8 — Central product ledger", () => {
  test("columns exist and sort", () => {
    const m = read("components/products/ProductDetailModal.tsx");
    for (const c of ["Movement / Source", "Received", "Dispatched", "Balance", "Value", "Reference / Details", "Recorded By"]) assert.match(m, new RegExp(`"${c.replace("/", "\\/")}"`));
  });

  test("opening + direct purchase + declarer transfer + adjustment + sale; voided / pending / unapproved never count; final balance == Central quantity", async (t) => {
    if (!ok) return t.skip(skip);
    const p = await prisma.product.create({ data: { name: `${tag} A`, currency: "CDF", baseCost: 0, unit: "bags", status: "Active", openingQuantity: 10 } });
    const line = { productId: p.id, productName: p.name, quantity: 100, unitCost: 5, lineTotal: 500 };
    const mk = (extra: object, q = 100, date = "2026-01-05") => prisma.supplierPurchase.create({ data: { supplierId, date: D(date), currency: "CDF", totalAmount: q * 5, notes: tag, ...extra, lines: { create: [{ ...line, quantity: q, lineTotal: q * 5 }] } } as never });
    await mk({}, 100, "2026-01-05");                                   // direct purchase +100
    await mk({ voidedAt: new Date() }, 77, "2026-01-06");              // voided — excluded
    await mk({ declarerId }, 50, "2026-01-07");                        // goes to the declarer, not Central
    await prisma.declarerDispatch.create({ data: { declarerId, date: D("2026-01-10"), status: "approved", locked: true, notes: tag, lines: { create: [{ productId: p.id, quantity: 30, unitCost: 5, currency: "CDF", transportCost: 0 }] } } as never });
    await prisma.declarerDispatch.create({ data: { declarerId, date: D("2026-01-11"), status: "pending", notes: tag, lines: { create: [{ productId: p.id, quantity: 9, unitCost: 5, currency: "CDF", transportCost: 0 }] } } as never }); // pending — excluded
    await prisma.stockMovement.create({ data: { branchId: central!.id, productId: p.id, type: "adjustment", quantity: -5, note: tag, date: D("2026-01-12") } });
    await prisma.customerSale.create({ data: { customerId, date: D("2026-01-15"), currency: "CDF", amountCdf: 0, stockAccounted: true, lines: { create: [{ productId: p.id, productName: p.name, quantity: 20, lineTotal: 0 }] } } as never });

    const items = (await getProductTransactionHistoryPage(p.id, 0, 100)).items;
    const led = items.filter((r) => r.balance != null).reverse(); // newest-first display → oldest-first ledger; the Opening Quantity is always the oldest
    assert.deepEqual(led.map((r) => [r.label.split(" (")[0], r.quantity, r.balance]), [["Opening Quantity", 10, 10], ["Supplier Purchase", 100, 110], ["Declarer Dispatch", 30, 140], ["Stock Adjustment", -5, 135], ["Customer Sale", -20, 115]]);
    assert.equal(led.find((r) => r.label.startsWith("Supplier Purchase"))!.source, `Supplier Purchase — ${tag} supplier`);
    assert.equal(led.find((r) => r.label.startsWith("Declarer"))!.source, `Declarer Transfer — ${tag} declarer`); assert.equal(led[0].source, "Opening Stock — Opening Quantity"); assert.equal(led.find((r) => r.label === "Stock Adjustment")!.source, `Stock Adjustment — ${tag}`);
    assert.equal(led.find((r) => r.label.startsWith("Supplier Purchase"))!.received, 100); assert.equal(led.find((r) => r.label.startsWith("Customer"))!.received, null);
    const sale = led.find((r) => r.label.startsWith("Customer"))!; assert.deepEqual([sale.dispatched, sale.source], [20, `Customer Sale — ${tag} customer`], "an issue shows the dispatched quantity and where it went"); assert.equal(led.find((r) => r.label === "Stock Adjustment")!.dispatched, 5);
    const maps = await getWarehouseStockMaps([central!.id]);
    const current = centralStockQuantity(maps.get(central!.id)!, p);
    assert.equal(current, 115); assert.equal(led[led.length - 1].balance, current, "final balance == current Central quantity");
    assert.equal(items.length, items.filter((r) => r.id).length);
    assert.ok(!items.some((r) => r.quantity === 77 || r.quantity === 9), "voided / pending records never enter the ledger");
  });

  test("a receipt with no supplier text is 'Unknown Source'; a product with only an opening quantity balances to it", async (t) => {
    if (!ok) return t.skip(skip);
    const p = await prisma.product.create({ data: { name: `${tag} B`, currency: "CDF", baseCost: 0, unit: "bags", status: "Active", openingQuantity: 4 } });
    await prisma.stockReceipt.create({ data: { branchId: central!.id, productId: p.id, quantity: 6, date: D("2026-02-01"), supplier: "", note: tag } } as never);
    const items = (await getProductTransactionHistoryPage(p.id, 0, 100)).items;
    assert.equal(items.find((r) => r.label.startsWith("Goods Received"))!.source, "Goods Received — Unknown Source");
    assert.equal(Math.max(...items.filter((r) => r.balance != null).map((r) => r.balance!)), 10);
    await prisma.stockReceipt.deleteMany({ where: { productId: p.id } });
  });

  test("Workflow F — the owner's example: 100 direct, +50 declarer, −40 dispatch, +10 branch return, −20 dispatch → balances 100, 150, 110, 120, 100; a pending dispatch and a voided purchase never count", async (t) => {
    if (!ok) return t.skip(skip);
    const branch = await prisma.branch.findFirst({ where: { type: { not: "warehouse" } } }); if (!branch) return t.skip("no regular branch");
    const p = await prisma.product.create({ data: { name: `${tag} F`, currency: "CDF", baseCost: 0, unit: "bags", status: "Active" } });
    const mkBuy = (extra: object, q: number, date: string) => prisma.supplierPurchase.create({ data: { supplierId, date: D(date), currency: "CDF", totalAmount: q * 5, notes: tag, ...extra, lines: { create: [{ productId: p.id, productName: p.name, quantity: q, unitCost: 5, lineTotal: q * 5 }] } } as never });
    await mkBuy({}, 100, "2026-11-01"); await mkBuy({ voidedAt: new Date() }, 999, "2026-11-02");
    await prisma.declarerDispatch.create({ data: { declarerId, date: D("2026-11-03"), status: "approved", locked: true, notes: tag, lines: { create: [{ productId: p.id, quantity: 50, unitCost: 5, currency: "CDF", transportCost: 0 }] } } as never });
    const disp = (status: string, q: number, date: string) => prisma.branchGoodsDispatch.create({ data: { branchId: branch.id, warehouseId: central!.id, date: D(date), currency: "CDF", totalValue: 0, status, notes: tag } }).then((d) => prisma.stockMovement.create({ data: { branchId: central!.id, productId: p.id, type: "dispatch", quantity: -q, fromName: "Central Stock", toName: branch.name, note: tag, date: D(date), dispatchId: d.id } }));
    await disp("approved", 40, "2026-11-05"); await disp("submitted", 7, "2026-11-06");
    await prisma.branchGoodsSettlement.create({ data: { branchId: branch.id, centralBranchId: central!.id, date: D("2026-11-07"), currency: "CDF", totalValue: 50, status: "approved", goodsAccounted: true, notes: tag, lines: { create: [{ productId: p.id, productName: p.name, quantity: 10, unitCost: 5, lineTotal: 50 }] } } as never });
    await disp("approved", 20, "2026-11-09");
    const all = (await getProductTransactionHistoryPage(p.id, 0, 50)).items; const pending = all.find((r) => r.quantity === -7)!;
    assert.ok(/submitted — not counted\)/.test(pending.label) && pending.balance == null && pending.received == null, "the unapproved dispatch is listed, labelled 'not counted', with no balance");
    const items = all.filter((r) => r.balance != null).reverse();
    assert.deepEqual(items.map((r) => [r.received ?? 0, r.dispatched ?? 0, r.balance]), [[0, 0, 0], [100, 0, 100], [50, 0, 150], [0, 40, 110], [10, 0, 120], [0, 20, 100]], "opening 0, then the five movements");
    assert.deepEqual(items.map((r) => r.source), ["Opening Stock — Opening Quantity", `Supplier Purchase — ${tag} supplier`, `Declarer Transfer — ${tag} declarer`, `Goods Dispatched — ${branch.name}`, `Branch Return — ${branch.name}`, `Goods Dispatched — ${branch.name}`]);
    assert.equal(items[items.length - 1].balance, centralStockQuantity((await getWarehouseStockMaps([central!.id])).get(central!.id)!, { id: p.id, openingQuantity: 0 }), "latest balance = current Central quantity");
  });

  test("opening-stock regression (2026-11-17): the Central breakdown, the Central Stock total and the ledger's latest balance are the SAME figure — opening + purchases + declarer transfers + returns − dispatches ± adjustments", async (t) => {
    if (!ok) return t.skip(skip);
    const branch = await prisma.branch.findFirst({ where: { type: { not: "warehouse" } } }); if (!branch) return t.skip("no regular branch");
    const p = await prisma.product.create({ data: { name: `${tag} OPEN`, currency: "CDF", baseCost: 777, unit: "bags", status: "Active", openingQuantity: 10 } });
    await prisma.supplierPurchase.create({ data: { supplierId, date: D("2026-11-01"), currency: "CDF", totalAmount: 500, notes: tag, lines: { create: [{ productId: p.id, productName: p.name, quantity: 100, unitCost: 5, lineTotal: 500 }] } } as never });
    await prisma.declarerDispatch.create({ data: { declarerId, date: D("2026-11-02"), status: "approved", locked: true, notes: tag, lines: { create: [{ productId: p.id, quantity: 50, unitCost: 5, currency: "CDF", transportCost: 0 }] } } as never });
    await prisma.branchGoodsSettlement.create({ data: { branchId: branch.id, centralBranchId: central!.id, date: D("2026-11-03"), currency: "CDF", totalValue: 50, status: "approved", goodsAccounted: true, notes: tag, lines: { create: [{ productId: p.id, productName: p.name, quantity: 10, unitCost: 5, lineTotal: 50 }] } } as never });
    const d = await prisma.branchGoodsDispatch.create({ data: { branchId: branch.id, warehouseId: central!.id, date: D("2026-11-04"), currency: "CDF", totalValue: 0, status: "approved", notes: tag } });
    await prisma.stockMovement.create({ data: { branchId: central!.id, productId: p.id, type: "dispatch", quantity: -40, fromName: "Central Stock", toName: branch.name, note: tag, date: D("2026-11-04"), dispatchId: d.id } });
    await prisma.stockMovement.create({ data: { branchId: central!.id, productId: p.id, type: "adjustment", quantity: -3, note: tag, date: D("2026-11-05") } });
    const expected = 10 + 100 + 50 + 10 - 40 - 3; // 127
    const stats = await getProductStockStats(p.id);
    const ledger = (await getProductTransactionHistoryPage(p.id, 0, 50)).items.filter((r) => r.balance != null);
    const rows = ((await getWarehouseStockRowsForWarehouses([central!.id])).get(central!.id) ?? []).find((r) => r.productId === p.id)!;
    assert.equal(stats.warehouseBreakdown[0].available, expected, "breakdown (includes the opening 10)");
    assert.equal(stats.totalWarehouseQty, expected, "total");
    assert.equal(ledger[0].balance, expected, "ledger latest balance");
    assert.equal(rows.available, expected, "Central Stock table quantity");
    assert.equal(centralStockQuantity((await getWarehouseStockMaps([central!.id])).get(central!.id)!, { id: p.id, openingQuantity: 10 }), expected, "the canonical quantity helper");
    assert.equal(stats.openingQuantity, 10);
  });
});

