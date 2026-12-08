// 2026-10-29 — a Declarer Dispatch's transport is an obligation only once the dispatch is APPROVED. A pending
// (draft/unapproved) dispatch must not appear in driver balances, the Transport rows/totals or the dashboard
// transport balance; approving it applies the effect exactly once; unapproving/deleting removes it again.
// The status model has two states (pending | approved); "rejected"/"cancelled" = deleting the pending dispatch.
// Real server actions against the local test database; skipped otherwise.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import bcrypt from "bcryptjs";
import { prisma } from "../lib/db";
import { getTransportPayableRows, getTransportBalance, foldTransportByDriver } from "../lib/transport";
import { ensureFinanceRate } from "./testDb";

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

let ready = false, skipReason = "database not reachable";
const tag = `[test] pde ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const PASSWORD = "pw-test-1234";
let userId = "", declarerId = "", driverId = "";
const dispatchIds: string[] = [];

let dropRate = async () => {};
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skipReason = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) { skipReason = "not a local test database"; return; }
  const role = await prisma.role.findUniqueOrThrow({ where: { key: "viewer" } });
  const u = await prisma.user.create({ data: { name: `${tag} u`, email: `${tag.replace(/[^a-z0-9]/gi, "")}@test.invalid`, passwordHash: await bcrypt.hash(PASSWORD, 4), roleId: role.id, allBranches: true } });
  userId = u.id;
  for (const [module, action] of [["inventory", "view"], ["inventory", "edit"], ["inventory", "approve"], ["inventory", "delete"], ["suppliers", "view"], ["suppliers", "create"], ["suppliers", "approve"], ["suppliers", "edit"]]) await prisma.userPermission.create({ data: { userId, module, action, allowed: true } });
  token = `${tag}-tok`;
  await prisma.session.create({ data: { token, userId, expiresAt: new Date(Date.now() + 3_600_000) } });
  declarerId = (await prisma.declarer.create({ data: { name: `${tag} decl` } })).id;
  driverId = (await prisma.driver.create({ data: { name: `${tag} drv`, driverNo: `T-${Date.now()}` } })).id;
  dropRate = await ensureFinanceRate();
  ready = true;
});
after(async () => {
  await dropRate();
  M._load = origLoad;
  if (driverId) await prisma.driverPayment.deleteMany({ where: { driverId } }).catch(() => {});
  await prisma.transportPayment.deleteMany({ where: { transport: { dispatch: { declarerId } } } }).catch(() => {});
  await prisma.transport.deleteMany({ where: { OR: [{ dispatch: { declarerId } }, { notes: tag }] } }).catch(() => {});
  await prisma.declarerDispatch.deleteMany({ where: { declarerId } }).catch(() => {});
  if (declarerId) await prisma.declarer.delete({ where: { id: declarerId } }).catch(() => {});
  if (driverId) await prisma.driver.delete({ where: { id: driverId } }).catch(() => {});
  if (userId) {
    await prisma.auditLog.deleteMany({ where: { userId } });
    await prisma.session.deleteMany({ where: { userId } });
    await prisma.userPermission.deleteMany({ where: { userId } });
    await prisma.user.delete({ where: { id: userId } });
  }
  await prisma.$disconnect();
});

async function pendingDispatchWithTransport(amount: number) {
  const d = await prisma.declarerDispatch.create({ data: { declarerId, date: new Date("2026-08-01"), driverId, driverName: "d", driverNo: "n" } });
  dispatchIds.push(d.id);
  const t = await prisma.transport.create({ data: { dispatchId: d.id, transporterName: "Prince", amount, currency: "CDF", date: new Date("2026-08-01"), notes: tag } });
  return { d, t };
}
const driverCdf = async () => foldTransportByDriver(await getTransportPayableRows()).find((x) => x.driverId === driverId && x.currency === "CDF");

describe("pending vs approved Declarer Dispatch transport", () => {
  test("pending: invisible to rows, driver outstanding and the transport balance; approval counts it once; a repeat approval changes nothing", async (t) => {
    if (!ready) return t.skip(skipReason);
    const bal0 = await getTransportBalance();
    const { d, t: tr } = await pendingDispatchWithTransport(5_000);
    assert.equal((await getTransportPayableRows()).some((r) => r.id === tr.id), false, "pending dispatch's transport is not an obligation");
    assert.equal(await driverCdf(), undefined, "driver outstanding unaffected");
    assert.deepEqual(await getTransportBalance(), bal0, "company transport balance unaffected");
    const pay = await A().createTransportPayment({ transportId: tr.id, amount: 100, currency: "CDF", date: "2026-09-01", method: "Cash" });
    assert.equal(pay.ok, false, "cannot pay an obligation that does not exist yet");
    const a1 = await A().approveDeclarerDispatch(d.id); assert.equal(a1.ok, true);
    assert.equal((await getTransportPayableRows()).filter((r) => r.id === tr.id).length, 1);
    assert.equal((await driverCdf())!.outstanding, 5_000);
    assert.equal((await getTransportBalance()).cdf, bal0.cdf - 5_000, "counted exactly once");
    const a2 = await A().approveDeclarerDispatch(d.id); assert.equal(a2.ok, false, "retried approval is rejected");
    assert.equal((await driverCdf())!.outstanding, 5_000, "no duplicate effect");
    assert.equal((await getTransportBalance()).cdf, bal0.cdf - 5_000);
    // approved dispatch with an approved payment can't be unapproved out from under it
    const p = await A().createTransportPayment({ transportId: tr.id, amount: 1_000, currency: "CDF", date: "2026-09-01", method: "Cash" }) as { ok: boolean; id?: string };
    assert.equal(p.ok, true); assert.equal((await A().approveTransportPayment(p.id!)).ok, true);
    assert.equal((await A().unapproveDeclarerDispatch(d.id)).ok, false, "blocked while an approved payment exists");
    assert.equal((await A().unapproveTransportPayment(p.id!)).ok, true);
    assert.equal((await A().unapproveDeclarerDispatch(d.id)).ok, true);
    assert.equal(await driverCdf(), undefined, "unapproved → effect removed again");
    assert.deepEqual(await getTransportBalance(), bal0);
  });

  test("an 'Other' driver payment ignores a pending dispatch's transport when judging what the driver is owed", async (t) => {
    if (!ready) return t.skip(skipReason);
    await pendingDispatchWithTransport(7_000);
    const o = await A().createDriverPayment({ driverId, amount: 300, currency: "CDF", date: "2026-09-01", method: "Cash", notes: "x" }) as { ok: boolean; id: string };
    assert.equal((await A().approveDriverPayment(o.id)).ok, true);
    const row = await prisma.driverPayment.findUniqueOrThrow({ where: { id: o.id } });
    assert.deepEqual([row.appliedToOutstanding, row.excessOwed], [0, 300], "nothing was owed — the pending dispatch is not an obligation");
    await prisma.driverPayment.deleteMany({ where: { driverId } });
  });

  test("deleting a pending dispatch (rejected/cancelled) leaves no orphan obligation behind", async (t) => {
    if (!ready) return t.skip(skipReason);
    const bal0 = await getTransportBalance();
    const { d, t: tr } = await pendingDispatchWithTransport(4_000);
    const del = await A().deleteDeclarerDispatch(d.id, PASSWORD); assert.equal(del.ok, true);
    assert.equal(await prisma.transport.count({ where: { id: tr.id } }), 0, "its unpaid transport went with it");
    assert.equal((await getTransportPayableRows()).some((r) => r.id === tr.id), false);
    assert.deepEqual(await getTransportBalance(), bal0);
  });
});
