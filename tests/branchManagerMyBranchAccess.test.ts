// "Audit Branch Manager 'My Branch' access" (2026-09-23).
//
// Finding: /branch-manager/my-branch and /branch-manager/transactions guarded on "branches:view"
// — the ADMIN Branches module's permission — although they show only the assigned branch's own
// data through the same loader as the Branch Manager Dashboard (guarded on "dashboard:view"), and
// that loader enforces the role and the ONE assigned branch itself. The Branch Manager workspace
// deliberately never exposes the Branches module, and an account may have branches:view switched
// off, which locked the manager out of their own page. Minimal change: those two pages (and their
// nav tags) follow dashboard:view. Nothing about branch scoping, the Admin Branches pages, the
// role defaults, accounting or Daily Reports changed.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getEffectivePermissions } from "../lib/permissions";
import { getBranchAccess, getSingleAssignedBranch, canAccessBranch } from "../lib/branchAccess";
import { getBranchManagerDashboardData } from "../lib/branchManagerDashboard";
import { roleDefaultMap, ROLE_DEFAULTS } from "../lib/permissionTypes";
import { BRANCH_MANAGER_NAV } from "../components/layout/Sidebar";

let dbAvailable = false;
let dbSkipReason = "database not reachable";
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; dbAvailable = true; } catch (err) { dbSkipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { dbAvailable = false; dbSkipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; }
});
after(async () => { await prisma.$disconnect(); });

const root = path.join(__dirname, "..");
const read = (p: string) => fs.readFileSync(path.join(root, p), "utf8");
const code = (p: string) => read(p).split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*)/.test(l)).join("\n");
const uniq = () => `${Date.now()}${Math.floor(Math.random() * 1e6)}`;

type Fx = { branchIds: string[]; userIds: string[] };
async function makeBranch(f: Fx) { const b = await prisma.branch.create({ data: { name: `[test] mb ${uniq()}`, type: "branch" } }); f.branchIds.push(b.id); return b; }
async function makeUser(f: Fx, branchIds: string[], overrides: { module: string; action: string; allowed: boolean }[] = []) {
  const role = await prisma.role.upsert({ where: { key: "branch_manager" }, update: {}, create: { key: "branch_manager", name: "Branch Manager" } });
  const u = uniq();
  const user = await prisma.user.create({ data: { name: `[test] manager ${u}`, email: `test-${u}@example.invalid`, username: `test${u}`, passwordHash: "x", roleId: role.id, branches: { create: branchIds.map((branchId) => ({ branchId })) }, permissions: { create: overrides } } });
  f.userIds.push(user.id); return user;
}
async function cleanup(f: Fx) { await prisma.user.deleteMany({ where: { id: { in: f.userIds } } }); await prisma.branch.deleteMany({ where: { id: { in: f.branchIds } } }); }

// What requireBranchManagerPage(module, "view") decides, evaluated the way the guard does (its
// user/session part cannot run outside a request): permission → role → one assigned branch.
async function guardDecision(userId: string, module: "dashboard" | "branches") {
  const perms = await getEffectivePermissions(userId);
  const allowed = perms[module].view;
  const branch = allowed ? await getSingleAssignedBranch(userId, "branch_manager") : null;
  return { allowed, branch };
}

describe("the guard — before and after", () => {
  test("My Branch and Transactions now guard on dashboard:view (same data, same loader, same permission as the Branch Manager Dashboard); Dashboard unchanged (Daily Reports removed 2026-10-02)", () => {
    const guards = ["dashboard", "my-branch", "transactions", "expense", "expense/categories", "reports", "payments", "goods-settlement", "receive-goods"].map((p) => [p, code(`app/(app)/branch-manager/${p}/page.tsx`).match(/requireBranchManagerPage\("([a-z-]+)", "view"\)/)?.[1]]);
    // 2026-10-01: the three workflow pages compose the Admin Branches module's own workflows, so they
    // guard on branches:view like those Admin pages; Expense on expense-management:view; Report on reports:view.
    assert.deepEqual(guards, [["dashboard", "dashboard"], ["my-branch", "dashboard"], ["transactions", "dashboard"], ["expense", "expense-management"], ["expense/categories", "expense-management"], ["reports", "reports"], ["payments", "branches"], ["goods-settlement", "branches"], ["receive-goods", "branches"]]);
    assert.match(read("app/(app)/branch-manager/my-branch/page.tsx"), /getBranchManagerDashboardData\(userId, roleKey\)/, "My Branch reads the exact dashboard loader");
    const guard = read("lib/branchManagerAccess.ts");
    assert.match(guard, /checkPageAccess\(module, action\)[\s\S]*!== BRANCH_MANAGER_ROLE_KEY\) redirect\("\/dashboard"\)[\s\S]*getSingleAssignedBranch\(user\.id, user\.roleRef\?\.key\)/, "permission → role → one assigned branch, unchanged");
    for (const f of ["components/layout/Sidebar.tsx", "components/layout/MobileBottomNav.tsx"]) assert.doesNotMatch(code(f).slice(code(f).indexOf("BRANCH_MANAGER_")), /module: "branches"/, `${f}: workspace items never key off the Branches module`);
    assert.deepEqual(BRANCH_MANAGER_NAV.map((i) => i.module), ["dashboard", "expense-management", "reports", "dashboard"]);
  });
  test("the own-branch data pages (dashboard / my-branch / transactions / expense / reports) never depend on branches:view; the loader never did", () => {
    for (const p of ["dashboard", "my-branch", "transactions", "expense", "reports"]) assert.doesNotMatch(code(`app/(app)/branch-manager/${p}/page.tsx`), /"branches", "view"/, p);
    const loader = code("lib/branchManagerDashboard.ts");
    assert.doesNotMatch(loader, /hasPermission\(userId, "branches", "view"\)|requirePermission\(/);
    assert.match(loader, /getSingleAssignedBranch\(userId, roleKey\)[\s\S]*access\.allBranches \|\| !access\.branchIds\.includes\(branchRef\.id\)\) return null;/, "the loader itself re-asserts the assigned branch");
  });
});

describe("access outcomes on a real database", () => {
  test("branches:view ON (role default): My Branch allowed, own branch resolved", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const f: Fx = { branchIds: [], userIds: [] };
    try {
      const b = await makeBranch(f); const u = await makeUser(f, [b.id]);
      assert.equal(roleDefaultMap("branch_manager").branches.view, true);
      const d = await guardDecision(u.id, "dashboard");
      assert.equal(d.allowed, true); assert.equal(d.branch?.id, b.id);
      assert.equal((await getBranchManagerDashboardData(u.id, "branch_manager"))?.branch.id, b.id);
    } finally { await cleanup(f); }
  });
  test("branches:view OFF by per-user override: My Branch STILL allowed for their own branch (dashboard:view), while the Admin Branches module stays denied", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const f: Fx = { branchIds: [], userIds: [] };
    try {
      const b = await makeBranch(f); const u = await makeUser(f, [b.id], [{ module: "branches", action: "view", allowed: false }]);
      const perms = await getEffectivePermissions(u.id);
      assert.equal(perms.branches.view, false, "the account shape that was locked out");
      const mine = await guardDecision(u.id, "dashboard");
      assert.equal(mine.allowed, true); assert.equal(mine.branch?.id, b.id);
      assert.equal((await getBranchManagerDashboardData(u.id, "branch_manager"))?.branch.id, b.id, "same loader, same data as the dashboard");
      const adminBranches = await guardDecision(u.id, "branches");
      assert.equal(adminBranches.allowed, false, "/branches and /branches/accounts (checkPageAccess('branches','view')) remain Access Restricted");
    } finally { await cleanup(f); }
  });
  test("another branch is never reachable: the loader resolves only the assigned branch; a second assignment or no assignment yields no branch at all", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const f: Fx = { branchIds: [], userIds: [] };
    try {
      const mine = await makeBranch(f); const other = await makeBranch(f);
      const u = await makeUser(f, [mine.id]);
      const access = await getBranchAccess(u.id, "branch_manager");
      assert.equal(canAccessBranch(access, mine.id), true); assert.equal(canAccessBranch(access, other.id), false);
      const data = await getBranchManagerDashboardData(u.id, "branch_manager");
      assert.equal(data?.branch.id, mine.id); assert.notEqual(data?.branch.id, other.id);
      const two = await makeUser(f, [mine.id, other.id]); assert.equal(await getBranchManagerDashboardData(two.id, "branch_manager"), null);
      const none = await makeUser(f, []); assert.equal(await getBranchManagerDashboardData(none.id, "branch_manager"), null);
    } finally { await cleanup(f); }
  });
});

describe("nothing else moved", () => {
  test("Admin Branches pages still guard on branches:view; role defaults untouched; no new permission; Branch Manager sidebar has no Branches link", () => {
    assert.match(read("app/(app)/branches/page.tsx"), /checkPageAccess\("branches", "view"\)/);
    assert.match(read("app/(app)/branches/accounts/page.tsx"), /checkPageAccess\("branches", "view"\)/);
    assert.deepEqual([...(ROLE_DEFAULTS.branch_manager.branches ?? [])], ["view", "create"]);
    assert.deepEqual([...(ROLE_DEFAULTS.branch_manager["daily-reports"] ?? [])], ["view", "create", "edit"]);
    assert.doesNotMatch(read("lib/permissionTypes.ts"), /"my-branch"|myBranch/, "no new permission/module");
    const sb = read("components/layout/Sidebar.tsx");
    const bm = sb.slice(sb.indexOf("function BranchManagerSidebar"), sb.indexOf("export default function Sidebar"));
    assert.doesNotMatch(bm, /href: "\/branches|href="\/branches/, "the general Branches module is still not offered");
    assert.deepEqual(BRANCH_MANAGER_NAV.map((i) => i.href), ["/branch-manager/dashboard", "/branch-manager/expense", "/branch-manager/reports", "/branch-manager/my-branch"]);
  });
});
