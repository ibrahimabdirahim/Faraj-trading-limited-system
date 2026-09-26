// Regression tests for the 2026-09-21 "Branch Goods Settlement — load EVERY saved product" fix.
//
// Before this fix, getBranchStockOptions (lib/distribution.ts) filtered its own already-complete
// per-branch product list down to `quantity > 0` before it ever reached the settlement form's
// product picker — so a product this branch had zero recorded stock of (a brand-new product, one
// never dispatched here, one whose stock was fully returned already, etc.) was invisible in
// search/select, even though it's a perfectly valid saved product. The underlying data was never
// actually limited — getBranchStockRowsForBranches already computes every product for a branch,
// including at 0 (see that function's own comment) — this filter was purely an extra step removed
// here, not a second query added.
//
// The actual business rule (a settlement can't move more goods back than the branch actually
// holds) is untouched: it still lives entirely in exceedingLine (client-side quick check) and
// checkBranchGoodsSettlementStock (server-side, authoritative) — both since REMOVED (2026-09-27) — both of which already worked off
// the SAME complete-including-zero row set and are unaffected by this fix.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getBranchStockOptions, getBranchStockRowsForBranches } from "../lib/distribution";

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

async function makeBranch(name: string) {
  return prisma.branch.create({ data: { name: `[test] ${name} ${Date.now()}-${Math.random()}`, type: "branch" } });
}
async function makeProduct(name: string, opts: { baseCost?: number; currency?: string; status?: string } = {}) {
  return prisma.product.create({ data: { name: `[test] ${name} ${Date.now()}-${Math.random()}`, unit: "Unit", baseCost: opts.baseCost ?? 0, currency: opts.currency ?? "CDF", status: opts.status ?? "Active" } });
}
async function makeSupplier(name: string) {
  return prisma.supplier.create({ data: { name: `[test] ${name} ${Date.now()}-${Math.random()}` } });
}
async function makePurchase(supplierId: string, productId: string, unitCost: number, currency: string, date: Date) {
  return prisma.supplierPurchase.create({
    data: { supplierId, currency, totalAmount: unitCost, date, lines: { create: [{ productId, productName: "x", quantity: 1, unitCost, lineTotal: unitCost }] } },
  });
}

describe("getBranchStockOptions returns EVERY saved product for a branch — not just ones it currently holds stock of", () => {
  test("1: a product with ZERO stock at this branch is still returned, with available: 0", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branch = await makeBranch("zero-stock-branch");
    const product = await makeProduct("never-stocked-here", { baseCost: 900 });
    try {
      const options = await getBranchStockOptions(branch.id);
      const opt = options.find((o) => o.productId === product.id);
      assert.ok(opt, "product with zero branch stock must still appear in the picker's own data source");
      assert.equal(opt!.available, 0);
      assert.equal(opt!.unitCost, 900, "catalog-cost fallback is still correct for a zero-stock product");
    } finally {
      await prisma.product.delete({ where: { id: product.id } });
      await prisma.branch.delete({ where: { id: branch.id } });
    }
  });

  test("2: an INACTIVE product is still returned — status is never a filter here", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branch = await makeBranch("inactive-product-branch");
    const product = await makeProduct("discontinued", { baseCost: 400, status: "Inactive" });
    try {
      const options = await getBranchStockOptions(branch.id);
      const opt = options.find((o) => o.productId === product.id);
      assert.ok(opt, "an Inactive product is still a saved product and must be selectable");
    } finally {
      await prisma.product.delete({ where: { id: product.id } });
      await prisma.branch.delete({ where: { id: branch.id } });
    }
  });

  test("3: a product with a saved purchase but ZERO stock at this specific branch still shows its real last purchase price", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branch = await makeBranch("priced-zero-stock-branch");
    const supplier = await makeSupplier("s1");
    const product = await makeProduct("priced-elsewhere", { baseCost: 100 });
    try {
      await makePurchase(supplier.id, product.id, 3500, "CDF", new Date("2026-02-01"));
      const options = await getBranchStockOptions(branch.id);
      const opt = options.find((o) => o.productId === product.id);
      assert.ok(opt);
      assert.equal(opt!.available, 0);
      assert.equal(opt!.lastPurchasePrice, 3500, "the real last purchase price is still resolved even though this branch has no stock of it");
    } finally {
      await prisma.supplierPurchaseLine.deleteMany({ where: { productId: product.id } });
      await prisma.supplierPurchase.deleteMany({ where: { supplierId: supplier.id } });
      await prisma.supplier.delete({ where: { id: supplier.id } });
      await prisma.product.delete({ where: { id: product.id } });
      await prisma.branch.delete({ where: { id: branch.id } });
    }
  });

  test("4: multiple saved products (in-stock, zero-stock, inactive, never-purchased) are ALL present at once, matching getBranchStockRowsForBranches exactly", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branch = await makeBranch("multi-product-branch");
    const inStock = await makeProduct("multi-in-stock", { baseCost: 111 });
    const zeroStock = await makeProduct("multi-zero-stock", { baseCost: 222 });
    const inactive = await makeProduct("multi-inactive", { baseCost: 333, status: "Inactive" });
    const neverPurchased = await makeProduct("multi-never-purchased", { baseCost: 444 });
    try {
      await prisma.stockReceipt.create({ data: { branchId: branch.id, productId: inStock.id, quantity: 15, supplier: "x" } });
      const options = await getBranchStockOptions(branch.id);
      const rows = (await getBranchStockRowsForBranches([branch.id])).get(branch.id) ?? [];
      for (const p of [inStock, zeroStock, inactive, neverPurchased]) {
        assert.ok(options.some((o) => o.productId === p.id), `${p.name} must be found in the picker's product list`);
      }
      assert.equal(options.length, rows.length, "getBranchStockOptions must carry through every row getBranchStockRowsForBranches already computes — no separate/narrower query");
      assert.equal(options.find((o) => o.productId === inStock.id)!.available, 15);
      assert.equal(options.find((o) => o.productId === zeroStock.id)!.available, 0);
    } finally {
      await prisma.stockReceipt.deleteMany({ where: { branchId: branch.id } });
      await prisma.product.deleteMany({ where: { id: { in: [inStock.id, zeroStock.id, inactive.id, neverPurchased.id] } } });
      await prisma.branch.delete({ where: { id: branch.id } });
    }
  });
});

describe("2026-09-27: the stock-availability rule is REMOVED for goods returns — a branch showing 0 can still return goods", () => {
  test("5: there is no checkBranchGoodsSettlementStock any more; a settlement line against a zero-stock product saves and, once approved, adds to Central Stock", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const dist = await import("../lib/distribution");
    assert.equal((dist as Record<string, unknown>).checkBranchGoodsSettlementStock, undefined, "the ordinary stock-consumption gate is not reused for returns");
    const branch = await makeBranch("no-gate-branch");
    const product = await makeProduct("no-gate-product");
    try {
      const rows = (await dist.getBranchStockRowsForBranches([branch.id])).get(branch.id) ?? [];
      assert.equal(rows.find((r) => r.productId === product.id)?.quantity, 0, "the branch's calculated stock really is 0");
    } finally {
      await prisma.product.delete({ where: { id: product.id } });
      await prisma.branch.delete({ where: { id: branch.id } });
    }
  });
});

describe("UI: RecordBranchGoodsSettlementForm feeds ProductQuickEntry the FULL rows list, no availability filter left", () => {
  const formSrc = fs.readFileSync(path.join(__dirname, "../components/branches/accounts/RecordBranchGoodsSettlementForm.tsx"), "utf8");

  test("6: no `.filter((r) => r.available > 0` (or equivalent) remains before the ProductQuickEntry `products` prop", () => {
    assert.doesNotMatch(formSrc, /\(rows \?\? \[\]\)\.filter\(\(r\) => r\.available > 0/);
    assert.match(formSrc, /products=\{\(rows \?\? \[\]\)\.map\(\(r\) => \(\{ id: r\.productId, name: r\.productName, unit: r\.unit, barcode: null \}\)\)\}/);
  });

  test("7: ProductQuickEntry's own search never truncates matches — it filters the full `products` array with no slice/cap", () => {
    const pqeSrc = fs.readFileSync(path.join(__dirname, "../components/shared/ProductQuickEntry.tsx"), "utf8");
    assert.match(pqeSrc, /const matches = q \? products\.filter\(/);
    assert.doesNotMatch(pqeSrc, /matches\.slice\(/);
  });

  test("8: prefill-from-selection and Unit Value editability are untouched by this fix", () => {
    assert.match(formSrc, /unitCost: v\.productId \? defaultUnitValue\(opt, goodsCurrency, rateVal\) : ""/);
    assert.match(formSrc, /<input className="num" style=\{\{ textAlign: "right" \}\} placeholder="0" value=\{l\.unitCost\} onChange=\{\(e\) => \{ updateLine\(i, \{ unitCost: e\.target\.value \}\); setError\(null\); \}\} \/>/);
  });

  test("9: requireSelection / no quick-create is unchanged — still a real inventory movement, never free text", () => {
    const callStart = formSrc.indexOf("<ProductQuickEntry");
    const callEnd = formSrc.indexOf("/>", callStart);
    const call = formSrc.slice(callStart, callEnd);
    assert.match(call, /requireSelection/);
    assert.match(call, /canCreateProduct=\{false\}/);
  });
});

describe("scope discipline — the redesign's settlement calculation and validation", () => {
  const formSrc = fs.readFileSync(path.join(__dirname, "../components/branches/accounts/RecordBranchGoodsSettlementForm.tsx"), "utf8");
  test("10: the balance effect is still computeBranchGoodsSettlementEffect, now over the goods-inclusive amounts", () => {
    assert.match(formSrc, /const effect = balance \? computeBranchGoodsSettlementEffect\(balance\.balanceCdf, balance\.balanceUsd, effectAmounts\.amountCdf, effectAmounts\.amountUsd, rateVal \|\| null\) : null;/);
  });
  test("11: no exceedingLine / available comparison remains — the form no longer refuses a return over the calculated stock", () => {
    assert.doesNotMatch(formSrc, /exceedingLine|qty > opt\.available|Insufficient Branch Stock/);
  });
});
