// 2026-10-23 "Branch Managers can submit Receive Goods / Goods Dispatched without Central Stock blocking submission".
// ONE record serves both names — the Branch Goods Dispatch ("Receive Goods" on the branch side, "Goods Dispatched" for Admin).
// A Branch Manager may RECORD it (and have it submitted) even when Central Stock does not hold the product; the Central Stock
// gate is enforced at APPROVAL, server-side, under the stock lock. Real database, real actions, a real branch_manager user.
import { setSessionToken, restoreNextStub } from "./nextRequestStub";
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../lib/db";
import { getCentralBranch, getWarehouseStockMaps, centralStockQuantity } from "../lib/distribution";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const A = () => require("../app/actions") as typeof import("../app/actions");
let ok = false, why = "database not reachable"; const tag = `[test] bmsub ${Date.now()}${Math.floor(Math.random() * 1e6)}`; const started = new Date();
type Fx = { branchId: string; centralId: string; bm: string; admin: string; viewer: string; stock: string; zero: string; never: string; five: string; ten: string };
let fx: Fx | null = null; const dispatches: string[] = [];
const asBm = () => setSessionToken(`${tag}-${fx!.bm}`), asAdmin = () => setSessionToken(`${tag}-${fx!.admin}`), asViewer = () => setSessionToken(`${tag}-${fx!.viewer}`);
const central = async (productId: string) => { const m = (await getWarehouseStockMaps([fx!.centralId])).get(fx!.centralId)!; const p = await prisma.product.findUniqueOrThrow({ where: { id: productId } }); return centralStockQuantity(m, { id: p.id, openingQuantity: p.openingQuantity }); };
const line = (productId: string, name: string, quantity: number) => ({ productId, productName: name, quantity, unitPrice: 1 });
let day = 1; const create = async (lines: ReturnType<typeof line>[]) => { day++; return A().createBranchGoodsDispatch({ branchId: fx!.branchId, date: `2026-09-${String(day).padStart(2, "0")}`, currency: "CDF", notes: tag, lines }) as Promise<{ ok: boolean; id?: string; error?: string }>; };
const row = (id: string) => prisma.branchGoodsDispatch.findUniqueOrThrow({ where: { id }, include: { lines: true } });
const approvals = () => prisma.auditLog.count({ where: { userId: fx!.admin, action: "approve", entity: "BranchGoodsDispatch" } });
const movements = (id: string) => prisma.stockMovement.count({ where: { dispatchId: id } });
const NOT_AVAILABLE = /^Cannot approve this dispatch — Insufficient central stock\. This product is not currently available in central stock\. \(.+\) Verify the product and Central Stock records before trying again\.$/;

before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { why = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  const url = process.env.DATABASE_URL ?? ""; if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { why = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; return; }
  ok = true;
  const c = (await getCentralBranch())!; const em = tag.replace(/[^a-z0-9]/gi, "");
  const branch = await prisma.branch.create({ data: { name: `${tag} branch`, type: "branch" } });
  const role = async (key: string) => (await prisma.role.findUniqueOrThrow({ where: { key } })).id;
  const mkUser = (n: string, roleId: string, all: boolean, branches?: object) => prisma.user.create({ data: { name: `${tag} ${n}`, email: `${em}-${n}@test.invalid`, passwordHash: "x", roleId, allBranches: all, ...(branches ? { branches } : {}) } });
  const bm = await mkUser("bm", await role("branch_manager"), false, { create: [{ branchId: branch.id }] }), admin = await mkUser("admin", await role("general_admin"), true), viewer = await mkUser("viewer", await role("viewer"), true);
  for (const u of [bm, admin, viewer]) await prisma.session.create({ data: { token: `${tag}-${u.id}`, userId: u.id, expiresAt: new Date(Date.now() + 3_600_000) } });
  const prod = async (n: string) => (await prisma.product.create({ data: { name: `${tag} ${n}`, baseCost: 1_000, currency: "CDF", unit: "bags", status: "Active" } })).id;
  const [stock, zero, never, five, ten] = [await prod("in stock"), await prod("zero stock"), await prod("never stocked"), await prod("five"), await prod("ten")];
  const receive = (productId: string, quantity: number) => prisma.stockReceipt.create({ data: { branchId: c.id, productId, quantity, date: new Date("2026-09-01T00:00:00Z") } });
  await receive(stock, 20); await receive(five, 5); await receive(ten, 10);
  await receive(zero, 10); await prisma.stockMovement.create({ data: { branchId: c.id, productId: zero, type: "adjustment", quantity: -10, note: tag } }); // costed history, nothing on hand
  fx = { branchId: branch.id, centralId: c.id, bm: bm.id, admin: admin.id, viewer: viewer.id, stock, zero, never, five, ten };
});
after(async () => {
  restoreNextStub();
  if (ok && fx) {
    const ids = (await prisma.branchGoodsDispatch.findMany({ where: { branchId: fx.branchId }, select: { id: true } })).map((d) => d.id); const ps = [fx.stock, fx.zero, fx.never, fx.five, fx.ten];
    await prisma.stockMovement.deleteMany({ where: { OR: [{ dispatchId: { in: ids } }, { productId: { in: ps } }] } }); await prisma.stockReceipt.deleteMany({ where: { productId: { in: ps } } });
    await prisma.branchGoodsDispatchLine.deleteMany({ where: { dispatchId: { in: ids } } }); await prisma.branchGoodsDispatch.deleteMany({ where: { id: { in: ids } } });
    await prisma.product.deleteMany({ where: { id: { in: ps } } }); await prisma.auditLog.deleteMany({ where: { userId: { in: [fx.bm, fx.admin, fx.viewer] } } });
    await prisma.notification.deleteMany({ where: { createdAt: { gte: started }, userId: { in: [fx.bm, fx.admin, fx.viewer] } } }).catch(() => undefined);
    await prisma.session.deleteMany({ where: { userId: { in: [fx.bm, fx.admin, fx.viewer] } } }); await prisma.user.deleteMany({ where: { id: { in: [fx.bm, fx.admin, fx.viewer] } } }); await prisma.branch.deleteMany({ where: { id: fx.branchId } });
  }
  await prisma.$disconnect();
});

describe("Receive Goods / Goods Dispatched — submission vs approval (real actions)", () => {
  test("1: product IN Central Stock — the manager records it, an authorized user submits and approves; Central Stock moves only at approval, once", async (t) => {
    if (!ok) return t.skip(why);
    asBm(); const r = await create([line(fx!.stock, `${tag} in stock`, 5)]); assert.equal(r.ok, true, r.error); dispatches.push(r.id!);
    assert.equal((await row(r.id!)).status, "draft"); assert.equal(await central(fx!.stock), 20, "recording consumes nothing");
    asAdmin(); assert.deepEqual(await A().submitBranchGoodsDispatch(r.id!), { ok: true }); assert.equal((await row(r.id!)).status, "submitted"); assert.equal(await central(fx!.stock), 20, "submitting consumes nothing");
    assert.deepEqual(await A().approveBranchGoodsDispatch(r.id!), { ok: true }); const d = await row(r.id!); assert.equal(d.status, "approved"); assert.equal(await central(fx!.stock), 15);
    assert.ok(d.lines.every((l) => l.inventoryUnitCost != null), "the carrying-cost snapshot is taken at approval");
  });

  test("2: product NOT available in Central Stock (costed, zero on hand) — recording and submission succeed; approval is refused with the full message and changes nothing", async (t) => {
    if (!ok) return t.skip(why);
    assert.equal(await central(fx!.zero), 0);
    asBm(); const r = await create([line(fx!.zero, `${tag} zero stock`, 3)]); assert.equal(r.ok, true, r.error); dispatches.push(r.id!);
    asAdmin(); assert.deepEqual(await A().submitBranchGoodsDispatch(r.id!), { ok: true });
    const before = await row(r.id!), audits = await approvals(), mv = await movements(r.id!);
    const res = await A().approveBranchGoodsDispatch(r.id!); assert.equal(res.ok, false); assert.match(res.error ?? "", NOT_AVAILABLE);
    const after = await row(r.id!);
    assert.equal(after.status, "submitted", "stays pending"); assert.equal(after.version, before.version, "not touched"); assert.equal(after.approvedAt, null);
    assert.ok(after.lines.every((l) => l.inventoryUnitCost == null), "no carrying-cost snapshot written"); assert.equal(await approvals(), audits, "no approval audit"); assert.equal(await movements(r.id!), mv); assert.equal(await central(fx!.zero), 0);
  });

  test("3: the product is added to Central Stock AFTER submission — the same pending dispatch can now be approved", async (t) => {
    if (!ok) return t.skip(why);
    const id = dispatches[1]; await prisma.stockReceipt.create({ data: { branchId: fx!.centralId, productId: fx!.zero, quantity: 10, date: new Date("2026-09-12T00:00:00Z") } });
    asAdmin(); assert.deepEqual(await A().approveBranchGoodsDispatch(id), { ok: true }); assert.equal((await row(id)).status, "approved"); assert.equal(await central(fx!.zero), 7);
  });

  test("4: the product becomes unavailable BEFORE approval — approval is blocked", async (t) => {
    if (!ok) return t.skip(why);
    asBm(); const r = await create([line(fx!.stock, `${tag} in stock`, 2)]); assert.equal(r.ok, true, r.error); dispatches.push(r.id!);
    asAdmin(); await A().submitBranchGoodsDispatch(r.id!);
    const adj = await prisma.stockMovement.create({ data: { branchId: fx!.centralId, productId: fx!.stock, type: "adjustment", quantity: -15, note: tag } }); assert.equal(await central(fx!.stock), 0);
    const res = await A().approveBranchGoodsDispatch(r.id!); assert.equal(res.ok, false); assert.match(res.error ?? "", NOT_AVAILABLE); assert.equal((await row(r.id!)).status, "submitted");
    await prisma.stockMovement.delete({ where: { id: adj.id } });
  });

  test("5: INSUFFICIENT quantity — recording and submission succeed, approval is blocked with the exact figures", async (t) => {
    if (!ok) return t.skip(why);
    asBm(); const r = await create([line(fx!.five, `${tag} five`, 8)]); assert.equal(r.ok, true, r.error); dispatches.push(r.id!);
    asAdmin(); await A().submitBranchGoodsDispatch(r.id!);
    const res = await A().approveBranchGoodsDispatch(r.id!); assert.equal(res.ok, false);
    assert.match(res.error ?? "", new RegExp(`^Cannot approve this dispatch — Insufficient central stock\\. Available: 5 bags\\. Requested: 8 bags\\. \\(.+\\) Verify the product and Central Stock records before trying again\\.$`));
    assert.equal((await row(r.id!)).status, "submitted"); assert.equal(await central(fx!.five), 5);
  });

  test("6: everything else still rejects at submission — invalid quantity, no products, a product Head Office has never priced (price lock), a duplicate", async (t) => {
    if (!ok) return t.skip(why);
    asBm();
    for (const q of [0, -3]) { const r = await create([line(fx!.stock, `${tag} in stock`, q)]); assert.equal(r.ok, false, `quantity ${q}`); assert.match(r.error ?? "", /Quantity must be greater than zero/); }
    assert.equal((await create([])).ok, false);
    const never = await create([line(fx!.never, `${tag} never stocked`, 1)]); assert.equal(never.ok, false, "never costed into Central → no Head Office price (existing price lock, NOT the stock gate)");
    assert.match(never.error ?? "", /has no Head Office \(Central Stock\) price yet — Head Office must set its price before it can be received\./);
    const a = await A().createBranchGoodsDispatch({ branchId: fx!.branchId, date: "2026-09-28", currency: "CDF", notes: tag, lines: [line(fx!.ten, `${tag} ten`, 1)] }) as { ok: boolean; id?: string }; assert.equal(a.ok, true); dispatches.push(a.id!);
    const dup = await A().createBranchGoodsDispatch({ branchId: fx!.branchId, date: "2026-09-28", currency: "CDF", notes: tag, lines: [line(fx!.ten, `${tag} ten`, 1)] }); assert.equal(dup.ok, false); assert.match((dup as { error: string }).error, /identical entry was just submitted/);
  });

  test("7: permissions unchanged — a viewer cannot record or approve; a Branch Manager cannot approve; and Admin-side creation of an unavailable product is still gated at creation", async (t) => {
    if (!ok) return t.skip(why);
    asViewer(); await assert.rejects(create([line(fx!.stock, `${tag} in stock`, 1)]), /permission/);
    asBm(); await assert.rejects(A().approveBranchGoodsDispatch(dispatches[0]), /permission/);
    asAdmin(); const r = await A().createBranchGoodsDispatch({ branchId: fx!.branchId, date: "2026-09-29", currency: "CDF", notes: tag, lines: [{ productId: fx!.never, productName: "x", quantity: 1, unitPrice: 1_000 }] });
    assert.equal(r.ok, false); assert.match((r as { error: string }).error, /^Insufficient central stock\. This product is not currently available in central stock\./, "non-Branch-Manager roles keep the creation-time gate");
  });

  test("8: concurrent approvals can neither overspend Central Stock nor move it twice", async (t) => {
    if (!ok) return t.skip(why);
    asBm(); const a = await create([line(fx!.ten, `${tag} ten`, 6)]), b = await create([line(fx!.ten, `${tag} ten`, 7)]); assert.equal(a.ok && b.ok, true);
    dispatches.push(a.id!, b.id!); asAdmin(); await A().submitBranchGoodsDispatch(a.id!); await A().submitBranchGoodsDispatch(b.id!);
    const start = await central(fx!.ten); // 10 − the 1 approved? none approved yet (test 6's 1 is only a draft)
    const results = await Promise.all([A().approveBranchGoodsDispatch(a.id!), A().approveBranchGoodsDispatch(b.id!)]);
    assert.equal(results.filter((x) => x.ok).length, 1, JSON.stringify(results)); const loser = results.find((x) => !x.ok) as { error: string };
    assert.match(loser.error, /^Cannot approve this dispatch — Insufficient central stock\. Available: \d+ bags\. Requested: \d+ bags\./);
    const moved = (await row(a.id!)).status === "approved" ? 6 : 7; assert.equal(await central(fx!.ten), start - moved); assert.ok((await central(fx!.ten)) >= 0);
  });

  test("9: repeated approval and a failed approval cannot create duplicate or partial stock movements", async (t) => {
    if (!ok) return t.skip(why);
    const approved = dispatches[0], qty = await central(fx!.stock), audits = await approvals(), mv = await movements(approved);
    asAdmin(); const again = await A().approveBranchGoodsDispatch(approved);
    assert.deepEqual(again, { ok: false, error: "Only submitted dispatches can be approved." }); assert.equal(await central(fx!.stock), qty); assert.equal(await approvals(), audits); assert.equal(await movements(approved), mv);
  });

  test("10: a Branch Manager can also CORRECT a draft to a product that is not in Central Stock (update path) — approval still re-checks", async (t) => {
    if (!ok) return t.skip(why);
    asBm(); const r = await create([line(fx!.ten, `${tag} ten`, 1)]); assert.equal(r.ok, true, r.error); dispatches.push(r.id!);
    const cur = await row(r.id!); await prisma.stockMovement.create({ data: { branchId: fx!.centralId, productId: fx!.zero, type: "adjustment", quantity: -7, note: tag } }); assert.equal(await central(fx!.zero), 0);
    const up = await A().updateBranchGoodsDispatch({ id: r.id!, version: cur.version, branchId: fx!.branchId, date: "2026-09-27", currency: "CDF", notes: tag, lines: [line(fx!.zero, `${tag} zero stock`, 2)] }) as { ok: boolean; error?: string }; assert.equal(up.ok, true, up.error);
    asAdmin(); await A().submitBranchGoodsDispatch(r.id!); const res = await A().approveBranchGoodsDispatch(r.id!); assert.equal(res.ok, false); assert.match(res.error ?? "", NOT_AVAILABLE);
  });
});
