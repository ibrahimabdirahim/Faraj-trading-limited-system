// 2026-11-02 — Branch "Give Cash" now has the Branch Payment lifecycle: saved PENDING (no branch-balance / Available Cash / Cash Flow / statement effect;
// editable, deletable), counted once APPROVED + locked, reversible by unapprove. Every row that existed before the lifecycle is approved + locked by the migration
// defaults and keeps counting. Real actions on the local test DB (+ source pins for the UI and the migration).
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import fs from "node:fs";
import bcrypt from "bcryptjs";
import { prisma } from "../lib/db";
import { getBranchGoodsBalanceOnly, getCashLedger, getBranchCashGivenTotal } from "../lib/metrics";
import { getBranchStatement } from "../lib/statementBuilders";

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

let ready = false, skip = "database not reachable";
const tag = `[test] bcg ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const PASSWORD = "pw-test-1234";
const userIds: string[] = []; let branchId = "";
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skip = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) { skip = "not a local test database"; return; }
  const cols = await prisma.$queryRaw<{ c: string }[]>`SELECT column_name AS c FROM information_schema.columns WHERE table_name='BranchCashGiven' AND column_name='status'`;
  if (cols.length === 0) { skip = "BranchCashGiven approval migration not applied"; return; }
  const role = await prisma.role.findUniqueOrThrow({ where: { key: "viewer" } });
  const mk = async (key: string, grants: string[]) => {
    const u = await prisma.user.create({ data: { name: `${tag} ${key}`, email: `${tag.replace(/[^a-z0-9]/gi, "")}-${key}@test.invalid`, passwordHash: await bcrypt.hash(PASSWORD, 4), roleId: role.id, allBranches: true } });
    userIds.push(u.id);
    for (const action of ["view", "create", "edit", "approve", "delete"]) await prisma.userPermission.create({ data: { userId: u.id, module: "branches", action, allowed: grants.includes(action) } });
    await prisma.session.create({ data: { token: `${tag}-${key}`, userId: u.id, expiresAt: new Date(Date.now() + 3_600_000) } });
  };
  await mk("all", ["view", "create", "edit", "approve", "delete"]); await mk("creator", ["view", "create"]); await mk("approver", ["view", "approve"]); await mk("editor", ["view", "create", "edit"]);
  branchId = (await prisma.branch.create({ data: { name: `${tag} B`, type: "branch" } })).id;
  ready = true;
});
after(async () => {
  M._load = origLoad;
  if (branchId) {
    const ids = (await prisma.branchCashGiven.findMany({ where: { branchId }, select: { id: true } })).map((g) => g.id);
    await prisma.companyExpense.deleteMany({ where: { sourceType: "branchCashGiven", sourceId: { in: ids } } }).catch(() => {});
    await prisma.branchCashGiven.deleteMany({ where: { branchId } }).catch(() => {});
    await prisma.branch.delete({ where: { id: branchId } }).catch(() => {});
  }
  if (userIds.length) { await prisma.auditLog.deleteMany({ where: { userId: { in: userIds } } }); await prisma.session.deleteMany({ where: { userId: { in: userIds } } }); await prisma.userPermission.deleteMany({ where: { userId: { in: userIds } } }); await prisma.user.deleteMany({ where: { id: { in: userIds } } }); }
  await prisma.$disconnect();
});

const input = (o: object = {}) => ({ branchId, date: "2026-09-01", amountCdf: 40_000, amountUsd: 10, exchangeRate: 2_500, method: "Cash", referenceNumber: "G1", notes: "n", ...o });
const row = (id: string) => prisma.branchCashGiven.findUniqueOrThrow({ where: { id } });
const ledgerOut = async () => (await getCashLedger({ branchId })).filter((r) => r.type === "Give Cash").reduce((a, r) => ({ cdf: a.cdf + r.outCdf, usd: a.usd + r.outUsd }), { cdf: 0, usd: 0 });
const stmtRows = async () => { const st = await getBranchStatement({ branchId, from: new Date("2026-01-01"), to: new Date("2027-01-01") }); return (st?.statements ?? []).flatMap((s) => s.rows).filter((r) => /Give Cash|GC-/i.test(`${r.description} ${r.reference}`)).length; };

describe("Give Cash approval lifecycle", () => {
  test("pending moves NOTHING (balance, cash ledger, total, statement); approval applies once; unapprove reverses; edits only while pending", async (t) => {
    if (!ready) return t.skip(skip);
    token = `${tag}-all`;
    const bal0 = await getBranchGoodsBalanceOnly(branchId), tot0 = await getBranchCashGivenTotal();
    const c = await A().createBranchCashGiven(input()) as { ok: boolean; id: string; error?: string }; assert.ok(c.ok, c.error);
    assert.deepEqual([(await row(c.id)).status, (await row(c.id)).locked], ["pending", false]);
    assert.deepEqual(await getBranchGoodsBalanceOnly(branchId), bal0, "pending: branch balance unchanged");
    assert.deepEqual(await ledgerOut(), { cdf: 0, usd: 0 }, "pending: no Cash Flow row");
    assert.equal(await stmtRows(), 0, "pending: not on the Branch Statement");
    // edit while pending
    const v = (await row(c.id)).version;
    const u = await A().updateBranchCashGiven({ ...input({ amountCdf: 55_000, amountUsd: 0, notes: "edited", referenceNumber: "G2" }), id: c.id, version: v }) as { ok: boolean; error?: string }; assert.ok(u.ok, u.error);
    const r = await row(c.id); assert.deepEqual([r.amountCdf, r.amountUsd, r.notes, r.referenceNumber, r.version], [55_000, 0, "edited", "G2", v + 1]);
    assert.equal((await A().updateBranchCashGiven({ ...input(), id: c.id, version: v })).ok, false, "stale version refused");
    assert.ok(await prisma.auditLog.findFirst({ where: { entity: "BranchCashGiven", action: "update", userId: userIds[0] } }), "edit audited");
    // approve
    assert.ok((await A().approveBranchCashGiven(c.id)).ok);
    assert.deepEqual([(await row(c.id)).status, (await row(c.id)).locked], ["approved", true]);
    assert.deepEqual(await ledgerOut(), { cdf: 55_000, usd: 0 }, "approved: one cash-out row of the real amount");
    const bal1 = await getBranchGoodsBalanceOnly(branchId); assert.ok(bal1.balanceCdf > bal0.balanceCdf, "the branch now owes more (Give Cash adds)");
    assert.equal((await getBranchCashGivenTotal()).cdf - tot0.cdf, 55_000);
    assert.equal(await stmtRows() > 0, true, "approved: on the Branch Statement");
    assert.equal((await A().approveBranchCashGiven(c.id)).ok, false, "second approval counts nothing more");
    assert.deepEqual(await getBranchGoodsBalanceOnly(branchId), bal1);
    // approved = locked: no edit, no delete
    const locked = await A().updateBranchCashGiven({ ...input(), id: c.id, version: (await row(c.id)).version }) as { ok: boolean; error?: string }; assert.equal(locked.ok, false); assert.match(locked.error ?? "", /approved and locked/i);
    assert.equal((await A().deleteBranchCashGiven(c.id, PASSWORD)).ok, false, "delete needs unapprove first");
    // unapprove reverses everything
    assert.ok((await A().unapproveBranchCashGiven(c.id)).ok);
    assert.deepEqual(await getBranchGoodsBalanceOnly(branchId), bal0); assert.deepEqual(await ledgerOut(), { cdf: 0, usd: 0 }); assert.equal((await getBranchCashGivenTotal()).cdf, tot0.cdf);
    assert.equal((await A().unapproveBranchCashGiven(c.id)).ok, false, "only an approved record can be unapproved");
    assert.ok((await A().deleteBranchCashGiven(c.id, PASSWORD)).ok);
  });
  test("permissions: create ≠ edit ≠ approve ≠ delete; a creator cannot approve or edit, an approver cannot create", async (t) => {
    if (!ready) return t.skip(skip);
    token = `${tag}-creator`;
    const c = await A().createBranchCashGiven(input({ referenceNumber: "P1", amountCdf: 1_111 })) as { ok: boolean; id: string }; assert.ok(c.ok);
    await assert.rejects(A().approveBranchCashGiven(c.id), /permission/i);
    await assert.rejects(A().updateBranchCashGiven({ ...input(), id: c.id, version: 1 }), /permission/i);
    await assert.rejects(A().deleteBranchCashGiven(c.id, PASSWORD), /permission/i);
    token = `${tag}-approver`;
    await assert.rejects(A().createBranchCashGiven(input({ referenceNumber: "P2" })), /permission/i);
    assert.ok((await A().approveBranchCashGiven(c.id)).ok);
    // 2026-11-05: reversing an approval needs branches:approve — branches:edit alone is refused; the approver may unapprove
    token = `${tag}-editor`; await assert.rejects(A().unapproveBranchCashGiven(c.id), /permission/i);
    token = `${tag}-approver`; assert.ok((await A().unapproveBranchCashGiven(c.id)).ok);
    token = `${tag}-all`; assert.ok((await A().deleteBranchCashGiven(c.id, PASSWORD)).ok);
  });
  test("history is untouched: a row that existed before the lifecycle (created without a status) is approved + locked and keeps counting", async (t) => {
    if (!ready) return t.skip(skip);
    const bal0 = await getBranchGoodsBalanceOnly(branchId);
    const old = await prisma.branchCashGiven.create({ data: { branchId, date: new Date("2026-08-01"), amountCdf: 90_000, amountUsd: 0, exchangeRate: 2_500 } });
    assert.deepEqual([old.status, old.locked, old.version], ["approved", true, 1], "the column defaults ARE the historical state");
    assert.ok((await getBranchGoodsBalanceOnly(branchId)).balanceCdf > bal0.balanceCdf);
    assert.ok((await ledgerOut()).cdf >= 90_000);
    await prisma.branchCashGiven.delete({ where: { id: old.id } });
  });
  test("migration + UI pins: additive migration with historical defaults; Edit only for pending+unlocked with branches:edit; Approve with branches:approve; every reader filters approved", () => {
    const mig = fs.readFileSync("database/prisma/migrations/20261102090000_branch_cash_given_approval/migration.sql", "utf8");
    assert.match(mig, /"status" TEXT NOT NULL DEFAULT 'approved'/); assert.match(mig, /"locked" BOOLEAN NOT NULL DEFAULT true/); assert.doesNotMatch(mig, /DROP|DELETE FROM|TRUNCATE/i);
    const table = fs.readFileSync("components/branches/accounts/BranchCashGivenTable.tsx", "utf8");
    assert.match(table, /r\.status === "pending" && !r\.locked && canEdit && \(/); assert.match(table, /r\.status === "pending" && canApprove && <button/);
    const actions = fs.readFileSync("app/actions.ts", "utf8");
    assert.match(actions, /export async function approveBranchCashGiven[\s\S]*?requirePermission\("branches", "approve"\)/);
    assert.match(actions, /export async function unapproveBranchCashGiven[\s\S]*?requirePermission\("branches", "approve"\)/); // 2026-11-05: reversing an approval needs branches:approve
    const metrics = fs.readFileSync("lib/metrics.ts", "utf8");
    for (const needle of ['prisma.branchCashGiven.aggregate({ where: { status: "approved" }', 'where: { status: "approved", ...dateWhere, ...(filters.branchId']) assert.ok(metrics.includes(needle), needle);
    assert.equal((metrics.match(/branchCashGiven\.findMany\(\{ where: \{ branchId(: \{ in: ids \})?, status: "approved" \}/g) ?? []).length, 3, "the three balance folds read approved only");
  });
});
