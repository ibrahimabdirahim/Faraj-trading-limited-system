// 2026-10-19 "Supplier Purchase deletion" — real database. Delete purchase = void (live) or hard
// delete (already voided). Pins: reversal hints on stock refusals, voided purchases referenced by
// Declarer Payments/Transport are kept, dispatch unapproval respects Central Stock, rollback on refusal.
import { setSessionToken, restoreNextStub } from "./nextRequestStub";
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import { prisma } from "../lib/db";
import { getDeclarerStockMap } from "../lib/declarers";
import { declarerDispatchReversalHint, declarerStockNegativeMessage } from "../lib/stockGuardMessages";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const A = () => require("../app/actions") as typeof import("../app/actions");
let dbAvailable = false; let skipReason = "database not reachable";
const tag = `[test] pdel ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const PW = "Adm1n-pass-ok";
type Fx = { adminId: string; viewerId: string; supplierId: string; declarerId: string; productId: string; multiP: string };
let fx: Fx | null = null;
const created: { purchases: string[]; dispatches: string[] } = { purchases: [], dispatches: [] };
const buy = async (lines: { productId: string; qty: number }[], declarerId: string | null = fx!.declarerId) => {
  const p = await prisma.supplierPurchase.create({ data: { supplierId: fx!.supplierId, declarerId, date: new Date("2026-09-01T00:00:00Z"), currency: "CDF", exchangeRate: 2_800, totalAmount: 1, notes: tag, lines: { create: lines.map((l) => ({ productId: l.productId, productName: "x", quantity: l.qty, unitCost: 1_000, lineTotal: l.qty * 1_000, declarationFee: 0 })) } }, select: { id: true } });
  created.purchases.push(p.id); return p.id;
};
const dispatch = async (productId: string, qty: number, status = "approved") => {
  const d = await prisma.declarerDispatch.create({ data: { declarerId: fx!.declarerId, date: new Date("2026-09-10T00:00:00Z"), status, locked: status === "approved", lines: { create: [{ productId, quantity: qty, unitCost: 1_000, currency: "CDF" }] } }, select: { id: true } });
  created.dispatches.push(d.id); return d.id;
};
const stock = async () => Object.fromEntries((await getDeclarerStockMap([fx!.declarerId])).get(fx!.declarerId) ?? []);

before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skipReason = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { skipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; return; }
  dbAvailable = true;
  const adminRole = await prisma.role.findUniqueOrThrow({ where: { key: "general_admin" } });
  const viewerRole = await prisma.role.findUniqueOrThrow({ where: { key: "viewer" } });
  const em = tag.replace(/[^a-z0-9]/gi, "");
  const admin = await prisma.user.create({ data: { name: `${tag} admin`, email: `${em}-a@test.invalid`, passwordHash: await bcrypt.hash(PW, 4), roleId: adminRole.id, allBranches: true } });
  const viewer = await prisma.user.create({ data: { name: `${tag} viewer`, email: `${em}-v@test.invalid`, passwordHash: await bcrypt.hash(PW, 4), roleId: viewerRole.id, allBranches: true } });
  for (const u of [admin, viewer]) await prisma.session.create({ data: { token: `${tag}-${u.id}`, userId: u.id, expiresAt: new Date(Date.now() + 3_600_000) } });
  const supplier = await prisma.supplier.create({ data: { name: `${tag} supplier` } });
  const declarer = await prisma.declarer.create({ data: { name: `${tag} declarer` } });
  const product = await prisma.product.create({ data: { name: `${tag} Cement`, baseCost: 1, currency: "CDF", unit: "Bag", status: "Active" } });
  const multiP = await prisma.product.create({ data: { name: `${tag} Rice`, baseCost: 1, currency: "CDF", unit: "Bag", status: "Active" } });
  fx = { adminId: admin.id, viewerId: viewer.id, supplierId: supplier.id, declarerId: declarer.id, productId: product.id, multiP: multiP.id };
});
after(async () => {
  restoreNextStub();
  if (fx) {
    await prisma.transport.deleteMany({ where: { purchaseId: { in: created.purchases } } });
    await prisma.declarerPayment.deleteMany({ where: { declarerId: fx.declarerId } });
    await prisma.declarerDispatchLine.deleteMany({ where: { dispatchId: { in: created.dispatches } } }); await prisma.declarerDispatch.deleteMany({ where: { id: { in: created.dispatches } } });
    await prisma.supplierPurchaseLine.deleteMany({ where: { purchaseId: { in: created.purchases } } }); await prisma.supplierPurchase.deleteMany({ where: { id: { in: created.purchases } } });
    await prisma.stockMovement.deleteMany({ where: { productId: { in: [fx.productId, fx.multiP] } } });
    await prisma.product.deleteMany({ where: { id: { in: [fx.productId, fx.multiP] } } });
    await prisma.declarer.deleteMany({ where: { id: fx.declarerId } }); await prisma.supplier.deleteMany({ where: { id: fx.supplierId } });
    await prisma.auditLog.deleteMany({ where: { userId: { in: [fx.adminId, fx.viewerId] } } }); await prisma.session.deleteMany({ where: { userId: { in: [fx.adminId, fx.viewerId] } } }); await prisma.user.deleteMany({ where: { id: { in: [fx.adminId, fx.viewerId] } } });
  }
  await prisma.$disconnect();
});
const asAdmin = () => setSessionToken(`${tag}-${fx!.adminId}`);
const asViewer = () => setSessionToken(`${tag}-${fx!.viewerId}`);

describe("pure hint text", () => {
  test("names each dispatch with number, date and quantities; no dispatch → generic reversal order", () => {
    const h = declarerDispatchReversalHint([{ number: "DD-1004", date: "10 Sep 2026", lines: [{ productName: "Cement", quantity: 90, unit: "Bag" }] }]);
    assert.match(h, /^This stock was moved to Central Stock by Declarer Dispatch DD-1004 \(10 Sep 2026: Cement 90 Bag\)\. To reverse this purchase, first unapprove that dispatch/);
    assert.match(declarerDispatchReversalHint([]), /Reverse the Declarer Dispatch\(es\)/);
  });
});

describe("deleting a purchase (real database)", () => {
  test("A/B: an undispatched multi-line purchase is deleted (voided), stock drops by exactly its lines, audited, still listed as voided", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    asAdmin();
    const id = await buy([{ productId: fx!.productId, qty: 40 }, { productId: fx!.multiP, qty: 25 }]);
    assert.deepEqual(await stock(), { [fx!.productId]: 40, [fx!.multiP]: 25 });
    assert.deepEqual(await A().voidSupplierPurchase(id, "Deleted via Purchases page", "nope"), { ok: false, error: "Password is incorrect." });
    assert.deepEqual(await A().voidSupplierPurchase(id, "Deleted via Purchases page", PW), { ok: true });
    assert.deepEqual(await stock(), {}, "both lines' stock is gone (zero rows are omitted)");
    const row = await prisma.supplierPurchase.findUniqueOrThrow({ where: { id } });
    assert.ok(row.voidedAt && row.voidReason === "Deleted via Purchases page");
    assert.ok(await prisma.auditLog.findFirst({ where: { userId: fx!.adminId, action: "void", entity: "SupplierPurchase" } }));
    assert.equal((await A().voidSupplierPurchase(id, "again", PW)).ok, false, "already voided");
  });

  test("C: dispatched stock — refusal keeps the exact message, adds the dispatch hint, changes nothing; unapprove → delete dispatch → delete purchase then succeeds", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    asAdmin();
    const id = await buy([{ productId: fx!.productId, qty: 100 }]);
    const dd = await dispatch(fx!.productId, 90);
    const before = JSON.stringify(await stock());
    const r = await A().voidSupplierPurchase(id, "x", PW) as { ok: boolean; error?: string; hint?: string };
    assert.equal(r.ok, false);
    assert.equal(r.error, declarerStockNegativeMessage({ productName: `${tag} Cement`, available: 10, removing: 100 }), "exact standardized message");
    assert.match(r.hint ?? "", /Declarer Dispatch DD-\d+ \(.*Cement 90 Bag\)/);
    assert.equal(JSON.stringify(await stock()), before); assert.equal((await prisma.supplierPurchase.findUniqueOrThrow({ where: { id } })).voidedAt, null);
    assert.deepEqual(await A().unapproveDeclarerDispatch(dd), { ok: true });
    assert.deepEqual(await A().deleteDeclarerDispatch(dd, PW), { ok: true });
    assert.deepEqual(await A().voidSupplierPurchase(id, "ok", PW), { ok: true });
    assert.equal((await stock())[fx!.productId] ?? 0, 0);
  });

  test("unapproving a dispatch is refused when Central Stock no longer holds its goods (hand-built later consumption)", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    asAdmin();
    const dd = await dispatch(fx!.productId, 5);
    const central = await (await import("../lib/distribution")).getCentralBranch();
    if (!central) return t.skip("no Central Stock branch");
    const adj = await prisma.stockMovement.create({ data: { productId: fx!.productId, branchId: central.id, type: "adjustment", quantity: -1_000_000, note: tag } }).catch(() => null);
    if (!adj) return t.skip("stock movement shape differs — covered by source pin");
    try {
      const r = await A().unapproveDeclarerDispatch(dd);
      assert.equal(r.ok, false); assert.match(r.error ?? "", /^Cannot unapprove this dispatch — .* in Central Stock \(available: .*, this change would remove 5\)/);
      assert.equal((await prisma.declarerDispatch.findUniqueOrThrow({ where: { id: dd } })).status, "approved");
    } finally { await prisma.stockMovement.delete({ where: { id: adj.id } }); }
  });

  test("D: a voided purchase referenced by a Declarer Payment or Transport is NOT hard-deleted; an unreferenced one is", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    asAdmin();
    const keep = await buy([{ productId: fx!.multiP, qty: 3 }]); const free = await buy([{ productId: fx!.multiP, qty: 4 }]);
    await A().voidSupplierPurchase(keep, "v", PW); await A().voidSupplierPurchase(free, "v", PW);
    const pay = await prisma.declarerPayment.create({ data: { declarerId: fx!.declarerId, purchaseId: keep, date: new Date("2026-09-12T00:00:00Z"), amountCdf: 10, amountUsd: 0, status: "approved" } });
    const r = await A().deleteSupplierPurchase(keep, PW);
    assert.equal(r.ok, false); assert.match(r.error ?? "", /still referenced by 1 declarer payment — it stays as voided history/);
    assert.ok(await prisma.supplierPurchase.findUnique({ where: { id: keep } })); assert.equal((await prisma.declarerPayment.findUniqueOrThrow({ where: { id: pay.id } })).purchaseId, keep, "link intact");
    assert.deepEqual(await A().deleteSupplierPurchase(free, PW), { ok: true });
    assert.equal(await prisma.supplierPurchase.findUnique({ where: { id: free } }), null);
  });

  test("a live (unvoided) purchase can't be hard-deleted directly; a viewer can do neither", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const id = await buy([{ productId: fx!.multiP, qty: 1 }]);
    asAdmin(); assert.equal((await A().deleteSupplierPurchase(id, PW)).ok, false);
    asViewer();
    await assert.rejects(A().voidSupplierPurchase(id, "x", PW), /permission/); await assert.rejects(A().deleteSupplierPurchase(id, PW), /permission/);
  });

  test("concurrent voids of two purchases that are fine alone but not together: exactly one passes", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    asAdmin();
    const base = (await stock())[fx!.productId] ?? 0;
    const p1 = await buy([{ productId: fx!.productId, qty: 30 }]); const p2 = await buy([{ productId: fx!.productId, qty: 30 }]);
    await dispatch(fx!.productId, base + 60 - 40); // leaves 40 on hand: each void (−30) fine alone, both (−60) not
    const res = await Promise.all([A().voidSupplierPurchase(p1, "r", PW), A().voidSupplierPurchase(p2, "r", PW)]);
    assert.equal(res.filter((r) => r.ok).length, 1, JSON.stringify(res));
  });
});
