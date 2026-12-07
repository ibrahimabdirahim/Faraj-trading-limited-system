// 2026-11-02 — Branch-to-Branch Payment: editable while PENDING (not once approved). Real actions on the local test DB:
// a pending transfer can be edited (fields, branches, charges) by a user with branches:edit; its version moves; the edit is audited with before/after;
// nothing moves on either branch until approval, and approval then applies the EDITED figures exactly once (including the edited charges as ONE linked expense);
// an approved transfer, a stale version and a user without branches:edit are refused; validation is the same as for a new transfer.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import fs from "node:fs";
import bcrypt from "bcryptjs";
import { prisma } from "../lib/db";
import { getBranchGoodsBalanceOnly } from "../lib/metrics";
import { noTestDatabase } from "./testDb";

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
const tag = `[test] b2be ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const userIds: string[] = [], branchIds: string[] = [];
let b1 = "", b2 = "", b3 = "";
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skip = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) { skip = "not a local test database"; return; }
  const role = await prisma.role.findUniqueOrThrow({ where: { key: "viewer" } });
  const mk = async (key: string, grants: string[]) => {
    const u = await prisma.user.create({ data: { name: `${tag} ${key}`, email: `${tag.replace(/[^a-z0-9]/gi, "")}-${key}@test.invalid`, passwordHash: await bcrypt.hash("pw-test-1234", 4), roleId: role.id, allBranches: true } });
    userIds.push(u.id);
    for (const action of ["view", "create", "edit", "approve", "delete"]) await prisma.userPermission.create({ data: { userId: u.id, module: "branches", action, allowed: grants.includes(action) } });
    await prisma.session.create({ data: { token: `${tag}-${key}`, userId: u.id, expiresAt: new Date(Date.now() + 3_600_000) } });
  };
  await mk("all", ["view", "create", "edit", "approve", "delete"]); await mk("noedit", ["view", "create", "approve"]);
  for (const n of ["A", "B", "C"]) { const b = await prisma.branch.create({ data: { name: `${tag} ${n}`, type: "branch" } }); branchIds.push(b.id); }
  [b1, b2, b3] = branchIds; ready = true;
});
after(async () => {
  M._load = origLoad;
  if (await noTestDatabase()) return;
  await prisma.companyExpense.deleteMany({ where: { sourceType: "branchToBranchPayment", sourceId: { in: (await prisma.branchToBranchPayment.findMany({ where: { fromBranchId: { in: branchIds } }, select: { id: true } })).map((t) => t.id) } } }).catch(() => {});
  await prisma.branchToBranchPayment.deleteMany({ where: { fromBranchId: { in: branchIds } } }).catch(() => {});
  if (branchIds.length) await prisma.branch.deleteMany({ where: { id: { in: branchIds } } }).catch(() => {});
  if (userIds.length) { await prisma.auditLog.deleteMany({ where: { userId: { in: userIds } } }); await prisma.notification.deleteMany({ where: { createdAt: { gte: new Date(Date.now() - 3_600_000) }, type: { contains: "transfer" } } }).catch(() => {}); await prisma.session.deleteMany({ where: { userId: { in: userIds } } }); await prisma.userPermission.deleteMany({ where: { userId: { in: userIds } } }); await prisma.user.deleteMany({ where: { id: { in: userIds } } }); }
  await prisma.$disconnect();
});

const base = () => ({ fromBranchId: b1, toBranchId: b2, date: "2026-09-01", amountCdf: 10_000, amountUsd: 0, exchangeRate: 2_800, method: "Cash", referenceNumber: "R1", notes: "first" });
const row = (id: string) => prisma.branchToBranchPayment.findUniqueOrThrow({ where: { id } });

describe("Branch-to-Branch Payment: edit while pending", () => {
  test("a pending transfer can be edited; the version moves; nothing moves until approval; approval applies the EDITED figures once", async (t) => {
    if (!ready) return t.skip(skip);
    token = `${tag}-all`;
    const before1 = await getBranchGoodsBalanceOnly(b1), before2 = await getBranchGoodsBalanceOnly(b2);
    const c = await A().createBranchToBranchPayment({ ...base(), charges: 100, chargesCurrency: "CDF" }) as { ok: boolean; id: string; error?: string }; assert.ok(c.ok, c.error);
    const v0 = (await row(c.id)).version;
    const u = await A().updateBranchToBranchPayment({ ...base(), id: c.id, version: v0, toBranchId: b3, amountCdf: 25_000, amountUsd: 5, exchangeRate: 2_900, referenceNumber: "R2", notes: "edited", charges: 40, chargesCurrency: "CDF" }) as { ok: boolean; error?: string };
    assert.ok(u.ok, u.error);
    const r = await row(c.id);
    assert.deepEqual([r.toBranchId, r.amountCdf, r.amountUsd, r.exchangeRate, r.referenceNumber, r.notes, r.charges, r.status, r.locked], [b3, 25_000, 5, 2_900, "R2", "edited", 40, "pending", false]);
    assert.equal(r.version, v0 + 1);
    assert.deepEqual([await getBranchGoodsBalanceOnly(b1), await getBranchGoodsBalanceOnly(b2)], [before1, before2], "pending: no balance has moved");
    assert.equal(await prisma.companyExpense.count({ where: { sourceType: "branchToBranchPayment", sourceId: c.id } }), 0, "no charge expense before approval");
    const log = await prisma.auditLog.findFirst({ where: { entity: "BranchToBranchPayment", action: "update", userId: userIds[0] }, orderBy: { createdAt: "desc" } });
    assert.ok(log && log.previousValues && log.newValues, "audited with before/after"); assert.match(log!.previousValues!, /10000/); assert.match(log!.newValues!, /25000/);
    // approval applies the edited transfer once: To branch is now b3, charges = the edited 40, as ONE expense
    assert.ok((await A().approveBranchToBranchPayment(c.id)).ok);
    const exp = await prisma.companyExpense.findMany({ where: { sourceType: "branchToBranchPayment", sourceId: c.id, status: "approved" } });
    assert.equal(exp.length, 1); assert.equal(exp[0].amount, 40);
    assert.equal((await A().approveBranchToBranchPayment(c.id)).ok, false, "approval counts once");
  });
  test("refused: approved/locked, stale version, same branches, bad amounts; and a user without branches:edit", async (t) => {
    if (!ready) return t.skip(skip);
    token = `${tag}-all`;
    const c = await A().createBranchToBranchPayment({ ...base(), amountCdf: 7_000, notes: "x2" }) as { ok: boolean; id: string };
    const v = (await row(c.id)).version;
    assert.equal((await A().updateBranchToBranchPayment({ ...base(), id: c.id, version: v + 7, notes: "stale" })).ok, false, "stale version");
    assert.equal((await A().updateBranchToBranchPayment({ ...base(), id: c.id, version: v, toBranchId: b1 })).ok, false, "same branch");
    assert.equal((await A().updateBranchToBranchPayment({ ...base(), id: c.id, version: v, amountCdf: 0, amountUsd: 0 })).ok, false, "no amount");
    assert.equal((await row(c.id)).notes, "x2", "refused edits changed nothing");
    token = `${tag}-noedit`;
    await assert.rejects(A().updateBranchToBranchPayment({ ...base(), id: c.id, version: v, notes: "no" }), /permission/i);
    assert.equal((await row(c.id)).notes, "x2");
    assert.ok((await A().approveBranchToBranchPayment(c.id)).ok);
    token = `${tag}-all`;
    const res = await A().updateBranchToBranchPayment({ ...base(), id: c.id, version: (await row(c.id)).version, notes: "after approval" }) as { ok: boolean; error?: string };
    assert.equal(res.ok, false); assert.match(res.error ?? "", /approved and locked/i);
    assert.equal((await row(c.id)).notes, "x2", "an approved transfer is never edited");
  });
  test("UI: the Edit action appears only for pending + unlocked rows with branches:edit; the table passes tz; the form edits through updateBranchToBranchPayment", () => {
    const table = fs.readFileSync("components/branches/accounts/BranchToBranchPaymentsTable.tsx", "utf8");
    assert.match(table, /row\.status === "pending" && !row\.locked && canEdit && \(\s*<RecordBranchToBranchPaymentForm/);
    const form = fs.readFileSync("components/branches/accounts/RecordBranchToBranchPaymentForm.tsx", "utf8");
    assert.match(form, /transfer \? await updateBranchToBranchPayment\(\{ \.\.\.payload, id: transfer\.id, version: transfer\.version \}\) : await createBranchToBranchPayment\(payload\)/);
    const actions = fs.readFileSync("app/actions.ts", "utf8");
    assert.match(actions, /export async function updateBranchToBranchPayment[\s\S]*?requireBranchTxnEditor\("edit"\)/); // branches:edit, or a Branch Manager's own pending record (2026-11-05)
    assert.match(actions, /where: \{ id: input\.id, version: input\.version, status: "pending", locked: false \}/);
  });
});
