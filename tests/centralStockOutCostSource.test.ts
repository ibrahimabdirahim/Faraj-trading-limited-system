// 2026-10-08 "Fix inventory cost source for all Central Stock outgoing / settlement transactions"
// — the audit's mandatory regression. Rule under test:
//
//     ONCE GOODS ARE IN CENTRAL STOCK, EVERY CENTRAL STOCK OUT IS VALUED AT THE CURRENT CENTRAL
//     STOCK CARRYING COST — never the original purchase price, the declarer landed cost, Product
//     Base Cost, a selling price or a branch/settlement transaction price.
//
// How the one engine already does it (lib/stockCosting.ts, fed by getCentralStockCostEvents in
// lib/distribution.ts): an outflow event carries NO cost of its own — the quantity leaves at the
// running moving average at that date (a Set New Price event resets that average). The four
// flows feed it as follows:
//   • Branch Goods Dispatch   — "dispatch" StockMovement (−qty); at approval the Central carrying
//                               cost (getCentralCarryingUnitCosts, under WAREHOUSE_STOCK) is also
//                               snapshotted onto the line (inventoryUnitCost) for Branch Stock.
//   • Customer Sale           — customerSaleOut lines (−qty), stockAccounted + not voided.
//   • Supplier Goods Settlement — supplierSettlementOut lines (−qty), approved + goodsAccounted.
//   • Branch Goods Settlement — a RETURN: Branch Stock OUT, Central Stock IN at the accepted unit
//                               value (the established incoming rule) — it never takes stock out
//                               of Central, so the OUT rule does not apply to it.
// Transaction prices (dispatch unit price, selling price, settlement unit value) stay separate
// and default to the last purchase price by the owner's 2026-09-22 decision; they never enter
// Central's valuation. Proven here on the local test database with tagged rows, removed afterwards.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getCentralBranch, getWarehouseStockRowsForWarehouses, getBranchStockRowsForBranches, getCentralCarryingUnitCosts, checkCentralStockAvailability, getCentralStockCostEvents, getProductTransactionHistoryPage } from "../lib/distribution";
import { getDeclarerStockRows } from "../lib/declarers";
import { recordStockPriceChange } from "../lib/stockPriceChange";
import { getCurrentExchangeRate } from "../lib/currencySettlement";
import { withAdvisoryLocks, LOCK, RejectedError } from "../lib/txRetry";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const strip = (src: string) => src.split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*|\/\*)/.test(l)).join("\n").replace(/\/\/.*$/gm, "");
const code = (p: string) => strip(read(p));
const fnBody = (src: string, name: string) => { const a = src.indexOf(`export async function ${name}`); return src.slice(a, src.indexOf("\n}\n", a)); };
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps;
const tag = `[test] csocs ${Date.now()}`;
const D = (s: string) => new Date(`${s}T00:00:00.000Z`);

let dbAvailable = false, skipReason = "database not reachable";
let central: { id: string; name: string } | null = null;
let supplierId = "", declarerId = "", customerId = "", userId = "";
let branch: { id: string; name: string } | null = null;
let baseline = "";
const snapshot = async () => JSON.stringify([
  await prisma.supplierPurchase.findMany({ where: { NOT: { notes: tag } }, orderBy: { id: "asc" }, include: { lines: true } }),
  await prisma.declarerDispatch.findMany({ where: { NOT: { notes: tag } }, orderBy: { id: "asc" }, include: { lines: true } }),
  await prisma.branchGoodsDispatch.findMany({ where: { NOT: { notes: tag } }, orderBy: { id: "asc" }, include: { lines: true } }),
  await prisma.supplierGoodsSettlement.findMany({ where: { NOT: { notes: tag } }, orderBy: { id: "asc" }, include: { lines: true } }),
  await prisma.branchGoodsSettlement.findMany({ where: { NOT: { notes: tag } }, orderBy: { id: "asc" }, include: { lines: true } }),
  await prisma.product.findMany({ where: { NOT: { name: { startsWith: tag } } }, orderBy: { id: "asc" }, select: { id: true, baseCost: true } }),
]);
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; dbAvailable = true; } catch (err) { skipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { dbAvailable = false; skipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; return; }
  const tbl = await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM information_schema.tables WHERE table_name = 'StockPriceChange'`;
  if (!tbl[0]?.n) { dbAvailable = false; skipReason = "run: npx prisma migrate deploy --schema=database/prisma/schema.prisma"; return; }
  central = await getCentralBranch();
  if (!central) { dbAvailable = false; skipReason = "no Central Branch in the local database"; return; }
  supplierId = (await prisma.supplier.create({ data: { name: `${tag} supplier` } })).id;
  declarerId = (await prisma.declarer.create({ data: { name: `${tag} declarer` } })).id;
  customerId = (await prisma.customer.create({ data: { name: `${tag} customer` } })).id;
  userId = (await prisma.user.findFirstOrThrow({ select: { id: true } })).id;
  branch = await prisma.branch.create({ data: { name: `${tag} branch`, type: "branch" } });
  baseline = await snapshot();
});
after(async () => {
  if (dbAvailable) {
    const ids = (await prisma.product.findMany({ where: { name: { startsWith: tag } }, select: { id: true } })).map((p) => p.id);
    await prisma.stockPriceChange.deleteMany({ where: { productId: { in: ids } } });
    await prisma.customerSale.deleteMany({ where: { notes: tag } });
    await prisma.stockMovement.deleteMany({ where: { productId: { in: ids } } });
    await prisma.branchGoodsDispatchLine.deleteMany({ where: { productId: { in: ids } } });
    await prisma.branchGoodsDispatch.deleteMany({ where: { notes: tag } });
    await prisma.supplierGoodsSettlementLine.deleteMany({ where: { productId: { in: ids } } });
    await prisma.supplierGoodsSettlement.deleteMany({ where: { notes: tag } });
    await prisma.branchGoodsSettlementLine.deleteMany({ where: { productId: { in: ids } } });
    await prisma.branchGoodsSettlement.deleteMany({ where: { notes: tag } });
    await prisma.transport.deleteMany({ where: { OR: [{ dispatch: { notes: tag } }, { purchase: { notes: tag } }] } });
    await prisma.declarerDispatch.deleteMany({ where: { notes: tag } });
    await prisma.supplierPurchaseLine.deleteMany({ where: { productId: { in: ids } } });
    await prisma.supplierPurchase.deleteMany({ where: { notes: tag } });
    await prisma.product.deleteMany({ where: { id: { in: ids } } });
    await prisma.branch.deleteMany({ where: { name: { startsWith: tag } } });
    await prisma.declarer.deleteMany({ where: { id: declarerId } });
    await prisma.supplier.deleteMany({ where: { id: supplierId } });
    await prisma.customer.deleteMany({ where: { id: customerId } });
  }
  await prisma.$disconnect();
});

// ---- fixtures: the same rows the real actions leave behind ----
const product = (name: string, baseCost = 777) => prisma.product.create({ data: { name: `${tag} ${name}`, baseCost, currency: "CDF", unit: "bags", status: "Active" } });
const buy = (p: { id: string; name: string }, qty: number, cost: number, date: Date, viaDeclarer = false, fee = 0) =>
  prisma.supplierPurchase.create({ data: { supplierId, ...(viaDeclarer ? { declarerId } : {}), date, currency: "CDF", totalAmount: qty * cost, notes: tag, lines: { create: [{ productId: p.id, productName: p.name, quantity: qty, unitCost: cost, declarationFee: fee, lineTotal: qty * cost }] } } as never });
// An approved Declarer Dispatch exactly as createDeclarerDispatch + approveDeclarerDispatch leave it: the
// line snapshots the declarer's CURRENT landed cost (resolveDeclarerDispatchLineCosts reads getDeclarerStockRows).
async function dispatchToCentral(p: { id: string }, qty: number, date: Date) {
  const landed = (await getDeclarerStockRows(declarerId)).find((r) => r.productId === p.id)!;
  await prisma.declarerDispatch.create({ data: { declarerId, date, status: "approved", locked: true, notes: tag, lines: { create: [{ productId: p.id, quantity: qty, unitCost: landed.landedCost, currency: landed.landedCurrency, transportCost: 0 }] } } });
  return landed.landedCost;
}
const centralRow = async (productId: string) => ((await getWarehouseStockRowsForWarehouses([central!.id])).get(central!.id) ?? []).find((r) => r.productId === productId)!;
const branchRow = async (productId: string) => ((await getBranchStockRowsForBranches([branch!.id])).get(branch!.id) ?? []).find((r) => r.productId === productId);
// A) Branch Goods Dispatch — created submitted, then approveBranchGoodsDispatch's locked block line for line.
async function branchDispatch(p: { id: string; name: string }, qty: number, price: number, date: Date) {
  const d = await prisma.branchGoodsDispatch.create({ data: { branchId: branch!.id, warehouseId: central!.id, date, currency: "CDF", totalValue: qty * price, notes: tag, status: "submitted", lines: { create: [{ productId: p.id, productName: p.name, quantity: qty, unitPrice: price, lineTotal: qty * price }] } } });
  await prisma.stockMovement.create({ data: { dispatchId: d.id, branchId: central!.id, productId: p.id, type: "dispatch", quantity: -qty, fromName: central!.name, toName: branch!.name, date } });
  await withAdvisoryLocks([[LOCK.BRANCH_GOODS_BALANCE, branch!.id], [LOCK.WAREHOUSE_STOCK, central!.id]], async (tx) => {
    const current = await tx.branchGoodsDispatch.findUniqueOrThrow({ where: { id: d.id }, include: { lines: true } });
    const stock = await checkCentralStockAvailability(current.lines, { client: tx }); if (!stock.ok) throw new RejectedError(stock.error);
    const carrying = await getCentralCarryingUnitCosts(current.lines.map((l) => l.productId!));
    for (const l of current.lines) { const c = carrying.get(l.productId!)!; await tx.branchGoodsDispatchLine.update({ where: { id: l.id }, data: { inventoryUnitCost: c.unitCost, inventoryCostCurrency: c.currency } }); }
    const claim = await tx.branchGoodsDispatch.updateMany({ where: { id: d.id, status: "submitted" }, data: { status: "approved" } }); if (claim.count === 0) throw new RejectedError("already processed");
  });
  return (await prisma.branchGoodsDispatchLine.findFirstOrThrow({ where: { dispatchId: d.id } }));
}
// B) Customer Sale — live on creation (createCustomerSale), stockAccounted, gated under the stock lock.
const sell = (p: { id: string; name: string }, qty: number, sellingPrice: number, date: Date) => withAdvisoryLocks([[LOCK.CREATE_DEDUP, customerId], [LOCK.WAREHOUSE_STOCK, central!.id]], async (tx) => {
  const stock = await checkCentralStockAvailability([{ productId: p.id, productName: p.name, quantity: qty }], { client: tx }); if (!stock.ok) throw new RejectedError(stock.error);
  return tx.customerSale.create({ data: { customerId, date, currency: "CDF", amountCdf: qty * sellingPrice, notes: tag, stockAccounted: true, lines: { create: [{ productId: p.id, productName: p.name, quantity: qty, unitPrice: sellingPrice, lineTotal: qty * sellingPrice }] } } });
});
// C) Supplier Goods Settlement — approved + goodsAccounted, at a settlement unit VALUE of the supplier's choosing.
const supplierSettle = (p: { id: string; name: string }, qty: number, unitValue: number, date: Date) => withAdvisoryLocks([[LOCK.SUPPLIER_BALANCE, supplierId], [LOCK.WAREHOUSE_STOCK, central!.id]], async (tx) => {
  const stock = await checkCentralStockAvailability([{ productId: p.id, productName: p.name, quantity: qty }], { client: tx }); if (!stock.ok) throw new RejectedError(stock.error);
  return tx.supplierGoodsSettlement.create({ data: { supplierId, branchId: null, date, currency: "CDF", totalValue: qty * unitValue, notes: tag, amountCdf: qty * unitValue, amountUsd: 0, goodsAccounted: true, status: "approved", createdById: userId, lines: { create: [{ productId: p.id, productName: p.name, quantity: qty, unitValue, lineTotal: qty * unitValue }] } } });
});
// D) Branch Goods Settlement — a RETURN branch → Central, approved + goodsAccounted at the accepted unit value.
async function branchReturn(p: { id: string; name: string }, qty: number, acceptedUnitValue: number, date: Date) {
  const s = await prisma.branchGoodsSettlement.create({ data: { branchId: branch!.id, centralBranchId: central!.id, date, currency: "CDF", totalValue: qty * acceptedUnitValue, notes: tag, amountCdf: qty * acceptedUnitValue, amountUsd: 0, goodsAccounted: true, status: "approved", createdById: userId, lines: { create: [{ productId: p.id, productName: p.name, quantity: qty, unitCost: acceptedUnitValue, lineTotal: qty * acceptedUnitValue }] } } });
  await prisma.stockMovement.create({ data: { settlementId: s.id, branchId: branch!.id, productId: p.id, type: "settlement", quantity: -qty, fromName: branch!.name, toName: central!.name, date } });
  return s;
}
const setPrice = (productId: string, unitCost: number, expected: number) => recordStockPriceChange({ productId, declarerId: null, unitCost, expectedUnitCost: expected }, userId);

describe("§18 — the owner's scenario (real database): purchase 2,000 ≠ declarer landed 2,100 ≠ Central carrying 2,500 ≠ selling 9,000 ≠ transfer 2,800", () => {
  test("A–D at 2,500, then Set New Price 3,000 and A–C again at 3,000 — every Central OUT leaves at the carrying cost, never a purchase, landed, base, selling or transaction price", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await product("owner", 777);
    // Purchase 100 @ 2,000 through the declarer with a 100 declaration fee → landed 2,100; dispatch all 100 to Central.
    await buy(p, 100, 2_000, D("2026-09-01"), true, 100);
    const landed = await dispatchToCentral(p, 100, D("2026-09-05"));
    assert.equal(landed, 2_100, "declarer landed cost");
    assert.deepEqual([(await centralRow(p.id)).available, (await centralRow(p.id)).unitCost], [100, 2_100], "Central receives the landed cost");
    // Establish a known Central carrying cost of 2,500: 100 more bought directly @ 2,900 → (210,000 + 290,000) / 200.
    await buy(p, 100, 2_900, D("2026-09-10"));
    const c0 = await centralRow(p.id); assert.deepEqual([c0.available, c0.unitCost, c0.stockValue], [200, 2_500, 500_000]);

    // A) Branch Goods Dispatch 10 at a 2,800 transfer price.
    const line = await branchDispatch(p, 10, 2_800, D("2026-09-11"));
    assert.deepEqual([line.inventoryUnitCost, line.inventoryCostCurrency, line.unitPrice], [2_500, "CDF", 2_800], "snapshot = Central carrying cost; transfer price separate");
    let c = await centralRow(p.id); assert.deepEqual([c.available, c.unitCost, c.stockValue], [190, 2_500, 475_000], "Central drops by 10 × 2,500");
    const b = (await branchRow(p.id))!; assert.deepEqual([b.quantity, b.unitCost, b.stockValue], [10, 2_500, 25_000], "the branch carries 10 × 2,500 — not 2,000, 2,100, 777 or 2,800");
    // B) Customer Sale 10 at 9,000.
    await sell(p, 10, 9_000, D("2026-09-12"));
    c = await centralRow(p.id); assert.deepEqual([c.available, c.unitCost, c.stockValue], [180, 2_500, 450_000], "10 × 2,500 left Central, not 10 × 9,000");
    // C) Supplier Goods Settlement 10 at the ORIGINAL purchase price 2,000 as the settlement value.
    await supplierSettle(p, 10, 2_000, D("2026-09-13"));
    c = await centralRow(p.id); assert.deepEqual([c.available, c.unitCost, c.stockValue], [170, 2_500, 425_000], "the settlement's 2,000 unit value never touches Central's carrying cost");
    // D) Branch Goods Settlement: 5 of the branch's 10 returned, accepted at 2,500 — an IN to Central at the accepted value (established rule).
    await branchReturn(p, 5, 2_500, D("2026-09-14"));
    c = await centralRow(p.id); assert.deepEqual([c.available, c.unitCost, c.stockValue], [175, 2_500, 437_500], "a return is Central IN at the accepted unit value");
    assert.deepEqual([(await branchRow(p.id))!.quantity, (await branchRow(p.id))!.stockValue], [5, 12_500], "the branch keeps 5 × 2,500");

    // Set New Price → 3,000. Then A–C again.
    const r = await setPrice(p.id, 3_000, 2_500); assert.ok(r.ok, JSON.stringify(r));
    const changeDate = (await prisma.stockPriceChange.findFirstOrThrow({ where: { productId: p.id } })).date;
    const later = (days: number) => new Date(changeDate.getTime() + days * 86_400_000);
    c = await centralRow(p.id); assert.deepEqual([c.available, c.unitCost, c.stockValue], [175, 3_000, 525_000]);
    const line2 = await branchDispatch(p, 10, 2_800, later(1));
    assert.equal(line2.inventoryUnitCost, 3_000, "the dispatch after the reprice snapshots 3,000 — not 2,500 and not 2,000");
    c = await centralRow(p.id); assert.deepEqual([c.available, c.unitCost, c.stockValue], [165, 3_000, 495_000]);
    await sell(p, 10, 9_000, later(2));
    c = await centralRow(p.id); assert.deepEqual([c.available, c.unitCost, c.stockValue], [155, 3_000, 465_000]);
    await supplierSettle(p, 10, 2_000, later(3));
    c = await centralRow(p.id); assert.deepEqual([c.available, c.unitCost, c.stockValue], [145, 3_000, 435_000]);
    // Branch Stock is its own weighted pool (lib/branchStockValuation.ts): inflows 10 @ 2,500 + 10 @ 3,000 = 55,000 / 20 = 2,750; 5 returned left at that average → 15 × 2,750.
    assert.deepEqual([(await branchRow(p.id))!.quantity, (await branchRow(p.id))!.unitCost, (await branchRow(p.id))!.stockValue], [15, 2_750, 41_250], "branch: its own weighted average of the two snapshots — never 2,000, 2,100, 777 or 2,800");
    // The declarer's own figures and the purchase line are untouched by all of it.
    assert.equal((await prisma.supplierPurchaseLine.findFirstOrThrow({ where: { productId: p.id, unitCost: 2_000 } })).declarationFee, 100);
    assert.equal((await prisma.product.findUniqueOrThrow({ where: { id: p.id } })).baseCost, 777, "Product Base Cost untouched and never used");
    // Product transaction history: the Set New Price row stays informational; the dispatch/settlement rows are real movements.
    const hist = (await getProductTransactionHistoryPage(p.id, 0, 100)).items;
    const snp = hist.find((x) => x.label === "Set New Price")!; assert.deepEqual([snp.quantity, snp.value, snp.priceChange?.unitCost], [0, null, 3_000]);
  });
  test("multiple products each leave at THEIR OWN Central carrying cost on one dispatch and one sale", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const a = await product("multi-a"), b = await product("multi-b");
    await buy(a, 100, 1_000, D("2026-09-01")); await buy(b, 100, 4_000, D("2026-09-01"));
    const d = await prisma.branchGoodsDispatch.create({ data: { branchId: branch!.id, warehouseId: central!.id, date: D("2026-09-02"), currency: "CDF", totalValue: 0, notes: tag, status: "submitted", lines: { create: [{ productId: a.id, productName: a.name, quantity: 10, unitPrice: 5, lineTotal: 50 }, { productId: b.id, productName: b.name, quantity: 10, unitPrice: 5, lineTotal: 50 }] } } });
    await prisma.stockMovement.createMany({ data: [a, b].map((p) => ({ dispatchId: d.id, branchId: central!.id, productId: p.id, type: "dispatch", quantity: -10, fromName: central!.name, toName: branch!.name, date: D("2026-09-02") })) });
    await withAdvisoryLocks([[LOCK.BRANCH_GOODS_BALANCE, branch!.id], [LOCK.WAREHOUSE_STOCK, central!.id]], async (tx) => {
      const current = await tx.branchGoodsDispatch.findUniqueOrThrow({ where: { id: d.id }, include: { lines: true } });
      const carrying = await getCentralCarryingUnitCosts(current.lines.map((l) => l.productId!));
      for (const l of current.lines) { const c = carrying.get(l.productId!)!; await tx.branchGoodsDispatchLine.update({ where: { id: l.id }, data: { inventoryUnitCost: c.unitCost, inventoryCostCurrency: c.currency } }); }
      await tx.branchGoodsDispatch.updateMany({ where: { id: d.id }, data: { status: "approved" } });
    });
    const lines = await prisma.branchGoodsDispatchLine.findMany({ where: { dispatchId: d.id } });
    assert.deepEqual(lines.map((l) => [l.productId, l.inventoryUnitCost]).sort(), [[a.id, 1_000], [b.id, 4_000]].sort());
    assert.deepEqual([(await centralRow(a.id)).stockValue, (await centralRow(b.id)).stockValue], [90_000, 360_000]);
  });
  test("concurrency: two Central OUT flows racing for the last units — a sale of 7 and a dispatch of 6 against 10 — exactly one passes; never negative", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await product("race"); await buy(p, 10, 2_000, D("2026-09-01"));
    const results = await Promise.allSettled([sell(p, 7, 9_000, D("2026-09-02")), branchDispatch(p, 6, 2_500, D("2026-09-02"))]);
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1, JSON.stringify(results.map((r) => r.status)));
    const left = (await centralRow(p.id)).available; assert.ok(left === 3 || left === 4, `left ${left}`);
  });
  test("historical rows untouched by every flow above", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    assert.equal(await snapshot(), baseline);
  });
});

describe("source — where each flow's inventory cost actually comes from (no purchase price, landed cost, base cost, selling or transaction price on a Central OUT)", () => {
  const dist = code("lib/distribution.ts"), actions = code("app/actions.ts");
  const loader = dist.slice(dist.indexOf("export async function getCentralStockCostEvents("), dist.indexOf("export async function getWarehouseStockRowsForWarehouses("));
  test("every Central OUT event is pushed with a negative quantity and NO cost — the engine ignores cost on outflows and values them at the running average", () => {
    assert.match(loader, /for \(const m of movements\) push\(m\.productId, m\.quantity, m\.dispatch\?\.date \?\? m\.date, m\.dispatch\?\.createdAt \?\? null, m\.dispatch \? "branch dispatch \(out\)" : "stock adjustment"\);/, "Branch Goods Dispatch: the movement row, no cost");
    assert.match(loader, /for \(const l of supplierSettlementLines\) push\(l\.productId, -l\.quantity, l\.settlement\.date, l\.settlement\.createdAt, "supplier goods settlement \(out\)"\);/);
    assert.match(loader, /for \(const l of customerSaleLines\) push\(l\.productId, -l\.quantity, l\.sale\.date, l\.sale\.createdAt, "customer sale \(out\)"\);/);
    assert.match(loader, /cost: quantity > 0 \? \(cost \?\? catalogCost\(productId\)\) : undefined/, "push: an outflow never carries a cost");
    assert.match(read("lib/stockCosting.ts"), /outflow:\s+quantity drops, P_current is unchanged/);
    for (const sel of ["supplierSettlementLines", "customerSaleLines"]) {
      const q = loader.slice(loader.indexOf(sel === "customerSaleLines" ? "prisma.customerSaleLine.findMany" : "prisma.supplierGoodsSettlementLine.findMany"));
      assert.doesNotMatch(q.slice(0, q.indexOf("})")), /unitPrice|unitValue|lineTotal|baseCost/, `${sel}: the OUT query reads quantity and dates only`);
    }
    assert.match(loader, /cost = l\.settlement\.goodsAccounted && productCurrency && l\.unitCost > 0\s*\? costFrom\(l\.unitCost, l\.settlement\.currency, productCurrency, l\.settlement\.exchangeRate \?\? undefined\)/, "Branch Goods Settlement is Central IN at the accepted value — the established incoming rule, kept");
  });
  test("Branch Goods Dispatch snapshots the carrying cost from the one canonical reader, under WAREHOUSE_STOCK, before the status flip — never from a line price or the client", () => {
    const b = fnBody(actions, "approveBranchGoodsDispatch");
    assert.match(b, /withAdvisoryLocks\(\[\[LOCK\.BRANCH_GOODS_BALANCE, [^\]]+\], \[LOCK\.WAREHOUSE_STOCK, [^\]]+\]\]/);
    assert.match(b, /const carrying = await getCentralCarryingUnitCosts\(current\.lines\.flatMap/);
    assert.match(b, /data: \{ inventoryUnitCost: c\.unitCost, inventoryCostCurrency: c\.currency \}/);
    assert.ok(b.indexOf("getCentralCarryingUnitCosts") < b.indexOf('data: { status: "approved"'), "snapshot before the compare-and-swap");
    assert.doesNotMatch(b, /inventoryUnitCost: (l|input)\.(unitPrice|inventoryUnitCost)|baseCost|lastPurchase/);
    const reader = dist.slice(dist.indexOf("export async function getCentralCarryingUnitCosts("), dist.indexOf("export type LatestPurchasePrice"));
    assert.match(reader, /getWarehouseStockRowsForWarehouses\(\[central\.id\], movement\)/); assert.doesNotMatch(reader, /baseCost|lastPurchase|purchaseLine/);
    assert.match(read("lib/branchStockValuation.ts"), /never Product\.baseCost/i);
  });
  test("Customer Sale and Supplier Goods Settlement write no cost of their own anywhere — only quantities, under the stock lock; their prices are transaction fields", () => {
    for (const fn of ["createCustomerSale", "updateCustomerSale", "approveSupplierGoodsSettlement", "createSupplierGoodsSettlement"]) {
      const b = fnBody(actions, fn);
      assert.doesNotMatch(b, /inventoryUnitCost|baseCost|getLatestPurchasePrice|stockMovement\.create/, fn);
      assert.match(b, /WAREHOUSE_STOCK/, `${fn}: stock lock`);
    }
    assert.doesNotMatch(fnBody(actions, "approveBranchGoodsSettlement"), /checkCentralStockAvailability|WAREHOUSE_STOCK/, "a return never takes stock OUT of Central, so it takes no Central gate");
  });
  test("no second costing engine: computeMovingAverageCosts is called only by the one Central reader; nothing values a Central OUT from purchase data", () => {
    const all = ["lib/distribution.ts", "lib/declarers.ts", "lib/customers.ts", "lib/metrics.ts", "lib/reports.ts", "lib/managementSummary.ts", "lib/dashboardOverview.ts", "app/actions.ts"].map((f) => [f, code(f)] as const);
    assert.equal(all.reduce((n, [, s]) => n + (s.match(/computeMovingAverageCosts\(/g) ?? []).length, 0), 2, "exactly the two walks in getWarehouseStockRowsForWarehouses");
    for (const [f, s] of all) assert.doesNotMatch(s, /(sale|settlement|dispatch)[A-Za-z]*(Cost|Value)\s*=\s*[^;]*(lastPurchasePrice|purchaseLine\.unitCost|\.baseCost)/, `${f}: no OUT valued from purchase data`);
  });
});
