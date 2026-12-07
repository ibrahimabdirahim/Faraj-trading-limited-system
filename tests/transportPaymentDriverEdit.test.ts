// 2026-11-29 — Edit Transport Payment: the driver is selectable. It is the linked DISPATCH's driver (a payment has none of its own), saved with the payment in one
// transaction under the dispatch's own permission rules; company totals, cash and every payment field stay as they were. Real server actions on the local test DB.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import bcrypt from "bcryptjs";
import { prisma } from "../lib/db";
import { getTransportDetail } from "../lib/transport";
import { getDrivers } from "../lib/drivers";
import { getAvailableCash } from "../lib/metrics";
import { getManagementSummary, getGeneralReportUsd } from "../lib/managementSummary";
import { getDashboardOverview } from "../lib/dashboardOverview";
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
const users: string[] = []; let declarerId = ""; const drivers: { id: string; name: string; driverNo: string }[] = []; let inactiveId = "";
let dispatchId = "", transportId = "", pendingId = "", approvedId = "", looseTransport = "", loosePayment = "";

async function login(name: string, perms: string[]) {
  const role = await prisma.role.findUniqueOrThrow({ where: { key: "viewer" } });
  const u = await prisma.user.create({ data: { name: `${tag} ${name}`, email: `${tag.replace(/[^a-z0-9]/gi, "")}${name}@test.invalid`, passwordHash: await bcrypt.hash("pw-test-1234", 4), roleId: role.id, allBranches: true } }); users.push(u.id);
  for (const p of ["suppliers:view", "suppliers:edit", "inventory:edit", "inventory:approve"]) { const [module, action] = p.split(":"); await prisma.userPermission.create({ data: { userId: u.id, module, action, allowed: perms.includes(p) } }); }
  await prisma.session.create({ data: { token: `${tag}-${name}`, userId: u.id, expiresAt: new Date(Date.now() + 3_600_000) } });
}
const as = (name: string) => { token = `${tag}-${name}`; };

before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch { return; }
  if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) { skip = "not a local test database"; return; }
  await login("full", ["suppliers:view", "suppliers:edit", "inventory:edit", "inventory:approve"]);
  await login("noinv", ["suppliers:view", "suppliers:edit"]);
  await login("noapprove", ["suppliers:view", "suppliers:edit", "inventory:edit"]);
  await login("viewer", ["suppliers:view", "inventory:edit", "inventory:approve"]);
  declarerId = (await prisma.declarer.create({ data: { name: `${tag} decl` } })).id;
  for (const n of ["One", "Two"]) drivers.push(await prisma.driver.create({ data: { name: `${tag} ${n}`, driverNo: `${n}-${Date.now()}` } }));
  inactiveId = (await prisma.driver.create({ data: { name: `${tag} Off`, status: "Inactive" } })).id;
  dispatchId = (await prisma.declarerDispatch.create({ data: { declarerId, date: D("2026-08-01"), status: "approved", locked: true, driverId: drivers[0].id, driverName: drivers[0].name, driverNo: drivers[0].driverNo } })).id;
  transportId = (await prisma.transport.create({ data: { dispatchId, amount: 9_000, currency: "CDF", date: D("2026-08-02"), reference: "REF-T", notes: "n" } })).id;
  approvedId = (await prisma.transportPayment.create({ data: { transportId, amount: 4_000, currency: "CDF", date: D("2026-08-03"), status: "approved", locked: true } })).id;
  pendingId = (await prisma.transportPayment.create({ data: { transportId, amount: 1_000, charges: 50, chargesCurrency: "CDF", currency: "CDF", date: D("2026-08-04"), method: "Cheque", referenceNumber: "P-1", notes: "keep", status: "pending", locked: false } })).id;
  looseTransport = (await prisma.transport.create({ data: { amount: 500, currency: "CDF", date: D("2026-08-02"), transporterName: `${tag} loose` } })).id;
  loosePayment = (await prisma.transportPayment.create({ data: { transportId: looseTransport, amount: 100, currency: "CDF", date: D("2026-08-04"), status: "pending", locked: false } })).id;
  ready = true;
});
after(async () => {
  M._load = origLoad;
  if (await noTestDatabase()) return;
  const t = { in: [transportId, looseTransport].filter(Boolean) };
  await prisma.transportPayment.deleteMany({ where: { transportId: t } }); await prisma.transport.deleteMany({ where: { id: t } });
  if (declarerId) { await prisma.declarerDispatch.deleteMany({ where: { declarerId } }); await prisma.declarer.delete({ where: { id: declarerId } }); }
  await prisma.driver.deleteMany({ where: { name: { startsWith: tag } } });
  for (const id of users) { await prisma.session.deleteMany({ where: { userId: id } }); await prisma.userPermission.deleteMany({ where: { userId: id } }); await prisma.user.delete({ where: { id } }).catch(() => {}); }
  await prisma.$disconnect();
});

const payment = () => prisma.transportPayment.findUniqueOrThrow({ where: { id: pendingId } });
const edit = async (extra: { driverId?: string; version?: number } = {}) => { const p = await payment(); return A().updateTransportPayment({ id: pendingId, version: p.version, amount: 1_000, date: "2026-08-04", method: "Cheque", referenceNumber: "P-1", notes: "keep", charges: 50, ...extra }); };
const dispatchDriver = async () => (await prisma.declarerDispatch.findUniqueOrThrow({ where: { id: dispatchId } })).driverId;
const money = async () => {
  const g = await getGeneralReportUsd(await getManagementSummary()); const dash = await getDashboardOverview(); const d = (await getTransportDetail(transportId))!;
  const all = await prisma.transportPayment.findMany({ where: { transportId }, orderBy: { date: "asc" }, select: { id: true, transportId: true, amount: true, charges: true, chargesCurrency: true, currency: true, date: true, method: true, referenceNumber: true, notes: true, status: true, locked: true } });
  const t = await prisma.transport.findUniqueOrThrow({ where: { id: transportId }, select: { id: true, seq: true, amount: true, currency: true, date: true, reference: true, notes: true, dispatchId: true } });
  return JSON.stringify({ t, all, outstanding: d.outstanding, paid: d.paid, cash: await getAvailableCash(), grTransport: g.transport, grSuppliers: g.suppliers, grVariance: g.variance, dash: dash.transport });
};
const driverOwed = async () => { const l = await getDrivers({ withTransport: true }); return drivers.map((x) => l.find((r) => r.id === x.id)!.transport.reduce((a, r) => a + r.outstanding, 0)); };

describe("Edit Transport Payment — driver selection", () => {
  test("refused without the dispatch's own permissions, for inactive / unknown drivers, a stale form, an approved payment and a transport with no dispatch — nothing changes", async (t) => {
    if (!ready) return t.skip(skip);
    const before = await money();
    as("viewer"); await assert.rejects(edit({ driverId: drivers[1].id }), "suppliers:edit is required");
    for (const who of ["noinv", "noapprove"]) {
      as(who); const r = await edit({ driverId: drivers[1].id }); assert.equal(r.ok, false, who);
      assert.match((await A().getTransportDriverOptionsAction(transportId)).blocked ?? "", /permission/);
    }
    as("full");
    assert.equal((await edit({ driverId: "nope" })).ok, false); assert.equal((await edit({ driverId: inactiveId })).ok, false);
    assert.equal((await edit({ driverId: drivers[1].id, version: 999 })).ok, false, "stale form: payment and driver are saved together or not at all");
    assert.equal((await A().updateTransportPayment({ id: approvedId, version: 1, amount: 4_000, date: "2026-08-03", driverId: drivers[1].id })).ok, false);
    const loose = await A().updateTransportPayment({ id: loosePayment, version: 1, amount: 100, date: "2026-08-04", driverId: drivers[1].id });
    assert.equal(loose.ok, false); assert.match(loose.error ?? "", /no linked dispatch/);
    assert.match((await A().getTransportDriverOptionsAction(looseTransport)).blocked ?? "", /Declarer Dispatch/);
    assert.equal(await dispatchDriver(), drivers[0].id); assert.equal(await money(), before);
  });

  test("an authorised save moves the dispatch's driver: persists, shows on the transport, audits old → new; every figure and payment field is unchanged", async (t) => {
    if (!ready) return t.skip(skip);
    as("full");
    const options = await A().getTransportDriverOptionsAction(transportId);
    assert.equal(options.blocked, null); assert.equal(options.currentDriverId, drivers[0].id); assert.ok(options.drivers.some((d) => d.id === drivers[1].id)); assert.ok(!options.drivers.some((d) => d.id === inactiveId));
    const before = await money(); assert.deepEqual(await driverOwed(), [5_000, 0]);
    const res = await edit({ driverId: drivers[1].id }); assert.equal(res.ok, true, JSON.stringify(res));
    const d = await prisma.declarerDispatch.findUniqueOrThrow({ where: { id: dispatchId } });
    assert.deepEqual([d.driverId, d.driverName, d.driverNo, d.status], [drivers[1].id, drivers[1].name, drivers[1].driverNo, "approved"]);
    assert.equal((await getTransportDetail(transportId))!.driverName, drivers[1].name);
    assert.equal(await money(), before, "transport, payments (incl. charges, date, reference, notes), outstanding, cash, Dashboard and General Report unchanged");
    assert.deepEqual(await driverOwed(), [0, 5_000], "the obligation's balance follows the assigned driver");
    const log = await prisma.auditLog.findFirstOrThrow({ where: { entity: "DeclarerDispatch", detail: { contains: drivers[1].name } }, orderBy: { createdAt: "desc" } });
    assert.match(log.detail, /Edit Transport Payment screen/); assert.ok(log.detail.includes(`${drivers[0].name} → ${drivers[1].name}`));
    assert.equal(JSON.parse(log.previousValues!).driverId, drivers[0].id); assert.equal(JSON.parse(log.newValues!).driverId, drivers[1].id);
    const count = await prisma.auditLog.count({ where: { entity: "DeclarerDispatch", detail: { contains: tag } } });
    assert.equal((await edit({ driverId: drivers[1].id })).ok, true); assert.equal((await edit()).ok, true);
    assert.equal(await prisma.auditLog.count({ where: { entity: "DeclarerDispatch", detail: { contains: tag } } }), count, "same or no driver: no driver change recorded");
  });
});
