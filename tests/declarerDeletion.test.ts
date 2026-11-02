// 2026-10-19 "Fix deletion of Declarer 'dec t'" — real database. Findings: the delete workflow
// itself works for an eligible declarer (verified in the browser too); a declarer with ANY
// history is, by design, never hard-deletable — the dialog offers Mark Inactive. Two relations
// were missing from the dependency count (StockPriceChange, Cascade; GoodsReceipt, SetNull), the
// dialog gave no way forward, and clearing an Opening Balance in Edit Declarer was silently
// ignored. These tests pin every required scenario end to end against the real actions.
import { setSessionToken, restoreNextStub } from "./nextRequestStub";
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import bcrypt from "bcryptjs";
import { prisma } from "../lib/db";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const A = () => require("../app/actions") as typeof import("../app/actions");
const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const code = (p: string) => read(p).split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*|\/\*)/.test(l)).join("\n");

let dbAvailable = false; let skipReason = "database not reachable";
const tag = `[test] decdel ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const PW = "Adm1n-pass-ok";
type Fx = { adminId: string; viewerId: string; supplierId: string; branchId: string; productId: string; fresh: string; purchase: string; dispatch: string; payment: string; price: string; receipt: string; opening: string; openingGoods: string; purchaseId: string; receiptId: string };
let fx: Fx | null = null;
const base = (name: string) => ({ name, company: "", contactPerson: "", phone: "", status: "Active", notes: "" });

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
  const branch = await prisma.branch.findFirstOrThrow({ select: { id: true } });
  const product = await prisma.product.create({ data: { name: `${tag} product`, baseCost: 1, currency: "CDF", unit: "Piece", status: "Active" } });
  const mk = (suffix: string) => prisma.declarer.create({ data: { name: `${tag} ${suffix}` }, select: { id: true } });
  const [fresh, purchase, dispatch, payment, price, receipt, opening, openingGoods] = await Promise.all(["dec t", "with purchase", "with dispatch", "with payment", "with price change", "with goods receipt", "with opening balance", "with opening goods"].map(mk));
  const p = await prisma.supplierPurchase.create({ data: { supplierId: supplier.id, declarerId: purchase.id, date: new Date("2026-09-01T00:00:00Z"), currency: "CDF", exchangeRate: 2_800, totalAmount: 1, notes: tag, lines: { create: [{ productId: product.id, productName: product.name, quantity: 10, unitCost: 1_000, lineTotal: 10_000, declarationFee: 0 }] } }, select: { id: true } });
  await prisma.declarerDispatch.create({ data: { declarerId: dispatch.id, date: new Date("2026-09-10T00:00:00Z"), status: "approved", lines: { create: [{ productId: product.id, quantity: 1, unitCost: 1_000, currency: "CDF" }] } } });
  await prisma.declarerPayment.create({ data: { declarerId: payment.id, date: new Date("2026-09-12T00:00:00Z"), amountCdf: 1_000, amountUsd: 0, status: "pending" } });
  await prisma.stockPriceChange.create({ data: { productId: product.id, declarerId: price.id, unitCost: 1_200, currency: "CDF", previousUnitCost: 1_000, quantity: 5, date: new Date("2026-09-13T00:00:00Z") } });
  const r = await prisma.goodsReceipt.create({ data: { supplierId: supplier.id, branchId: branch.id, declarerId: receipt.id, date: new Date("2026-09-14T00:00:00Z") }, select: { id: true } });
  await prisma.declarerOpeningBalance.create({ data: { declarerId: opening.id, amountCdf: 50_000, amountUsd: 0, effectiveDate: new Date("2026-08-01T00:00:00Z") } });
  await prisma.declarerOpeningStock.create({ data: { declarerId: openingGoods.id, productId: product.id, quantity: 7, unitCost: 900, currency: "CDF", goodsValue: 6_300, date: new Date("2026-08-01T00:00:00Z") } });
  fx = { adminId: admin.id, viewerId: viewer.id, supplierId: supplier.id, branchId: branch.id, productId: product.id, fresh: fresh.id, purchase: purchase.id, dispatch: dispatch.id, payment: payment.id, price: price.id, receipt: receipt.id, opening: opening.id, openingGoods: openingGoods.id, purchaseId: p.id, receiptId: r.id };
});
after(async () => {
  restoreNextStub();
  if (fx) {
    const ids = [fx.fresh, fx.purchase, fx.dispatch, fx.payment, fx.price, fx.receipt, fx.opening, fx.openingGoods];
    await prisma.supplierPurchaseLine.deleteMany({ where: { purchaseId: fx.purchaseId } }); await prisma.supplierPurchase.deleteMany({ where: { id: fx.purchaseId } });
    await prisma.goodsReceipt.deleteMany({ where: { id: fx.receiptId } });
    await prisma.stockPriceChange.deleteMany({ where: { productId: fx.productId } });
    await prisma.declarer.deleteMany({ where: { id: { in: ids } } }); // cascades payments/dispatches/opening rows
    await prisma.stockMovement.deleteMany({ where: { productId: fx.productId } });
    await prisma.product.deleteMany({ where: { id: fx.productId } }); await prisma.supplier.deleteMany({ where: { id: fx.supplierId } });
    await prisma.auditLog.deleteMany({ where: { userId: { in: [fx.adminId, fx.viewerId] } } }); await prisma.session.deleteMany({ where: { userId: { in: [fx.adminId, fx.viewerId] } } }); await prisma.user.deleteMany({ where: { id: { in: [fx.adminId, fx.viewerId] } } });
  }
  await prisma.$disconnect();
});
const asAdmin = () => setSessionToken(`${tag}-${fx!.adminId}`);
const asViewer = () => setSessionToken(`${tag}-${fx!.viewerId}`);
const preview = async (id: string) => { const r = await A().getDeclarerDeletionPreview(id); assert.ok(r.ok, "preview loads"); return (r as { ok: true; preview: import("../app/actions").EntityDeletionPreview }).preview; };

describe("1. an eligible declarer (no history) deletes end to end", () => {
  test("preview: no dependents; wrong password refused; right password deletes; audited; stale second attempt reports not found", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    asAdmin();
    const pv = await preview(fx!.fresh);
    assert.deepEqual(pv, { name: `${tag} dec t`, hasDependents: false, canHardDelete: false, dependents: [] });
    assert.deepEqual(await A().deleteDeclarer(fx!.fresh, "nope"), { ok: false, error: "Password is incorrect." });
    assert.ok(await prisma.declarer.findUnique({ where: { id: fx!.fresh } }), "a refused password changes nothing");
    assert.deepEqual(await A().deleteDeclarer(fx!.fresh, PW), { ok: true });
    assert.equal(await prisma.declarer.findUnique({ where: { id: fx!.fresh } }), null);
    assert.ok(await prisma.auditLog.findFirst({ where: { userId: fx!.adminId, action: "delete", entity: "Declarer", detail: `${tag} dec t` } }), "deletion audited");
    assert.deepEqual(await A().deleteDeclarer(fx!.fresh, PW), { ok: false, error: "Declarer not found." });
  });
});

describe("2–4. every kind of history blocks a hard delete, is explained, and is preserved", () => {
  const cases: [keyof Fx, string, RegExp][] = [
    ["purchase", "Purchases", /Transaction history is kept/], ["dispatch", "Dispatches", /Transaction history is kept/], ["payment", "Payments", /Transaction history is kept/],
    ["price", "Price Changes", /Transaction history is kept/], ["receipt", "Goods Received", /Transaction history is kept/],
    ["opening", "Opening Balance", /Clear the opening balance amounts and effective date in Edit Declarer/], ["openingGoods", "Opening Goods Balance", /Remove the Opening Goods lines in Edit Declarer/],
  ];
  for (const [key, label, hint] of cases) test(`${label}: preview lists it with a hint, hard delete refused with the reason, nothing deleted`, async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    asAdmin();
    const id = fx![key] as string;
    const pv = await preview(id);
    assert.equal(pv.hasDependents, true); assert.equal(pv.canHardDelete, false);
    const dep = pv.dependents.find((d) => d.label === label); assert.ok(dep, `${label} counted`); assert.equal(dep.count, 1); assert.match(dep.hint ?? "", hint);
    const res = await A().deleteDeclarer(id, PW);
    assert.equal(res.ok, false); assert.match(res.error ?? "", new RegExp(`has ${label.toLowerCase()} history — mark it Inactive instead of deleting`));
    assert.ok(await prisma.declarer.findUnique({ where: { id } }), "declarer still there");
  });

  test("the two previously uncounted relations really would have been affected by a hard delete (schema rules)", () => {
    const sql = fs.readdirSync(path.join(__dirname, "../database/prisma/migrations")).filter((d) => !d.endsWith(".toml")).map((d) => read(`database/prisma/migrations/${d}/migration.sql`)).join("\n");
    assert.match(sql, /"StockPriceChange_declarerId_fkey" FOREIGN KEY \("declarerId"\) REFERENCES "Declarer"\("id"\) ON DELETE CASCADE/);
    assert.match(sql, /"GoodsReceipt_declarerId_fkey" FOREIGN KEY \("declarerId"\) REFERENCES "Declarer"\("id"\) ON DELETE SET NULL/);
  });

  test("Mark Inactive keeps the purchase, its declarer link, the balance inputs and the audit trail; the declarer stays listed as Inactive", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    asAdmin();
    assert.deepEqual(await A().markDeclarerInactive(fx!.purchase, "nope"), { ok: false, error: "Password is incorrect." });
    assert.deepEqual(await A().markDeclarerInactive(fx!.purchase, PW), { ok: true });
    const d = await prisma.declarer.findUniqueOrThrow({ where: { id: fx!.purchase }, include: { purchases: { select: { id: true } } } });
    assert.equal(d.status, "Inactive"); assert.deepEqual(d.purchases.map((p) => p.id), [fx!.purchaseId]);
    assert.ok(await prisma.auditLog.findFirst({ where: { userId: fx!.adminId, action: "update", entity: "Declarer", detail: `${tag} with purchase marked Inactive` } }));
    const listed = (await A().getDeclarersAction()).find((r) => r.id === fx!.purchase);
    assert.ok(listed, "still in the Declarers list (history must stay reachable)"); assert.equal(listed.status, "Inactive"); assert.equal(listed.purchaseCount, 1);
    const active = await A().getActiveDeclarersAction();
    assert.ok(!active.some((r) => r.id === fx!.purchase), "gone from the active selection lists");
  });
});

describe("5. authorization", () => {
  test("a viewer can neither preview, delete nor inactivate; the admin's wrong password is refused everywhere", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    asViewer();
    await assert.rejects(A().getDeclarerDeletionPreview(fx!.dispatch), /permission/);
    await assert.rejects(A().deleteDeclarer(fx!.dispatch, PW), /permission/);
    await assert.rejects(A().markDeclarerInactive(fx!.dispatch, PW), /permission/);
    assert.ok(await prisma.declarer.findUnique({ where: { id: fx!.dispatch } }));
    assert.equal((await prisma.declarer.findUniqueOrThrow({ where: { id: fx!.dispatch } })).status, "Active");
  });
});

describe("6. setup data can be cleared through Edit Declarer, after which permanent deletion is allowed", () => {
  test("Opening Balance: clearing amounts + date in Edit removes the row (audited with the old values); then delete succeeds", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    asAdmin();
    // An unrelated edit that still carries the date leaves the opening balance alone.
    assert.deepEqual(await A().updateDeclarer({ id: fx!.opening, ...base(`${tag} with opening balance`), company: "Co", openingBalanceCdf: 50_000, openingBalanceUsd: 0, openingBalanceEffectiveDate: "2026-08-01" }), { ok: true, id: fx!.opening });
    assert.ok(await prisma.declarerOpeningBalance.findUnique({ where: { declarerId: fx!.opening } }), "still there after an unrelated edit");
    assert.equal((await preview(fx!.opening)).dependents[0]?.label, "Opening Balance");
    // The explicit clear.
    assert.deepEqual(await A().updateDeclarer({ id: fx!.opening, ...base(`${tag} with opening balance`), openingBalanceCdf: 0, openingBalanceUsd: 0, openingBalanceEffectiveDate: "" }), { ok: true, id: fx!.opening });
    assert.equal(await prisma.declarerOpeningBalance.findUnique({ where: { declarerId: fx!.opening } }), null);
    const log = await prisma.auditLog.findFirst({ where: { userId: fx!.adminId, action: "delete", entity: "DeclarerOpeningBalance" } });
    assert.ok(log, "clear is audited"); assert.match(log.detail, /opening balance cleared/);
    const prev = (typeof log.previousValues === "string" ? JSON.parse(log.previousValues) : log.previousValues) as { amountCdf: number };
    assert.equal(prev.amountCdf, 50_000);
    assert.deepEqual(await preview(fx!.opening), { name: `${tag} with opening balance`, hasDependents: false, canHardDelete: false, dependents: [] });
    assert.deepEqual(await A().deleteDeclarer(fx!.opening, PW), { ok: true });
  });

  test("Opening Goods: removing the lines in Edit (nothing dispatched) clears them; then delete succeeds", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    asAdmin();
    assert.deepEqual(await A().updateDeclarer({ id: fx!.openingGoods, ...base(`${tag} with opening goods`), openingStockLines: [], openingStockDate: "" }), { ok: true, id: fx!.openingGoods });
    assert.equal(await prisma.declarerOpeningStock.count({ where: { declarerId: fx!.openingGoods } }), 0);
    assert.equal((await preview(fx!.openingGoods)).hasDependents, false);
    assert.deepEqual(await A().deleteDeclarer(fx!.openingGoods, PW), { ok: true });
  });
});

describe("7–9. edit/view still work; the table refreshes; the dialog shows the reason", () => {
  test("edit and view actions on a declarer with history behave as before", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    asAdmin();
    assert.deepEqual(await A().updateDeclarer({ id: fx!.dispatch, ...base(`${tag} with dispatch`), phone: "+243 000" }), { ok: true, id: fx!.dispatch });
    assert.equal((await prisma.declarer.findUniqueOrThrow({ where: { id: fx!.dispatch } })).phone, "+243 000");
    const detail = await A().getDeclarerDetailAction(fx!.dispatch);
    assert.ok(detail && (detail as { declarer?: { name?: string } }).declarer?.name?.startsWith(tag) || JSON.stringify(detail).includes(tag), "detail view loads this declarer");
  });

  test("the Declarers page is force-dynamic, the actions revalidate it, and the row's success handler refreshes the router", () => {
    assert.match(code("app/(app)/suppliers/declarers/page.tsx"), /export const dynamic = "force-dynamic"/);
    const actions = code("app/actions.ts");
    assert.match(actions, /function revalidateDeclarers\(\) \{[\s\S]*?revalidatePath\("\/suppliers\/declarers"\)/);
    for (const fn of ["deleteDeclarer", "markDeclarerInactive"]) assert.match(actions, new RegExp(`export async function ${fn}\\(id: string, password: string\\) \\{[\\s\\S]*?revalidateDeclarers\\(\\);[\\s\\S]*?return \\{ ok: true \\};`), fn);
    const table = code("components/suppliers/DeclarersTable.tsx");
    assert.match(table, /onSuccess=\{\(action\) => \{\s*setConfirmDelete\(false\);\s*toast\(action === "delete" \? "Declarer deleted" : "Declarer marked Inactive", row\.name\);\s*router\.refresh\(\);/);
  });

  test("the dialog: shows each dependency's hint, explains why Delete Permanently is unavailable, surfaces the server's error text, and blocks double submits", () => {
    const m = code("components/shared/DeleteOrInactivateModal.tsx");
    assert.match(m, /\{d\.hint && <div style=\{\{ gridColumn: "1 \/ -1"[^}]*\}\}>\{d\.hint\}<\/div>\}/);
    assert.match(m, /Not available while this record has \$\{preview\.dependents\.map\(\(d\) => d\.label\.toLowerCase\(\)\)\.join\(", "\)\}/);
    assert.match(m, /else setError\(res\.error \?\? "Something went wrong\."\);/);
    assert.match(m, /disabled=\{busy \|\| !password\}/);
    assert.match(m, /\{busy \? "Working…" : confirmLabel\}/);
    // The dialog is rendered inside the row's <td>, which carries white-space:nowrap — without this
    // reset the option descriptions (the very explanation of why deletion is unavailable) were
    // clipped at the modal edge on desktop (found in the 2026-10-19 browser check).
    assert.match(read("app/globals.css"), /^\.overlay\{position:fixed;[^}]*;white-space:normal\}/m);
    assert.match(read("app/globals.css"), /^tbody td\{[^}]*white-space:nowrap/m);
    // Every Cascade relation on Declarer is counted (schema ↔ preview), so a hard delete can never silently destroy history.
    const schema = read("database/prisma/schema.prisma");
    const model = schema.slice(schema.indexOf("model Declarer {"), schema.indexOf("}", schema.indexOf("model Declarer {")));
    const relations = [...model.matchAll(/^\s+(\w+)\s+\w+(\[\]|\?)\s*$/gm)].map((x) => x[1]);
    assert.deepEqual(relations.sort(), ["dispatches", "goodsReceipts", "openingBalance", "openingStock", "payments", "priceChanges", "purchases", "stockAdjustments"]);
    assert.match(code("app/actions.ts"), /_count: \{ select: \{ purchases: true, payments: true, dispatches: true, openingStock: true, stockAdjustments: true, goodsReceipts: true, priceChanges: true \} \}, openingBalance: \{ select: \{ id: true \} \}/);
  });
});
