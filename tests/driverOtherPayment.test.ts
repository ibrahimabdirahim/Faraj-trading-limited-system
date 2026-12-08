// 2026-10-29 — Suppliers → Pay Transport → "Other" (a payment to a driver not linked to a dispatch).
// Part 1: pure allocation/fold rules. Part 2: the server actions CALLED DIRECTLY against the local test
// database ([test]-tagged fixtures, removed after; skipped with the reason printed when the DB is not a
// local test DB or the DriverPayment migration is missing). Only the Next.js request context is stubbed.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import { readFileSync } from "node:fs";
import bcrypt from "bcryptjs";
import { prisma } from "../lib/db";
import { allocateDriverPayment, foldTransportByDriver, foldDriverOtherPayments, applyDriverOpeningBalance, foldTransportTotals, getDriverOtherPayments, getTransportPayableRows } from "../lib/transport";
import { getTransportPaymentsTotal } from "../lib/metrics";
import { ensureFinanceRate } from "./testDb";

let token = "";
const COOKIE = "faraj_session";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const M = Module as any;
const origLoad = M._load;
M._load = function (request: string, ...rest: unknown[]) {
  if (request === "next/headers") return { cookies: async () => ({ get: (n: string) => (n === COOKIE && token ? { value: token } : undefined), set() {}, delete() {}, getAll: () => [] }), headers: async () => ({ get: () => null }) };
  if (request === "next/cache") return { revalidatePath() {}, revalidateTag() {}, unstable_cache: (f: unknown) => f };
  if (request === "next/navigation") return { redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); }, notFound: () => { throw new Error("NOT_FOUND"); } };
  return origLoad.call(this, request, ...rest);
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const A = () => require("../app/actions") as typeof import("../app/actions");

describe("allocateDriverPayment / folds (pure)", () => {
  test("outstanding is reduced first; the excess is owed to the driver; no balance → all owed to the driver", () => {
    assert.deepEqual(allocateDriverPayment(1_000, 400), { applied: 400, excess: 0 });
    assert.deepEqual(allocateDriverPayment(1_000, 1_000), { applied: 1_000, excess: 0 });
    assert.deepEqual(allocateDriverPayment(1_000, 1_500), { applied: 1_000, excess: 500 });
    assert.deepEqual(allocateDriverPayment(0, 250), { applied: 0, excess: 250 });
    assert.deepEqual(allocateDriverPayment(-30, 250), { applied: 0, excess: 250 }, "a negative balance is never 'applied'");
    for (const bad of [0, -5, NaN]) assert.deepEqual(allocateDriverPayment(1_000, bad), { applied: 0, excess: 0 });
  });
  test("only APPROVED Other payments count, per driver per currency", () => {
    const rows = [
      { driverId: "d1", currency: "CDF" as const, status: "approved", appliedToOutstanding: 100, excessOwed: 50 },
      { driverId: "d1", currency: "CDF" as const, status: "pending", appliedToOutstanding: 999, excessOwed: 999 },
      { driverId: "d1", currency: "USD" as const, status: "approved", appliedToOutstanding: 0, excessOwed: 20 },
    ];
    const f = foldDriverOtherPayments(rows);
    assert.deepEqual(f.find((x) => x.currency === "CDF"), { driverId: "d1", currency: "CDF", applied: 100, excess: 50 });
    assert.deepEqual(f.find((x) => x.currency === "USD"), { driverId: "d1", currency: "USD", applied: 0, excess: 20 });
  });
  test("driver and company totals (TRUE NET BALANCE): the whole Other payment is subtracted — applied and beyond-owed alike; a negative result is an overpayment; currencies never blend", () => {
    const drv = { id: "d1", name: "D", driverNo: "DRV-1" };
    const t = applyDriverOpeningBalance([], { amountCdf: 1_000, amountUsd: 0 } as never, drv, [{ driverId: "d1", currency: "CDF", applied: 400, excess: 0 }, { driverId: "d1", currency: "USD", applied: 0, excess: 30 }]);
    assert.equal(t.find((x) => x.currency === "CDF")!.outstanding, 600);
    assert.deepEqual([t.find((x) => x.currency === "USD")!.outstanding, t.find((x) => x.currency === "USD")!.otherBeyondOwed], [-30, 30], "30 paid with nothing owed → overpaid by 30 (never capped at zero)");
    const co = foldTransportTotals([], [], [{ driverId: "d1", currency: "CDF", applied: 0, excess: 250 }]);
    assert.equal(co.find((x) => x.currency === "CDF")!.outstanding, -250, "company total: 250 of Other payments with nothing owed → -250, not +250");
  });
});

describe("source pins", () => {
  const actions = readFileSync("app/actions.ts", "utf8");
  const ui = readFileSync("components/suppliers/PayTransportButton.tsx", "utf8");
  test("every Other-payment action checks permission; approval writes inside the per-driver lock; obligation payment approval takes the same lock", () => {
    for (const [fn, perm] of [["createDriverPayment", "create"], ["updateDriverPayment", "edit"], ["deleteDriverPayment", "delete"], ["approveDriverPayment", "approve"], ["unapproveDriverPayment", "edit"]]) {
      const body = actions.slice(actions.indexOf(`export async function ${fn}(`));
      assert.match(body.slice(0, 200), new RegExp(`requirePermission\\("suppliers", "${perm}"\\)`), fn);
    }
    const approve = actions.slice(actions.indexOf("export async function approveDriverPayment("));
    assert.match(approve.slice(0, 1400), /withAdvisoryLock\(LOCK\.CREATE_DEDUP, driverLockKey/);
    const obligation = actions.slice(actions.indexOf("export async function approveTransportPayment("));
    assert.match(obligation.slice(0, 3500), /driverLockKey/, "double-deduction guard");
  });
  test("the form lists every Active driver and offers Other", () => {
    assert.match(ui, /d\.status === "Active"/);
    assert.match(ui, /Other — not linked to a dispatch/);
  });
});

let ready = false;
let skipReason = "database not reachable";
const tag = `[test] dpo ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const started = new Date();
const userIds: string[] = [];
const tokens: Record<string, string> = {};
const PASSWORD = "pw-test-1234";
const driverIds: string[] = [];

let dropRate = async () => {};
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skipReason = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) { skipReason = "not a local test database"; return; }
  const tbl = await prisma.$queryRaw<{ c: string }[]>`SELECT table_name AS c FROM information_schema.tables WHERE table_name='DriverPayment'`;
  if (tbl.length === 0) { skipReason = "DriverPayment migration not applied"; return; }
  const hash = await bcrypt.hash(PASSWORD, 4);
  const mkUser = async (key: string, grants: string[]) => {
    const role = await prisma.role.findUniqueOrThrow({ where: { key: "viewer" } });
    const u = await prisma.user.create({ data: { name: `${tag} ${key}`, email: `${tag.replace(/[^a-z0-9]/gi, "")}-${key}@test.invalid`, passwordHash: hash, roleId: role.id, allBranches: true } });
    userIds.push(u.id);
    for (const action of ["create", "edit", "approve", "delete"]) await prisma.userPermission.create({ data: { userId: u.id, module: "suppliers", action, allowed: grants.includes(action) } });
    await prisma.userPermission.create({ data: { userId: u.id, module: "suppliers", action: "view", allowed: true } });
    const t = `${tag}-${key}`;
    await prisma.session.create({ data: { token: t, userId: u.id, expiresAt: new Date(Date.now() + 3_600_000) } });
    tokens[key] = t;
  };
  await mkUser("none", []);
  await mkUser("all", ["create", "edit", "approve", "delete"]);
  await prisma.userPermission.create({ data: { userId: userIds[1], module: "inventory", action: "edit", allowed: true } });
  dropRate = await ensureFinanceRate();
  ready = true;
});
after(async () => {
  await dropRate();
  M._load = origLoad;
  if (driverIds.length) {
    await prisma.driverPayment.deleteMany({ where: { driverId: { in: driverIds } } });
    await prisma.driverOpeningBalance.deleteMany({ where: { driverId: { in: driverIds } } }).catch(() => {});
    await prisma.driver.deleteMany({ where: { id: { in: driverIds } } });
  }
  if (userIds.length) {
    await prisma.auditLog.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.notification.deleteMany({ where: { type: "transport-payment-pending", createdAt: { gte: started } } });
    await prisma.session.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.userPermission.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  }
  await prisma.$disconnect();
});

const as = (who: string) => { token = tokens[who]; };
let n = 0;
async function newDriver(opening?: { cdf?: number; usd?: number }) {
  const d = await prisma.driver.create({ data: { name: `${tag} drv${++n}`, driverNo: `T-${Date.now()}-${n}` } });
  driverIds.push(d.id);
  if (opening) await prisma.driverOpeningBalance.create({ data: { driverId: d.id, amountCdf: opening.cdf ?? 0, amountUsd: opening.usd ?? 0, effectiveDate: new Date("2026-01-01") } });
  return d.id;
}
const input = (driverId: string, amount: number, currency = "CDF", notes = "advance") => ({ driverId, amount, currency, date: "2026-09-01", method: "Cash", notes });
const row = async (id: string) => prisma.driverPayment.findUniqueOrThrow({ where: { id } });
const balance = async (driverId: string, currency: "CDF" | "USD") => {
  const d = await prisma.driver.findUniqueOrThrow({ where: { id: driverId }, include: { openingBalance: true } }).catch(() => null);
  const other = foldDriverOtherPayments((await getDriverOtherPayments()).filter((p) => p.driverId === driverId));
  const opening = d?.openingBalance ? { amountCdf: d.openingBalance.amountCdf, amountUsd: d.openingBalance.amountUsd } : null;
  return applyDriverOpeningBalance([], opening as never, { id: driverId, name: "", driverNo: "" }, other).find((t) => t.currency === currency);
};

describe("Other payments through the real actions", () => {
  test("outstanding driver: pending moves nothing; approval reduces owed; the whole payment is subtracted so the balance goes negative (overpaid); unapprove reverses; both currencies", async (t) => {
    if (!ready) return t.skip(skipReason);
    const id = await newDriver({ cdf: 1_000, usd: 100 });
    const cash0 = await getTransportPaymentsTotal();
    as("all");
    const c = await A().createDriverPayment(input(id, 1_500)); assert.equal(c.ok, true);
    const pid = (c as { id: string }).id;
    assert.deepEqual([(await row(pid)).status, (await row(pid)).appliedToOutstanding], ["pending", 0]);
    assert.equal((await balance(id, "CDF"))!.outstanding, 1_000, "pending moves no balance");
    assert.deepEqual(await getTransportPaymentsTotal(), cash0, "pending moves no cash");
    const ap = await A().approveDriverPayment(pid); assert.equal(ap.ok, true);
    const r = await row(pid);
    assert.deepEqual([r.status, r.locked, r.appliedToOutstanding, r.excessOwed], ["approved", true, 1_000, 500]);
    const b = (await balance(id, "CDF"))!;
    assert.deepEqual([b.outstanding, b.otherBeyondOwed], [-500, 500], "1,000 owed − 1,500 paid = −500 (overpaid), the 500 counted once");
    assert.equal((await balance(id, "USD"))!.outstanding, 100, "USD untouched by a CDF payment");
    assert.equal((await getTransportPaymentsTotal()).cdf, cash0.cdf + 1_500, "cash out is the full amount");
    assert.equal((await A().approveDriverPayment(pid)).ok, false, "second approval does not double-count");
    assert.equal((await row(pid)).appliedToOutstanding, 1_000);
    assert.equal((await A().unapproveDriverPayment(pid)).ok, true);
    assert.deepEqual([(await row(pid)).status, (await row(pid)).appliedToOutstanding, (await row(pid)).excessOwed], ["pending", 0, 0]);
    assert.equal((await balance(id, "CDF"))!.outstanding, 1_000, "reversed");
    // USD payment with a partial amount
    const u = await A().createDriverPayment(input(id, 40, "USD", "fuel")); assert.equal(u.ok, true);
    assert.equal((await A().approveDriverPayment((u as { id: string }).id)).ok, true);
    assert.equal((await balance(id, "USD"))!.outstanding, 60);
  });

  test("zero balance: the whole approved amount is an overpayment (negative balance)", async (t) => {
    if (!ready) return t.skip(skipReason);
    const id = await newDriver();
    as("all");
    const c = await A().createDriverPayment(input(id, 700)) as { ok: boolean; id: string };
    assert.equal((await A().approveDriverPayment(c.id)).ok, true);
    const r = await row(c.id);
    assert.deepEqual([r.appliedToOutstanding, r.excessOwed], [0, 700]);
    const b = (await balance(id, "CDF"))!; assert.deepEqual([b.outstanding, b.otherBeyondOwed], [-700, 700]);
  });

  test("validation, permissions, duplicate submit, edit/delete rules", async (t) => {
    if (!ready) return t.skip(skipReason);
    const id = await newDriver();
    as("none"); await assert.rejects(A().createDriverPayment(input(id, 10)), /permission/i);
    as("all");
    assert.equal((await A().createDriverPayment(input(id, 0))).ok, false);
    assert.equal((await A().createDriverPayment(input(id, 10, "EUR"))).ok, false);
    assert.equal((await A().createDriverPayment(input(id, 10, "CDF", "  "))).ok, false, "details required");
    assert.equal((await A().createDriverPayment({ ...input(id, 10), date: "2999-01-01" })).ok, false, "future date");
    const c = await A().createDriverPayment(input(id, 25)) as { ok: boolean; id: string };
    assert.equal((await A().createDriverPayment(input(id, 25))).ok, false, "accidental double submit");
    assert.equal(await prisma.driverPayment.count({ where: { driverId: id } }), 1);
    const p = await row(c.id);
    assert.equal((await A().updateDriverPayment({ id: c.id, version: p.version + 5, amount: 30, currency: "CDF", date: "2026-09-01", notes: "x" })).ok, false, "stale version");
    assert.equal((await A().updateDriverPayment({ id: c.id, version: p.version, amount: 30, currency: "CDF", date: "2026-09-01", notes: "x" })).ok, true);
    assert.equal((await row(c.id)).amount, 30);
    as("none"); await assert.rejects(A().approveDriverPayment(c.id), /permission/i);
    as("all"); assert.equal((await A().approveDriverPayment(c.id)).ok, true);
    assert.equal((await A().updateDriverPayment({ id: c.id, version: (await row(c.id)).version, amount: 1, currency: "CDF", date: "2026-09-01", notes: "x" })).ok, false, "approved is locked");
    assert.equal((await A().deleteDriverPayment(c.id, PASSWORD)).ok, false, "approved cannot be deleted");
    assert.equal((await A().deleteDriver(id, PASSWORD)).ok, false, "driver with payment history cannot be deleted");
    assert.equal((await A().unapproveDriverPayment(c.id)).ok, true);
    assert.equal((await A().deleteDriverPayment(c.id, "wrong")).ok, false, "wrong password");
    assert.equal((await A().deleteDriverPayment(c.id, PASSWORD)).ok, true);
    assert.equal(await prisma.driverPayment.count({ where: { driverId: id } }), 0);
  });

  test("a dispatch obligation is untouched by Other, and an obligation payment after an Other payment is a further payment (net balance, counted once each)", async (t) => {
    if (!ready) return t.skip(skipReason);
    const id = await newDriver();
    const supplier = await prisma.supplier.create({ data: { name: `${tag} sup` } });
    const purchase = await prisma.supplierPurchase.create({ data: { supplierId: supplier.id, date: new Date("2026-08-01"), totalAmount: 1, currency: "CDF" } });
    const warehouse = await prisma.branch.findFirst({ select: { id: true } });
    const declarer = await prisma.declarer.create({ data: { name: `${tag} decl` } });
    const dispatch = await prisma.declarerDispatch.create({ data: { status: "approved", locked: true, declarerId: declarer.id, date: new Date("2026-08-01"), driverId: id } as never }).catch(() => null);
    try {
      if (!dispatch || !warehouse) return t.skip("dispatch fixture shape unavailable");
      const tr = await prisma.transport.create({ data: { dispatchId: dispatch.id, transporterName: "Prince", amount: 1_000, currency: "CDF", date: new Date("2026-08-01") } as never });
      as("all");
      const o = await A().createDriverPayment(input(id, 400)) as { ok: boolean; id: string };
      assert.equal((await A().approveDriverPayment(o.id)).ok, true);
      assert.equal((await row(o.id)).appliedToOutstanding, 400);
      const rows = await getTransportPayableRows();
      assert.equal(rows.find((r) => r.id === tr.id)!.outstanding, 1_000, "the obligation itself is not rewritten");
      const b = (await balance(id, "CDF"))!;
      assert.equal(b.otherApplied, 400);
      const fullNet = async () => applyDriverOpeningBalance(foldTransportByDriver(await getTransportPayableRows()).filter((x) => x.driverId === id), null, { id, name: "", driverNo: "" }, foldDriverOtherPayments(await getDriverOtherPayments())).find((x) => x.currency === "CDF")!.outstanding;
      assert.equal(await fullNet(), 600, "1,000 obligation − 400 Other = 600 owed");
      // True net balance (2026-10-30): the obligation payment is a separate payment, so it is simply subtracted too: 1,000 − 400 − 1,000 = −400 (overpaid).
      const pay = await A().createTransportPayment({ transportId: tr.id, amount: 1_000, currency: "CDF", date: "2026-09-02", method: "Cash" }) as { ok: boolean; id?: string };
      assert.equal(pay.ok, true); assert.equal((await A().approveTransportPayment(pay.id!)).ok, true);
      assert.equal((await balance(id, "CDF"))!.otherApplied, 400, "the Other payment is counted once");
      const net = (await getTransportPayableRows()).find((r) => r.id === tr.id)!;
      assert.equal(net.outstanding, 0, "the obligation itself is fully paid — its own cap is unchanged");
      assert.equal(await fullNet(), -400, "1,000 − 1,000 − 400 = −400: overpaid by the Other payment, each payment subtracted exactly once");
      await prisma.transportPayment.deleteMany({ where: { transportId: tr.id } });
      await prisma.transport.delete({ where: { id: tr.id } });
    } finally {
      await prisma.transport.deleteMany({ where: { purchaseId: purchase.id } });
      // The dispatch's own transport (and its payments) must go BEFORE the dispatch — deleting the dispatch first would orphan it (dispatchId → null)
      // and leave a counted obligation behind if an assertion above failed (found by the 2026-10-29 audit).
      if (dispatch) { await prisma.transportPayment.deleteMany({ where: { transport: { dispatchId: dispatch.id } } }); await prisma.transport.deleteMany({ where: { dispatchId: dispatch.id } }); }
      if (dispatch) await prisma.declarerDispatch.delete({ where: { id: dispatch.id } }).catch(() => {});
      await prisma.declarer.delete({ where: { id: declarer.id } }).catch(() => {});
      await prisma.supplierPurchase.deleteMany({ where: { supplierId: supplier.id } });
      await prisma.supplier.delete({ where: { id: supplier.id } });
    }
  });
});
