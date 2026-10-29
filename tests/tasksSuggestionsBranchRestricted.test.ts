// 2026-10-29 audit — Tasks & Reminders crashed ("Something went wrong") for every branch-RESTRICTED user (e.g. a Branch Manager):
// getManagementSuggestions filtered the Branch model with branchWhere(access) = { branchId: { in } }, a column Branch does not have
// (the helper is for records WITH a branchId; the Branch model itself needs branchIdWhere = { id: { in } }) → PrismaClientValidationError.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import Module from "node:module";
import { prisma } from "../lib/db";

let token = "";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const M = Module as any; const orig = M._load;
M._load = function (request: string, ...rest: unknown[]) {
  if (request === "next/headers") return { cookies: async () => ({ get: (n: string) => (n === "faraj_session" && token ? { value: token } : undefined), set() {}, delete() {}, getAll: () => [] }), headers: async () => ({ get: () => null }) };
  if (request === "next/cache") return { revalidatePath() {}, revalidateTag() {}, unstable_cache: (f: unknown) => f };
  if (request === "next/navigation") return { redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); }, notFound: () => { throw new Error("NOT_FOUND"); } };
  return orig.call(this, request, ...rest);
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const A = () => require("../app/actions") as typeof import("../app/actions");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const access = () => require("../lib/branchAccess") as typeof import("../lib/branchAccess");

describe("getManagementSuggestions for a branch-restricted user", () => {
  let ok = false, why = "database not reachable"; const tag = `[test] tsb ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
  let userId = "", branchId = "";
  before(async () => {
    try { await prisma.$queryRaw`SELECT 1`; } catch (e) { why = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
    if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) { why = "not a local test database"; return; }
    const role = await prisma.role.findUniqueOrThrow({ where: { key: "branch_manager" } });
    branchId = (await prisma.branch.create({ data: { name: `${tag} B`, type: "branch" } as never })).id;
    userId = (await prisma.user.create({ data: { name: `${tag} u`, email: `${tag.replace(/[^a-z0-9]/gi, "")}@test.invalid`, passwordHash: "x", roleId: role.id, allBranches: false } as never })).id;
    await prisma.userBranch.create({ data: { userId, branchId } as never });
    token = `${tag}-tok`; await prisma.session.create({ data: { token, userId, expiresAt: new Date(Date.now() + 3_600_000) } });
    ok = true;
  });
  after(async () => {
    M._load = orig;
    if (userId) { await prisma.userPermission.deleteMany({ where: { userId } }); await prisma.session.deleteMany({ where: { userId } }); await prisma.userBranch.deleteMany({ where: { userId } }); await prisma.user.deleteMany({ where: { id: userId } }); }
    if (branchId) await prisma.branch.deleteMany({ where: { id: branchId } });
    await prisma.$disconnect();
  });
  test("does not throw, and only ever considers the user's own branch", async (t) => {
    if (!ok) return t.skip(why);
    const acc = await access().getBranchAccess(userId, "branch_manager");
    assert.equal(acc.allBranches, false);
    const items = await A().getManagementSuggestions(acc);
    assert.ok(Array.isArray(items));
    for (const i of items) assert.ok(!/\[test\]/.test(i.title) || i.title.includes(tag), "no other branch's name leaks into a restricted user's suggestions");
  });
  test("supplier balances are NOT suggested to a user who cannot view Suppliers; granting Suppliers:view brings the item back (when a supplier qualifies)", async (t) => {
    if (!ok) return t.skip(why);
    const acc = await access().getBranchAccess(userId, "branch_manager");
    const has = async () => (await A().getManagementSuggestions(acc)).some((i) => i.id === "supplier-balance");
    await prisma.userPermission.deleteMany({ where: { userId, module: "suppliers" } });
    await prisma.userPermission.create({ data: { userId, module: "suppliers", action: "view", allowed: false } });
    assert.equal(await has(), false, "no Suppliers access → no supplier suggestion");
    const { getSuppliersWithBalances } = await import("../lib/metrics");
    const qualifies = (await getSuppliersWithBalances()).some((s) => s.balanceCdf < -5_000_000 || s.balanceUsd < -2_000);
    await prisma.userPermission.update({ where: { userId_module_action: { userId, module: "suppliers", action: "view" } }, data: { allowed: true } });
    assert.equal(await has(), qualifies, "with Suppliers:view the item appears exactly when a supplier qualifies");
    await prisma.userPermission.deleteMany({ where: { userId, module: "suppliers" } });
  });
  test("source: the Branch model is filtered by id (branchIdWhere), never by a non-existent branchId column", () => {
    const src = fs.readFileSync(path.join(__dirname, "../app/actions.ts"), "utf8");
    assert.match(src, /const accessibleBranches = await prisma\.branch\.findMany\(\{\s+where: \{ type: "branch", active: true, \.\.\.branchIdWhere\(access\) \},/);
  });
});
