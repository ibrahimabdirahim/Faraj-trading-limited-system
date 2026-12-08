// 2026-10-01 — the Transport Payment server actions CALLED DIRECTLY (not just source-pinned).
// Only the Next.js request context is stubbed (cookies → the test session token, headers, revalidate*,
// redirect); users, sessions, role permissions, the database, advisory locks, audit rows and the
// accounting readers are all real. Writes go to the local test database only ([test]-prefixed rows,
// removed in `finally`/after). Skipped, with the reason printed, if the DB is unreachable, is not a
// local test database, or the transport-payment-approval migration is not applied.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import bcrypt from "bcryptjs";
import { prisma } from "../lib/db";
import { getTransportPayableRows, splitSavedTransportPayments } from "../lib/transport";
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

let ready = false;
let skipReason = "database not reachable";
const tag = `[test] tpd ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const started = new Date();
const userIds: string[] = [];
const tokens: Record<string, string> = {};
const PASSWORD = "pw-test-1234";

let dropRate = async () => {};
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skipReason = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) { skipReason = "not a local test database"; return; }
  const cols = await prisma.$queryRaw<{ c: string }[]>`SELECT column_name AS c FROM information_schema.columns WHERE table_name='TransportPayment' AND column_name IN ('status','locked','approvedAt','version')`;
  if (cols.length < 4) { skipReason = "transport payment approval migration not applied"; return; }
  const hash = await bcrypt.hash(PASSWORD, 4);
  const mkUser = async (key: string, roleKey: string, grants: string[]) => {
    const role = await prisma.role.findUniqueOrThrow({ where: { key: roleKey } });
    const u = await prisma.user.create({ data: { name: `${tag} ${key}`, email: `${tag.replace(/[^a-z0-9]/gi, "")}-${key}@test.invalid`, passwordHash: hash, roleId: role.id, allBranches: true } });
    userIds.push(u.id);
    // Explicit overrides make each user's rights exact whatever the role default is.
    for (const action of ["create", "edit", "approve", "delete"]) await prisma.userPermission.create({ data: { userId: u.id, module: "suppliers", action, allowed: grants.includes(action) } });
    await prisma.userPermission.create({ data: { userId: u.id, module: "suppliers", action: "view", allowed: true } });
    const t = `${tag}-${key}`;
    await prisma.session.create({ data: { token: t, userId: u.id, expiresAt: new Date(Date.now() + 3_600_000) } });
    tokens[key] = t;
  };
  await mkUser("none", "viewer", []);
  await mkUser("creator", "viewer", ["create"]);
  await mkUser("editor", "viewer", ["edit"]);
  await mkUser("approver", "viewer", ["approve"]);
  await mkUser("deleter", "viewer", ["delete"]);
  await mkUser("all", "viewer", ["create", "edit", "approve", "delete"]);
  dropRate = await ensureFinanceRate();
  ready = true;
});
after(async () => {
  await dropRate();
  M._load = origLoad;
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
async function fixture(fn: (c: { transportId: string; payments: () => Promise<{ id: string; status: string; locked: boolean; version: number; amount: number }[]>; row: () => Promise<Awaited<ReturnType<typeof getTransportPayableRows>>[number]> }) => Promise<void>) {
  const supplier = await prisma.supplier.create({ data: { name: `${tag} sup` } });
  const purchase = await prisma.supplierPurchase.create({ data: { supplierId: supplier.id, date: new Date("2026-08-01"), totalAmount: 1_000, currency: "CDF" } });
  const transport = await prisma.transport.create({ data: { purchaseId: purchase.id, transporterName: "Prince", amount: 10_000, currency: "CDF", date: new Date("2026-08-01") } });
  try {
    await fn({
      transportId: transport.id,
      payments: () => prisma.transportPayment.findMany({ where: { transportId: transport.id }, select: { id: true, status: true, locked: true, version: true, amount: true } }),
      row: async () => (await getTransportPayableRows()).find((r) => r.id === transport.id)!,
    });
  } finally {
    await prisma.transportPayment.deleteMany({ where: { transportId: transport.id } });
    await prisma.transport.deleteMany({ where: { purchaseId: purchase.id } });
    await prisma.supplierPurchase.deleteMany({ where: { supplierId: supplier.id } });
    await prisma.supplier.delete({ where: { id: supplier.id } });
  }
}
const input = (transportId: string, amount: number) => ({ transportId, amount, currency: "CDF", date: "2026-09-01", method: "Cash" });
const audits = (entityAction: string, since = started) => prisma.auditLog.count({ where: { entity: "TransportPayment", action: entityAction, userId: { in: userIds }, createdAt: { gte: since } } });
const denied = /permission/i;

describe("direct server-action calls", () => {
  test("permissions: each action refuses a user without its permission, and a refused call changes nothing", async (t) => {
    if (!ready) return t.skip(skipReason);
    await fixture(async ({ transportId, payments }) => {
      as("none"); await assert.rejects(A().createTransportPayment(input(transportId, 100)), denied);
      assert.equal((await payments()).length, 0);
      as("creator"); const c = await A().createTransportPayment(input(transportId, 100)); assert.equal(c.ok, true);
      const id = (c as { id: string }).id;
      for (const who of ["none", "creator", "approver", "deleter"]) { as(who); await assert.rejects(A().updateTransportPayment({ id, version: 1, amount: 50, date: "2026-09-01" }), denied, `update by ${who}`); }
      for (const who of ["none", "creator", "editor", "deleter"]) { as(who); await assert.rejects(A().approveTransportPayment(id), denied, `approve by ${who}`); }
      as("editor"); await assert.rejects(A().deleteTransportPayment(id, PASSWORD), denied, "delete by editor");
      const p = (await payments())[0];
      assert.deepEqual([p.status, p.locked, p.version, p.amount], ["pending", false, 1, 100], "nothing changed by any refused call");
      as("approver"); assert.equal((await A().approveTransportPayment(id)).ok, true);
      for (const who of ["none", "creator", "approver", "deleter"]) { as(who); await assert.rejects(A().unapproveTransportPayment(id), denied, `unapprove by ${who}`); }
      assert.equal((await payments())[0].status, "approved");
    });
  });

  test("create: saved PENDING + unlocked, listed in Pending Approval only, NO balance or cash effect, audited; a double submit and an overpayment are rejected", async (t) => {
    if (!ready) return t.skip(skipReason);
    await fixture(async ({ transportId, payments, row }) => {
      const cash0 = (await getTransportPaymentsTotal()).cdf, a0 = await audits("create");
      as("creator");
      const res = await A().createTransportPayment(input(transportId, 4_000)); assert.equal(res.ok, true);
      const p = (await payments())[0];
      assert.deepEqual([p.status, p.locked], ["pending", false]);
      const r = await row();
      assert.deepEqual([r.paid, r.pendingPaid, r.outstanding], [0, 4_000, 10_000], "no balance effect");
      assert.equal((await getTransportPaymentsTotal()).cdf, cash0, "no cash effect");
      const split = splitSavedTransportPayments([r]);
      assert.deepEqual([split.pending.length, split.approved.length], [1, 0]);
      assert.equal(await audits("create"), a0 + 1, "audit entry written");
      const dup = await A().createTransportPayment(input(transportId, 4_000));
      assert.equal(dup.ok, false, "accidental double submit rejected"); assert.equal((await payments()).length, 1);
      const over = await A().createTransportPayment(input(transportId, 6_001));
      assert.equal(over.ok, false, "pending reserves room: 4,000 + 6,001 > 10,000"); assert.equal((await payments()).length, 1, "a failed create leaves no row");
      const badCur = await A().createTransportPayment({ ...input(transportId, 10), currency: "USD" }); assert.equal(badCur.ok, false);
      for (const bad of [0, -5, NaN]) assert.equal((await A().createTransportPayment(input(transportId, bad))).ok, false);
      assert.equal((await A().createTransportPayment(input(transportId, 6_000))).ok, true, "exactly filling the remaining room is allowed");
    });
  });

  test("edit: updates the SAME row (version +1), stays pending, validates amount/overpayment, rejects a stale version; the failed edit changes nothing", async (t) => {
    if (!ready) return t.skip(skipReason);
    await fixture(async ({ transportId, payments }) => {
      as("all");
      const id = ((await A().createTransportPayment(input(transportId, 4_000))) as { id: string }).id;
      await A().createTransportPayment(input(transportId, 3_000));
      const a0 = await audits("update");
      assert.equal((await A().updateTransportPayment({ id, version: 1, amount: 4_500, date: "2026-09-02", method: "Bank Transfer" })).ok, true);
      const p = (await payments()).find((x) => x.id === id)!;
      assert.deepEqual([p.status, p.locked, p.version, p.amount], ["pending", false, 2, 4_500]);
      assert.equal((await payments()).length, 2, "no new payment created");
      assert.equal(await audits("update"), a0 + 1);
      assert.equal((await A().updateTransportPayment({ id, version: 1, amount: 100, date: "2026-09-02" })).ok, false, "stale version");
      assert.equal((await A().updateTransportPayment({ id, version: 2, amount: 7_001, date: "2026-09-02" })).ok, false, "4,500→7,001 + the other 3,000 > 10,000");
      assert.equal((await A().updateTransportPayment({ id, version: 2, amount: 0, date: "2026-09-02" })).ok, false);
      const after = (await payments()).find((x) => x.id === id)!;
      assert.deepEqual([after.version, after.amount], [2, 4_500], "rejected edits changed nothing");
      assert.equal((await A().updateTransportPayment({ id, version: 2, amount: 7_000, date: "2026-09-02" })).ok, true, "up to the exact room is allowed");
    });
  });

  test("approve: APPROVED + locked, balance and cash effect applied EXACTLY once (even for two concurrent approvals), moves to the Approved view, audited", async (t) => {
    if (!ready) return t.skip(skipReason);
    await fixture(async ({ transportId, payments, row }) => {
      as("all");
      const id = ((await A().createTransportPayment(input(transportId, 4_000))) as { id: string }).id;
      const cash0 = (await getTransportPaymentsTotal()).cdf, a0 = await audits("approve");
      const [r1, r2] = await Promise.all([A().approveTransportPayment(id), A().approveTransportPayment(id)]);
      assert.deepEqual([r1.ok, r2.ok].sort(), [false, true], "exactly one concurrent approval wins");
      const p = (await payments())[0];
      assert.deepEqual([p.status, p.locked], ["approved", true]);
      const saved = await prisma.transportPayment.findUniqueOrThrow({ where: { id } });
      assert.ok(saved.approvedAt instanceof Date);
      const r = await row();
      assert.deepEqual([r.paid, r.pendingPaid, r.outstanding], [4_000, 0, 6_000], "counted once");
      assert.equal((await getTransportPaymentsTotal()).cdf, cash0 + 4_000, "cash reduced once");
      const split = splitSavedTransportPayments([r]);
      assert.deepEqual([split.pending.length, split.approved.length, split.approved[0].locked], [0, 1, true]);
      assert.equal(await audits("approve"), a0 + 1, "one audit entry, not two");
      assert.equal((await A().approveTransportPayment(id)).ok, false, "approving an approved payment is rejected");
      assert.equal((await A().approveTransportPayment("does-not-exist")).ok, false);
    });
  });

  test("locked: edit and delete are refused through the action; unlock-before-delete is required", async (t) => {
    if (!ready) return t.skip(skipReason);
    await fixture(async ({ transportId, payments }) => {
      as("all");
      const id = ((await A().createTransportPayment(input(transportId, 2_000))) as { id: string }).id;
      await A().approveTransportPayment(id);
      const e = await A().updateTransportPayment({ id, version: 2, amount: 1, date: "2026-09-02" });
      assert.equal(e.ok, false); assert.match((e as { error: string }).error, /approved and locked/);
      const d = await A().deleteTransportPayment(id, PASSWORD);
      assert.equal(d.ok, false); assert.match((d as { error: string }).error, /Unapprove it first/);
      assert.deepEqual((await payments()).map((p) => [p.amount, p.status]), [[2_000, "approved"]], "unchanged");
      assert.equal((await A().unapproveTransportPayment(id)).ok, true);
      assert.equal((await A().unapproveTransportPayment(id)).ok, false, "only an approved payment can be unlocked");
    });
  });

  test("unlock → edit → reapprove: effect reversed once, edit allowed only after unlock, reapproval counts the NEW amount once; one record throughout", async (t) => {
    if (!ready) return t.skip(skipReason);
    await fixture(async ({ transportId, payments, row }) => {
      as("all");
      const cash0 = (await getTransportPaymentsTotal()).cdf;
      const id = ((await A().createTransportPayment(input(transportId, 4_000))) as { id: string }).id;
      await A().approveTransportPayment(id);
      assert.equal((await getTransportPaymentsTotal()).cdf, cash0 + 4_000);
      const a0 = await audits("unapprove");
      assert.equal((await A().unapproveTransportPayment(id)).ok, true);
      let p = (await payments())[0]; assert.deepEqual([p.status, p.locked], ["pending", false]);
      assert.equal((await prisma.transportPayment.findUniqueOrThrow({ where: { id } })).approvedAt, null);
      let r = await row(); assert.deepEqual([r.paid, r.outstanding], [0, 10_000], "approved effect reversed");
      assert.equal((await getTransportPaymentsTotal()).cdf, cash0, "cash restored");
      assert.equal(await audits("unapprove"), a0 + 1);
      p = (await payments())[0];
      assert.equal((await A().updateTransportPayment({ id, version: p.version, amount: 2_500, date: "2026-09-03" })).ok, true, "editable only now");
      assert.equal((await payments())[0].status, "pending", "an edit never leaves it approved");
      assert.equal((await getTransportPaymentsTotal()).cdf, cash0, "still no effect until reapproved");
      assert.equal((await A().approveTransportPayment(id)).ok, true);
      r = await row(); assert.deepEqual([r.paid, r.outstanding], [2_500, 7_500]);
      assert.equal((await getTransportPaymentsTotal()).cdf, cash0 + 2_500, "new amount counted once");
      assert.equal((await payments()).length, 1);
    });
  });

  test("delete: a pending payment is deleted behind the user's own password (wrong password refused), leaving no stale effect; audited", async (t) => {
    if (!ready) return t.skip(skipReason);
    await fixture(async ({ transportId, payments, row }) => {
      as("all");
      const cash0 = (await getTransportPaymentsTotal()).cdf, a0 = await audits("delete");
      const id = ((await A().createTransportPayment(input(transportId, 3_000))) as { id: string }).id;
      assert.equal((await A().deleteTransportPayment(id, "wrong")).ok, false); assert.equal((await payments()).length, 1);
      assert.equal((await A().deleteTransportPayment(id, PASSWORD)).ok, true); assert.equal((await payments()).length, 0);
      const r = await row(); assert.deepEqual([r.paid, r.pendingPaid, r.outstanding], [0, 0, 10_000]);
      assert.equal((await getTransportPaymentsTotal()).cdf, cash0);
      assert.equal(await audits("delete"), a0 + 1);
      assert.equal((await A().deleteTransportPayment(id, PASSWORD)).ok, false, "already gone");
    });
  });

  test("concurrency: simultaneous creates that together exceed the obligation can never overpay it", async (t) => {
    if (!ready) return t.skip(skipReason);
    await fixture(async ({ transportId, payments, row }) => {
      as("creator");
      const results = await Promise.all([6_000, 6_001, 6_002, 5_000].map((n) => A().createTransportPayment(input(transportId, n))));
      const ok = results.filter((r) => r.ok).length;
      const total = (await payments()).reduce((a, p) => a + p.amount, 0);
      assert.ok(total <= 10_000, `saved total ${total} must not exceed the obligation`);
      assert.equal(ok, (await payments()).length);
      assert.ok(ok >= 1 && ok < 4);
      assert.ok((await row()).outstanding >= 0);
    });
  });
});
