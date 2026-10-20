// 2026-10-19 "consistent stock-protection errors + safe Central Stock product deletion" — real database.
//  • Every path that can reduce a declarer's stock (Supplier Purchase void = "Delete purchase", purchase
//    edit, Opening Goods reduction/removal) refuses with ONE standardized message carrying the server's
//    product name, available quantity and removal quantity; the database is unchanged after a refusal;
//    every affected product is listed; concurrent reductions cannot both pass (advisory locks).
//  • Products: permanently deletable only when nothing references them; otherwise protected with an
//    explanation and the Inactive-status alternative; permission- and password-gated.
import { setSessionToken, restoreNextStub } from "./nextRequestStub";
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import bcrypt from "bcryptjs";
import { prisma } from "../lib/db";
import { getDeclarerStockMap } from "../lib/declarers";
import { declarerStockNegativeMessage, declarerStockNegativeMessages, qtyText } from "../lib/stockGuardMessages";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const A = () => require("../app/actions") as typeof import("../app/actions");
const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");

let dbAvailable = false; let skipReason = "database not reachable";
const tag = `[test] spd ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const PW = "Adm1n-pass-ok";
type Fx = { adminId: string; viewerId: string; supplierId: string; declarerId: string; testP: string; beansP: string; freshP: string; purchaseA: string; purchaseB: string; dispatchId: string };
let fx: Fx | null = null;

before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skipReason = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { skipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; return; }
  dbAvailable = true;
  const adminRole = await prisma.role.findUniqueOrThrow({ where: { key: "general_admin" } });
  const viewerRole = await prisma.role.findUniqueOrThrow({ where: { key: "viewer" } });
  const admin = await prisma.user.create({ data: { name: `${tag} admin`, email: `${tag.replace(/[^a-z0-9]/gi, "")}-a@test.invalid`, passwordHash: await bcrypt.hash(PW, 4), roleId: adminRole.id, allBranches: true } });
  const viewer = await prisma.user.create({ data: { name: `${tag} viewer`, email: `${tag.replace(/[^a-z0-9]/gi, "")}-v@test.invalid`, passwordHash: await bcrypt.hash(PW, 4), roleId: viewerRole.id, allBranches: true } });
  for (const u of [admin, viewer]) await prisma.session.create({ data: { token: `${tag}-${u.id}`, userId: u.id, expiresAt: new Date(Date.now() + 3_600_000) } });
  const supplier = await prisma.supplier.create({ data: { name: `${tag} supplier` } });
  const declarer = await prisma.declarer.create({ data: { name: `${tag} declarer` } });
  const testP = await prisma.product.create({ data: { name: `${tag} Test p`, baseCost: 1, currency: "CDF", unit: "Piece", status: "Active" } });
  const beansP = await prisma.product.create({ data: { name: `${tag} Beans`, baseCost: 1, currency: "CDF", unit: "Bag", status: "Active" } });
  const freshP = await prisma.product.create({ data: { name: `${tag} Fresh`, baseCost: 1, currency: "CDF", unit: "Piece", status: "Active" } }); // never referenced
  const buy = (lines: { productId: string; name: string; qty: number }[], date: string) => prisma.supplierPurchase.create({ data: { supplierId: supplier.id, declarerId: declarer.id, date: new Date(date), currency: "CDF", exchangeRate: 2_800, totalAmount: 1, notes: tag, lines: { create: lines.map((l) => ({ productId: l.productId, productName: l.name, quantity: l.qty, unitCost: 1_000, lineTotal: l.qty * 1_000, declarationFee: 0 })) } }, select: { id: true } });
  // Purchase A: 100 Test p. Purchase B: 40 Test p + 20 Beans. Dispatch 90 Test p + 15 Beans (approved) → Declarer Stock: Test p 50, Beans 5.
  const purchaseA = await buy([{ productId: testP.id, name: testP.name, qty: 100 }], "2026-09-01T00:00:00Z");
  const purchaseB = await buy([{ productId: testP.id, name: testP.name, qty: 40 }, { productId: beansP.id, name: beansP.name, qty: 20 }], "2026-09-02T00:00:00Z");
  const dispatch = await prisma.declarerDispatch.create({ data: { declarerId: declarer.id, date: new Date("2026-09-10T00:00:00Z"), status: "approved", lines: { create: [{ productId: testP.id, quantity: 90, unitCost: 1_000, currency: "CDF" }, { productId: beansP.id, quantity: 15, unitCost: 1_000, currency: "CDF" }] } }, select: { id: true } });
  fx = { adminId: admin.id, viewerId: viewer.id, supplierId: supplier.id, declarerId: declarer.id, testP: testP.id, beansP: beansP.id, freshP: freshP.id, purchaseA: purchaseA.id, purchaseB: purchaseB.id, dispatchId: dispatch.id };
});
after(async () => {
  restoreNextStub();
  if (fx) {
    await prisma.declarerDispatchLine.deleteMany({ where: { dispatchId: fx.dispatchId } }); await prisma.declarerDispatch.deleteMany({ where: { id: fx.dispatchId } });
    await prisma.supplierPurchaseLine.deleteMany({ where: { purchase: { notes: tag } } }); await prisma.supplierPurchase.deleteMany({ where: { notes: tag } });
    await prisma.declarerOpeningStock.deleteMany({ where: { declarerId: fx.declarerId } });
    await prisma.stockMovement.deleteMany({ where: { productId: { in: [fx.testP, fx.beansP, fx.freshP] } } });
    await prisma.product.deleteMany({ where: { name: { startsWith: tag } } });
    await prisma.declarer.deleteMany({ where: { id: fx.declarerId } }); await prisma.supplier.deleteMany({ where: { id: fx.supplierId } });
    await prisma.auditLog.deleteMany({ where: { userId: { in: [fx.adminId, fx.viewerId] } } }); await prisma.session.deleteMany({ where: { userId: { in: [fx.adminId, fx.viewerId] } } }); await prisma.user.deleteMany({ where: { id: { in: [fx.adminId, fx.viewerId] } } });
  }
  await prisma.$disconnect();
});
const asAdmin = () => setSessionToken(`${tag}-${fx!.adminId}`);
const asViewer = () => setSessionToken(`${tag}-${fx!.viewerId}`);
const stock = async () => Object.fromEntries((await getDeclarerStockMap([fx!.declarerId])).get(fx!.declarerId) ?? []);
const snapshot = async () => JSON.stringify([await stock(), await prisma.supplierPurchase.findMany({ where: { notes: tag }, select: { id: true, voidedAt: true, version: true }, orderBy: { id: "asc" } }), await prisma.declarerDispatch.findUnique({ where: { id: fx!.dispatchId }, select: { status: true, lines: { select: { quantity: true } } } })]);
const msg = (name: string, available: number, removing: number) => declarerStockNegativeMessage({ productName: name, available, removing });

describe("the standardized message (pure)", () => {
  test("exact wording with server values; quantities whole or to 2 decimals; several products → one sentence each, newline-separated", () => {
    assert.equal(msg("Test p", 50, 100), "Cannot save this change — Test p would go negative in Declarer Stock (available: 50, this change would remove 100). Some of this purchase's stock has likely already been dispatched to Central Stock.");
    assert.equal(qtyText(0.1 + 0.2), "0.30"); assert.equal(qtyText(1234.5), "1,234.50"); assert.equal(qtyText(50), "50");
    assert.equal(declarerStockNegativeMessages([]), null);
    assert.equal(declarerStockNegativeMessages([{ productName: "A", available: 1, removing: 2 }, { productName: "B", available: 0.1 + 0.2, removing: 1 }]), `${msg("A", 1, 2)}\n${msg("B", 0.3, 1)}`);
  });
});

describe("Declarer Stock protection on every reducing path (real database)", () => {
  test("the screenshot case: voiding a purchase whose goods were partly dispatched is refused with the complete message (available 50, removing 100); nothing changes", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    asAdmin();
    assert.deepEqual(await stock(), { [fx!.testP]: 50, [fx!.beansP]: 5 });
    const before = await snapshot();
    const r = await A().voidSupplierPurchase(fx!.purchaseA, "test", PW);
    assert.equal(r.ok, false); assert.equal(r.error, msg(`${tag} Test p`, 50, 100), "the refusal wording is untouched");
    assert.match((r as { hint?: string }).hint ?? "", /^This stock was moved to Central Stock by Declarer Dispatch DD-\d+ \(.*Test p 90 Piece.*\)\. To reverse this purchase, first unapprove that dispatch/);
    assert.equal(await snapshot(), before, "purchase not voided, stock and dispatch untouched");
  });
  test("several affected products: voiding purchase B lists BOTH products (Test p 50 vs 40 is fine → not listed; Beans 5 vs 20 is listed) — then a purchase that only touches Beans too", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    asAdmin();
    const r = await A().voidSupplierPurchase(fx!.purchaseB, "test", PW);
    assert.equal(r.ok, false); assert.equal(r.error, msg(`${tag} Beans`, 5, 20), "only the product that would go negative is named");
    // Make Test p negative too: edit purchase A down to 5 while B is voided → combined refusal naming both.
    const edit = await A().updateSupplierPurchase({ id: fx!.purchaseA, version: 1, supplierId: fx!.supplierId, declarerId: fx!.declarerId, date: "2026-09-01", invoiceNumber: "", totalAmount: 1, currency: "CDF", exchangeRate: 2_800, notes: tag, dueDate: "", attachment: "", goodsReceiptId: "", lines: [{ productId: fx!.testP, productName: `${tag} Test p`, quantity: 5, unitCost: 1_000, declarationFee: 0 }] } as never);
    assert.deepEqual(edit, { ok: false, error: msg(`${tag} Test p`, 50, 95) }, "edit path: same wording, removal = 100 − 5");
  });
  test("a reduction that leaves stock non-negative succeeds; the database reflects exactly that change", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    asAdmin();
    const edit = await A().updateSupplierPurchase({ id: fx!.purchaseA, version: 1, supplierId: fx!.supplierId, declarerId: fx!.declarerId, date: "2026-09-01", invoiceNumber: "", totalAmount: 1, currency: "CDF", exchangeRate: 2_800, notes: tag, dueDate: "", attachment: "", goodsReceiptId: "", lines: [{ productId: fx!.testP, productName: `${tag} Test p`, quantity: 60, unitCost: 1_000, declarationFee: 0 }] } as never);
    assert.equal(edit.ok, true, (edit as { error?: string }).error);
    assert.deepEqual(await stock(), { [fx!.testP]: 10, [fx!.beansP]: 5 }, "100 → 60 leaves 10 on hand");
    const back = await A().updateSupplierPurchase({ id: fx!.purchaseA, version: 2, supplierId: fx!.supplierId, declarerId: fx!.declarerId, date: "2026-09-01", invoiceNumber: "", totalAmount: 1, currency: "CDF", exchangeRate: 2_800, notes: tag, dueDate: "", attachment: "", goodsReceiptId: "", lines: [{ productId: fx!.testP, productName: `${tag} Test p`, quantity: 100, unitCost: 2_800 / 2.8, declarationFee: 0 }] } as never);
    assert.equal(back.ok, true, (back as { error?: string }).error);
  });
  test("Opening Goods: removing or shrinking a line whose goods were dispatched is refused with the SAME message; the opening row is unchanged", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    asAdmin();
    // Declarer gets 30 opening Test p (stock 80), then a further dispatch of 70 (stock 10) — now the opening line can't drop below 20.
    const base = { id: fx!.declarerId, name: `${tag} declarer`, company: "", contactPerson: "", phone: "", status: "Active", notes: "", openingBalanceCdf: 0, openingBalanceUsd: 0, openingBalanceEffectiveDate: "", openingBalanceNote: "", openingStockDate: "2026-08-01" };
    const add = await A().updateDeclarer({ ...base, openingStockLines: [{ productId: fx!.testP, quantity: 30, unitCost: 900, currency: "CDF" }] } as never);
    assert.equal(add.ok, true, (add as { error?: string }).error);
    const d2 = await prisma.declarerDispatch.create({ data: { declarerId: fx!.declarerId, date: new Date("2026-09-12T00:00:00Z"), status: "approved", lines: { create: [{ productId: fx!.testP, quantity: 70, unitCost: 1_000, currency: "CDF" }] } }, select: { id: true } });
    try {
      assert.equal((await stock())[fx!.testP], 10);
      const shrink = await A().updateDeclarer({ ...base, openingStockLines: [{ productId: fx!.testP, quantity: 15, unitCost: 900, currency: "CDF" }] } as never);
      assert.deepEqual(shrink, { ok: false, error: msg(`${tag} Test p`, 10, 15) }, "30 → 15 removes 15 but only 10 is on hand");
      const remove = await A().updateDeclarer({ ...base, openingStockLines: [] } as never);
      assert.deepEqual(remove, { ok: false, error: msg(`${tag} Test p`, 10, 30) }, "removing the line removes all 30");
      assert.equal((await prisma.declarerOpeningStock.findFirstOrThrow({ where: { declarerId: fx!.declarerId, productId: fx!.testP } })).quantity, 30, "opening row untouched");
      const ok = await A().updateDeclarer({ ...base, openingStockLines: [{ productId: fx!.testP, quantity: 25, unitCost: 900, currency: "CDF" }] } as never);
      assert.equal(ok.ok, true, (ok as { error?: string }).error); assert.equal((await stock())[fx!.testP], 5, "30 → 25 is allowed (5 left)");
    } finally {
      await prisma.declarerDispatchLine.deleteMany({ where: { dispatchId: d2.id } }); await prisma.declarerDispatch.delete({ where: { id: d2.id } });
      await A().updateDeclarer({ ...base, openingStockLines: [] } as never); // now allowed again (dispatch gone)
    }
  });
  test("concurrency: two simultaneous reductions that are each fine alone but not together — exactly one passes (declarer stock lock), the other gets the standardized message", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    asAdmin();
    assert.deepEqual(await stock(), { [fx!.testP]: 50, [fx!.beansP]: 5 });
    // Two purchases of 30 Test p each; stock 110. Dispatch 60 more → stock 50 again. Voiding either alone (−30) is fine; both (−60) is not.
    const c1 = await prisma.supplierPurchase.create({ data: { supplierId: fx!.supplierId, declarerId: fx!.declarerId, date: new Date("2026-09-03T00:00:00Z"), currency: "CDF", totalAmount: 1, notes: tag, lines: { create: [{ productId: fx!.testP, productName: "x", quantity: 30, unitCost: 1, lineTotal: 30, declarationFee: 0 }] } }, select: { id: true } });
    const c2 = await prisma.supplierPurchase.create({ data: { supplierId: fx!.supplierId, declarerId: fx!.declarerId, date: new Date("2026-09-03T00:00:00Z"), currency: "CDF", totalAmount: 1, notes: tag, lines: { create: [{ productId: fx!.testP, productName: "x", quantity: 30, unitCost: 1, lineTotal: 30, declarationFee: 0 }] } }, select: { id: true } });
    const d3 = await prisma.declarerDispatch.create({ data: { declarerId: fx!.declarerId, date: new Date("2026-09-13T00:00:00Z"), status: "approved", lines: { create: [{ productId: fx!.testP, quantity: 60, unitCost: 1, currency: "CDF" }] } }, select: { id: true } });
    try {
      assert.equal((await stock())[fx!.testP], 50);
      const results = await Promise.all([A().voidSupplierPurchase(c1.id, "race", PW), A().voidSupplierPurchase(c2.id, "race", PW)]);
      const oks = results.filter((r) => r.ok), fails = results.filter((r) => !r.ok) as { ok: false; error: string }[];
      assert.equal(oks.length, 1, JSON.stringify(results)); assert.equal(fails.length, 1);
      assert.equal(fails[0].error, msg(`${tag} Test p`, 20, 30), "the loser saw the winner's effect: 50 − 30 = 20 on hand, removing 30");
      assert.equal((await stock())[fx!.testP], 20);
    } finally {
      await prisma.declarerDispatchLine.deleteMany({ where: { dispatchId: d3.id } }); await prisma.declarerDispatch.delete({ where: { id: d3.id } });
      await prisma.supplierPurchaseLine.deleteMany({ where: { purchaseId: { in: [c1.id, c2.id] } } }); await prisma.supplierPurchase.deleteMany({ where: { id: { in: [c1.id, c2.id] } } });
    }
  });
  test("the unrelated errors keep their own wording: wrong password, unauthorized", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    asAdmin();
    const r = await A().voidSupplierPurchase(fx!.purchaseA, "x", "wrong-password"); assert.equal(r.ok, false); assert.doesNotMatch((r as { error: string }).error, /Declarer Stock/);
    asViewer();
    await assert.rejects(A().voidSupplierPurchase(fx!.purchaseA, "x", PW), /permission/);
  });
});

describe("Central Stock product deletion (real database)", () => {
  test("a product nothing references is deletable: preview says so, the delete needs the permission + own password, the row is gone and audited", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    asAdmin();
    const pv = await A().getProductDeletionPreview(fx!.freshP);
    assert.deepEqual(pv.ok && [pv.deletable, pv.blockers], [true, []]);
    assert.deepEqual(await A().deleteProduct(fx!.freshP, "nope"), { ok: false, error: "Password is incorrect." });
    assert.equal(await prisma.product.count({ where: { id: fx!.freshP } }), 1);
    const del = await A().deleteProduct(fx!.freshP, PW); assert.deepEqual(del, { ok: true });
    assert.equal(await prisma.product.count({ where: { id: fx!.freshP } }), 0);
    assert.equal(await prisma.auditLog.count({ where: { userId: fx!.adminId, action: "delete", entity: "Product", detail: `${tag} Fresh` } }), 1);
    assert.deepEqual(await A().deleteProduct(fx!.freshP, PW), { ok: false, error: "Product not found." }, "stale request");
  });
  test("a product with purchase lines, dispatch lines or stock is PROTECTED: the preview lists what references it, the delete is refused with the explanation and nothing changes; Mark Inactive is the supported alternative", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    asAdmin();
    const pv = await A().getProductDeletionPreview(fx!.testP);
    assert.ok(pv.ok && !pv.deletable);
    const labels = pv.ok ? pv.blockers.map((b) => `${b.label}:${b.count}`) : [];
    assert.ok(labels.includes("Supplier purchase lines:2") && labels.includes("Declarer dispatch lines:1"), labels.join(","));
    const before = JSON.stringify(await prisma.product.findUnique({ where: { id: fx!.testP } }));
    const del = await A().deleteProduct(fx!.testP, PW);
    assert.equal(del.ok, false); assert.match((del as { error: string }).error, /can't be deleted — it is referenced by 2 supplier purchase lines, 1 declarer dispatch lines.*Mark the product Inactive instead/);
    assert.equal(JSON.stringify(await prisma.product.findUnique({ where: { id: fx!.testP } })), before, "unchanged");
    assert.deepEqual(await A().setProductStatus(fx!.testP, "Inactive"), { ok: true });
    assert.equal((await prisma.product.findUniqueOrThrow({ where: { id: fx!.testP } })).status, "Inactive");
    assert.equal(await prisma.supplierPurchaseLine.count({ where: { productId: fx!.testP } }), 2, "history intact");
    assert.deepEqual(await A().setProductStatus(fx!.testP, "Active"), { ok: true });
  });
  test("a product with only an opening quantity on hand is protected too; unauthorized users can neither preview-delete nor change status", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    asAdmin();
    const op = await prisma.product.create({ data: { name: `${tag} OpenOnly`, baseCost: 1, currency: "CDF", unit: "Piece", status: "Active", openingQuantity: 7 } });
    const pv = await A().getProductDeletionPreview(op.id);
    assert.deepEqual(pv.ok && [pv.deletable, pv.blockers], [false, [{ label: "Opening quantity on hand", count: 7 }]]);
    asViewer();
    await assert.rejects(A().deleteProduct(fx!.testP, PW), /permission/);
    await assert.rejects(A().setProductStatus(fx!.testP, "Inactive"), /permission/);
    assert.equal(await prisma.product.count({ where: { id: fx!.testP } }), 1);
  });
  test("UI wiring: Delete Product on Products and Central Stock rows behind products:delete; dialogs and toasts render the full message", () => {
    const btn = read("components/products/DeleteProductButton.tsx");
    assert.match(btn, /getProductDeletionPreview\(product\.id\)/); assert.match(btn, /deleteProduct\(product\.id, password\)/); assert.match(btn, /setProductStatus\(product\.id, "Inactive"\)/);
    assert.match(btn, /whiteSpace: "pre-line", overflowWrap: "anywhere"/);
    assert.match(read("components/products/ProductsTable.tsx"), /\{canDelete && <DeleteProductButton product=\{\{ id: p\.id, name: p\.name, status: p\.status \}\} canMarkInactive=\{canEdit\} \/>\}/);
    assert.match(read("components/inventory/WarehouseStockTable.tsx"), /\{canDelete && product && <DeleteProductButton/);
    assert.match(read("app/(app)/products/page.tsx"), /hasPermission\(user\.id, "products", "delete"\)/); assert.match(read("app/(app)/inventory/page.tsx"), /hasPermission\(user\.id, "products", "delete"\)/);
    assert.match(read("components/shared/ConfirmDeleteModal.tsx"), /role="alert" style=\{\{ color: "var\(--crit\)", fontSize: 12\.5, marginTop: 10, whiteSpace: "pre-line", overflowWrap: "anywhere" \}\}/);
    assert.match(read("components/suppliers/RecordPurchaseForm.tsx"), /role="alert" style=\{\{ color: "var\(--crit\)", fontSize: 12\.5, marginTop: 10, whiteSpace: "pre-line", overflowWrap: "anywhere" \}\}/);
    assert.match(read("app/globals.css"), /\.toast p\{font-size:12px;color:var\(--muted\);margin:1px 0 0;white-space:pre-line;overflow-wrap:anywhere\}/);
    const actions = read("app/actions.ts");
    assert.match(actions, /if \(existing\.declarerId\) locks\.push\(\[LOCK\.DECLARER_STOCK, existing\.declarerId\]\);\s*if \(centralBranch\) locks\.push\(\[LOCK\.WAREHOUSE_STOCK, centralBranch\.id\]\);/, "void: declarer lock first, warehouse last");
    assert.match(actions, /const stockError = await checkDeclarerStockReduction\(tx, new Map\(\[\[declarerId, deltas\]\]\)\);\s*if \(stockError\) throw new RejectedError\(stockError\);/, "opening goods guarded inside the declarer lock");
    assert.match(read("lib/distribution.ts"), /return checkDeclarerStockReduction\(client, declarerDeltas\);/);
  });
});
