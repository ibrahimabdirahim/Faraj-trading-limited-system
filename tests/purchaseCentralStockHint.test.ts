// 2026-10-29 — Supplier → New Purchase shows each chosen product's Central Stock on hand under the product (information only).
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { purchaseStockHint, availableText } from "../lib/centralStockLineCheck";
import { getCentralStockAvailability, getCentralBranch } from "../lib/distribution";
import { noTestDatabase } from "./testDb";

const read = (f: string) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");

describe("purchaseStockHint (pure)", () => {
  const stock = { p1: 25, p2: 0, p3: 12.5 };
  test("shows the on-hand quantity with its unit; it follows the selected product", () => {
    assert.deepEqual(purchaseStockHint({ productId: "p1", productName: "Cement" }, stock, "bags"), { text: "In Central Stock: 25 bags", tone: "ok" });
    assert.deepEqual(purchaseStockHint({ productId: "p3", productName: "Oil" }, stock, "L"), { text: "In Central Stock: 12.50 L", tone: "ok" });
    assert.notEqual(purchaseStockHint({ productId: "p1", productName: "" }, stock, "bags")!.text, purchaseStockHint({ productId: "p3", productName: "" }, stock, "bags")!.text, "changing the product changes the figure");
  });
  test("zero stock is stated, never hidden — and a registered product with no movement is 0, not blank", () => {
    assert.deepEqual(purchaseStockHint({ productId: "p2", productName: "Rice" }, stock, "kg"), { text: "In Central Stock: 0 kg — none available", tone: "zero" });
    assert.equal(purchaseStockHint({ productId: "never-moved", productName: "New" }, stock, "kg")!.tone, "zero");
    assert.equal(purchaseStockHint({ productId: "neg", productName: "x" }, { neg: -3 }, "kg")!.tone, "zero", "a negative balance is not 'available'");
  });
  test("not found / not picked / loading / failed: each says so, nothing is invented", () => {
    assert.equal(purchaseStockHint({ productId: null, productName: "" }, stock), null, "nothing chosen yet → nothing shown");
    assert.deepEqual(purchaseStockHint({ productId: null, productName: "Free text item" }, stock), { text: "Not a registered product — no Central Stock figure", tone: "muted" });
    assert.equal(purchaseStockHint({ productId: "p1", productName: "x" }, null)!.text, "In Central Stock: …");
    assert.equal(purchaseStockHint({ productId: "p1", productName: "x" }, "error")!.text, "Central Stock: unavailable");
    assert.equal(purchaseStockHint({ productId: "p1", productName: "x" }, stock)!.text, "In Central Stock: 25", "no unit known → just the number");
  });
  test("the entered purchase quantity can never be mistaken for it: the hint takes no quantity at all and is labelled 'In Central Stock'", () => {
    assert.equal(purchaseStockHint.length, 3, "(line, available, unit?) — no quantity parameter");
    assert.match(purchaseStockHint({ productId: "p1", productName: "" }, stock, "bags")!.text, /^In Central Stock:/);
    assert.equal(availableText(25, "bags"), "Available: 25 bags", "the Goods Dispatch wording is untouched");
  });
});

describe("source: the purchase form reuses the Goods Dispatch figure and stays opt-in", () => {
  const form = read("components/suppliers/RecordPurchaseForm.tsx"), lines = read("components/suppliers/TransactionProductLines.tsx");
  test("same action as Goods Dispatch, fetched on open; passed to the shared lines table as an opt-in prop", () => {
    assert.match(form, /getCentralStockAvailabilityAction\(\)\.then\(\(m\) => \{ if \(!cancelled\) setCentral\(m\); \}\)/);
    assert.match(form, /availableStock=\{central\}/);
    assert.match(read("components/branches/accounts/RecordBranchDispatchForm.tsx"), /getCentralStockAvailabilityAction\(\)/);
    assert.match(lines, /availableStock\?: Record<string, number> \| null \| "error";/);
    assert.match(lines, /availableStock !== undefined && /, "off unless a consumer passes it");
    for (const f of ["components/customers/RecordSaleForm.tsx", "components/suppliers/RecordGoodsSettlementForm.tsx"]) assert.doesNotMatch(read(f), /availableStock=/, `${f}: unchanged`);
  });
  test("pricing, currency and totals code is untouched by the hint", () => {
    const hint = lines.slice(lines.indexOf("availableStock !== undefined"), lines.indexOf("availableStock !== undefined") + 400);
    assert.doesNotMatch(hint, /unitCost|currency|setLines|onChange|quantity/);
  });
});

describe("the figure is the canonical Central Stock quantity (real database)", () => {
  let ok = false, skip = "database not reachable";
  const tag = `[test] pch ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
  let supplierId = "", withStock = "", noStock = "";
  before(async () => {
    try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skip = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
    if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) { skip = "not a local test database"; return; }
    if (!(await getCentralBranch())) { skip = "no Central branch"; return; }
    supplierId = (await prisma.supplier.create({ data: { name: `${tag} sup` } })).id;
    withStock = (await prisma.product.create({ data: { name: `${tag} stocked`, unit: "bags", openingQuantity: 0 } as never })).id;
    noStock = (await prisma.product.create({ data: { name: `${tag} empty`, unit: "kg", openingQuantity: 0 } as never })).id;
    const p = await prisma.supplierPurchase.create({ data: { supplierId, date: new Date("2026-08-01"), totalAmount: 400, currency: "CDF" } });
    await prisma.supplierPurchaseLine.create({ data: { purchaseId: p.id, productId: withStock, productName: `${tag} stocked`, quantity: 40, unitCost: 10, lineTotal: 400 } as never });
    ok = true;
  });
  after(async () => {
    if (await noTestDatabase()) return;
    if (supplierId) {
      await prisma.supplierPurchaseLine.deleteMany({ where: { purchase: { supplierId } } });
      await prisma.supplierPurchase.deleteMany({ where: { supplierId } });
      await prisma.supplier.delete({ where: { id: supplierId } }).catch(() => {});
    }
    await prisma.product.deleteMany({ where: { id: { in: [withStock, noStock].filter(Boolean) } } });
    await prisma.$disconnect();
  });
  test("a purchased product shows its quantity, an untouched product shows 0, and an unknown id is absent (→ 0 in the hint)", async (t) => {
    if (!ok) return t.skip(skip);
    const a = await getCentralStockAvailability();
    assert.equal(a[withStock], 40, "40 bought into Central Stock");
    assert.equal(a[noStock], 0, "registered, no movement → 0");
    assert.equal(a["does-not-exist"], undefined);
    assert.equal(purchaseStockHint({ productId: withStock, productName: "" }, a, "bags")!.text, "In Central Stock: 40 bags");
    assert.equal(purchaseStockHint({ productId: noStock, productName: "" }, a, "kg")!.tone, "zero");
    assert.equal(purchaseStockHint({ productId: "does-not-exist", productName: "x" }, a)!.tone, "zero");
  });
});
