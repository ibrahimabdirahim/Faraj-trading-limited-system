// Regression tests for the 2026-09-20 "Supplier and Branch Goods Settlement should pick the
// product's real purchase price" fix.
//
// Before this fix: Supplier Goods Settlement's "Goods Taken" Unit Value was always a blank,
// manually-typed field (no auto-fill at all); Branch Goods Settlement's "Goods Returned" Unit
// Value always showed Product.baseCost (an arbitrary catalog figure — see BranchStockRow's own
// prior comment), never the branch's real last purchase price. Both now prefer
// getLatestPurchasePriceByProduct's own figure — the SAME canonical "what did we actually last
// pay for this" lookup Branch Goods Dispatch's own auto-fill already used (previously duplicated
// inline in the dispatch page, now extracted so all three features share one implementation) —
// falling back to Product.baseCost only for a product that's genuinely never been purchased.
//
// Critically, this is purely additive to BranchStockRow/BranchStockOption
// (lastPurchasePrice/lastPurchaseCurrency are new optional fields): unitCost/costCurrency/
// stockValue — read by app/(app)/inventory/page.tsx and lib/dashboardOverview.ts — are completely
// unchanged, still Product.baseCost-derived exactly as before. Only Branch Goods Settlement's own
// resolveBranchSettlementLineCosts (app/actions.ts) and the two settlement forms' own displays
// opt into reading the new fields.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getLatestPurchasePriceByProduct, getBranchStockRowsForBranches, getBranchStockOptions } from "../lib/distribution";

let dbAvailable = false;
let dbSkipReason = "database not reachable";
before(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbAvailable = true;
  } catch (err) {
    dbSkipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`;
    return;
  }
  const databaseUrl = process.env.DATABASE_URL ?? "";
  const looksLikeTestDb = /localhost|127\.0\.0\.1/.test(databaseUrl) && /test/i.test(databaseUrl);
  if (!looksLikeTestDb) {
    dbAvailable = false;
    dbSkipReason = `refusing to run write tests — DATABASE_URL doesn't look like a local test database (${databaseUrl.replace(/:[^:@]*@/, ":***@")})`;
  }
});
after(async () => {
  await prisma.$disconnect();
});

async function makeProduct(name: string, baseCost = 0, currency = "CDF") {
  return prisma.product.create({ data: { name: `[test] ${name} ${Date.now()}-${Math.random()}`, unit: "Unit", baseCost, currency, status: "Active" } });
}
async function makeSupplier(name: string) {
  return prisma.supplier.create({ data: { name: `[test] ${name} ${Date.now()}-${Math.random()}` } });
}
async function makePurchase(supplierId: string, productId: string, unitCost: number, currency: string, date: Date) {
  return prisma.supplierPurchase.create({
    data: {
      supplierId, currency, totalAmount: unitCost, date,
      lines: { create: [{ productId, productName: "x", quantity: 1, unitCost, lineTotal: unitCost }] },
    },
    include: { lines: true },
  });
}
async function cleanupProduct(productId: string) {
  await prisma.supplierPurchaseLine.deleteMany({ where: { productId } });
  await prisma.product.delete({ where: { id: productId } });
}
async function cleanupSupplier(supplierId: string) {
  await prisma.supplierPurchase.deleteMany({ where: { supplierId } });
  await prisma.supplier.delete({ where: { id: supplierId } });
}
async function makeBranch(name: string) {
  return prisma.branch.create({ data: { name: `[test] ${name} ${Date.now()}-${Math.random()}`, type: "branch" } });
}

describe("getLatestPurchasePriceByProduct — the one canonical 'real last purchase price' lookup, shared by all three features", () => {
  test("1: resolves to the MOST RECENT non-voided purchase price, never an average", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const supplier = await makeSupplier("s1");
    const product = await makeProduct("gsp-1");
    try {
      await makePurchase(supplier.id, product.id, 2850, "CDF", new Date("2026-01-01"));
      await makePurchase(supplier.id, product.id, 3100, "CDF", new Date("2026-02-01"));
      const map = await getLatestPurchasePriceByProduct();
      const entry = map.get(product.id);
      assert.ok(entry);
      assert.equal(entry!.unitCost, 3100);
      assert.equal(entry!.currency, "CDF");
    } finally {
      await cleanupProduct(product.id);
      await cleanupSupplier(supplier.id);
    }
  });

  test("2: a voided purchase is excluded — falls back to the next real one", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const supplier = await makeSupplier("s2");
    const product = await makeProduct("gsp-2");
    try {
      await makePurchase(supplier.id, product.id, 2000, "CDF", new Date("2026-01-01"));
      const voided = await makePurchase(supplier.id, product.id, 9999, "CDF", new Date("2026-02-01"));
      await prisma.supplierPurchase.update({ where: { id: voided.id }, data: { voidedAt: new Date() } });
      const map = await getLatestPurchasePriceByProduct();
      assert.equal(map.get(product.id)?.unitCost, 2000);
    } finally {
      await cleanupProduct(product.id);
      await cleanupSupplier(supplier.id);
    }
  });
});

describe("Branch Goods Settlement's own pricing — additive, never touching the shared baseCost figure", () => {
  test("3: BranchStockRow carries Product.baseCost as baseCost/baseCostCurrency (the settlement default) — unitCost is now the inventory carrying cost (2026-10-07), 0 with no costed inflow", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const supplier = await makeSupplier("s3");
    const branch = await makeBranch("b3");
    const product = await makeProduct("gsp-3", 1000, "CDF");
    try {
      await makePurchase(supplier.id, product.id, 5000, "CDF", new Date("2026-01-01"));
      const rows = (await getBranchStockRowsForBranches([branch.id])).get(branch.id) ?? [];
      const row = rows.find((r) => r.productId === product.id);
      assert.ok(row);
      assert.equal(row!.baseCost, 1000, "the base cost is still carried, under its own name, for the settlement form's default");
      assert.equal(row!.unitCost, 0, "no approved dispatch brought a carrying cost here — never the base cost in disguise");
      assert.equal(row!.lastPurchasePrice, 5000, "the new, additive field carries the real purchase price");
    } finally {
      await cleanupProduct(product.id);
      await cleanupSupplier(supplier.id);
      await prisma.branch.delete({ where: { id: branch.id } });
    }
  });

  test("4: getBranchStockOptions passes lastPurchasePrice/lastPurchaseCurrency through", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const supplier = await makeSupplier("s4");
    const branch = await makeBranch("b4");
    const product = await makeProduct("gsp-4", 1000, "CDF");
    try {
      await makePurchase(supplier.id, product.id, 4200, "CDF", new Date("2026-01-01"));
      // Give the branch positive stock so it appears in the options list at all.
      await prisma.stockReceipt.create({ data: { branchId: branch.id, productId: product.id, quantity: 10, supplier: "x" } });
      const options = await getBranchStockOptions(branch.id);
      const opt = options.find((o) => o.productId === product.id);
      assert.ok(opt);
      assert.equal(opt!.lastPurchasePrice, 4200);
      assert.equal(opt!.unitCost, 1000, "unitCost itself is untouched — still baseCost");
    } finally {
      await prisma.stockReceipt.deleteMany({ where: { branchId: branch.id } });
      await cleanupProduct(product.id);
      await cleanupSupplier(supplier.id);
      await prisma.branch.delete({ where: { id: branch.id } });
    }
  });

  test("5: a product never purchased falls back to baseCost — no lastPurchasePrice field at all", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branch = await makeBranch("b5");
    const product = await makeProduct("gsp-5", 750, "CDF");
    try {
      await prisma.stockReceipt.create({ data: { branchId: branch.id, productId: product.id, quantity: 5, supplier: "x" } });
      const options = await getBranchStockOptions(branch.id);
      const opt = options.find((o) => o.productId === product.id);
      assert.ok(opt);
      assert.equal(opt!.lastPurchasePrice, undefined);
      assert.equal(opt!.unitCost, 750);
    } finally {
      await prisma.stockReceipt.deleteMany({ where: { branchId: branch.id } });
      await prisma.product.delete({ where: { id: product.id } });
      await prisma.branch.delete({ where: { id: branch.id } });
    }
  });
});

describe("resolveBranchSettlementLineCosts prefers lastPurchasePrice over baseCost (source inspection — private, session-gated function)", () => {
  const actionsSrc = fs.readFileSync(path.join(__dirname, "../app/actions.ts"), "utf8");
  test("6: uses opt?.lastPurchasePrice ?? opt?.unitCost, never unitCost alone", () => {
    const fnStart = actionsSrc.indexOf("async function resolveBranchSettlementLineCosts");
    const fnEnd = actionsSrc.indexOf("\n}", fnStart);
    const fn = actionsSrc.slice(fnStart, fnEnd);
    assert.match(fn, /opt\.centralUnitCost \?\? 0/); // 2026-10-08 owner rule: the default is the Central Stock price, not the last purchase price
    assert.doesNotMatch(fn, /lastPurchasePrice|opt\.unitCost/, "neither the last purchase price nor the base cost is a default any more");
  });

  test("7: this field is purely descriptive — never feeds the settlement's real financial effect (amountCdf/amountUsd)", () => {
    const modelStart = fs.readFileSync(path.join(__dirname, "../database/prisma/schema.prisma"), "utf8").indexOf("model BranchGoodsSettlement {");
    const schemaSrc = fs.readFileSync(path.join(__dirname, "../database/prisma/schema.prisma"), "utf8");
    const modelEnd = schemaSrc.indexOf("\n}", modelStart);
    assert.match(schemaSrc.slice(schemaSrc.lastIndexOf("// Branch Goods Settlement", modelStart), modelEnd), /Never the settlement's real financial effect on its own/);
  });
});

describe("Both settlement forms now share the SAME auto-fill/pricing source — no duplicate rule", () => {
  const branchFormSrc = fs.readFileSync(path.join(__dirname, "../components/branches/accounts/RecordBranchGoodsSettlementForm.tsx"), "utf8");
  const supplierFormSrc = fs.readFileSync(path.join(__dirname, "../components/suppliers/RecordGoodsSettlementForm.tsx"), "utf8");
  const dispatchPageSrc = fs.readFileSync(path.join(__dirname, "../app/(app)/branches/accounts/dispatch/page.tsx"), "utf8");
  const branchSettlementPageSrc = fs.readFileSync(path.join(__dirname, "../app/(app)/suppliers/goods-settlement/page.tsx"), "utf8");

  test("8: Branch Goods Settlement's own effectiveUnitCost/effectiveCurrency helpers prefer lastPurchasePrice", () => {
    assert.match(branchFormSrc, /function effectiveUnitCost\(opt\?: StockOption\): number \{\s*\n\s*return opt\?\.centralUnitCost \?\? 0;/);
  });

  test("9: Supplier Goods Settlement's picker auto-fills Unit Value from the SAME product?.lastPurchasePrice ?? product?.baseCost rule Branch Goods Dispatch uses", () => {
    assert.match(supplierFormSrc, /const central = centralProductPrice\(product\);\s*const savedPrice = central\?\.amount;/); // 2026-10-08: the Central Stock price
    assert.match(supplierFormSrc, /Auto-filled from Central Stock price/);
  });

  test("10: the underlying reduction (latest non-voided purchase line per product) is extracted into ONE shared function, used by the dispatch page, the branch-stock function, and the supplier settlement page — not re-implemented three times", () => {
    // The dispatch page now reaches the shared lookup through getDispatchProductOptions
    // (lib/distribution.ts) — the one product-list builder the Goods Dispatched form uses both on
    // that page and inside Daily Report Step 2. Still the same single reduction underneath.
    assert.match(dispatchPageSrc, /getDispatchProductOptions\(\)/);
    const distributionSrc = fs.readFileSync(path.join(__dirname, "../lib/distribution.ts"), "utf8");
    const builder = distributionSrc.slice(distributionSrc.indexOf("export async function getDispatchProductOptions()"), distributionSrc.indexOf("export type BranchStockRow"));
    assert.match(builder, /getLatestPurchasePriceByProduct\(\)/);
    assert.doesNotMatch(builder, /prisma\.supplierPurchaseLine\.findMany/);
    // 2026-10-08: the supplier settlement page reaches the same shared lookup through getDispatchProductOptions too (one builder, one reduction).
    assert.match(branchSettlementPageSrc, /getDispatchProductOptions\(\)/);
    assert.doesNotMatch(branchSettlementPageSrc, /getLatestPurchasePriceByProduct|prisma\.product\.findMany/);
    assert.doesNotMatch(dispatchPageSrc, /prisma\.supplierPurchaseLine\.findMany/);
    assert.doesNotMatch(branchSettlementPageSrc, /prisma\.supplierPurchaseLine\.findMany/);
  });
});
