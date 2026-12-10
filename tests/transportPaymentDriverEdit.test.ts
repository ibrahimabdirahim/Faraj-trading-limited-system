// Edit Transport Payment — reassigning the driver moves THAT PAYMENT ONLY (2026-12-10, replaces the 2026-11-29 rule where the same dropdown rewrote the
// linked Declarer Dispatch's driver). The owner's example: an approved $500 payment is unlocked, moved from Driver A to Driver B and re-approved. The same row
// changes driver; no Declarer Dispatch, transport cost, declarer balance or second payment is touched. Real server actions on a local test DB, own fixtures.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import bcrypt from "bcryptjs";
import { prisma } from "../lib/db";
import { getTransportPayableRows, getTransportDetail, buildTransporterStatement, splitSavedTransportPayments, getTransportBalance, transportPaymentNumber, transportNumber } from "../lib/transport";
import { getDrivers, getDriverProfile } from "../lib/drivers";
import { getDeclarerBalanceOnly } from "../lib/declarers";
import { getAvailableCash, getCashLedger } from "../lib/metrics";
import { noTestDatabase } from "./testDb";

let token = "";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const M = Module as any; const origLoad = M._load;
M._load = function (request: string, ...rest: unknown[]) {
  if (request === "next/headers") return { cookies: async () => ({ get: (n: string) => (n === "faraj_session" && token ? { value: token } : undefined), set() {}, delete() {}, getAll: () => [] }), headers: async () => ({ get: () => null }) };
  if (request === "next/cache") return { revalidatePath() {}, revalidateTag() {}, unstable_cache: (f: unknown) => f };
  if (request === "next/navigation") return { redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); }, notFound: () => { throw new Error("NOT_FOUND"); } };
  return origLoad.call(this, request, ...rest);
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const A = () => require("../app/actions") as typeof import("../app/actions");
const D = (s: string) => new Date(`${s}T00:00:00.000Z`);
const tag = `[test] tpd ${Date.now()}`;
let ready = false, skip = "database not reachable";
const users: string[] = [];
let declarerId = "", supplierId = "", productId = "", inactiveId = "";
type Drv = { id: string; name: string };
let a: Drv, b: Drv, c: Drv;
// target = the $500 payment that is moved; loosePayment sits on a transport with no dispatch.
let target = "", transportId = "", dispatchId = "", looseTransport = "", loosePayment = "";

async function login(name: string, perms: string[]) {
  const role = await prisma.role.findUniqueOrThrow({ where: { key: "viewer" } });
  const u = await prisma.user.create({ data: { name: `${tag} ${name}`, email: `${tag.replace(/[^a-z0-9]/gi, "")}${name}@test.invalid`, passwordHash: await bcrypt.hash("pw-test-1234", 4), roleId: role.id, allBranches: true } }); users.push(u.id);
  for (const p of ["suppliers:view", "suppliers:edit", "suppliers:approve", "inventory:edit", "inventory:approve"]) { const [module, action] = p.split(":"); await prisma.userPermission.create({ data: { userId: u.id, module, action, allowed: perms.includes(p) } }); }
  await prisma.session.create({ data: { token: `${tag}-${name}`, userId: u.id, expiresAt: new Date(Date.now() + 3_600_000) } });
}
const as = (name: string) => { token = `${tag}-${name}`; };

before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch { return; }
  if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) { skip = "not a local test database"; return; }
  await login("full", ["suppliers:view", "suppliers:edit", "suppliers:approve"]); // no inventory permission: a payment change touches no dispatch
  await login("viewer", ["suppliers:view", "inventory:edit", "inventory:approve"]);
  [a, b, c] = await Promise.all(["Alpha", "Bravo", "Charlie"].map((n) => prisma.driver.create({ data: { name: `${tag} ${n}`, driverNo: n } })));
  inactiveId = (await prisma.driver.create({ data: { name: `${tag} Off`, status: "Inactive" } })).id;
  declarerId = (await prisma.declarer.create({ data: { name: `${tag} decl` } })).id;
  supplierId = (await prisma.supplier.create({ data: { name: `${tag} sup` } })).id;
  productId = (await prisma.product.create({ data: { name: `${tag} prod`, unit: "bag", status: "Active", currency: "USD", baseCost: 0 } })).id;
  await prisma.supplierPurchase.create({ data: { supplierId, declarerId, date: D("2026-08-01"), currency: "USD", exchangeRate: 2_300, totalAmount: 1_000, lines: { create: [{ productId, productName: "p", quantity: 10, unitCost: 100, lineTotal: 1_000, declarationFee: 5 }] } } });
  const job = async (driver: Drv, date: string, amount: number) => {
    const d = await prisma.declarerDispatch.create({ data: { declarerId, date: D(date), status: "approved", locked: true, exchangeRate: 2_300, driverId: driver.id, driverName: driver.name, lines: { create: [{ productId, quantity: 1, unitCost: 105, currency: "USD" }] } } });
    const t = await prisma.transport.create({ data: { dispatchId: d.id, amount, currency: "USD", date: D(date) } });
    return { d, t };
  };
  const pay = (id: string, amount: number, date: string) => prisma.transportPayment.create({ data: { transportId: id, amount, currency: "USD", exchangeRate: 2_300, date: D(date), method: "Cash", referenceNumber: `R-${amount}`, notes: "keep", status: "approved", locked: true, approvedAt: new Date() } });
  const main = await job(a, "2026-08-02", 500); dispatchId = main.d.id; transportId = main.t.id;
  target = (await pay(transportId, 500, "2026-08-03")).id;
  await job(a, "2026-08-04", 300);                             // A's other, unpaid transport
  await pay((await job(b, "2026-08-05", 200)).t.id, 50, "2026-08-06"); // B's own transport and payment
  await prisma.driverOpeningBalance.create({ data: { driverId: c.id, amountCdf: 0, amountUsd: 40, effectiveDate: D("2026-01-01") } });
  looseTransport = (await prisma.transport.create({ data: { amount: 100, currency: "USD", date: D("2026-08-02"), transporterName: `${tag} loose` } })).id;
  loosePayment = (await prisma.transportPayment.create({ data: { transportId: looseTransport, amount: 10, currency: "USD", date: D("2026-08-04"), status: "pending", locked: false } })).id;
  ready = true;
});
after(async () => {
  M._load = origLoad;
  if (await noTestDatabase()) return;
  if (declarerId) {
    await prisma.transportPayment.deleteMany({ where: { OR: [{ transport: { dispatch: { declarerId } } }, { transportId: looseTransport }] } });
    await prisma.transport.deleteMany({ where: { OR: [{ dispatch: { declarerId } }, { id: looseTransport }] } });
    await prisma.declarerDispatch.deleteMany({ where: { declarerId } }); await prisma.supplierPurchase.deleteMany({ where: { supplierId } });
    await prisma.declarer.delete({ where: { id: declarerId } }); await prisma.supplier.delete({ where: { id: supplierId } }); await prisma.product.delete({ where: { id: productId } });
  }
  await prisma.driverOpeningBalance.deleteMany({ where: { driver: { name: { startsWith: tag } } } });
  await prisma.driver.deleteMany({ where: { name: { startsWith: tag } } });
  for (const id of users) { await prisma.session.deleteMany({ where: { userId: id } }); await prisma.userPermission.deleteMany({ where: { userId: id } }); await prisma.user.delete({ where: { id } }).catch(() => {}); }
  await prisma.$disconnect();
});

const payment = () => prisma.transportPayment.findUniqueOrThrow({ where: { id: target } });
const save = async (extra: { driverId?: string; version?: number } = {}) => { const p = await payment(); return A().updateTransportPayment({ id: target, version: p.version, amount: 500, date: "2026-08-03", method: "Cash", referenceNumber: "R-500", notes: "keep", ...extra }); };
const ok = (r: { ok: boolean; error?: string }) => assert.equal(r.ok, true, JSON.stringify(r));
// The whole owner workflow: unlock → edit the driver → save → approve again.
async function moveTo(driver: Drv) { ok(await A().unapproveTransportPayment(target)); ok(await save({ driverId: driver.id })); ok(await A().approveTransportPayment(target)); }

// USD outstanding for [A, B, C] on the Drivers List, checked against each driver's own profile.
async function balances() {
  const list = await getDrivers({ withTransport: true });
  const sum = (rows: { currency: string; outstanding: number }[]) => rows.filter((r) => r.currency === "USD").reduce((x, r) => x + r.outstanding, 0);
  const out: number[] = [];
  for (const d of [a, b, c]) {
    const listed = sum(list.find((r) => r.id === d.id)!.transport);
    assert.equal(sum((await getDriverProfile(d.id, { withTransport: true }))!.totals), listed, `${d.name}: profile = Drivers List`);
    out.push(listed);
  }
  return out;
}
// How many times the moved payment appears for [A, B, C]: on the profile's payment history and on the transporter statement.
async function appearances() {
  const rows = await getTransportPayableRows();
  const profile: number[] = [], statement: number[] = [];
  for (const d of [a, b, c]) {
    profile.push((await getDriverProfile(d.id, { withTransport: true }))!.payments.filter((p) => p.id === target).length);
    statement.push(buildTransporterStatement(d.name, rows).flatMap((s) => s.lines).filter((l) => l.description === "Transport Payment" && l.transportId === transportId).length);
  }
  return { profile, statement };
}
// Everything a reassignment must never touch.
async function untouchable() {
  return JSON.stringify({
    dispatches: await prisma.declarerDispatch.findMany({ where: { declarerId }, orderBy: { id: "asc" } }),
    dispatchLines: await prisma.declarerDispatchLine.findMany({ where: { dispatch: { declarerId } }, orderBy: { id: "asc" } }),
    dispatchCount: await prisma.declarerDispatch.count(),
    declarer: await getDeclarerBalanceOnly(declarerId),
    transports: await prisma.transport.findMany({ where: { dispatch: { declarerId } }, orderBy: { id: "asc" } }),
    otherPayments: await prisma.transportPayment.findMany({ where: { id: { not: target }, transport: { dispatch: { declarerId } } }, orderBy: { id: "asc" } }),
    counts: [await prisma.transport.count(), await prisma.transportPayment.count(), await prisma.driverPayment.count(), await prisma.companyExpense.count()],
  });
}
const money = async () => ({ transport: await getTransportBalance(), cash: await getAvailableCash() });
const FINANCIAL = async () => { const p = await payment(); return [p.id, p.transportId, p.amount, p.currency, p.exchangeRate, p.date.getTime(), p.method, p.referenceNumber, p.notes, p.charges, p.branchId, p.affectsBranchBalance]; };
const reassignLogs = () => prisma.auditLog.findMany({ where: { userId: users[0], entity: "TransportPayment", detail: { startsWith: "Transport Payment Driver Reassigned" } }, orderBy: { createdAt: "asc" } });
const cashEntries = async () => (await getCashLedger({})).filter((e) => e.type === "Transport Payment" && e.description.includes(tag) && (e.outUsd ?? 0) === 500);

describe("Edit Transport Payment — reassigning the driver", () => {
  test("starting point: A's $500 is approved and paid; A owes only their other $300", async (t) => {
    if (!ready) return t.skip(skip);
    assert.deepEqual(await balances(), [300, 150, 40]);
    assert.deepEqual(await appearances(), { profile: [1, 0, 0], statement: [1, 0, 0] });
  });

  test("existing approval / unlock rules still apply, and every refusal changes nothing", async (t) => {
    if (!ready) return t.skip(skip);
    const before = await untouchable(), row = JSON.stringify(await payment());
    as("full");
    const locked = await save({ driverId: b.id }); assert.equal(locked.ok, false); assert.match(locked.error ?? "", /approved and locked/);
    as("viewer"); await assert.rejects(save({ driverId: b.id })); await assert.rejects(A().unapproveTransportPayment(target)); await assert.rejects(A().getTransportPaymentDriverOptionsAction(target));
    token = ""; await assert.rejects(save({ driverId: b.id }));
    assert.equal(JSON.stringify(await payment()), row);
    as("full"); ok(await A().unapproveTransportPayment(target));
    const unlocked = JSON.stringify(await payment());
    assert.equal((await save({ driverId: "nope" })).ok, false);
    assert.equal((await save({ driverId: inactiveId })).ok, false);
    assert.equal((await save({ driverId: b.id, version: 999 })).ok, false, "stale form");
    const loose = await A().updateTransportPayment({ id: loosePayment, version: 1, amount: 10, date: "2026-08-04", driverId: b.id });
    assert.equal(loose.ok, false); assert.match(loose.error ?? "", /no driver/);
    assert.match((await A().getTransportPaymentDriverOptionsAction(loosePayment)).blocked ?? "", /no driver/);
    const options = await A().getTransportPaymentDriverOptionsAction(target);
    assert.deepEqual([options.blocked, options.currentDriverId, options.obligationDriverName], [null, a.id, a.name]);
    assert.ok(options.drivers.some((d) => d.id === b.id) && !options.drivers.some((d) => d.id === inactiveId));
    assert.equal(JSON.stringify(await payment()), unlocked);
    ok(await A().approveTransportPayment(target));
    assert.equal(await untouchable(), before); assert.deepEqual(await balances(), [300, 150, 40]);
    assert.equal((await reassignLogs()).length, 0);
  });

  test("a failure part-way through rolls everything back", async (t) => {
    if (!ready) return t.skip(skip);
    as("full"); ok(await A().unapproveTransportPayment(target));
    const row = JSON.stringify(await payment()), before = await untouchable(), owed = await balances();
    // The audit record is written after the payment inside the same transaction, so making it fail proves the payment change is undone with it.
    await prisma.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION test_fail_reassign() RETURNS trigger AS $$ BEGIN IF NEW.detail LIKE 'Transport Payment Driver Reassigned%' THEN RAISE EXCEPTION 'forced failure'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER test_fail_reassign BEFORE INSERT ON "AuditLog" FOR EACH ROW EXECUTE FUNCTION test_fail_reassign()`);
    try {
      await assert.rejects(save({ driverId: b.id }), /forced failure/);
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS test_fail_reassign ON "AuditLog"`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS test_fail_reassign()`);
    }
    assert.equal(JSON.stringify(await payment()), row, "driver, version and every field as before");
    assert.equal(await untouchable(), before); assert.deepEqual(await balances(), owed); assert.equal((await reassignLogs()).length, 0);
    ok(await A().approveTransportPayment(target));
  });

  test("A → B: the same payment moves; A loses it, B has it exactly once; no dispatch, declarer, cash or other record changes", async (t) => {
    if (!ready) return t.skip(skip);
    as("full");
    const before = await untouchable(), fields = await FINANCIAL(), totals = await money(), approvedFields = (await payment()).status;
    ok(await A().unapproveTransportPayment(target));
    ok(await save({ driverId: b.id }));
    const pending = await payment();
    assert.deepEqual([pending.status, pending.locked, pending.driverId], ["pending", false, b.id], "saving does not approve by itself");
    assert.deepEqual(await balances(), [800, 150, 40], "until re-approved it counts for nobody");
    ok(await A().approveTransportPayment(target));

    const p = await payment();
    assert.deepEqual([p.status, p.locked, p.driverId], [approvedFields, true, b.id]);
    assert.deepEqual(await FINANCIAL(), fields, "same ID, amount, currency, exchange rate, date and details");
    assert.deepEqual(await balances(), [800, -350, 40], "A: the $500 cost is owed again. B: 150 − 500");
    assert.deepEqual(await appearances(), { profile: [0, 1, 0], statement: [0, 1, 0] });
    assert.equal(await untouchable(), before, "no payment, transport, driver payment, expense or Declarer Dispatch created or changed; declarer balance unchanged");
    assert.deepEqual(await money(), totals, "company transport balance and cash unchanged");
    const cash = await cashEntries(); assert.equal(cash.length, 1, "one cash entry, not two"); assert.ok(cash[0].description.includes(b.name));
    const detail = (await getTransportDetail(transportId))!;
    assert.deepEqual([detail.driverName, detail.paid, detail.outstanding, detail.payments.length], [a.name, 500, 0, 1], "the transport job and its dispatch driver are unchanged");
    assert.equal(detail.payments[0].payeeDriverName, b.name);
    const saved = splitSavedTransportPayments(await getTransportPayableRows()).all.filter((x) => x.transportId === transportId);
    assert.deepEqual(saved.map((x) => [x.id, x.transporterName, x.driverName]), [[target, b.name, b.name]], "Transport Transactions list: one row, under the new driver");

    const logs = await reassignLogs(); assert.equal(logs.length, 1);
    const seq = (await prisma.transport.findUniqueOrThrow({ where: { id: transportId } })).seq;
    for (const part of [transportPaymentNumber(p.seq), transportNumber(seq), `${a.name} → ${b.name}`]) assert.ok(logs[0].detail.includes(part), logs[0].detail);
    assert.ok(logs[0].userId === users[0] && logs[0].createdAt);
    const prev = JSON.parse(logs[0].previousValues!), next = JSON.parse(logs[0].newValues!);
    assert.deepEqual([prev.paymentId, prev.transportId, prev.driverId, prev.amount, prev.currency], [target, transportId, a.id, 500, "USD"]);
    assert.equal(next.driverId, b.id);
    const history = await prisma.auditLog.findMany({ where: { userId: users[0], entity: "TransportPayment" }, select: { action: true } });
    assert.ok(history.some((h) => h.action === "unapprove") && history.some((h) => h.action === "approve"), "approval history is traceable");
  });

  test("repeated saves, retries and double clicks never duplicate anything", async (t) => {
    if (!ready) return t.skip(skip);
    as("full");
    const before = await untouchable(), owed = await balances(), logs = (await reassignLogs()).length;
    assert.equal((await A().approveTransportPayment(target)).ok, false, "approving twice is refused");
    ok(await A().unapproveTransportPayment(target));
    assert.equal((await A().unapproveTransportPayment(target)).ok, false);
    const stale = (await payment()).version;
    ok(await save({ driverId: b.id })); ok(await save({ driverId: b.id })); ok(await save());
    assert.equal((await save({ driverId: c.id, version: stale })).ok, false, "a retried old request is refused");
    assert.equal((await payment()).driverId, b.id);
    assert.equal((await reassignLogs()).length, logs, "unchanged driver: no new reassignment");
    ok(await A().approveTransportPayment(target));
    assert.equal(await untouchable(), before); assert.deepEqual(await balances(), owed);

    ok(await A().unapproveTransportPayment(target));
    const version = (await payment()).version;
    const both = await Promise.all([save({ driverId: c.id, version }), save({ driverId: c.id, version })]);
    assert.equal(both.filter((r) => r.ok).length, 1, "two simultaneous saves: exactly one wins");
    assert.equal((await reassignLogs()).length, logs + 1);
    ok(await save({ driverId: b.id }));
    ok(await A().approveTransportPayment(target));
    assert.equal(await untouchable(), before); assert.deepEqual(await balances(), owed);
  });

  test("A → B → C: only C has the payment at the end; moving it back to A restores the starting balances", async (t) => {
    if (!ready) return t.skip(skip);
    as("full");
    const before = await untouchable(), fields = await FINANCIAL(), totals = await money();
    await moveTo(c);
    assert.deepEqual(await balances(), [800, 150, -460], "B is back to their own 150; C: 40 − 500");
    assert.deepEqual(await appearances(), { profile: [0, 0, 1], statement: [0, 0, 1] });
    assert.equal((await cashEntries()).length, 1);
    assert.equal(await untouchable(), before); assert.deepEqual(await FINANCIAL(), fields); assert.deepEqual(await money(), totals);
    await moveTo(a);
    assert.equal((await payment()).driverId, null, "back with the dispatch's own driver");
    assert.deepEqual(await balances(), [300, 150, 40]);
    assert.deepEqual(await appearances(), { profile: [1, 0, 0], statement: [1, 0, 0] });
    assert.equal(await untouchable(), before); assert.deepEqual(await FINANCIAL(), fields); assert.deepEqual(await money(), totals);
  });

  test("a driver who holds a reassigned payment cannot be deleted", async (t) => {
    if (!ready) return t.skip(skip);
    as("full"); await moveTo(b);
    await assert.rejects(prisma.driver.delete({ where: { id: b.id } }));
    await moveTo(a);
    assert.equal(dispatchId, (await prisma.transport.findUniqueOrThrow({ where: { id: transportId } })).dispatchId);
  });
});
