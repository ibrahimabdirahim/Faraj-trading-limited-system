// 2026-10-17 — Branch Manager price lock when NO authoritative company exchange rate exists (real
// database). The shared test database keeps its real ExchangeRate timeline; instead, this file
// intercepts the module app/actions.ts reads the company rate through (the same Module._load hook
// tests/nextRequestStub.ts uses for Next's request context) so getCurrentExchangeRate() answers
// `null` only while `noRate` is on. Everything else — users, sessions, permissions, Prisma, locks — is real.
import { setSessionToken, restoreNextStub } from "./nextRequestStub";
import Module from "node:module";
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../lib/db";
import { getCentralStockPrices } from "../lib/distribution";

let noRate = false;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const M = Module as any;
const loadAfterNextStub = M._load;
M._load = function (request: string, ...rest: unknown[]) {
  const real = loadAfterNextStub.call(this, request, ...rest);
  if (/(^|\/)currencySettlement$/.test(request) && real && typeof real.getCurrentExchangeRate === "function") {
    return { ...real, getCurrentExchangeRate: async () => (noRate ? null : real.getCurrentExchangeRate()) };
  }
  return real;
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const A = () => require("../app/actions") as typeof import("../app/actions");

let dbAvailable = false; let skipReason = "database not reachable";
const tag = `[test] norate ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const started = new Date();
type Fx = { branch: { id: string; name: string }; managerId: string; adminId: string; productId: string; productName: string; hq: number; rateRows: number };
let fx: Fx | null = null;

before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skipReason = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { skipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; return; }
  dbAvailable = true;
  const branch = await prisma.branch.create({ data: { name: `${tag} branch`, type: "branch" } });
  const bmRole = await prisma.role.findUniqueOrThrow({ where: { key: "branch_manager" } });
  const adminRole = await prisma.role.findUniqueOrThrow({ where: { key: "general_admin" } });
  const manager = await prisma.user.create({ data: { name: `${tag} manager`, email: `${tag.replace(/[^a-z0-9]/gi, "")}-m@test.invalid`, passwordHash: "x", roleId: bmRole.id, allBranches: false, branches: { create: [{ branchId: branch.id }] } } });
  const admin = await prisma.user.create({ data: { name: `${tag} admin`, email: `${tag.replace(/[^a-z0-9]/gi, "")}-a@test.invalid`, passwordHash: "x", roleId: adminRole.id, allBranches: true } });
  for (const u of [manager, admin]) await prisma.session.create({ data: { token: `${tag}-${u.id}`, userId: u.id, expiresAt: new Date(Date.now() + 3_600_000) } });
  const central = await prisma.branch.findFirstOrThrow({ where: { type: "warehouse", active: true }, orderBy: { sortOrder: "asc" } });
  const product = await prisma.product.create({ data: { name: `${tag} rice`, baseCost: 18_000, currency: "CDF", unit: "bags", status: "Active" } });
  await prisma.stockReceipt.create({ data: { branchId: central.id, productId: product.id, quantity: 40, date: new Date("2026-09-20T00:00:00.000Z") } });
  const hq = (await getCentralStockPrices()).get(product.id)?.unitCost; assert.ok(hq && hq > 0);
  fx = { branch, managerId: manager.id, adminId: admin.id, productId: product.id, productName: product.name, hq: hq!, rateRows: await prisma.exchangeRate.count() };
});
after(async () => {
  restoreNextStub(); M._load = loadAfterNextStub;
  if (fx) {
    await prisma.branchGoodsSettlement.deleteMany({ where: { branchId: fx.branch.id } });
    await prisma.branchGoodsDispatch.deleteMany({ where: { branchId: fx.branch.id } });
    await prisma.stockMovement.deleteMany({ where: { productId: fx.productId } });
    await prisma.stockReceipt.deleteMany({ where: { productId: fx.productId } });
    await prisma.product.deleteMany({ where: { id: fx.productId } });
    await prisma.auditLog.deleteMany({ where: { userId: { in: [fx.managerId, fx.adminId] } } });
    await prisma.notification.deleteMany({ where: { createdAt: { gte: started }, OR: [{ userId: fx.managerId }, { userId: fx.adminId }] } });
    await prisma.session.deleteMany({ where: { userId: { in: [fx.managerId, fx.adminId] } } });
    await prisma.user.deleteMany({ where: { id: { in: [fx.managerId, fx.adminId] } } });
    await prisma.branch.deleteMany({ where: { id: fx.branch.id } });
  }
  await prisma.$disconnect();
});
const asManager = () => setSessionToken(`${tag}-${fx!.managerId}`);
const asAdmin = () => setSessionToken(`${tag}-${fx!.adminId}`);
const dispatches = () => prisma.branchGoodsDispatch.findMany({ where: { branchId: fx!.branch.id }, include: { lines: true }, orderBy: { createdAt: "asc" } });
const movements = () => prisma.stockMovement.count({ where: { productId: fx!.productId } });
const line = (qty: number, unitPrice: number) => [{ productId: fx!.productId, productName: fx!.productName, quantity: qty, unitPrice }];

describe("no authoritative company rate — the Branch Manager's fabricated rate is never a substitute", () => {
  test("stub sanity: with noRate on, the actions module sees no company rate; with it off, the real timeline (untouched) is visible again", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const cs = require("../lib/currencySettlement") as typeof import("../lib/currencySettlement");
    noRate = true; assert.equal(await cs.getCurrentExchangeRate(), null);
    noRate = false; const real = await cs.getCurrentExchangeRate(); assert.equal(real === null || real.rate > 0, true);
    assert.equal(await prisma.exchangeRate.count(), fx!.rateRows, "the ExchangeRate timeline is never written by this file");
  });
  test("1 + 3 + 4: a cross-currency create with a fabricated rate fails with the clear error and persists nothing — no dispatch, no line, no stock movement", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    noRate = true; asManager();
    const before = { d: (await dispatches()).length, m: await movements() };
    const r = await A().createBranchGoodsDispatch({ branchId: fx!.branch.id, date: "2026-09-23", currency: "USD", notes: `${tag} usd`, exchangeRate: 1, lines: line(2, 1) });
    assert.deepEqual(r, { ok: false, error: `${fx!.productName}'s Head Office price is in CDF and no company exchange rate is set to express it in USD — Head Office must set the current exchange rate first.` });
    assert.deepEqual({ d: (await dispatches()).length, m: await movements() }, before, "nothing partial was written");
    noRate = false;
  });
  test("6: a same-currency create needs no conversion — it succeeds at the Central price, with NO rate stored (never a fabricated one)", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    noRate = true; asManager();
    const r = await A().createBranchGoodsDispatch({ branchId: fx!.branch.id, date: "2026-09-23", currency: "CDF", notes: `${tag} cdf`, exchangeRate: 1_234_567, lines: line(3, 1) });
    assert.equal(r.ok, true, (r as { error?: string }).error);
    const d = (await dispatches()).find((x) => x.notes === `${tag} cdf`)!;
    assert.deepEqual([d.lines[0].unitPrice, d.exchangeRate, d.totalValue, d.status], [fx!.hq, null, 3 * fx!.hq, "draft"], "price = Central price; the client's 1 234 567 is not snapshotted — no rate exists, none is invented");
    noRate = false;
  });
  test("2 + 5: updating that record to the other currency with a fabricated rate fails safely; the stored record, its version and the rate history are unchanged", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    noRate = true; asManager();
    const d0 = (await dispatches()).find((x) => x.notes === `${tag} cdf`)!;
    const r = await A().updateBranchGoodsDispatch({ id: d0.id, version: d0.version, branchId: fx!.branch.id, date: "2026-09-23", currency: "USD", notes: `${tag} cdf`, exchangeRate: 2, lines: line(5, 1) });
    assert.equal(r.ok, false); assert.match((r as { error: string }).error, /no company exchange rate is set to express it in USD/);
    const d1 = (await dispatches()).find((x) => x.id === d0.id)!;
    assert.deepEqual([d1.currency, d1.exchangeRate, d1.version, d1.lines[0].quantity, d1.lines[0].unitPrice], ["CDF", null, d0.version, 3, fx!.hq], "untouched");
    assert.equal(await prisma.exchangeRate.count(), fx!.rateRows);
    noRate = false;
  });
  test("7: the settlement path — a cross-currency return with a fabricated rate is refused and nothing is persisted; a same-currency return is refused too (an itemized settlement always needs a rate — goodsSettlementError, existing rule), never recorded with a fabricated one", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    noRate = true; asManager();
    const before = await prisma.branchGoodsSettlement.count({ where: { branchId: fx!.branch.id } });
    const bad = await A().createBranchGoodsSettlement({ branchId: fx!.branch.id, date: "2026-09-24", currency: "USD", notes: `${tag} stl usd`, amountCdf: 0, amountUsd: 0, exchangeRate: 1, lines: [{ productId: fx!.productId, productName: fx!.productName, quantity: 1, unitCost: 1 }] });
    assert.equal(bad.ok, false); assert.match((bad as { error: string }).error, /^No valid exchange rate to express .* in USD/);
    assert.equal(await prisma.branchGoodsSettlement.count({ where: { branchId: fx!.branch.id } }), before, "no partial settlement");
    // Same currency: the unit value needs no conversion, but the settlement's EFFECT is applied in both
    // currencies (settlementEffectAmounts), so the existing rule demands a rate — with none, the manager's
    // fabricated 1 is NOT used in its place and nothing is recorded.
    const same = await A().createBranchGoodsSettlement({ branchId: fx!.branch.id, date: "2026-09-24", currency: "CDF", notes: `${tag} stl cdf`, amountCdf: 0, amountUsd: 0, exchangeRate: 1, lines: [{ productId: fx!.productId, productName: fx!.productName, quantity: 1, unitCost: 1 }] });
    assert.deepEqual(same, { ok: false, error: "Enter the exchange rate." });
    assert.equal(await prisma.branchGoodsSettlement.count({ where: { branchId: fx!.branch.id } }), before, "no settlement recorded at a fabricated rate");
    noRate = false;
  });
  test("Admin is unaffected by the stub's no-rate state: their own rate is stored as entered", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    noRate = true; asAdmin();
    const r = await A().createBranchGoodsDispatch({ branchId: fx!.branch.id, date: "2026-09-23", currency: "USD", notes: `${tag} admin`, exchangeRate: 1, lines: line(1, 9) });
    assert.equal(r.ok, true, (r as { error?: string }).error);
    const d = (await dispatches()).find((x) => x.notes === `${tag} admin`)!;
    assert.deepEqual([d.lines[0].unitPrice, d.exchangeRate], [9, 1]);
    noRate = false;
  });
});
