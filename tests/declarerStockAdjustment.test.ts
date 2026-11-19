// 2026-11-02 — Declarer Stock Adjustment: increase / decrease one declarer's stock of one product by a signed QUANTITY, with reason, notes and a business date.
// Immediate (no approval step), inventory:edit, confirmed in the form; immutable history with quantity before/after; no negative stock; quantity only (no cost, purchase,
// payment, expense, cash or Central Stock effect). Pure rules + the REAL actions on the local test DB (+ source pins for the UI and the migration).
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import fs from "node:fs";
import bcrypt from "bcryptjs";
import { prisma } from "../lib/db";
import { DECLARER_ADJUSTMENT_REASONS, declarerAdjustmentError, signedAdjustmentQuantity } from "../lib/declarerStockAdjustment";
import { getDeclarerStockMap, getDeclarerStockRows, checkDeclarerDispatchStock } from "../lib/declarers";
import { getCashAtHand } from "../lib/metrics";
import { fmtDateInput } from "../lib/format";

let token = "";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const M = Module as any;
const origLoad = M._load;
M._load = function (request: string, ...rest: unknown[]) {
  if (request === "next/headers") return { cookies: async () => ({ get: (n: string) => (n === "faraj_session" && token ? { value: token } : undefined), set() {}, delete() {}, getAll: () => [] }), headers: async () => ({ get: () => null }) };
  if (request === "next/cache") return { revalidatePath() {}, revalidateTag() {}, unstable_cache: (f: unknown) => f };
  if (request === "next/navigation") return { redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); }, notFound: () => { throw new Error("NOT_FOUND"); } };
  return origLoad.call(this, request, ...rest);
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const A = () => require("../app/actions") as typeof import("../app/actions");

describe("pure rules", () => {
  const f = { declarerId: "d", productId: "p", direction: "decrease" as const, quantity: 3, reason: "Damaged goods", notes: "", date: "2026-09-01" };
  test("signed quantity, required fields, reason list, Other needs notes, no negative stock (refused with the numbers)", () => {
    assert.equal(signedAdjustmentQuantity("increase", 4), 4); assert.equal(signedAdjustmentQuantity("decrease", 4), -4); assert.equal(signedAdjustmentQuantity("decrease", -4), -4);
    assert.equal(declarerAdjustmentError(f, 10), null);
    assert.match(declarerAdjustmentError({ ...f, quantity: 0 }, 10)!, /greater than zero/); assert.match(declarerAdjustmentError({ ...f, quantity: NaN }, 10)!, /greater than zero/);
    assert.match(declarerAdjustmentError({ ...f, declarerId: "" }, 10)!, /declarer/); assert.match(declarerAdjustmentError({ ...f, productId: "" }, 10)!, /product/);
    assert.match(declarerAdjustmentError({ ...f, reason: "" }, 10)!, /reason/); assert.match(declarerAdjustmentError({ ...f, reason: "Because" }, 10)!, /reason/);
    assert.match(declarerAdjustmentError({ ...f, reason: "Other" }, 10)!, /notes/); assert.equal(declarerAdjustmentError({ ...f, reason: "Other", notes: "counted twice" }, 10), null);
    assert.match(declarerAdjustmentError({ ...f, date: "" }, 10)!, /date/);
    const neg = declarerAdjustmentError({ ...f, quantity: 11 }, 10, "Rice", "bags")!; assert.match(neg, /only 10 bags/); assert.match(neg, /cannot go negative/i);
    assert.equal(declarerAdjustmentError({ ...f, quantity: 10 }, 10), null, "removing exactly what is on hand is allowed");
    assert.equal(declarerAdjustmentError({ ...f, direction: "increase", quantity: 999 }, 0), null, "an increase is never limited by what is on hand");
    assert.ok(DECLARER_ADJUSTMENT_REASONS.includes("Other"));
  });
});

let ready = false, skip = "database not reachable";
const tag = `[test] dsa ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const PASSWORD = "pw-test-1234";
const userIds: string[] = []; let declarerId = "", productId = "", otherDeclarerId = "";
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skip = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) { skip = "not a local test database"; return; }
  const tbl = await prisma.$queryRaw<{ c: string }[]>`SELECT table_name AS c FROM information_schema.tables WHERE table_name='DeclarerStockAdjustment'`;
  if (tbl.length === 0) { skip = "DeclarerStockAdjustment migration not applied"; return; }
  const role = await prisma.role.findUniqueOrThrow({ where: { key: "viewer" } });
  const mk = async (key: string, edit: boolean) => {
    const u = await prisma.user.create({ data: { name: `${tag} ${key}`, email: `${tag.replace(/[^a-z0-9]/gi, "")}-${key}@test.invalid`, passwordHash: await bcrypt.hash(PASSWORD, 4), roleId: role.id, allBranches: true } });
    userIds.push(u.id);
    for (const action of ["view", "edit"]) await prisma.userPermission.create({ data: { userId: u.id, module: "inventory", action, allowed: action === "view" || edit } });
    await prisma.session.create({ data: { token: `${tag}-${key}`, userId: u.id, expiresAt: new Date(Date.now() + 3_600_000) } });
  };
  await mk("editor", true); await mk("viewer", false);
  declarerId = (await prisma.declarer.create({ data: { name: `${tag} D` } })).id;
  otherDeclarerId = (await prisma.declarer.create({ data: { name: `${tag} D2` } })).id;
  productId = (await prisma.product.create({ data: { name: `${tag} P`, unit: "bag", currency: "CDF" } })).id;
  await prisma.declarerOpeningStock.create({ data: { declarerId, productId, quantity: 10, unitCost: 100, currency: "CDF", goodsValue: 1000, date: new Date("2026-08-01") } });
  ready = true;
});
after(async () => {
  M._load = origLoad;
  await prisma.declarerStockAdjustment.deleteMany({ where: { declarerId: { in: [declarerId, otherDeclarerId].filter(Boolean) } } }).catch(() => {});
  await prisma.declarerOpeningStock.deleteMany({ where: { declarerId } }).catch(() => {});
  if (productId) await prisma.product.delete({ where: { id: productId } }).catch(() => {});
  for (const id of [declarerId, otherDeclarerId]) if (id) await prisma.declarer.delete({ where: { id } }).catch(() => {});
  if (userIds.length) { await prisma.auditLog.deleteMany({ where: { userId: { in: userIds } } }); await prisma.session.deleteMany({ where: { userId: { in: userIds } } }); await prisma.userPermission.deleteMany({ where: { userId: { in: userIds } } }); await prisma.user.deleteMany({ where: { id: { in: userIds } } }); }
  await prisma.$disconnect();
});

const adj = (o: object = {}) => ({ declarerId, productId, direction: "increase" as const, quantity: 5, reason: "Physical count correction", notes: "recount", date: "2026-09-01", ...o });
const qty = async (d = declarerId) => (await getDeclarerStockMap([d])).get(d)?.get(productId) ?? 0;

describe("Declarer Stock Adjustment (real actions)", () => {
  test("increase and decrease update the quantity exactly; history keeps before/after, reason, notes, date, creator; the quantity includes the adjustment while the value stays tied to the costed layers", async (t) => {
    if (!ready) return t.skip(skip);
    token = `${tag}-editor`;
    assert.equal(await qty(), 10);
    const rows0 = await getDeclarerStockRows(declarerId); assert.equal(rows0[0].quantity, 10); assert.equal(rows0[0].unitCost, 100); assert.equal(rows0[0].stockValue, 1000);
    const up = await A().createDeclarerStockAdjustment(adj()) as { ok: boolean; quantityBefore?: number; quantityAfter?: number; error?: string }; assert.ok(up.ok, up.error);
    assert.deepEqual([up.quantityBefore, up.quantityAfter], [10, 15]); assert.equal(await qty(), 15);
    const down = await A().createDeclarerStockAdjustment(adj({ direction: "decrease", quantity: 4, reason: "Damaged goods", notes: "water damage" })) as { ok: boolean; error?: string }; assert.ok(down.ok, down.error);
    assert.equal(await qty(), 11);
    const rows = await getDeclarerStockRows(declarerId); assert.equal(rows[0].quantity, 11); assert.equal(rows[0].unitCost, 100, "the costed layer keeps its purchase cost");
    // FIFO (2026-11-16): the +5 has NO cost source (an adjustment is a quantity only), so it is counted but never valued; the −4 left the OLDEST layer (the purchase): 10 − 4 = 6 costed units remain → 6 × 100.
    assert.equal(rows[0].stockValue, 600, "value = the costed units still in their layer × their cost"); assert.equal(rows[0].unknownCostQuantity, 5, "the 5 units without a cost source are flagged, not valued");
    const hist = await prisma.declarerStockAdjustment.findMany({ where: { declarerId }, orderBy: { seq: "asc" } });
    assert.deepEqual(hist.map((h) => [h.quantity, h.quantityBefore, h.quantityAfter, h.reason, h.notes]), [[5, 10, 15, "Physical count correction", "recount"], [-4, 15, 11, "Damaged goods", "water damage"]]);
    assert.equal(hist[0].createdById, userIds[0]); assert.equal(fmtDateInput(hist[0].date), "2026-09-01");
    assert.ok(await prisma.auditLog.findFirst({ where: { entity: "DeclarerStockAdjustment", userId: userIds[0] } }), "audited");
    assert.equal(await qty(otherDeclarerId), 0, "another declarer's stock is untouched");
  });
  test("no negative stock: a decrease beyond what is on hand is refused with the numbers and writes nothing; exactly the quantity on hand is allowed", async (t) => {
    if (!ready) return t.skip(skip);
    token = `${tag}-editor`;
    const before = await prisma.declarerStockAdjustment.count({ where: { declarerId } });
    const r = await A().createDeclarerStockAdjustment(adj({ direction: "decrease", quantity: 12, notes: "too many" })) as { ok: boolean; error?: string };
    assert.equal(r.ok, false); assert.match(r.error ?? "", /only 11 bag/); assert.equal(await qty(), 11); assert.equal(await prisma.declarerStockAdjustment.count({ where: { declarerId } }), before);
    const empty = await A().createDeclarerStockAdjustment(adj({ direction: "decrease", quantity: 11, reason: "Lost / missing goods", notes: "all of it" })) as { ok: boolean; error?: string }; assert.ok(empty.ok, empty.error); assert.equal(await qty(), 0);
    assert.equal((await A().createDeclarerStockAdjustment(adj({ direction: "decrease", quantity: 1, reason: "Theft", notes: "x" }))).ok, false, "cannot go below zero");
    assert.ok((await A().createDeclarerStockAdjustment(adj({ quantity: 11, reason: "Found goods", notes: "restored" }))).ok); assert.equal(await qty(), 11);
  });
  test("two simultaneous decreases of the whole stock: exactly one succeeds (the declarer stock lock), the stock never goes negative", async (t) => {
    if (!ready) return t.skip(skip);
    token = `${tag}-editor`;
    const results = await Promise.all([1, 2].map((i) => A().createDeclarerStockAdjustment(adj({ direction: "decrease", quantity: 11, reason: "Spoilage / expiry", notes: `race ${i}` })) as Promise<{ ok: boolean }>));
    assert.equal(results.filter((r) => r.ok).length, 1); assert.equal(await qty(), 0);
    assert.ok((await A().createDeclarerStockAdjustment(adj({ quantity: 11, reason: "Data entry correction", notes: "back" }))).ok);
  });
  test("authorization and validation: inventory:edit required; reason, Other-notes, future date, unknown declarer/product, identical re-submit all refused", async (t) => {
    if (!ready) return t.skip(skip);
    token = `${tag}-viewer`;
    await assert.rejects(A().createDeclarerStockAdjustment(adj({ notes: "no rights" })), /permission/i);
    token = `${tag}-editor`;
    const n0 = await prisma.declarerStockAdjustment.count({ where: { declarerId } });
    assert.equal((await A().createDeclarerStockAdjustment(adj({ reason: "" }))).ok, false);
    assert.equal((await A().createDeclarerStockAdjustment(adj({ reason: "Other", notes: " " }))).ok, false);
    assert.equal((await A().createDeclarerStockAdjustment(adj({ date: "2999-01-01", notes: "future" }))).ok, false, "future date refused");
    assert.equal((await A().createDeclarerStockAdjustment(adj({ declarerId: "nope" }))).ok, false);
    assert.equal((await A().createDeclarerStockAdjustment(adj({ productId: "nope" }))).ok, false);
    assert.equal((await A().createDeclarerStockAdjustment(adj({ quantity: 0 }))).ok, false);
    const a = await A().createDeclarerStockAdjustment(adj({ quantity: 2, notes: "once" })) as { ok: boolean }; assert.ok(a.ok);
    assert.equal((await A().createDeclarerStockAdjustment(adj({ quantity: 2, notes: "once" }))).ok, false, "double-click / retry does not adjust twice");
    assert.equal(await prisma.declarerStockAdjustment.count({ where: { declarerId } }), n0 + 1);
    const pre = await A().getDeclarerStockQuantityAction(declarerId, productId); assert.equal(pre.available, await qty());
  });
  test("QUANTITY ONLY: no cost, cash, expense, payment, purchase or Central Stock record is created or changed; a later Declarer Dispatch check uses the adjusted quantity", async (t) => {
    if (!ready) return t.skip(skip);
    token = `${tag}-editor`;
    const snap = async () => ({ cash: await getCashAtHand(), exp: await prisma.companyExpense.count(), pay: await prisma.declarerPayment.count(), pur: await prisma.supplierPurchase.count(), mov: await prisma.stockMovement.count(), recpt: await prisma.stockReceipt.count(), disp: await prisma.declarerDispatch.count(), price: await prisma.stockPriceChange.count() });
    const before = await snap();
    assert.ok((await A().createDeclarerStockAdjustment(adj({ direction: "decrease", quantity: 1, reason: "Damaged goods", notes: "isolation check" }))).ok);
    const after = await snap();
    assert.deepEqual({ ...after, cash: undefined }, { ...before, cash: undefined }); assert.deepEqual(after.cash.cdf, before.cash.cdf); assert.deepEqual(after.cash.usd, before.cash.usd);
    const have = await qty();
    assert.deepEqual(await checkDeclarerDispatchStock(declarerId, [{ productId, quantity: have }]), { ok: true });
    assert.equal((await checkDeclarerDispatchStock(declarerId, [{ productId, quantity: have + 1 }])).ok, false, "dispatch availability now reflects the adjustment");
  });
  test("history is protected: no edit/delete action exists; a declarer or product with adjustment history cannot be hard-deleted", async (t) => {
    if (!ready) return t.skip(skip);
    const src = fs.readFileSync("app/actions.ts", "utf8");
    assert.doesNotMatch(src, /export async function (update|delete|edit|remove)DeclarerStockAdjustment/);
    token = `${tag}-editor`;
    const preview = await A().getProductDeletionPreview(productId) as { ok: boolean; blockers?: { label: string }[] };
    assert.ok(preview.blockers?.some((b) => /Declarer stock adjustments/.test(b.label)));
    const dep = await prisma.declarer.findUniqueOrThrow({ where: { id: declarerId }, include: { _count: { select: { stockAdjustments: true } } } }); assert.ok(dep._count.stockAdjustments > 0);
    await assert.rejects(prisma.declarer.delete({ where: { id: declarerId } }), /foreign key|constraint|Restrict|violat/i, "the database itself refuses");
  });
  test("UI + migration pins: confirmation step before saving, history page + link, additive migration, detail modal shows the adjustments", () => {
    const form = fs.readFileSync("components/inventory/DeclarerStockAdjustmentForm.tsx", "utf8");
    assert.match(form, /Confirm adjustment/); assert.match(form, /step === "form"/); assert.match(form, /createDeclarerStockAdjustment\(\{ declarerId, productId, direction, quantity: qty, reason, notes, date \}\)/);
    assert.match(form, /type="date"[^>]*max=\{todayInZone\(tz\)\}/);
    const table = fs.readFileSync("components/inventory/DeclarerStockTable.tsx", "utf8");
    assert.match(table, /\{adjustment && <DeclarerStockAdjustmentForm/); assert.match(table, /href="\/inventory\/declarer-adjustments"/);
    assert.match(fs.readFileSync("app/(app)/inventory/page.tsx", "utf8"), /adjustment=\{canAdjustStock \?/);
    assert.match(fs.readFileSync("app/(app)/inventory/declarer-adjustments/page.tsx", "utf8"), /checkPageAccess\("inventory", "view"\)/);
    assert.match(fs.readFileSync("components/inventory/DeclarerStockDetailModal.tsx", "utf8"), /Cost &amp; Movement History/); assert.match(fs.readFileSync("lib/declarerMovementHistory.ts", "utf8"), /"adjustment-in"[\s\S]*"adjustment-out"/); // the unified history lists every adjustment (2026-11-19)
    const mig = fs.readFileSync("database/prisma/migrations/20261102100000_declarer_stock_adjustment/migration.sql", "utf8");
    assert.match(mig, /CREATE TABLE "DeclarerStockAdjustment"/); assert.doesNotMatch(mig, /\bDROP\b|ALTER TABLE "(?!DeclarerStockAdjustment)|DELETE FROM|^UPDATE "|TRUNCATE/im);
    assert.match(fs.readFileSync("lib/declarers.ts", "utf8"), /client\.declarerStockAdjustment\.findMany/);
  });
});
