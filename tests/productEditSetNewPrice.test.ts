// 2026-10-08 "Edit Product: Set New Price updates the current Central Stock price".
//
// The Edit Product field that read "Base cost (Head Office)" is now "Set New Price": it shows the
// CURRENT Central Stock price (the figure the Central Stock screen shows) and, when the user changes
// it, Save routes the new price through the ONE canonical operation — updateProduct → setStockPrice
// → recordStockPriceChange (lib/stockPriceChange.ts): same WAREHOUSE_STOCK lock, stale check,
// validation, no-op rule, StockPriceChange row and single audit entry as the Set New Price dialog.
// Product.baseCost is no longer written by Edit Product at all, and a name/category/barcode-only
// edit never touches the price. No new table, no second reprice path, no movement, no cash.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getCentralBranch, getWarehouseStockRowsForWarehouses, getDispatchProductOptions, getBranchStockOptions, getProductTransactionHistoryPage } from "../lib/distribution";
import { recordStockPriceChange, STALE_PRICE_ERROR, NOTHING_ON_HAND_ERROR } from "../lib/stockPriceChange";
import { defaultCentralPriceIn } from "../lib/productDefaultPrice";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const strip = (src: string) => src.split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*|\/\*)/.test(l)).join("\n").replace(/\/\/.*$/gm, "");
const code = (p: string) => strip(read(p));
const fnBody = (src: string, name: string) => { const a = src.indexOf(`export async function ${name}`); return src.slice(a, src.indexOf("\n}\n", a)); };
const tag = `[test] pesnp ${Date.now()}`;
const D = (s: string) => new Date(`${s}T00:00:00.000Z`);

describe("wiring (source) — one canonical price operation behind Edit Product", () => {
  const actions = code("app/actions.ts"), form = code("components/products/EditProductForm.tsx");
  test("the field is 'Set New Price', seeded from the current Central price (never Product.baseCost), with the same client validation as the dialog", () => {
    assert.match(read("components/products/EditProductForm.tsx"), /<label className="field-label" htmlFor="edit-product-set-new-price">Set New Price — \{where\}<\/label>/, "the label names the stock location being priced");
    assert.doesNotMatch(form, /Base cost \(Head Office\)/, "the old label is gone from the rendered form (it survives only in a comment)");
    assert.match(form, /: v && \(v\.costed \|\| v\.available > 0\) && v\.unitCost > 0 \? v\.unitCost : null;/, "without a declarer the seed is the Central price, exactly as before");
    assert.match(form, /price: currentPrice != null \? String\(currentPrice\) : "",/);
    assert.doesNotMatch(form, /baseCost/, "the form never reads or sends Product.baseCost");
    assert.match(form, /const priceChanged = typed !== "" && parseNum\(typed\) !== \(shownPrice \?\? 0\);/, "compared with the price the form was opened with");
    assert.match(form, /const openForm = \(\) => \{ setF\(fresh\(\)\); setShownPrice\(currentPrice\);/, "every open starts from the current record, never the state created at mount");
    assert.match(form, /validateNewUnitCost\(parseNum\(typed\)\)/);
    assert.match(form, /setNewPrice: priceChanged \? \{ unitCost: parseNum\(typed\), expectedUnitCost: shownPrice \?\? 0, declarerId: declarerPricing\?\.declarerId \?\? null \} : null,/);
    assert.match(form, /Current Central Stock price: \$\{unitMoney\(currentPrice, v\.currency\)\}/);
    assert.match(form, /Save the currency change first, then set the new price in that currency\./, "a currency change and a price change are never combined");
  });
  test("updateProduct: price first through setStockPrice (nothing saved when it is refused), no Product.baseCost write, no second audit, metadata still saved", () => {
    const b = fnBody(actions, "updateProduct");
    assert.match(b, /if \(input\.setNewPrice\) \{[\s\S]*?const priced = await setStockPrice\(\{ productId: input\.id, declarerId: input\.setNewPrice\.declarerId \|\| null, unitCost: input\.setNewPrice\.unitCost, expectedUnitCost: input\.setNewPrice\.expectedUnitCost, notes: "Set from Edit Product" \}\);\s*if \(!priced\.ok\) return priced;\s*\}/);
    assert.ok(b.indexOf("await setStockPrice(") < b.indexOf("await prisma.product.update("), "the price operation runs before the metadata write");
    assert.match(b, /hasPermission\(user\.id, "inventory", "edit"\)/, "the same permission the Set New Price dialog needs");
    assert.match(b, /Save the currency change first/);
    assert.doesNotMatch(b.slice(b.indexOf("await prisma.product.update(")), /baseCost/, "Product.baseCost is not written");
    assert.doesNotMatch(b, /stockPriceChange\.create|stockMovement|audit\([^)]*"StockPriceChange"/, "no second writer, no movement, no second audit from here");
    assert.equal((b.match(/audit\(/g) ?? []).length, 1, "exactly the existing Product audit entry");
    assert.match(actions, /export type ProductUpdateInput = Omit<ProductInput, "baseCost"> & \{[\s\S]*setNewPrice\?: \{ unitCost: number; expectedUnitCost: number; declarerId\?: string \| null \} \| null;/);
    assert.match(fnBody(actions, "createProduct"), /baseCost: input\.baseCost/, "new products still take a catalog base cost (the fallback for opening / costless stock)");
  });
  test("INDEPENDENT PRICING (2026-11-05): the form prices ONE location — a declarer's row prices that declarer's Declarer Stock (never Central); every other mount prices Central; the dialog title names the stock", () => {
    assert.match(form, /declarerPricing/); assert.match(form, /Current \$\{declarerPricing\.declarerName\} Declarer Stock price/); assert.match(form, /Central Stock is not affected/); assert.match(form, /Declarer Stock prices are not affected/);
    const modal = code("components/inventory/DeclarerStockGroupModal.tsx");
    assert.match(modal, /<EditProductForm product=\{product\} categories=\{categories\} tz=\{tz\} declarerPricing=\{\{ declarerId: group\.declarerId, declarerName: group\.declarerName, unitCost: declarerReferencePrice\(r\)\.unitCost, currency: declarerReferencePrice\(r\)\.currency, quantity: r\.quantity \}\} \/>/, "a declarer's row passes THAT declarer's price");
    for (const f of ["components/inventory/WarehouseStockTable.tsx", "components/products/ProductsTable.tsx"]) assert.doesNotMatch(code(f), /declarerPricing/, `${f}: Central context — no declarer pricing`);
    assert.match(code("components/inventory/SetStockPriceModal.tsx"), /Set New Price — Declarer Stock/); assert.match(code("components/inventory/SetStockPriceModal.tsx"), /Set New Price — Central Stock/);
    assert.match(fnBody(actions, "updateProduct"), /declarerId: input\.setNewPrice\.declarerId \|\| null/, "the location comes from the request, never defaulted to Central when a declarer is named");
  });
  test("the Set New Price dialog is still there and shares the same operation", () => {
    assert.match(code("components/inventory/SetStockPriceModal.tsx"), /setStockPrice\(\{ productId, declarerId: scope === "declarer" \? declarerId : null, unitCost: next, expectedUnitCost: currentUnitCost, notes \}\)/);
    assert.equal((actions.match(/recordStockPriceChange\(/g) ?? []).length, 1, "recordStockPriceChange is called from setStockPrice only");
    assert.match(code("app/(app)/inventory/page.tsx"), /costed: v\.costed/); assert.match(code("app/(app)/products/page.tsx"), /costed: v\.costed/);
  });
});

let dbAvailable = false, skipReason = "database not reachable";
let central: { id: string; name: string } | null = null;
let supplierId = "", userId = "", branchId = "";
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; dbAvailable = true; } catch (err) { skipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { dbAvailable = false; skipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; return; }
  central = await getCentralBranch();
  if (!central) { dbAvailable = false; skipReason = "no Central Branch in the local database"; return; }
  supplierId = (await prisma.supplier.create({ data: { name: `${tag} supplier` } })).id;
  userId = (await prisma.user.findFirstOrThrow({ select: { id: true } })).id;
  branchId = (await prisma.branch.create({ data: { name: `${tag} branch`, type: "branch" } })).id;
});
after(async () => {
  if (dbAvailable) {
    const ids = (await prisma.product.findMany({ where: { name: { startsWith: tag } }, select: { id: true } })).map((p) => p.id);
    await prisma.stockPriceChange.deleteMany({ where: { productId: { in: ids } } });
    await prisma.supplierPurchaseLine.deleteMany({ where: { productId: { in: ids } } });
    await prisma.supplierPurchase.deleteMany({ where: { notes: tag } });
    await prisma.product.deleteMany({ where: { id: { in: ids } } });
    await prisma.branch.deleteMany({ where: { id: branchId } });
    await prisma.supplier.deleteMany({ where: { id: supplierId } });
  }
  await prisma.$disconnect();
});
const centralRow = async (productId: string) => ((await getWarehouseStockRowsForWarehouses([central!.id])).get(central!.id) ?? []).find((r) => r.productId === productId)!;
// What updateProduct does when the field changed: the canonical operation first, then the metadata write (no baseCost).
async function editProduct(productId: string, patch: { name?: string; setNewPrice?: { unitCost: number; expectedUnitCost: number } | null }) {
  if (patch.setNewPrice) { const r = await recordStockPriceChange({ productId, declarerId: null, unitCost: patch.setNewPrice.unitCost, expectedUnitCost: patch.setNewPrice.expectedUnitCost, notes: "Set from Edit Product" }, userId); if (!r.ok) return r; }
  if (patch.name) await prisma.product.update({ where: { id: productId }, data: { name: patch.name, updatedAt: new Date(), updatedById: userId } });
  return { ok: true as const };
}

describe("Edit Product → Set New Price (real database, the same operation the action calls)", () => {
  test("Central 100 @ 2,500 → Set New Price 3,000 via Edit Product: 100 @ 3,000 = 300,000, one StockPriceChange (prev 2,500 → 3,000, 100 on hand, 'Set from Edit Product'), base cost untouched, no movement, the four forms default 3,000", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await prisma.product.create({ data: { name: `${tag} froma`, baseCost: 777, currency: "CDF", unit: "bags", status: "Active" } });
    await prisma.supplierPurchase.create({ data: { supplierId, date: D("2026-09-01"), currency: "CDF", totalAmount: 250_000, notes: tag, lines: { create: [{ productId: p.id, productName: p.name, quantity: 100, unitCost: 2_500, lineTotal: 250_000 }] } } as never });
    const before = await centralRow(p.id); assert.deepEqual([before.available, before.unitCost, before.costed], [100, 2_500, true], "what the Edit Product field shows as the current price");
    const movements = await prisma.stockMovement.count({ where: { productId: p.id } });
    const r = await editProduct(p.id, { setNewPrice: { unitCost: 3_000, expectedUnitCost: 2_500 } }); assert.ok(r.ok, JSON.stringify(r));
    const after = await centralRow(p.id); assert.deepEqual([after.available, after.unitCost, after.stockValue], [100, 3_000, 300_000]);
    const rows = await prisma.stockPriceChange.findMany({ where: { productId: p.id } });
    assert.equal(rows.length, 1);
    assert.deepEqual([rows[0].previousUnitCost, rows[0].unitCost, rows[0].currency, rows[0].quantity, rows[0].declarerId, rows[0].notes, rows[0].createdById], [2_500, 3_000, "CDF", 100, null, "Set from Edit Product", userId]);
    assert.equal((await prisma.product.findUniqueOrThrow({ where: { id: p.id } })).baseCost, 777, "Product.baseCost untouched");
    assert.equal(await prisma.stockMovement.count({ where: { productId: p.id } }), movements, "no inventory movement");
    const opt = (await getDispatchProductOptions()).find((x) => x.id === p.id)!, bopt = (await getBranchStockOptions(branchId)).find((o) => o.productId === p.id)!;
    assert.deepEqual([defaultCentralPriceIn(opt, "CDF", null), defaultCentralPriceIn(opt, "CDF", null), defaultCentralPriceIn(opt, "CDF", null), bopt.centralUnitCost], [3_000, 3_000, 3_000, 3_000], "Branch Dispatch, Customer Sale, Supplier Settlement, Branch Settlement");
    const hist = (await getProductTransactionHistoryPage(p.id, 0, 50)).items.filter((x) => x.label === "Set New Price");
    assert.equal(hist.length, 1); assert.deepEqual([hist[0].quantity, hist[0].value, hist[0].priceChange?.previousUnitCost, hist[0].priceChange?.unitCost, hist[0].notes], [0, null, 2_500, 3_000, "Set from Edit Product"]);
    // A metadata-only edit creates no price event; re-typing the current price is refused as a no-op by the operation (the form never sends it).
    await editProduct(p.id, { name: `${tag} froma renamed` });
    assert.equal(await prisma.stockPriceChange.count({ where: { productId: p.id } }), 1);
    const same = await editProduct(p.id, { setNewPrice: { unitCost: 3_000, expectedUnitCost: 3_000 } }); assert.ok(!same.ok && /already the current price/.test(same.error));
    // Stale: the form showed 3,000, someone else set 2,800 meanwhile → refused, nothing saved.
    assert.ok((await recordStockPriceChange({ productId: p.id, declarerId: null, unitCost: 2_800, expectedUnitCost: 3_000 }, userId)).ok);
    const stale = await editProduct(p.id, { name: `${tag} froma stale`, setNewPrice: { unitCost: 3_100, expectedUnitCost: 3_000 } });
    assert.ok(!stale.ok && stale.error === STALE_PRICE_ERROR);
    assert.equal((await prisma.product.findUniqueOrThrow({ where: { id: p.id } })).name, `${tag} froma renamed`, "the metadata was not saved either");
    assert.equal((await centralRow(p.id)).unitCost, 2_800);
    for (const bad of [0, -1, NaN]) assert.ok(!(await editProduct(p.id, { setNewPrice: { unitCost: bad, expectedUnitCost: 2_800 } })).ok, String(bad));
  });
  test("a product Central carries no stock of: the field shows no price and a typed price is refused by the canonical rule — never written to Product.baseCost", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await prisma.product.create({ data: { name: `${tag} empty`, baseCost: 777, currency: "CDF", unit: "bags", status: "Active" } });
    const row = await centralRow(p.id); assert.deepEqual([row.available, row.costed], [0, false], "the form seeds nothing for this row");
    const r = await editProduct(p.id, { setNewPrice: { unitCost: 500, expectedUnitCost: 0 } }); assert.ok(!r.ok && r.error === NOTHING_ON_HAND_ERROR);
    assert.equal((await prisma.product.findUniqueOrThrow({ where: { id: p.id } })).baseCost, 777);
    assert.equal(await prisma.stockPriceChange.count({ where: { productId: p.id } }), 0);
  });
});
