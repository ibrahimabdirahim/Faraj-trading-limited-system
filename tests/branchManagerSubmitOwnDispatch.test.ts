// 2026-10-23 "Branch Managers submit their OWN Receive Goods for approval without a per-user branches:edit grant".
// Create / submit / approve are three separate operations. New narrow rule (requireBranchDispatchSubmitter): a Branch Manager who may
// RECORD a dispatch may SUBMIT a draft THEY recorded, in a branch they are assigned to. Real database, real actions, default
// Branch Manager grants (branches: view+create — NO edit, NO approve). Missing Central Stock blocks approval (not submission);
// a product Head Office never priced stays blocked from recording.
import { setSessionToken, restoreNextStub } from "./nextRequestStub";
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../lib/db";
import { hasPermission } from "../lib/permissions";
import { getCentralBranch, getWarehouseStockMaps, centralStockQuantity } from "../lib/distribution";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const A = () => require("../app/actions") as typeof import("../app/actions");
let ok = false, why = "database not reachable"; const tag = `[test] bmown ${Date.now()}${Math.floor(Math.random() * 1e6)}`; const started = new Date();
type Fx = { mine: string; other: string; centralId: string; bm: string; bm2: string; admin: string; viewer: string; priced: string; zero: string; never: string };
let fx: Fx | null = null;
const as = (id: string) => setSessionToken(`${tag}-${id}`);
const central = async (productId: string) => { const m = (await getWarehouseStockMaps([fx!.centralId])).get(fx!.centralId)!; const p = await prisma.product.findUniqueOrThrow({ where: { id: productId } }); return centralStockQuantity(m, { id: p.id, openingQuantity: p.openingQuantity }); };
const line = (productId: string, quantity: number) => ({ productId, productName: tag, quantity, unitPrice: 1 });
let day = 1; const record = async (who: string, productId: string, quantity: number, branchId = fx!.mine) => { as(who); day++; return A().createBranchGoodsDispatch({ branchId, date: `2026-09-${String(day).padStart(2, "0")}`, currency: "CDF", notes: tag, lines: [line(productId, quantity)] }) as Promise<{ ok: boolean; id?: string; error?: string }>; };
const row = (id: string) => prisma.branchGoodsDispatch.findUniqueOrThrow({ where: { id }, include: { lines: true } });
const submits = (userId: string) => prisma.auditLog.count({ where: { userId, action: "submit", entity: "BranchGoodsDispatch" } });
const approves = () => prisma.auditLog.count({ where: { userId: fx!.admin, action: "approve", entity: "BranchGoodsDispatch" } });
const PERMISSION = /permission/;
const NOT_AVAILABLE = /^Cannot approve this dispatch — Insufficient central stock\. This product is not currently available in central stock\. \(.+\) Verify the product and Central Stock records before trying again\.$/;
const NEVER_PRICED = /has no Head Office \(Central Stock\) price yet — Head Office must set its price before it can be received\./;

before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { why = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  const url = process.env.DATABASE_URL ?? ""; if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { why = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; return; }
  ok = true; const c = (await getCentralBranch())!; const em = tag.replace(/[^a-z0-9]/gi, "");
  const mine = await prisma.branch.create({ data: { name: `${tag} mine`, type: "branch" } }), other = await prisma.branch.create({ data: { name: `${tag} other`, type: "branch" } });
  const role = async (k: string) => (await prisma.role.findUniqueOrThrow({ where: { key: k } })).id;
  const mk = (n: string, roleId: string, all: boolean, branchId?: string) => prisma.user.create({ data: { name: `${tag} ${n}`, email: `${em}-${n}@test.invalid`, passwordHash: "x", roleId, allBranches: all, ...(branchId ? { branches: { create: [{ branchId }] } } : {}) } });
  const bm = await mk("bm", await role("branch_manager"), false, mine.id), bm2 = await mk("bm2", await role("branch_manager"), false, mine.id), admin = await mk("admin", await role("general_admin"), true), viewer = await mk("viewer", await role("viewer"), true);
  for (const u of [bm, bm2, admin, viewer]) await prisma.session.create({ data: { token: `${tag}-${u.id}`, userId: u.id, expiresAt: new Date(Date.now() + 3_600_000) } });
  const prod = async (n: string) => (await prisma.product.create({ data: { name: `${tag} ${n}`, baseCost: 1_000, currency: "CDF", unit: "bags", status: "Active" } })).id;
  const [priced, zero, never] = [await prod("priced"), await prod("zero"), await prod("never")];
  const receive = (productId: string, quantity: number) => prisma.stockReceipt.create({ data: { branchId: c.id, productId, quantity, date: new Date("2026-09-01T00:00:00Z") } });
  await receive(priced, 30); await receive(zero, 10); await prisma.stockMovement.create({ data: { branchId: c.id, productId: zero, type: "adjustment", quantity: -10, note: tag } });
  fx = { mine: mine.id, other: other.id, centralId: c.id, bm: bm.id, bm2: bm2.id, admin: admin.id, viewer: viewer.id, priced, zero, never };
});
after(async () => {
  restoreNextStub();
  if (ok && fx) {
    const users = [fx.bm, fx.bm2, fx.admin, fx.viewer], ps = [fx.priced, fx.zero, fx.never];
    const ids = (await prisma.branchGoodsDispatch.findMany({ where: { branchId: { in: [fx.mine, fx.other] } }, select: { id: true } })).map((d) => d.id);
    await prisma.stockMovement.deleteMany({ where: { OR: [{ dispatchId: { in: ids } }, { productId: { in: ps } }] } }); await prisma.stockReceipt.deleteMany({ where: { productId: { in: ps } } });
    await prisma.branchGoodsDispatchLine.deleteMany({ where: { dispatchId: { in: ids } } }); await prisma.branchGoodsDispatch.deleteMany({ where: { id: { in: ids } } });
    await prisma.product.deleteMany({ where: { id: { in: ps } } }); await prisma.auditLog.deleteMany({ where: { userId: { in: users } } });
    await prisma.notification.deleteMany({ where: { createdAt: { gte: started }, userId: { in: users } } }).catch(() => undefined);
    await prisma.session.deleteMany({ where: { userId: { in: users } } }); await prisma.user.deleteMany({ where: { id: { in: users } } }); await prisma.branch.deleteMany({ where: { id: { in: [fx.mine, fx.other] } } });
  }
  await prisma.$disconnect();
});

describe("who may submit (real actions, default Branch Manager grants)", () => {
  test("the manager holds NO branches:edit and NO approve — the premise of the change", async (t) => {
    if (!ok) return t.skip(why);
    assert.equal(await hasPermission(fx!.bm, "branches", "edit"), false); assert.equal(await hasPermission(fx!.bm, "branches", "approve"), false); assert.equal(await hasPermission(fx!.bm, "branches", "create"), true);
  });

  test("1+2: a manager submits THEIR OWN draft → the existing pending status; nothing is consumed and no costing snapshot yet; one audit event", async (t) => {
    if (!ok) return t.skip(why);
    const r = await record(fx!.bm, fx!.priced, 5); assert.equal(r.ok, true, r.error); assert.equal((await row(r.id!)).status, "draft");
    const before = await submits(fx!.bm), qty = await central(fx!.priced); as(fx!.bm);
    assert.deepEqual(await A().submitBranchGoodsDispatch(r.id!), { ok: true });
    const d = await row(r.id!); assert.equal(d.status, "submitted"); assert.ok(d.submittedAt); assert.equal(d.version, 2);
    assert.equal(await central(fx!.priced), qty, "submission consumes nothing"); assert.ok(d.lines.every((l) => l.inventoryUnitCost == null), "no costing snapshot at submission"); assert.equal(await submits(fx!.bm), before + 1);
  });

  test("3: a manager cannot submit another user's draft (a fellow manager's, or an admin's)", async (t) => {
    if (!ok) return t.skip(why);
    const theirs = await record(fx!.bm2, fx!.priced, 2); const admins = await record(fx!.admin, fx!.priced, 3);
    as(fx!.bm); for (const id of [theirs.id!, admins.id!]) { assert.deepEqual(await A().submitBranchGoodsDispatch(id), { ok: false, error: "You can only submit a dispatch you recorded yourself." }); assert.equal((await row(id)).status, "draft"); }
  });

  test("4: a manager cannot submit a draft in a branch they are not assigned to, even one carrying their own id", async (t) => {
    if (!ok) return t.skip(why);
    const planted = await prisma.branchGoodsDispatch.create({ data: { branchId: fx!.other, warehouseId: fx!.centralId, date: new Date("2026-09-20T00:00:00Z"), currency: "CDF", totalValue: 1, notes: tag, createdById: fx!.bm } });
    as(fx!.bm); const res = await A().submitBranchGoodsDispatch(planted.id); assert.equal(res.ok, false); assert.equal((await row(planted.id)).status, "draft");
  });

  test("5+6: submitting grants no approval — approve, unapprove and reject stay refused; the manager may cancel/delete only their OWN (2026-11-05), never another user's", async (t) => {
    if (!ok) return t.skip(why);
    const r = await record(fx!.bm, fx!.priced, 4); as(fx!.bm); await A().submitBranchGoodsDispatch(r.id!);
    await assert.rejects(A().approveBranchGoodsDispatch(r.id!), PERMISSION); await assert.rejects(A().unapproveBranchGoodsDispatch(r.id!), PERMISSION);
    await assert.rejects(A().rejectBranchGoodsDispatch(r.id!, "x"), PERMISSION);
    assert.equal((await row(r.id!)).status, "submitted");
    // another user's record: the same actions are refused for this manager, and nothing changes
    const theirs = await record(fx!.bm2, fx!.priced, 5); as(fx!.bm);
    assert.equal((await A().cancelBranchGoodsDispatch(theirs.id!, "x")).ok, false); assert.equal((await A().deleteBranchGoodsDispatch(theirs.id!, "x")).ok, false); assert.equal((await row(theirs.id!)).status, "draft");
    // their OWN submitted dispatch (still awaiting approval): cancel works; delete then needs the password and the cancelled status
    assert.equal((await A().cancelBranchGoodsDispatch(r.id!, "mine")).ok, true); assert.equal((await row(r.id!)).status, "cancelled");
  });

  test("7+8: a viewer cannot submit; an admin (branches:edit) still submits any draft and approves as before", async (t) => {
    if (!ok) return t.skip(why);
    const r = await record(fx!.bm, fx!.priced, 6); as(fx!.viewer); await assert.rejects(A().submitBranchGoodsDispatch(r.id!), PERMISSION); assert.equal((await row(r.id!)).status, "draft");
    as(fx!.admin); assert.deepEqual(await A().submitBranchGoodsDispatch(r.id!), { ok: true });
    const qty = await central(fx!.priced); assert.deepEqual(await A().approveBranchGoodsDispatch(r.id!), { ok: true }); assert.equal(await central(fx!.priced), qty - 6); assert.equal((await row(r.id!)).status, "approved");
  });

  test("9: invalid transitions and duplicate / concurrent submissions are refused — exactly one submission, one audit event, one version bump", async (t) => {
    if (!ok) return t.skip(why);
    const r = await record(fx!.bm, fx!.priced, 7); as(fx!.bm); const before = await submits(fx!.bm);
    const res = await Promise.all([A().submitBranchGoodsDispatch(r.id!), A().submitBranchGoodsDispatch(r.id!)]);
    assert.equal(res.filter((x) => x.ok).length, 1, JSON.stringify(res)); assert.deepEqual(res.find((x) => !x.ok), { ok: false, error: "Only draft dispatches can be submitted." });
    assert.equal(await submits(fx!.bm), before + 1); assert.equal((await row(r.id!)).version, 2);
    assert.deepEqual(await A().submitBranchGoodsDispatch(r.id!), { ok: false, error: "Only draft dispatches can be submitted." }, "an already-submitted dispatch");
  });
});

describe("Central Stock blocks APPROVAL, Head Office pricing blocks RECORDING", () => {
  test("10+14: a priced product absent from Central Stock — the manager records AND submits it; approval is refused and changes nothing", async (t) => {
    if (!ok) return t.skip(why);
    assert.equal(await central(fx!.zero), 0);
    const r = await record(fx!.bm, fx!.zero, 3); assert.equal(r.ok, true, r.error); as(fx!.bm); assert.deepEqual(await A().submitBranchGoodsDispatch(r.id!), { ok: true });
    const before = await row(r.id!), audits = await approves(), mv = await prisma.stockMovement.count({ where: { dispatchId: r.id! } });
    as(fx!.admin); const res = await A().approveBranchGoodsDispatch(r.id!); assert.equal(res.ok, false); assert.match(res.error ?? "", NOT_AVAILABLE);
    const after = await row(r.id!); assert.equal(after.status, "submitted"); assert.equal(after.version, before.version); assert.ok(after.lines.every((l) => l.inventoryUnitCost == null));
    assert.equal(await approves(), audits); assert.equal(await prisma.stockMovement.count({ where: { dispatchId: r.id! } }), mv); assert.equal(await central(fx!.zero), 0);
  });

  test("11+15: with eligible Central Stock the same workflow approves — and concurrent or repeated approvals process it once", async (t) => {
    if (!ok) return t.skip(why);
    const r = await record(fx!.bm, fx!.priced, 8); as(fx!.bm); await A().submitBranchGoodsDispatch(r.id!); as(fx!.admin);
    const qty = await central(fx!.priced), res = await Promise.all([A().approveBranchGoodsDispatch(r.id!), A().approveBranchGoodsDispatch(r.id!)]);
    assert.equal(res.filter((x) => x.ok).length, 1, JSON.stringify(res)); assert.equal(await central(fx!.priced), qty - 8, "moved once"); assert.equal((await row(r.id!)).status, "approved");
    assert.deepEqual(await A().approveBranchGoodsDispatch(r.id!), { ok: false, error: "Only submitted dispatches can be approved." });
  });

  test("12+13: a product Head Office never priced is refused with an actionable message; once Central carries it (a priced inflow) the same recording is accepted — never a guessed price", async (t) => {
    if (!ok) return t.skip(why);
    const blocked = await record(fx!.bm, fx!.never, 1); assert.equal(blocked.ok, false); assert.match(blocked.error ?? "", NEVER_PRICED);
    assert.equal(await prisma.branchGoodsDispatch.count({ where: { branchId: fx!.mine, lines: { some: { productId: fx!.never } } } }), 0, "nothing was recorded");
    await prisma.stockReceipt.create({ data: { branchId: fx!.centralId, productId: fx!.never, quantity: 5, date: new Date("2026-09-02T00:00:00Z") } });
    const now = await record(fx!.bm, fx!.never, 1); assert.equal(now.ok, true, now.error);
    const d = await row(now.id!); assert.equal(d.lines[0].unitPrice, 1_000, "Head Office's price (the Central carrying cost), not the client's 1");
  });
});
