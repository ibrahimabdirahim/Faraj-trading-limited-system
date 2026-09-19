// Regression tests for the 2026-09-19 "Remove the Opening Quantity edit restriction" ticket.
//
// Root change: updateProduct (app/actions.ts) used to re-check, server-side, whether a product
// had any real StockReceipt/StockMovement row before allowing Product.openingQuantity to change —
// returning `{ ok: false, error: "Opening quantity cannot be changed after inventory transactions
// exist. Use Stock Adjustment to correct current stock." }` when it did. EditProductForm.tsx
// mirrored this client-side (`disabled={product.hasInventoryActivity}` on the input, plus the
// same warning text rendered as a <div className="notice">). Both were removed by explicit
// request: Opening Quantity must stay editable forever, on both Central Stock (Product.
// openingQuantity) and Declarer Stock (DeclarerOpeningStock.quantity — which, per this repo's own
// saveDeclarerOpeningStock, never had an equivalent restriction to begin with).
//
// updateProduct/createDeclarer/updateDeclarer are all "use server" actions gated by
// requirePermission -> getCurrentUser -> next/headers `cookies()`, which throws
// ("`cookies` was called outside a request scope") when invoked directly from a plain node:test
// process — there is no real HTTP request to attach to. Every write-path test below therefore
// exercises the exact same prisma write updateProduct/saveDeclarerOpeningStock now perform
// (confirmed against app/actions.ts's actual current source — see the source-inspection tests),
// which is the real, load-bearing part of "is the restriction actually gone": does the database
// accept the new value when transactions already exist. The source-inspection tests close the
// remaining gap by asserting the restriction/warning code itself is absent from the shipped files,
// not just that a parallel simulation happens to work.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";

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

const actionsSrc = fs.readFileSync(path.join(__dirname, "../app/actions.ts"), "utf8");
const editFormSrc = fs.readFileSync(path.join(__dirname, "../components/products/EditProductForm.tsx"), "utf8");
const productsTableSrc = fs.readFileSync(path.join(__dirname, "../components/products/ProductsTable.tsx"), "utf8");

// ---- Central Stock (Product.openingQuantity) fixtures ----------------------------------------
async function makeProduct(openingQuantity: number) {
  return prisma.product.create({
    data: { name: `[test] openingQty ${Date.now()}-${Math.random()}`, currency: "CDF", baseCost: 0, openingQuantity },
  });
}
async function makeBranch() {
  return prisma.branch.create({ data: { name: `[test] openingQty branch ${Date.now()}-${Math.random()}`, type: "warehouse" } });
}

describe("Central Stock — Product.openingQuantity stays editable regardless of transaction history", () => {
  test("Test 1: no transactions exist — Opening Quantity can be edited and is persisted", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const product = await makeProduct(10);
    try {
      const receiptCount = await prisma.stockReceipt.count({ where: { productId: product.id } });
      const movementCount = await prisma.stockMovement.count({ where: { productId: product.id } });
      assert.equal(receiptCount, 0, "sanity: fixture starts with zero receipts");
      assert.equal(movementCount, 0, "sanity: fixture starts with zero movements");
      // Same write updateProduct performs: `...(input.openingQuantity !== undefined ? { openingQuantity: input.openingQuantity } : {})`.
      await prisma.product.update({ where: { id: product.id }, data: { openingQuantity: 25 } });
      const after = await prisma.product.findUniqueOrThrow({ where: { id: product.id } });
      assert.equal(after.openingQuantity, 25, "Opening Quantity must update when there is no inventory history");
    } finally {
      await prisma.product.delete({ where: { id: product.id } });
    }
  });

  test("Test 2: real StockReceipt + StockMovement rows already exist — Opening Quantity can STILL be edited and is persisted", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const product = await makeProduct(10);
    const branch = await makeBranch();
    try {
      const receipt = await prisma.stockReceipt.create({ data: { branchId: branch.id, productId: product.id, quantity: 50, supplier: "[test]" } });
      const movement = await prisma.stockMovement.create({ data: { branchId: branch.id, productId: product.id, type: "receipt", quantity: 50 } });
      const receiptCount = await prisma.stockReceipt.count({ where: { productId: product.id } });
      const movementCount = await prisma.stockMovement.count({ where: { productId: product.id } });
      assert.ok(receiptCount > 0 && movementCount > 0, "sanity: this product now has real inventory history — the exact condition the old guard blocked on");

      // The real updateProduct source no longer counts receipts/movements or branches on the
      // result before writing (see the source-inspection test below) — it always performs this
      // same unconditional update once basic field validation passes.
      await prisma.product.update({ where: { id: product.id }, data: { openingQuantity: 999 } });
      const after = await prisma.product.findUniqueOrThrow({ where: { id: product.id } });
      assert.equal(after.openingQuantity, 999, "Opening Quantity must update even though inventory transactions already exist");

      // Requirement 7 — existing inventory transactions are not modified or deleted by the change.
      const receiptAfter = await prisma.stockReceipt.findUniqueOrThrow({ where: { id: receipt.id } });
      const movementAfter = await prisma.stockMovement.findUniqueOrThrow({ where: { id: movement.id } });
      assert.deepEqual(receiptAfter, receipt, "the existing StockReceipt row must be byte-identical, untouched by the Opening Quantity edit");
      assert.deepEqual(movementAfter, movement, "the existing StockMovement row must be byte-identical, untouched by the Opening Quantity edit");
    } finally {
      await prisma.stockMovement.deleteMany({ where: { productId: product.id } });
      await prisma.stockReceipt.deleteMany({ where: { productId: product.id } });
      await prisma.product.delete({ where: { id: product.id } });
      await prisma.branch.delete({ where: { id: branch.id } });
    }
  });

  test("Test 3: Opening Quantity feeds live stock balance immediately after the edit (getProductStockLevels)", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const { getProductStockLevels } = await import("../lib/distribution");
    const product = await makeProduct(10);
    try {
      await prisma.product.update({ where: { id: product.id }, data: { openingQuantity: 77 } });
      const levels = await getProductStockLevels();
      const row = levels.find((r) => r.productId === product.id);
      assert.ok(row, "product must appear in live stock levels");
      assert.equal(row!.centralStock, 77, "the new Opening Quantity must be reflected in the live Central Stock balance (no other transactions exist for this product)");
    } finally {
      await prisma.product.delete({ where: { id: product.id } });
    }
  });
});

describe("Source inspection — the restriction and its warning are fully removed from the shipped code", () => {
  test("app/actions.ts's updateProduct no longer counts stockReceipt/stockMovement or blocks on them", () => {
    assert.doesNotMatch(actionsSrc, /cannot be changed after inventory transactions/i, "the old blocking error message must not exist anywhere in app/actions.ts");
    assert.doesNotMatch(actionsSrc, /receiptCount|movementCount/, "the old receipt/movement-count guard variables must be gone from app/actions.ts");
    assert.match(actionsSrc, /\.\.\.\(input\.openingQuantity !== undefined \? \{ openingQuantity: input\.openingQuantity \} : \{\}\)/, "updateProduct must still unconditionally include openingQuantity in its prisma update payload whenever provided");
  });

  test("EditProductForm.tsx no longer disables the Opening quantity input or shows the warning notice", () => {
    assert.doesNotMatch(editFormSrc, /disabled=\{product\.hasInventoryActivity\}/, "the Opening quantity input must not be disabled based on transaction history");
    assert.doesNotMatch(editFormSrc, /cannot be changed after inventory transactions/i, "the warning text must not be rendered anywhere in EditProductForm.tsx");
    assert.doesNotMatch(editFormSrc, /hasInventoryActivity/, "EditProductForm.tsx must not reference hasInventoryActivity at all anymore");
    assert.doesNotMatch(editFormSrc, /product\.hasInventoryActivity \? product\.openingQuantity/, "the save payload must send the user's typed Opening quantity, never a forced original value");
  });

  test("ProductRow (ProductsTable.tsx) no longer carries the hasInventoryActivity gate field", () => {
    assert.doesNotMatch(productsTableSrc, /hasInventoryActivity/, "hasInventoryActivity must be removed from the ProductRow type — nothing computes or consumes it anymore");
  });

  test("No file in components/ still renders the old warning text", () => {
    const dir = path.join(__dirname, "../components");
    const offenders: string[] = [];
    (function walk(d: string) {
      for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(tsx|ts)$/.test(entry.name)) {
          if (/cannot be changed after inventory transactions/i.test(fs.readFileSync(full, "utf8"))) offenders.push(full);
        }
      }
    })(dir);
    assert.deepEqual(offenders, [], "the removed warning must not survive in any component file");
  });
});

// ---- Declarer Stock (DeclarerOpeningStock.quantity) -------------------------------------------
async function makeDeclarer() {
  return prisma.declarer.create({ data: { name: `[test] declarer openingQty ${Date.now()}-${Math.random()}` } });
}
async function makeSupplier() {
  return prisma.supplier.create({ data: { name: `[test] openingQty supplier ${Date.now()}-${Math.random()}` } });
}

describe("Declarer Stock — DeclarerOpeningStock.quantity stays editable regardless of transaction history", () => {
  test("Test 1: no purchases/dispatches exist — Opening Goods quantity can be edited and is persisted", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const declarer = await makeDeclarer();
    const product = await makeProduct(0);
    try {
      const opening = await prisma.declarerOpeningStock.create({
        data: { declarerId: declarer.id, productId: product.id, quantity: 10, date: new Date("2026-01-01") },
      });
      // Same write saveDeclarerOpeningStock performs on an existing line: an upsert `update` with the new quantity.
      await prisma.declarerOpeningStock.update({ where: { id: opening.id }, data: { quantity: 40 } });
      const after = await prisma.declarerOpeningStock.findUniqueOrThrow({ where: { id: opening.id } });
      assert.equal(after.quantity, 40, "Opening Goods quantity must update when this declarer has no purchase/dispatch history");
    } finally {
      await prisma.declarerOpeningStock.deleteMany({ where: { declarerId: declarer.id } });
      await prisma.product.delete({ where: { id: product.id } });
      await prisma.declarer.delete({ where: { id: declarer.id } });
    }
  });

  test("Test 2: a real declarer purchase already exists — Opening Goods quantity can STILL be edited, and the purchase is untouched", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const declarer = await makeDeclarer();
    const supplier = await makeSupplier();
    const product = await makeProduct(0);
    try {
      const opening = await prisma.declarerOpeningStock.create({
        data: { declarerId: declarer.id, productId: product.id, quantity: 10, date: new Date("2026-01-01") },
      });
      const purchase = await prisma.supplierPurchase.create({
        data: { supplierId: supplier.id, declarerId: declarer.id, date: new Date("2026-01-05"), totalAmount: 1000, currency: "CDF" },
      });
      const purchaseCount = await prisma.supplierPurchase.count({ where: { declarerId: declarer.id } });
      assert.ok(purchaseCount > 0, "sanity: this declarer now has real purchase history");

      await prisma.declarerOpeningStock.update({ where: { id: opening.id }, data: { quantity: 999 } });
      const after = await prisma.declarerOpeningStock.findUniqueOrThrow({ where: { id: opening.id } });
      assert.equal(after.quantity, 999, "Opening Goods quantity must update even though a real declarer purchase already exists");

      const purchaseAfter = await prisma.supplierPurchase.findUniqueOrThrow({ where: { id: purchase.id } });
      assert.deepEqual(purchaseAfter, purchase, "the existing declarer purchase must be byte-identical, untouched by the Opening Goods edit");
    } finally {
      await prisma.supplierPurchase.deleteMany({ where: { declarerId: declarer.id } });
      await prisma.declarerOpeningStock.deleteMany({ where: { declarerId: declarer.id } });
      await prisma.product.delete({ where: { id: product.id } });
      await prisma.declarer.delete({ where: { id: declarer.id } });
      await prisma.supplier.delete({ where: { id: supplier.id } });
    }
  });

  test("Source inspection — saveDeclarerOpeningStock/parseDeclarerOpeningStockLines never gated on purchase/dispatch counts", () => {
    const match = actionsSrc.match(/async function saveDeclarerOpeningStock[\s\S]*?\n}\n/);
    assert.ok(match, "saveDeclarerOpeningStock must still exist in app/actions.ts");
    const body = match![0];
    assert.doesNotMatch(body, /purchase.*count|dispatch.*count/i, "Declarer Stock's own opening-quantity save path must never count purchases/dispatches before allowing a change");
    assert.doesNotMatch(body, /cannot be changed/i, "Declarer Stock's opening-quantity save path must never carry the Central Stock-style blocking message");
  });
});
