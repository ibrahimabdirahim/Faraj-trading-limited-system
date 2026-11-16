// 2026-11-17 — Workflows A (purchase → Declarer Stock), B (Declarer Stock → Central Stock) and C (currency switch at 1 USD = 2,300 FC) with the owner's africa / jose / azim example.
// The original Purchase Unit Price must stay identical from the Supplier Purchase through the Declarer Stock layer to the remaining layer after a dispatch; fees and transport live beside it, never inside it.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../lib/db";
import { getDeclarerStockRows, getDeclarerProductStockDetail } from "../lib/declarers";
import { getCentralBranch, getWarehouseStockRowsForWarehouses, getProductTransactionHistoryPage, getWarehouseStockMaps, centralStockQuantity } from "../lib/distribution";
import { centralUnitPrice } from "../lib/centralStockDisplay";
import { declarerUnitCostLabel, declarerLayerExtraLabel } from "../lib/inventoryExport";
import { reexpressPurchaseDraft } from "../lib/purchaseDraftCurrency";
import { transactionInventoryValue } from "../components/suppliers/TransactionProductLines";
import { money } from "../lib/format";

const tag = `[test] wf ${Date.now()}`; const D = (s: string) => new Date(`${s}T00:00:00.000Z`);
let ready = false, skip = "database not reachable"; let central: { id: string } | null = null; let azim = "", jose = "", africaId = "", purchaseId = "", dispatchId = "";

before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch { return; }
  if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) { skip = "not a local test database"; return; }
  central = await getCentralBranch(); if (!central) { skip = "no Central Branch"; return; }
  azim = (await prisma.supplier.create({ data: { name: `${tag} azim` } })).id; jose = (await prisma.declarer.create({ data: { name: `${tag} jose` } })).id;
  africaId = (await prisma.product.create({ data: { name: `${tag} africa`, baseCost: 1, currency: "CDF", unit: "pcs", status: "Active" } })).id;
  ready = true;
});
after(async () => {
  if (ready) {
    await prisma.declarerDispatch.deleteMany({ where: { declarerId: jose } }); await prisma.supplierPurchaseLine.deleteMany({ where: { productId: africaId } }); await prisma.supplierPurchase.deleteMany({ where: { notes: tag } });
    await prisma.product.deleteMany({ where: { id: africaId } }); await prisma.declarer.deleteMany({ where: { id: jose } }); await prisma.supplier.deleteMany({ where: { id: azim } });
  }
  await prisma.$disconnect();
});

describe("Workflow A — Supplier Purchase → Declarer Stock", () => {
  test("the original Purchase Unit Price reaches the declarer layer unchanged; the declaration fee sits beside it; landed = price + fee; currency, saved rate, supplier and purchase reference preserved", async (t) => {
    if (!ready) return t.skip(skip);
    const p = await prisma.supplierPurchase.create({ data: { supplierId: azim, declarerId: jose, date: D("2026-11-01"), currency: "CDF", exchangeRate: 2300, totalAmount: 4_465_000_000, notes: tag, invoiceNumber: "INV-AF-1", lines: { create: [{ productId: africaId, productName: "africa", quantity: 1000, unitCost: 4_465_000, declarationFee: 100, transportCost: 0, lineTotal: 4_465_000_000 }] } } as never }); purchaseId = p.id;
    const row = (await getDeclarerStockRows(jose)).find((r) => r.productId === africaId)!; const layer = row.layers[0];
    assert.deepEqual([layer.unitCost, layer.declarationFee, layer.transportCost, layer.landedUnitCost, layer.currency, layer.exchangeRate, layer.remaining, layer.originalQuantity], [4_465_000, 100, 0, 4_465_100, "CDF", 2300, 1000, 1000]);
    assert.equal(layer.purchaseId, purchaseId, "traceable to the original purchase"); assert.equal(layer.supplierName, `${tag} azim`); assert.equal(layer.invoiceNumber, "INV-AF-1");
    assert.equal(row.stockValue, 4_465_100_000);
    assert.deepEqual([declarerUnitCostLabel(row).purchase, declarerUnitCostLabel(row).text, declarerLayerExtraLabel(row, "declarationFee"), declarerLayerExtraLabel(row, "transportCost")], ["4,465,000 FC", "4,465,100 FC", "100 FC", "—"]);
    const line = await prisma.supplierPurchaseLine.findFirstOrThrow({ where: { purchaseId } }); assert.deepEqual([line.unitCost, line.declarationFee], [4_465_000, 100], "the saved purchase line is the same figure the layer shows");
    const detail = await getDeclarerProductStockDetail(jose, africaId); assert.equal(detail!.purchases[0].unitCost, 4_465_000); assert.equal(detail!.purchases[0].declarationFee, 100);
  });

  test("transport is allocated per unit into the LANDED cost only — the Purchase Unit Price never moves and nothing is counted twice", async (t) => {
    if (!ready) return t.skip(skip);
    const p2 = await prisma.product.create({ data: { name: `${tag} africa-tr`, baseCost: 1, currency: "CDF", unit: "pcs", status: "Active" } });
    await prisma.supplierPurchase.create({ data: { supplierId: azim, declarerId: jose, date: D("2026-11-02"), currency: "CDF", exchangeRate: 2300, totalAmount: 100_000, notes: tag, lines: { create: [{ productId: p2.id, productName: p2.name, quantity: 100, unitCost: 1_000, declarationFee: 10, transportCost: 5_000, lineTotal: 100_000 }] } } as never });
    const r = (await getDeclarerStockRows(jose)).find((x) => x.productId === p2.id)!; assert.deepEqual([r.layers[0].unitCost, r.layers[0].declarationFee, r.layers[0].transportCost, r.layers[0].landedUnitCost], [1_000, 10, 50, 1_060]);
    assert.equal(r.stockValue, 106_000, "100 × 1,060 — transport counted once"); await prisma.supplierPurchaseLine.deleteMany({ where: { productId: p2.id } }); await prisma.supplierPurchase.deleteMany({ where: { notes: tag, lines: { none: {} } } }); await prisma.product.delete({ where: { id: p2.id } });
  });
});

describe("Workflow B — Declarer Stock → Central Stock", () => {
  test("a dispatch moves 400 to Central at the landed cost, names the declarer as the source with its reference, and leaves the remaining declarer layer's Purchase Unit Price untouched", async (t) => {
    if (!ready) return t.skip(skip);
    const d = await prisma.declarerDispatch.create({ data: { declarerId: jose, date: D("2026-11-05"), status: "approved", locked: true, notes: tag, exchangeRate: 2300, lines: { create: [{ productId: africaId, quantity: 400, unitCost: 4_465_100, currency: "CDF", transportCost: 0 }] } } as never }); dispatchId = d.id;
    // Declarer side: 600 left on the SAME layer, same supplier price
    const row = (await getDeclarerStockRows(jose)).find((r) => r.productId === africaId)!; assert.deepEqual([row.quantity, row.layers[0].unitCost, row.layers[0].landedUnitCost, row.layers[0].remaining], [600, 4_465_000, 4_465_100, 600]);
    assert.equal(row.stockValue, 600 * 4_465_100);
    // Central side
    const crow = ((await getWarehouseStockRowsForWarehouses([central!.id])).get(central!.id) ?? []).find((r) => r.productId === africaId)!;
    assert.deepEqual([crow.available, crow.costed, crow.costCurrency], [400, true, "CDF"]); assert.equal(Math.round(crow.unitCost), 4_465_100); assert.equal(Math.round(centralUnitPrice(crow, "CDF")!), 4_465_100, "Central Price per Product = the landed cost");
    assert.equal(Math.round(crow.stockValueCdf), 400 * 4_465_100);
    // ledger
    const items = (await getProductTransactionHistoryPage(africaId, 0, 50)).items; const it = items.find((r) => r.label.startsWith("Declarer Dispatch"))!;
    assert.equal(it.source, `Declarer Transfer — ${tag} jose`); assert.equal(it.received, 400); assert.equal(it.dispatched, null); assert.match(it.reference, /^DD-\d+ · /); assert.equal(it.balance, 400);
    assert.equal(centralStockQuantity((await getWarehouseStockMaps([central!.id])).get(central!.id)!, { id: africaId, openingQuantity: 0 }), 400, "latest balance = current Central quantity");
    // history never rewritten
    const snap = await prisma.declarerDispatchLine.findFirstOrThrow({ where: { dispatchId } }); assert.deepEqual([snap.unitCost, snap.currency], [4_465_100, "CDF"]);
    assert.equal((await prisma.supplierPurchaseLine.findFirstOrThrow({ where: { purchaseId } })).unitCost, 4_465_000, "the original purchase price is never rewritten by a dispatch");
  });
});

describe("Workflow C — Record Purchase currency switch at 1 USD = 2,300 FC", () => {
  const line = { productId: "p", productName: "x", quantity: "100", unitCost: "4600", declarationFee: "100" };
  test("100 pcs × 100 FC fee = 10,000 FC; after switching to USD the Declarer Total is 10,000 ÷ 2,300 = $4.3478 (shown $4.35), never $10,000", () => {
    const fc = transactionInventoryValue([line], "editable", "hidden", "CDF", "CDF", 2300); assert.equal(fc.declaration, 10_000);
    const usd = reexpressPurchaseDraft({ amount: "460000", lines: [line] }, "CDF", "USD", 2300); assert.equal(usd.converted, true);
    assert.deepEqual([usd.amount, usd.lines[0].unitCost, usd.lines[0].declarationFee], ["200", "2", "0.0434782608696"], "amount, unit cost and fee all converted with one fixed 12-significant-digit rule");
    const v = transactionInventoryValue(usd.lines, "editable", "hidden", "USD", "USD", 2300); assert.ok(Math.abs(v.declaration - 4.347826) < 1e-5); assert.equal(money(v.declaration, "USD"), "$4.35");
    assert.notEqual(v.declaration, 10_000);
  });
  test("and back: USD → CDF restores 100 FC / 10,000 FC exactly", () => {
    const usd = reexpressPurchaseDraft({ amount: "460000", lines: [line] }, "CDF", "USD", 2300); const back = reexpressPurchaseDraft(usd, "USD", "CDF", 2300);
    assert.deepEqual([back.amount, back.lines[0].unitCost, back.lines[0].declarationFee], ["460000", "4600", "100"]); assert.equal(transactionInventoryValue(back.lines, "editable", "hidden", "CDF", "CDF", 2300).declaration, 10_000);
  });
});
