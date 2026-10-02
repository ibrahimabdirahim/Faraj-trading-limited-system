// "Audit and fix Dashboard feature permissions — branch manager" (2026-09-23).
//
// What the audit found: every Dashboard ACTION was already guarded server-side by its own module
// permission (branches:view/edit, reports:view, audit-log:view, tasks:view) and the Dashboard has
// no export/print surface at all — so dashboard:create/edit/delete/approve/export/print are unused
// by design. The real gap was BRANCH SCOPE: the Dashboard called the company-wide loaders
// (getDashboardOverview(), getBranchComparison(from,to), getAllTimeBranchPerformance(),
// getCashCollectedInRange, getMissingReportsSummary, getCompanyExpenseBreakdown) with no
// restriction, so a branch manager with branches:view + finance:view saw every branch's balance,
// revenue, cash collected and expenses on the Dashboard — figures the /branches, /reports-daily
// and /finance/expenses pages correctly hide from them. Fixed by threading the caller's
// getBranchAccess scope through those loaders (additive optional params), on the server-rendered
// page AND the /api/dashboard-data refetch route.
//
// Server actions / the API route need a session (cookies) — not callable from a plain test (see
// dailyReportLinkedPaymentConsistency.test.ts's header). Permission semantics are tested through
// the pure mergeEffectivePermissions/roleDefaultMap the guards read; guards themselves are proven
// by source inspection; branch scoping is proven against a real database.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { roleDefaultMap, ACTIONS, MODULES } from "../lib/permissionTypes";
import { mergeEffectivePermissions } from "../lib/permissions";
import { getDashboardFilteredData } from "../lib/dashboardData";
import { getDashboardOverview } from "../lib/dashboardOverview";
import { getAllTimeBranchPerformance, getSubmittedTodayCount, getActiveBranchCount, getCashCollectedInRange, startOfToday } from "../lib/metrics";
import { getCompanyExpenseBreakdown } from "../lib/expenses";
import { canAccessBranch } from "../lib/branchAccess";
import { getConfiguredTimezone } from "../lib/timezone";

let dbAvailable = false;
let dbSkipReason = "database not reachable";
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; dbAvailable = true; } catch (err) { dbSkipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { dbAvailable = false; dbSkipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; }
});
after(async () => { await prisma.$disconnect(); });

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const uniq = () => `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const bm = roleDefaultMap("branch_manager");

describe("§6: the branch manager permission matrix (role default — the screen's checkboxes)", () => {
  test("Dashboard: view only; no create/edit/delete/approve/export/print", () => {
    assert.deepEqual(bm.dashboard, { view: true, create: false, edit: false, delete: false, approve: false, export: false, print: false });
  });
  test("the underlying modules a Dashboard feature can depend on", () => {
    assert.equal(bm.branches.view, true); assert.equal(bm.branches.edit, false); assert.equal(bm.branches.approve, false);
    assert.equal(bm.finance.view, true); assert.equal(bm.reports.view, true); assert.equal(bm["expense-management"].view, true);
    assert.equal(bm["audit-log"]?.view ?? false, false, "no audit-log:view → no Recent Activity feed");
    assert.equal(bm.suppliers?.view ?? false, false, "no suppliers:view → no supplier/declarer/transport rows");
  });
});

describe("§2-§5, §9: every Dashboard feature maps to an existing module permission — none to an unused dashboard sub-permission", () => {
  test("the Dashboard has NO export or print surface, so dashboard:export/print are unused by design (nothing to bypass)", () => {
    const dir = path.join(__dirname, "..", "components/dashboard");
    for (const f of fs.readdirSync(dir)) {
      const src = fs.readFileSync(path.join(dir, f), "utf8");
      assert.doesNotMatch(src, /ExportToolbar|window\.print\(|\/api\/export|\/print\//, `${f} has no export/print`);
    }
    const walk = (d: string): string[] => fs.readdirSync(path.join(__dirname, "..", d), { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(`${d}/${e.name}`) : /\.(ts|tsx)$/.test(e.name) ? [`${d}/${e.name}`] : []);
    const all = ["lib", "app", "components"].flatMap(walk);
    const usesDashboardAction = all.filter((f) => /"dashboard",\s*"(create|edit|delete|approve|export|print)"/.test(read(f)));
    assert.deepEqual(usesDashboardAction, [], "no code path requires a Dashboard sub-permission other than view");
  });
  test("page + API guard on dashboard:view; every server action reachable from a Dashboard widget guards its OWN module permission (and branch access where it reads one branch)", () => {
    assert.match(read("app/(app)/dashboard/page.tsx"), /checkPageAccess\("dashboard", "view"\)/);
    assert.match(read("app/api/dashboard-data/route.ts"), /hasPermission\(user\.id, "dashboard", "view"\)/);
    const actions = read("app/actions.ts");
    const body = (fn: string) => { const s = actions.indexOf(`export async function ${fn}(`); assert.ok(s > 0, fn); return actions.slice(s, actions.indexOf("\nexport ", s + 10)); };
    assert.match(body("getBranchDetail"), /requirePermission\("branches", "view"\)[\s\S]*canAccessBranch\(access, branchId\)/, "Branch drill-down: branches:view + own-branch check");
    assert.match(body("updateBranchNotes"), /requirePermission\("branches", "edit"\)/, "Save note: branches:edit (EDIT, not dashboard)");
    assert.match(body("getCashFlowChartDataAction"), /requirePermission\("reports", "view"\)/, "Cash Flow chart: reports:view");
    assert.match(body("dismissAttentionItem"), /requirePermission\("tasks", "view"\)/);
    // Widgets gated in the page by their module's view, never by dashboard alone.
    const page = read("app/(app)/dashboard/page.tsx");
    for (const m of ["suppliers", "branches", "customers", "inventory", "audit-log", "expense-management"]) assert.match(page, new RegExp(`hasPermission\\(user\\.id, "${m}", "view"\\)`), `${m}:view resolved on the page`);
    assert.match(page, /\{canAuditLog && \(/, "Recent Activity only renders with audit-log:view");
    assert.match(read("lib/dashboardData.ts"), /hasPermission\(userId, "finance", "view"\)[\s\S]*hasPermission\(userId, "expense-management", "view"\)/, "finance/expense figures are masked server-side, not just hidden");
  });
  test("§10: every Dashboard link destination performs its own server-side page guard", () => {
    const guards: Record<string, string> = {
      "app/(app)/reports/operations/page.tsx": "reports", "app/(app)/finance/expenses/page.tsx": "expense-management",
      "app/(app)/audit-log/page.tsx": "audit-log", "app/(app)/suppliers/page.tsx": "suppliers", "app/(app)/products/page.tsx": "products",
      "app/(app)/reports/inventory/page.tsx": "reports", "app/(app)/reports/page.tsx": "reports", "app/(app)/customers/sales/page.tsx": "customers",
      "app/(app)/customers/payments/page.tsx": "customers", "app/(app)/finance/page.tsx": "finance",
    };
    for (const [f, m] of Object.entries(guards)) assert.match(read(f), new RegExp(`checkPageAccess\\("${m}"`), `${f} guards ${m}`);
  });
});

describe("§12 (2-7, 11, 12): the permission decision the guards read — role defaults + per-user overrides", () => {
  test("branch manager: every non-view action is false on dashboard; on branches only CREATE is granted (2026-10-01 Make Payment / Goods Settlement) — edit/delete/approve/export/print stay false", () => {
    const eff = mergeEffectivePermissions("branch_manager", []);
    for (const a of ["create", "edit", "delete", "approve", "export", "print"] as const) assert.equal(eff.dashboard[a], false, `dashboard:${a}`);
    assert.equal(eff.branches.create, true, "branches:create — the existing create actions still re-check the user's own branch");
    for (const a of ["edit", "delete", "approve", "export", "print"] as const) {
      assert.equal(eff.branches[a], false, `branches:${a} — Save note / approvals are rejected server-side`);
    }
    assert.equal(eff.dashboard.view, true, "with Dashboard VIEW the page renders");
  });
  test("a per-user override is respected — grant wins, revoke wins, untouched cells inherit the role", () => {
    const eff = mergeEffectivePermissions("branch_manager", [{ module: "branches", action: "edit", allowed: true }, { module: "dashboard", action: "view", allowed: false }]);
    assert.equal(eff.branches.edit, true); assert.equal(eff.dashboard.view, false); assert.equal(eff.branches.view, true);
    const junk = mergeEffectivePermissions("branch_manager", [{ module: "not-a-module", action: "view", allowed: true }]);
    assert.deepEqual(junk, mergeEffectivePermissions("branch_manager", []), "an unknown module/action override is ignored, never widens access");
  });
  test("admin / super-admin keep full access; an unknown role gets nothing", () => {
    for (const r of ["super_admin", "general_admin", "it_admin"] as const) for (const m of MODULES) for (const a of ACTIONS) assert.equal(mergeEffectivePermissions(r, [])[m][a], true, `${r} ${m}:${a}`);
    for (const m of MODULES) for (const a of ACTIONS) assert.equal(mergeEffectivePermissions(undefined, [])[m][a], false);
  });
});

describe("§11 / §12 (1, 8, 9, 10): branch scope — the Dashboard shows a branch manager ONLY their own branches (real database)", () => {
  test("filtered section, overview, top branches, counts, cash collected and company expenses are all narrowed to the caller's branches; an admin (allBranches) still sees both", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const mine = await prisma.branch.create({ data: { name: `[test] mine ${uniq()}`, type: "branch" } });
    const other = await prisma.branch.create({ data: { name: `[test] other ${uniq()}`, type: "branch" } });
    const category = await prisma.expenseCategory.findFirst();
    const expenseIds: string[] = [];
    try {
      const today = startOfToday(await getConfiguredTimezone());
      for (const [b, cash, dispatched] of [[mine, 1_000_000, 3_000_000], [other, 5_000_000, 9_000_000]] as const) {
        await prisma.dailyReport.create({ data: { branchId: b.id, date: today, cashCdf: cash, cashUsd: 0, status: "approved" } });
        await prisma.branchGoodsDispatch.create({ data: { branchId: b.id, date: today, totalValue: dispatched, currency: "CDF", status: "approved", exchangeRate: null } });
        if (category) expenseIds.push((await prisma.companyExpense.create({ data: { date: today, categoryId: category.id, description: "[test] dash scope", currency: "CDF", amount: b.id === mine.id ? 111 : 999, status: "approved", branchId: b.id } })).id);
      }
      const from = today, to = new Date(today.getTime() + 24 * 60 * 60 * 1000);
      const restricted = { allBranches: false as const, branchIds: [mine.id] };
      const admin = { allBranches: true as const };

      const data = await getDashboardFilteredData("test-user", from, to, "Today", restricted);
      assert.deepEqual(data.branchComparison.map((r) => r.id), [mine.id], "Branch Cash Collection chart: only my branch");
      assert.ok(!data.branchComparison.some((r) => r.id === other.id), "the other branch never appears");
      const overview = await getDashboardOverview([mine.id]);
      assert.equal(overview.branches.cdf, 3_000_000, "Branch Outstanding KPI / Financial Position: my branch only (3,000,000 dispatched), not 12,000,000");
      const top = await getAllTimeBranchPerformance([mine.id]);
      assert.deepEqual(top.map((r) => r.id), [mine.id], "Top Performing Branches: my branch only");
      assert.equal(await getSubmittedTodayCount([mine.id]), 1); assert.equal(await getActiveBranchCount([mine.id]), 1);
      assert.deepEqual(await getCashCollectedInRange(from, to, [mine.id]), { cashCdf: 1_000_000, cashUsd: 0 }, "Cash Collected KPI: my branch's 1,000,000, not 6,000,000");
      if (category) assert.equal((await getCompanyExpenseBreakdown(from, to, [mine.id])).totalCdf, 111, "Total Expenses KPI: my branch's expenses only");

      const adminData = await getDashboardFilteredData("test-user", from, to, "Today", admin);
      for (const id of [mine.id, other.id]) assert.ok(adminData.branchComparison.some((r) => r.id === id), "admin tier sees both");
      assert.equal(canAccessBranch(restricted, other.id), false, "the drill-down guard (getBranchDetail) rejects the other branch for this user");
      assert.equal(canAccessBranch(restricted, mine.id), true);
    } finally {
      await prisma.companyExpense.deleteMany({ where: { id: { in: expenseIds } } });
      for (const b of [mine, other]) {
        await prisma.branchGoodsDispatch.deleteMany({ where: { branchId: b.id } });
        await prisma.dailyReport.deleteMany({ where: { branchId: b.id } });
        await prisma.branch.delete({ where: { id: b.id } });
      }
    }
  });
  test("source: the page resolves getBranchAccess once and passes it to every branch-owned loader; the API route does the same, so a direct request cannot widen the scope", () => {
    const page = read("app/(app)/dashboard/page.tsx");
    assert.match(page, /const access = await getBranchAccess\(user\.id, user\.roleRef\?\.key\);\n\s+const branchIds = access\.allBranches \? undefined : access\.branchIds;/);
    for (const call of ["getDashboardOverview(branchIds)", "getAllTimeBranchPerformance(branchIds)", "getDashboardFilteredData(userId, from, to, label, branchAccess)"]) assert.ok(page.includes(call), call);
    assert.match(read("app/api/dashboard-data/route.ts"), /const access = await getBranchAccess\(user\.id, user\.roleRef\?\.key\);\n\s+const data = await getDashboardFilteredData\(user\.id, from, to, label, access\);/);
    const loader = read("lib/dashboardData.ts");
    for (const call of ["getBranchComparison(from, to, restrict)", "getCashCollectedInRange(from, to, restrict)", "getMissingReportsSummary(from, to, undefined, restrict)", "getCompanyExpenseBreakdown(from, to, restrict)", "getCompanyExpenseSeries(restrict)", "getCashCollectedSeries(restrict)"]) assert.ok(loader.includes(call), call);
  });
});
