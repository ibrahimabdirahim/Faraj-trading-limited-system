// Branch Manager Dashboard (2026-09-23) — /branch-manager/dashboard.
//
// Proves, against a real database, that every figure the dashboard shows is the SAME number the
// canonical loaders already produce (foldBranchGoodsBalance via getBranchesWithGoodsBalances,
// getAvailableCash, getBranchStockRowsForBranches, getAllTimeBranchPerformance), that the branch is
// always the authenticated user's own assignment (never a client id), that another branch's rows
// never leak into the feed, that reporting-only Branch Expenses are listed but never counted, and
// — by source inspection, since pages/server actions need a session — that the route, redirects
// and Quick Actions are guarded server-side.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getBranchManagerDashboardData, getBranchTransactionsFeed, getBranchDailyReportRows, BRANCH_TRANSACTION_KINDS } from "../lib/branchManagerDashboard";
import { getBranchGoodsBalanceOnly, getBranchesWithGoodsBalances, getAvailableCash, getAllTimeBranchPerformance, foldBranchGoodsBalance, startOfToday } from "../lib/metrics";
import { getBranchStockRowsForBranches } from "../lib/distribution";
import { getConfiguredTimezone } from "../lib/timezone";
import { roleDefaultMap, ROLE_DEFAULTS, ADMIN_TIER_ROLE_KEYS, type RoleKey } from "../lib/permissionTypes";
import { storedOpeningBalanceSign } from "../lib/accountSigns";
import { reportNumber, branchExpenseNumber, branchPaymentNumber } from "../lib/format";
import { matchesRoute, BRANCH_MANAGER_NAV } from "../components/layout/Sidebar";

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
const D = (s: string) => new Date(s);
const near = (a: number, b: number, msg: string) => assert.ok(Math.abs(a - b) < 0.005, `${msg}: ${a} vs ${b}`);

type Fx = { branchIds: string[]; userIds: string[]; productIds: string[] };
async function makeBranch(f: Fx, name: string, type: "branch" | "warehouse" = "branch") {
  const b = await prisma.branch.create({ data: { name: `[test] ${name} ${uniq()}`, type } });
  f.branchIds.push(b.id); return b;
}
async function makeUser(f: Fx, roleKey: string, branchIds: string[], allBranches = false) {
  const role = await prisma.role.upsert({ where: { key: roleKey }, update: {}, create: { key: roleKey, name: roleKey } });
  const u = uniq();
  const user = await prisma.user.create({ data: { name: `[test] manager ${u}`, email: `test-${u}@example.invalid`, username: `test${u}`, passwordHash: "x", roleId: role.id, allBranches, branches: { create: branchIds.map((branchId) => ({ branchId })) } } });
  f.userIds.push(user.id); return user;
}
async function cleanup(f: Fx) {
  const ids = f.branchIds;
  await prisma.branchExpense.deleteMany({ where: { report: { branchId: { in: ids } } } });
  await prisma.dailyReport.deleteMany({ where: { branchId: { in: ids } } });
  await prisma.branchToBranchPayment.deleteMany({ where: { OR: [{ fromBranchId: { in: ids } }, { toBranchId: { in: ids } }] } });
  await prisma.branchGoodsSettlement.deleteMany({ where: { branchId: { in: ids } } });
  await prisma.branchCashGiven.deleteMany({ where: { branchId: { in: ids } } });
  await prisma.branchPayment.deleteMany({ where: { branchId: { in: ids } } });
  await prisma.branchGoodsDispatchLine.deleteMany({ where: { dispatch: { branchId: { in: ids } } } });
  await prisma.branchGoodsDispatch.deleteMany({ where: { branchId: { in: ids } } });
  await prisma.branchGoodsOpeningBalance.deleteMany({ where: { branchId: { in: ids } } });
  await prisma.user.deleteMany({ where: { id: { in: f.userIds } } });
  await prisma.product.deleteMany({ where: { id: { in: f.productIds } } });
  await prisma.branch.deleteMany({ where: { id: { in: ids } } });
}
// A branch with every kind of transaction the fold knows about — mirrors branchTransactionConnectionAudit.
async function seedBranch(f: Fx, b: { id: string }, warehouseId: string, other: { id: string }) {
  await prisma.branchGoodsOpeningBalance.create({ data: { branchId: b.id, amountCdf: storedOpeningBalanceSign() * 10_000_000, amountUsd: 0, effectiveDate: D("2026-09-01"), convention: "legacy" } });
  const product = await prisma.product.create({ data: { name: `[test] product ${uniq()}`, unit: "Unit", baseCost: 1000, currency: "CDF", status: "Active" } });
  f.productIds.push(product.id);
  await prisma.branchGoodsDispatch.create({ data: { branchId: b.id, warehouseId, date: D("2026-09-05"), totalValue: 2_000_000, currency: "CDF", status: "approved", exchangeRate: null, lines: { create: [{ productId: product.id, productName: product.name, quantity: 40, unitPrice: 50_000, lineTotal: 2_000_000 }] } } });
  await prisma.branchCashGiven.create({ data: { branchId: b.id, date: D("2026-09-06"), amountCdf: 500_000, amountUsd: 0, exchangeRate: null } });
  await prisma.branchPayment.create({ data: { branchId: b.id, date: D("2026-09-07"), amountCdf: 1_000_000, amountUsd: 0, settlementDirection: "both", flowDirection: "branch_to_us", exchangeRate: null, status: "approved", locked: true } });
  await prisma.branchGoodsSettlement.create({ data: { branchId: b.id, date: D("2026-09-08"), amountCdf: 300_000, amountUsd: 0, totalValue: 300_000, currency: "CDF", status: "approved", exchangeRate: null } });
  await prisma.branchToBranchPayment.create({ data: { fromBranchId: b.id, toBranchId: other.id, date: D("2026-09-09"), amountCdf: 200_000, amountUsd: 0, exchangeRate: 2850, method: "Cash", referenceNumber: "", status: "approved", locked: true } });
  await prisma.branchToBranchPayment.create({ data: { fromBranchId: other.id, toBranchId: b.id, date: D("2026-09-10"), amountCdf: 150_000, amountUsd: 0, exchangeRate: 2850, method: "Cash", referenceNumber: "", status: "approved", locked: true } });
}

describe("§1 the branch is the authenticated user's own assignment — never a client-supplied id", () => {
  test("no assigned branch → null (page shows the 'No branch assigned' state, never another branch)", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const f: Fx = { branchIds: [], userIds: [], productIds: [] };
    try {
      const u = await makeUser(f, "branch_manager", []);
      assert.equal(await getBranchManagerDashboardData(u.id, "branch_manager"), null);
    } finally { await cleanup(f); }
  });
  test("two assigned branches → null (no silent 'first branch' guess); admin-tier (all branches) → null", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const f: Fx = { branchIds: [], userIds: [], productIds: [] };
    try {
      const b1 = await makeBranch(f, "A"); const b2 = await makeBranch(f, "B");
      const two = await makeUser(f, "branch_manager", [b1.id, b2.id]);
      assert.equal(await getBranchManagerDashboardData(two.id, "branch_manager"), null);
      const admin = await makeUser(f, "general_admin", [b1.id]);
      assert.equal(await getBranchManagerDashboardData(admin.id, "general_admin"), null);
      const all = await makeUser(f, "branch_manager", [b1.id], true);
      assert.equal(await getBranchManagerDashboardData(all.id, "branch_manager"), null, "allBranches flag → not a single-branch user");
    } finally { await cleanup(f); }
  });
  test("the page never reads a branch id from the URL/searchParams/cookies/localStorage", () => {
    const page = read("app/(app)/branch-manager/dashboard/page.tsx");
    const loader = read("lib/branchManagerDashboard.ts");
    assert.doesNotMatch(page, /searchParams|localStorage|branchId=|params\./);
    assert.doesNotMatch(loader, /searchParams|localStorage|headers\(|cookies\(/);
    assert.match(loader, /getSingleAssignedBranch\(userId, roleKey\)/, "branch comes from the user's own UserBranch assignment");
    assert.match(loader, /access\.allBranches \|\| !access\.branchIds\.includes\(branchRef\.id\)/, "and is re-asserted against getBranchAccess");
    assert.match(page, /getBranchManagerDashboardData\(userId, roleKey\)/);
    assert.match(page, /userId=\{user\.id\} roleKey=\{user\.roleRef\?\.key\}/, "userId/roleKey come from the guard's authenticated user");
    // Every /branch-manager/* page runs the ONE guard: auth + module permission → role → own branch.
    const guard = read("lib/branchManagerAccess.ts");
    assert.match(guard, /checkPageAccess\(module, action\)/); assert.match(guard, /!== BRANCH_MANAGER_ROLE_KEY\) redirect\("\/dashboard"\)/); assert.match(guard, /getSingleAssignedBranch\(user\.id, user\.roleRef\?\.key\)/);
    for (const [pg, mod] of [["dashboard", "dashboard"], ["my-branch", "dashboard"], ["daily-reports", "daily-reports"], ["transactions", "dashboard"]] as const) {
      const src = read(`app/(app)/branch-manager/${pg}/page.tsx`);
      assert.match(src, new RegExp(`requireBranchManagerPage\\("${mod}", "view"\\)`), `${pg} guards ${mod}:view`);
      assert.match(src, /if \(!allowed\) return <AccessDenied/, `${pg} renders AccessDenied when unauthorized`);
      assert.doesNotMatch(src, /localStorage|cookies\(|\?branchId|sp\.branchId|searchParams\.branchId|params\.branchId/, `${pg} never takes a branch id from the client`);
    }
  });
});

describe("§2 KPIs equal the canonical loaders exactly", () => {
  test("Outstanding Balance = getBranchGoodsBalanceOnly = foldBranchGoodsBalance (opening + dispatch + give cash − payment − settlement − B2B out + B2B in)", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const f: Fx = { branchIds: [], userIds: [], productIds: [] };
    try {
      const wh = await makeBranch(f, "wh", "warehouse"); const other = await makeBranch(f, "other"); const b = await makeBranch(f, "mine");
      await seedBranch(f, b, wh.id, other);
      const u = await makeUser(f, "branch_manager", [b.id]);
      const data = (await getBranchManagerDashboardData(u.id, "branch_manager"))!;
      assert.ok(data.kpis.ok); assert.equal(data.branch.id, b.id);
      const canonical = await getBranchGoodsBalanceOnly(b.id);
      near(data.kpis.data.balanceCdf, canonical.balanceCdf, "balanceCdf"); near(data.kpis.data.balanceUsd, canonical.balanceUsd, "balanceUsd");
      // and the fold itself, from raw rows — so a future loader change can't drift from the formula
      const [disp, pay, opening, settle, given, tOut, tIn] = await Promise.all([
        prisma.branchGoodsDispatch.findMany({ where: { branchId: b.id } }), prisma.branchPayment.findMany({ where: { branchId: b.id } }),
        prisma.branchGoodsOpeningBalance.findFirst({ where: { branchId: b.id } }), prisma.branchGoodsSettlement.findMany({ where: { branchId: b.id } }),
        prisma.branchCashGiven.findMany({ where: { branchId: b.id } }), prisma.branchToBranchPayment.findMany({ where: { fromBranchId: b.id } }), prisma.branchToBranchPayment.findMany({ where: { toBranchId: b.id } }),
      ]);
      const fold = foldBranchGoodsBalance(disp, pay, opening, settle, given, tOut, tIn);
      near(data.kpis.data.balanceCdf, fold.balanceCdf, "fold balanceCdf");
      assert.notEqual(fold.balanceCdf, 0, "fixture produced a real, non-zero balance");
    } finally { await cleanup(f); }
  });
  test("Available Cash = getAvailableCash() (the canonical getCashLedger → getCashAtHand chain) when the user has finance:view", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const f: Fx = { branchIds: [], userIds: [], productIds: [] };
    try {
      const b = await makeBranch(f, "mine"); const u = await makeUser(f, "branch_manager", [b.id]);
      assert.equal(roleDefaultMap("branch_manager").finance.view, true);
      const data = (await getBranchManagerDashboardData(u.id, "branch_manager"))!;
      assert.ok(data.kpis.ok); assert.ok(data.kpis.data.availableCash, "cash is shown for finance:view");
      const cash = await getAvailableCash();
      near(data.kpis.data.availableCash!.cdf, cash.cdf, "cdf"); near(data.kpis.data.availableCash!.usd, cash.usd, "usd");
      assert.equal(data.permissions.viewFinance, true);
    } finally { await cleanup(f); }
  });
  test("without finance:view the cash KPI is null (masked) — never a fabricated 0", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const noFinance = (Object.keys(ROLE_DEFAULTS) as RoleKey[]).find((k) => !ADMIN_TIER_ROLE_KEYS.includes(k) && !roleDefaultMap(k).finance.view);
    if (!noFinance) return t.skip("no non-admin role without finance:view");
    const f: Fx = { branchIds: [], userIds: [], productIds: [] };
    try {
      const b = await makeBranch(f, "mine"); const u = await makeUser(f, noFinance, [b.id]);
      const data = (await getBranchManagerDashboardData(u.id, noFinance))!;
      assert.ok(data.kpis.ok); assert.equal(data.kpis.data.availableCash, null); assert.equal(data.permissions.viewFinance, false);
      assert.match(read("components/branch-manager/BranchKpiRow.tsx"), /Requires Finance access/);
    } finally { await cleanup(f); }
  });
  test("Goods on Hand = Σ quantity and Σ stockValue of getBranchStockRowsForBranches — the Admin overview's own stock source", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const f: Fx = { branchIds: [], userIds: [], productIds: [] };
    try {
      const wh = await makeBranch(f, "wh", "warehouse"); const other = await makeBranch(f, "other"); const b = await makeBranch(f, "mine");
      await seedBranch(f, b, wh.id, other);
      const u = await makeUser(f, "branch_manager", [b.id]);
      const data = (await getBranchManagerDashboardData(u.id, "branch_manager"))!;
      assert.ok(data.kpis.ok);
      const rows = (await getBranchStockRowsForBranches([b.id])).get(b.id)!;
      assert.equal(data.kpis.data.goodsUnits, rows.reduce((a, r) => a + r.quantity, 0));
      assert.equal(data.kpis.data.goodsUnits, 40, "the 40 dispatched units are on hand");
      near(data.kpis.data.stockValueCdf, rows.reduce((a, r) => a + r.stockValueCdf, 0), "stockValueCdf");
      near(data.kpis.data.stockValueUsd, rows.reduce((a, r) => a + r.stockValueUsd, 0), "stockValueUsd");
    } finally { await cleanup(f); }
  });
  test("Your Branch Rank = this branch's `rank` in getAllTimeBranchPerformance() — the Admin 'Top Performing Branches' source, same period label", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const f: Fx = { branchIds: [], userIds: [], productIds: [] };
    try {
      const wh = await makeBranch(f, "wh", "warehouse"); const other = await makeBranch(f, "other"); const b = await makeBranch(f, "mine");
      await seedBranch(f, b, wh.id, other);
      const u = await makeUser(f, "branch_manager", [b.id]);
      const data = (await getBranchManagerDashboardData(u.id, "branch_manager"))!;
      assert.ok(data.rank.ok); assert.ok(data.rank.data, "ranked");
      const rows = await getAllTimeBranchPerformance();
      const mine = rows.find((r) => r.id === b.id)!;
      assert.equal(data.rank.data.rank, mine.rank); assert.equal(data.rank.data.total, rows.length); assert.equal(data.rank.data.period, "All-time");
      assert.match(read("app/(app)/dashboard/page.tsx"), /getAllTimeBranchPerformance\(/, "same function the Admin Dashboard renders");
      // Only the position leaves the loader — no other branch's revenue/name is exposed.
      assert.deepEqual(Object.keys(data.rank.data).sort(), ["period", "rank", "total"]);
    } finally { await cleanup(f); }
  });
});

describe("§3 Latest Daily Report, Branch Performance, feeds", () => {
  test("Latest Daily Report: null with no report (empty state, no fake row); else the newest by business date with its own cash, its reporting-only expenses and reportNumber()", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const f: Fx = { branchIds: [], userIds: [], productIds: [] };
    try {
      const b = await makeBranch(f, "mine"); const u = await makeUser(f, "branch_manager", [b.id]);
      let data = (await getBranchManagerDashboardData(u.id, "branch_manager"))!;
      assert.ok(data.latestReport.ok); assert.equal(data.latestReport.data, null);
      assert.match(read("components/branch-manager/LatestDailyReportCard.tsx"), /No daily report submitted/);
      await prisma.dailyReport.create({ data: { branchId: b.id, date: D("2026-09-10"), cashCdf: 700_000, cashUsd: 0, status: "approved", createdById: u.id, expenses: { create: [{ category: "Transport", description: "Fuel", amount: 50_000, currency: "CDF" }] } } });
      await prisma.dailyReport.create({ data: { branchId: b.id, date: D("2026-09-12"), cashCdf: 900_000, cashUsd: 20, status: "pending", createdById: u.id, expenses: { create: [{ category: "Transport", description: "Fuel", amount: 30_000, currency: "CDF" }, { category: "Other", description: "Misc", amount: 5, currency: "USD" }] } } });
      data = (await getBranchManagerDashboardData(u.id, "branch_manager"))!;
      assert.ok(data.latestReport.ok && data.latestReport.data);
      const r = data.latestReport.data;
      assert.equal(r.date, "2026-09-12"); assert.equal(r.status, "pending"); assert.equal(r.cashCdf, 900_000); assert.equal(r.cashUsd, 20);
      assert.equal(r.expensesCdf, 30_000); assert.equal(r.expensesUsd, 5); assert.equal(r.number, reportNumber(b.name, D("2026-09-12")));
      assert.equal(r.submittedBy, u.name);
    } finally { await cleanup(f); }
  });
  test("Branch Performance (this month) = getBranchesWithGoodsBalances(range) paid/given/dispatched/settled — settledCdf now exposed straight from the fold", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const f: Fx = { branchIds: [], userIds: [], productIds: [] };
    try {
      const b = await makeBranch(f, "mine"); const u = await makeUser(f, "branch_manager", [b.id]);
      const tz = await getConfiguredTimezone(); const today = startOfToday(tz);
      const inMonth = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1, 12));
      await prisma.branchPayment.create({ data: { branchId: b.id, date: inMonth, amountCdf: 123_000, amountUsd: 0, settlementDirection: "both", flowDirection: "branch_to_us", exchangeRate: null, status: "approved", locked: true } });
      await prisma.branchGoodsSettlement.create({ data: { branchId: b.id, date: inMonth, amountCdf: 45_000, amountUsd: 0, totalValue: 45_000, currency: "CDF", status: "approved", exchangeRate: null } });
      await prisma.branchCashGiven.create({ data: { branchId: b.id, date: inMonth, amountCdf: 6_000, amountUsd: 0, exchangeRate: null } });
      await prisma.branchGoodsDispatch.create({ data: { branchId: b.id, date: inMonth, totalValue: 78_000, currency: "CDF", status: "approved", exchangeRate: null } });
      // Last year's rows must not enter "this month".
      await prisma.branchPayment.create({ data: { branchId: b.id, date: D("2025-01-15"), amountCdf: 999_999, amountUsd: 0, settlementDirection: "both", flowDirection: "branch_to_us", exchangeRate: null, status: "approved", locked: true } });
      const data = (await getBranchManagerDashboardData(u.id, "branch_manager"))!;
      assert.ok(data.performance.ok);
      const from = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1)); const to = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 1));
      const [canon] = await getBranchesWithGoodsBalances([b.id], { from, to }, true);
      assert.deepEqual({ p: data.performance.data.paidCdf, g: data.performance.data.givenCdf, d: data.performance.data.dispatchedCdf, s: data.performance.data.settledCdf }, { p: canon.paidCdf, g: canon.givenCdf, d: canon.dispatchedCdf, s: canon.settledCdf });
      assert.deepEqual({ p: canon.paidCdf, g: canon.givenCdf, d: canon.dispatchedCdf, s: canon.settledCdf }, { p: 123_000, g: 6_000, d: 78_000, s: 45_000 });
      const [allTime] = await getBranchesWithGoodsBalances([b.id], undefined, true);
      assert.equal(allTime.paidCdf, 123_000 + 999_999); assert.equal(allTime.settledCdf, 45_000, "settledCdf on BranchGoodsBalance is the fold's own figure");
    } finally { await cleanup(f); }
  });
  test("Recent Transactions: only MY branch's rows, all seven kinds, real reference numbers, newest business date first, at most 10; Latest Activity ⊆ feed, ≤5", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const f: Fx = { branchIds: [], userIds: [], productIds: [] };
    try {
      const wh = await makeBranch(f, "wh", "warehouse"); const other = await makeBranch(f, "other"); const b = await makeBranch(f, "mine");
      await seedBranch(f, b, wh.id, other);
      const report = await prisma.dailyReport.create({ data: { branchId: b.id, date: D("2026-09-11"), cashCdf: 0, cashUsd: 0, status: "approved", expenses: { create: [{ category: "Transport", description: "Fuel", amount: 50_000, currency: "CDF" }] } }, include: { expenses: true } });
      // Other branch's own records — must never appear.
      const otherPay = await prisma.branchPayment.create({ data: { branchId: other.id, date: D("2026-09-20"), amountCdf: 5_000_000, amountUsd: 0, settlementDirection: "both", flowDirection: "branch_to_us", exchangeRate: null, status: "approved", locked: true } });
      await prisma.dailyReport.create({ data: { branchId: other.id, date: D("2026-09-21"), cashCdf: 1, cashUsd: 0, status: "approved" } });
      const u = await makeUser(f, "branch_manager", [b.id]);
      const data = (await getBranchManagerDashboardData(u.id, "branch_manager"))!;
      assert.ok(data.transactions.ok); const rows = data.transactions.data;
      assert.ok(rows.length <= 10 && rows.length >= 8, `rows=${rows.length}`);
      assert.ok(!rows.some((r) => r.id === otherPay.id), "other branch's payment absent");
      assert.ok(!rows.some((r) => r.kind === "Daily Report" && r.date === "2026-09-21"), "other branch's report absent");
      const kinds = new Set(rows.map((r) => r.kind));
      for (const k of ["Branch Payment", "Goods Dispatch", "Give Cash", "Goods Settlement", "Branch Expense", "Branch-to-Branch Payment", "Daily Report"]) assert.ok(kinds.has(k as never), k);
      for (let i = 1; i < rows.length; i++) assert.ok(rows[i - 1].date >= rows[i].date, "sorted by business date desc");
      const pay = rows.find((r) => r.kind === "Branch Payment")!; const dbPay = await prisma.branchPayment.findFirst({ where: { branchId: b.id } });
      assert.equal(pay.reference, branchPaymentNumber(dbPay!.seq)); assert.equal(pay.amountCdf, 1_000_000); assert.equal(pay.status, "Completed");
      const exp = rows.find((r) => r.kind === "Branch Expense")!;
      assert.equal(exp.reference, branchExpenseNumber(report.expenses[0].seq)); assert.equal(exp.status, "Reported");
      const b2b = rows.filter((r) => r.kind === "Branch-to-Branch Payment");
      assert.equal(b2b.length, 2); assert.ok(b2b.some((r) => r.reference.includes("→")) && b2b.some((r) => r.reference.includes("←")), "direction shown for both sides");
      assert.ok(data.activity.ok); assert.ok(data.activity.data.length <= 5);
      for (const a of data.activity.data) assert.ok(a.relative.length > 0);
    } finally { await cleanup(f); }
  });
  test("reporting-only Branch Expense: listed in the feed, but the Outstanding Balance and Available Cash do not move", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const f: Fx = { branchIds: [], userIds: [], productIds: [] };
    try {
      const b = await makeBranch(f, "mine"); const u = await makeUser(f, "branch_manager", [b.id]);
      await prisma.branchGoodsDispatch.create({ data: { branchId: b.id, date: D("2026-09-05"), totalValue: 2_000_000, currency: "CDF", status: "approved", exchangeRate: null } });
      const before = (await getBranchManagerDashboardData(u.id, "branch_manager"))!;
      await prisma.dailyReport.create({ data: { branchId: b.id, date: D("2026-09-11"), cashCdf: 0, cashUsd: 0, status: "approved", expenses: { create: [{ category: "Transport", description: "Fuel", amount: 500_000, currency: "CDF" }] } } });
      const after = (await getBranchManagerDashboardData(u.id, "branch_manager"))!;
      assert.ok(before.kpis.ok && after.kpis.ok);
      assert.equal(after.kpis.data.balanceCdf, before.kpis.data.balanceCdf);
      assert.equal(after.kpis.data.availableCash!.cdf, before.kpis.data.availableCash!.cdf);
      assert.ok(after.transactions.ok && after.transactions.data.some((r) => r.kind === "Branch Expense" && r.amountCdf === 500_000));
    } finally { await cleanup(f); }
  });
});

describe("§4 relative time and dates use the existing utilities", () => {
  test("Latest Activity uses lib/format's timeAgo (no second relative-time helper); business dates via fmtDateInput/startOfToday", () => {
    const loader = read("lib/branchManagerDashboard.ts");
    assert.match(loader, /relative: timeAgo\(r\.createdAt\)/);
    assert.doesNotMatch(loader, /function relativeLabel|Intl\.DateTimeFormat/);
    assert.match(read("lib/timezone.ts"), /export function formatLocalMonthLabel/, "the month heading's Intl call lives in the one timezone utility");
  });
});

describe("§5 access, routing and Quick Actions are enforced on the server", () => {
  test("page: checkPageAccess('dashboard','view'), non-branch_manager roles redirected to /dashboard; Admin Dashboard redirects branch_manager here", () => {
    const page = read("app/(app)/branch-manager/dashboard/page.tsx");
    assert.match(page, /requireBranchManagerPage\("dashboard", "view"\)/);
    assert.match(page, /if \(!allowed\) return <AccessDenied/);
    assert.match(read("lib/branchManagerAccess.ts"), /BRANCH_MANAGER_ROLE_KEY = "branch_manager"/);
    assert.match(page, /export const dynamic = "force-dynamic"/);
    const admin = read("app/(app)/dashboard/page.tsx");
    assert.match(admin, /user\.roleRef\?\.key === "branch_manager"\) redirect\("\/branch-manager\/dashboard"\)/);
    assert.ok(admin.indexOf('redirect("/branch-manager/dashboard")') < admin.indexOf("if (!allowed)"), "role redirect happens before the Workspace fallback");
    assert.match(read("app/os/actions.ts"), /redirect\("\/dashboard"\)/, "login still lands on /dashboard; the redirect forwards branch managers");
  });
  test("Quick Actions: each tile follows the destination action's own module permission (daily-reports:create / branches:create), resolved by hasPermission on the server", () => {
    const loader = read("lib/branchManagerDashboard.ts");
    assert.match(loader, /hasPermission\(userId, "daily-reports", "create"\)/);
    assert.match(loader, /hasPermission\(userId, "branches", "create"\)/);
    assert.match(loader, /hasPermission\(userId, "finance", "view"\)/);
    const qa = read("components/branch-manager/BranchQuickActions.tsx");
    assert.match(qa, /"Create Daily Report"[^\n]*show: createReport/);
    for (const label of ["Record Branch Payment", "Give Cash", "Request Goods Dispatch", "Branch-to-Branch Payment"]) assert.match(qa, new RegExp(`"${label}"[^\\n]*show: branchCreate`), label);
    assert.doesNotMatch(qa, /"use server"|action=/, "tiles are links to the existing pages — no new server action");
    // The role default: a Branch Manager can create Daily Reports but not branch transactions.
    const bm = roleDefaultMap("branch_manager");
    assert.equal(bm["daily-reports"].create, true); assert.equal(bm.branches.create, false);
    // And the destination actions themselves stay guarded (defense in depth).
    const actions = read("app/actions.ts");
    assert.match(actions, /export async function createDailyReport\([\s\S]*?requirePermission\("daily-reports", "create"\)/);
  });
  test("the loader's permission flags follow the user's effective permissions (branch manager: report yes, branch transactions no)", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const f: Fx = { branchIds: [], userIds: [], productIds: [] };
    try {
      const b = await makeBranch(f, "mine"); const u = await makeUser(f, "branch_manager", [b.id]);
      const data = (await getBranchManagerDashboardData(u.id, "branch_manager"))!;
      assert.deepEqual(data.permissions, { createReport: true, editReport: true, branchCreate: false, viewFinance: true });
    } finally { await cleanup(f); }
  });
  test("Sidebar: the Branch Manager nav is EXACTLY Dashboard / My Branch / Daily Reports / Transactions (+ Settings, Logout in the footer), selected by the server-side role", () => {
    assert.deepEqual(BRANCH_MANAGER_NAV.map((i) => i.module), ["dashboard", "dashboard", "daily-reports", "dashboard"], "own-branch pages never key off the Admin Branches module");
    assert.deepEqual(BRANCH_MANAGER_NAV.map((i) => [i.label, i.href]), [
      ["Dashboard", "/branch-manager/dashboard"], ["My Branch", "/branch-manager/my-branch"], ["Daily Reports", "/branch-manager/daily-reports"], ["Transactions", "/branch-manager/transactions"],
    ]);
    const sb = read("components/layout/Sidebar.tsx");
    assert.match(sb, /if \(roleKey === "branch_manager"\) return <BranchManagerSidebar/, "a separate rendered list, not CSS hiding");
    const bm = sb.slice(sb.indexOf("function BranchManagerSidebar"), sb.indexOf("export default function Sidebar"));
    for (const forbidden of ["/finance", "/inventory", "/products", "/customers", "/suppliers", "/reports\"", "/users", "/audit-log", "/tasks-goals", "/monthly-branch-profit", "\"/dashboard\""]) assert.ok(!bm.includes(forbidden), `Branch Manager sidebar never links ${forbidden}`);
    assert.match(bm, /href="\/settings"/); assert.match(bm, /<form action=\{logout\}>/);
    assert.match(read("app/(app)/layout.tsx"), /roleKey=\{user\.roleRef\?\.key\}/, "the layout passes the authenticated user's stored role");
    // Mobile bottom nav follows the same four destinations for that role.
    const mbn = read("components/layout/MobileBottomNav.tsx");
    assert.match(mbn, /roleKey === "branch_manager" \? BRANCH_MANAGER_ITEMS : ITEMS/);
    assert.equal(matchesRoute("/branch-manager/dashboard", "/branch-manager/dashboard"), true);
    assert.equal(matchesRoute("/branch-manager/dashboard", "/dashboard"), false, "no cross-highlighting hack");
  });
  test("Admin sidebar is unchanged: the full NAV keeps every existing group/item and the role branch only adds an early return", () => {
    const sb = read("components/layout/Sidebar.tsx");
    const nav = sb.slice(sb.indexOf("const NAV:"), sb.indexOf("// Branch Manager workspace nav"));
    for (const href of ["/dashboard", "/reports-daily", "/inventory", "/branches", "/suppliers", "/customers", "/suppliers/declarers", "/finance", "/suppliers/payments", "/finance/expenses", "/monthly-branch-profit", "/reports", "/tasks-goals/tasks", "/tasks-goals/goals", "/users", "/audit-log", "/settings"]) assert.ok(nav.includes(`href: "${href}"`), href);
    assert.equal((nav.match(/group: "/g) ?? []).length, 4, "Overview / Operations / Finance & Insight / Administration");
    const admin = read("app/(app)/dashboard/page.tsx");
    assert.match(admin, /getAllTimeBranchPerformance\(/); assert.match(admin, /getDashboardOverview\(/);
    assert.match(read("app/os/actions.ts"), /redirect\("\/dashboard"\)/, "login still lands on /dashboard, which forwards branch managers");
  });
});

describe("§6 no mock data, no duplicate formulas, loading/error states", () => {
  test("components render only loader data — no hardcoded amounts, names, dates or ranks", () => {
    const dir = path.join(__dirname, "..", "components/branch-manager");
    const pages = ["dashboard", "my-branch", "daily-reports", "transactions"].map((p) => `app/(app)/branch-manager/${p}/page.tsx`);
    const files = [...fs.readdirSync(dir).map((f) => `components/branch-manager/${f}`), ...pages, "lib/branchManagerDashboard.ts", "lib/branchManagerAccess.ts"];
    for (const file of files) {
      const src = read(file);
      assert.doesNotMatch(src, /\d{1,3}(,\d{3})+/, `${file}: no formatted amount literal`);
      assert.doesNotMatch(src, /\b(Luilu|Mipeto|Kolwezi|Lubumbashi)\b/, `${file}: no hardcoded branch/location`);
      assert.doesNotMatch(src, /#\s*\d|"#1"|of \d+ Branches/, `${file}: no hardcoded rank`);
      if (file.startsWith("components/")) assert.doesNotMatch(src, /prisma\./, `${file}: no DB access in components`);
      assert.doesNotMatch(src, /Jean|RPT-M1-20260923|BP-7166|GC-1123|BE-2201|GS-3304|BD-6381/, `${file}: none of the design mock-up's example values`);
    }
    const loader = read("lib/branchManagerDashboard.ts");
    const code = loader.split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
    assert.doesNotMatch(code, /foldBranchGoodsBalance|getCashLedger|getCashAtHand|reduce\(/, "the loader calls the canonical wrappers; it never re-folds or re-sums balances/cash");
    assert.doesNotMatch(loader, /toISOString\(\)\.slice|T00:00:00/, "business dates go through fmtDateInput / startOfToday");
    for (const fn of ["getBranchesWithGoodsBalances", "getAvailableCash", "getBranchStockRowsForBranches", "getAllTimeBranchPerformance", "getSingleAssignedBranch"]) assert.match(loader, new RegExp(fn), fn);
  });
  test("every section loads independently (allSettled-style) with a Retry error state, the page streams behind a skeleton (never a 0 while loading), no N+1", () => {
    const loader = read("lib/branchManagerDashboard.ts");
    assert.match(loader, /async function settle<T>/);
    assert.equal((loader.match(/settle\(/g) ?? []).length, 6, "all 6 sections wrapped independently");
    assert.doesNotMatch(loader, /for \(const [a-z]+ of [a-z]+\) \{\s*await prisma/i, "no per-row awaits");
    assert.match(loader, /take \}\)/, "each feed source is capped server-side");
    const page = read("app/(app)/branch-manager/dashboard/page.tsx");
    assert.match(page, /<Suspense fallback=\{<Skeleton \/>\}>/);
    assert.equal((page.match(/<WidgetErrorBoundary>/g) ?? []).length, 7);
    const eb = read("components/branch-manager/WidgetErrorBoundary.tsx");
    assert.match(eb, /Unable to load this information\./); assert.match(eb, /router\.refresh\(\)/); assert.match(eb, /getDerivedStateFromError/);
    for (const c of ["BranchKpiRow", "LatestActivityPanel", "BranchPerformanceChart", "BranchRecentTransactions", "LatestDailyReportCard"]) assert.match(read(`components/branch-manager/${c}.tsx`), /WidgetError/, `${c} renders the error state for a failed section`);
  });
  test("responsive layout: the .bm-* grid collapses at tablet and phone widths", () => {
    const css = read("app/globals.css");
    assert.match(css, /\.bm-kpi-row\{display:grid;grid-template-columns:repeat\(5,1fr\)/);
    assert.match(css, /@media \(max-width:1200px\)\{\.bm-kpi-row\{grid-template-columns:repeat\(3,1fr\)\}/);
    assert.match(css, /@media \(max-width:900px\)\{\.bm-row-mid,\.bm-row-bottom\{grid-template-columns:1fr\}/);
    assert.match(css, /@media \(max-width:560px\)\{\.bm-kpi-row,\.bm-kpi-row-4\{grid-template-columns:1fr\}/);
  });
});

describe("§7 My Branch, Daily Reports and Transactions pages — branch-scoped, existing workflows", () => {
  test("getBranchTransactionsFeed: filters (date range / type / status / reference) narrow MY branch's rows only; B2B shows on both ends with direction", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const f: Fx = { branchIds: [], userIds: [], productIds: [] };
    try {
      const wh = await makeBranch(f, "wh", "warehouse"); const other = await makeBranch(f, "other"); const b = await makeBranch(f, "mine");
      await seedBranch(f, b, wh.id, other);
      const all = await getBranchTransactionsFeed(b.id, 100);
      assert.equal(all.length, 6, "opening balance is not a transaction; 6 seeded rows (dispatch, give cash, payment, settlement, B2B out, B2B in)");
      for (const k of BRANCH_TRANSACTION_KINDS.filter((k) => k !== "Branch Expense" && k !== "Daily Report" && k !== "Expense")) assert.ok(all.some((r) => r.kind === k), k);
      const byKind = await getBranchTransactionsFeed(b.id, 100, { kind: "Branch Payment" });
      assert.deepEqual(byKind.map((r) => r.kind), ["Branch Payment"]);
      const byDate = await getBranchTransactionsFeed(b.id, 100, { from: "2026-09-08", to: "2026-09-09" });
      assert.deepEqual(byDate.map((r) => r.kind).sort(), ["Branch-to-Branch Payment", "Goods Settlement"]);
      const byRef = await getBranchTransactionsFeed(b.id, 100, { q: "gc-" });
      assert.deepEqual(byRef.map((r) => r.kind), ["Give Cash"]);
      const pending = await getBranchTransactionsFeed(b.id, 100, { status: "pending" });
      assert.equal(pending.length, 0, "everything seeded is approved; Give Cash (no status) is excluded by a status filter");
      // The other branch sees the same two B2B rows from ITS side, and nothing else of mine.
      const theirs = await getBranchTransactionsFeed(other.id, 100);
      assert.equal(theirs.length, 2); assert.ok(theirs.every((r) => r.kind === "Branch-to-Branch Payment"));
      const out = all.find((r) => r.kind === "Branch-to-Branch Payment" && r.amountCdf === 200_000)!; const inn = theirs.find((r) => r.amountCdf === 200_000)!;
      assert.ok(out.reference.includes(`→ ${other.name}`)); assert.ok(inn.reference.includes(`← ${b.name}`));
    } finally { await cleanup(f); }
  });
  test("getBranchDailyReportRows: only MY branch's non-deleted reports, mapped by the shared mapDailyReportRow, with reportNumber + submitted time", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const f: Fx = { branchIds: [], userIds: [], productIds: [] };
    try {
      const other = await makeBranch(f, "other"); const b = await makeBranch(f, "mine"); const u = await makeUser(f, "branch_manager", [b.id]);
      await prisma.dailyReport.create({ data: { branchId: b.id, date: D("2026-09-10"), cashCdf: 700_000, cashUsd: 0, status: "approved", createdById: u.id, expenses: { create: [{ category: "Transport", description: "Fuel", amount: 50_000, currency: "CDF" }] } } });
      await prisma.dailyReport.create({ data: { branchId: b.id, date: D("2026-09-09"), cashCdf: 1, cashUsd: 0, status: "pending", deletedAt: new Date() } });
      await prisma.dailyReport.create({ data: { branchId: other.id, date: D("2026-09-11"), cashCdf: 2, cashUsd: 0, status: "pending" } });
      const rows = await getBranchDailyReportRows(b.id, "Africa/Lubumbashi");
      assert.equal(rows.length, 1);
      assert.equal(rows[0].number, reportNumber(b.name, D("2026-09-10"))); assert.equal(rows[0].expCdf, 50_000); assert.equal(rows[0].cashCdf, 700_000); assert.equal(rows[0].createdByName, u.name);
      assert.ok(rows[0].submittedAt.length > 0);
    } finally { await cleanup(f); }
  });
  test("the Daily Reports page reuses the existing workflow (ReportWizard + ReportRowActions), and the Transactions page whitelists its filters", () => {
    const dr = read("app/(app)/branch-manager/daily-reports/page.tsx"); const tbl = read("components/branch-manager/BranchDailyReportsTable.tsx");
    assert.match(dr, /NewReportButton branchId=\{branchId\} label="New Report"/); assert.match(tbl, /<ReportRowActions row=\{r\} canEdit=\{canEdit && !r\.locked\} canDelete=\{canDelete\} canExport=\{canExport\}/);
    assert.match(dr, /getBranchDailyReportRows\(branchId, tz, status\)/); assert.match(dr, /<Body branchId=\{branch\.id\}/, "branch.id is the guard's own-branch result");
    assert.match(read("lib/branchManagerDashboard.ts"), /include: DAILY_REPORT_INCLUDE/);
    const tx = read("app/(app)/branch-manager/transactions/page.tsx");
    assert.match(tx, /isValidBusinessDate\(sp\.from\)/); assert.match(tx, /BRANCH_TRANSACTION_KINDS as string\[\]\)\.includes/); assert.match(tx, /sp\.status === "approved" \|\| sp\.status === "pending"/);
    assert.match(tx, /getBranchTransactionsFeed\(branchId, LIMIT, filters\)/); assert.match(tx, /<Body branchId=\{branch\.id\} filters=\{filters\} \/>/, "branch.id is the guard's own-branch result");
    for (const c of ["BranchRecentTransactions", "LatestActivityPanel"]) assert.match(read(`components/branch-manager/${c}.tsx`), /href="\/branch-manager\/transactions"/, `${c} "View all" goes to the Branch Manager Transactions page`);
    assert.match(read("components/branch-manager/LatestDailyReportCard.tsx"), /canEdit && !latestReport\.data\.locked && latestReport\.data\.status !== "approved"/, "Edit only when permitted and not locked");
  });
  test("unauthorized server actions are rejected server-side regardless of what the dashboard shows (requirePermission + checkBranchAccess on branch-owned creates)", () => {
    const actions = read("app/actions.ts");
    const body = (fn: string) => { const s = actions.indexOf(`export async function ${fn}(`); assert.ok(s > 0, fn); return actions.slice(s, s + 1500); };
    for (const fn of ["createBranchPayment", "createBranchCashGiven", "createBranchToBranchPayment"]) assert.match(body(fn), /requirePermission\("branches", "create"\)/, fn);
    assert.match(body("createBranchGoodsSettlement"), /requirePermission\("branches", "create"\)/); assert.match(body("createBranchGoodsSettlement"), /checkBranchAccess\(user\.id, user\.roleRef\?\.key/);
    // Goods Dispatch (2026-09-23 "Stock In step"): branches:create OR daily-reports:create (the Daily Report's own gate), then the same own-branch check.
    assert.match(body("createBranchGoodsDispatch"), /requireBranchDispatchRecorder\("create"\)/); assert.match(body("createBranchGoodsDispatch"), /checkBranchAccess\(user\.id, user\.roleRef\?\.key/);
    assert.match(body("createDailyReport"), /requirePermission\("daily-reports", "create"\)[\s\S]*checkBranchAccess\(user\.id, user\.roleRef\?\.key, input\.branchId\)/);
    assert.match(body("updateDailyReport"), /requirePermission\("daily-reports", "edit"\)[\s\S]*existing\.locked/);
  });
});

describe("§8 Branch Manager MOBILE UI — same data, phone layout (320–430px)", () => {
  const css = () => read("app/globals.css");
  test("mobile drawer = the Branch Manager sidebar itself (Dashboard / My Branch / Daily Reports / Transactions, then Settings, User Profile, Logout) with a close control", () => {
    const sb = read("components/layout/Sidebar.tsx");
    const bm = sb.slice(sb.indexOf("function BranchManagerSidebar"), sb.indexOf("export default function Sidebar"));
    assert.match(bm, /<label htmlFor="mobile-nav" className="bm-drawer-close"/, "close X toggles the same #mobile-nav checkbox as the hamburger/backdrop");
    const settingsAt = bm.indexOf('href="/settings"'); const profileAt = bm.indexOf('href="/settings#account"'); const logoutAt = bm.indexOf("<form action={logout}>");
    assert.ok(settingsAt > 0 && profileAt > settingsAt && logoutAt > profileAt, "footer order: Settings → User Profile → Logout");
    assert.match(bm, /<div className="admin-name">\{userName\}<\/div>/, "profile row shows the session user's real name");
    assert.match(css(), /@media \(max-width:1080px\)\{\s*\.bm-drawer-close\{display:grid/);
    assert.match(css(), /\.mobile-nav-check:checked ~ \.app \.sidebar\{display:flex\}/, "the existing drawer mechanism is reused, not a second drawer");
  });
  test("bottom navigation: Dashboard / My Branch / Reports (→ Daily Reports) / Transactions for the Branch Manager role; content is padded above it", () => {
    const mbn = read("components/layout/MobileBottomNav.tsx");
    const items = mbn.slice(mbn.indexOf("const BRANCH_MANAGER_ITEMS"), mbn.indexOf("export default function"));
    assert.deepEqual([...items.matchAll(/href: "([^"]+)", label: "([^"]+)"/g)].map((m) => [m[2], m[1]]), [
      ["Dashboard", "/branch-manager/dashboard"], ["My Branch", "/branch-manager/my-branch"], ["Reports", "/branch-manager/daily-reports"], ["Transactions", "/branch-manager/transactions"],
    ]);
    assert.match(css(), /padding:12px 12px calc\(var\(--mobile-bottomnav-h\) \+ env\(safe-area-inset-bottom\) \+ 16px\)/, "existing mobile shell keeps content clear of the fixed bottom nav");
  });
  test("KPI cards: 2-up (Balance|Cash, Goods|Report) with Rank full width at phone width; single column at ≤360px; no page-level horizontal scroll", () => {
    const c = css();
    const m640 = c.slice(c.indexOf("@media (max-width:640px){\n  .bm-desktop-only"));
    assert.match(m640, /\.bm-kpi-row,\.bm-kpi-row-4\{grid-template-columns:1fr 1fr;gap:8px\}/);
    assert.match(m640, /\.bm-kpi-row > :last-child,\.bm-kpi-row > \.bm-kpi-span3,\.bm-kpi-row > \.bm-kpi-span2\{grid-column:1 \/ -1\}/, "last card (Your Branch Rank) spans the row");
    assert.match(m640, /\.bm-row-mid,\.bm-row-bottom\{grid-template-columns:1fr/);
    assert.match(m640, /\.bm-hero\{padding:16px 16px;min-height:0;flex-direction:column/);
    assert.match(m640, /\.bm-bars\{height:160px/); assert.match(m640, /\.bm-bar-label\{font-size:10\.5px/);
    assert.match(m640, /\.bm-page\{gap:10px;min-width:0;max-width:100%\}/);
    assert.match(m640, /\.bm-chips\{overflow-x:auto;flex-wrap:nowrap/, "chips scroll inside their own strip, never the page");
    assert.match(c, /@media \(max-width:360px\)\{\s*\.bm-kpi-row,\.bm-kpi-row-4\{grid-template-columns:1fr\}/);
    assert.match(c, /html:has\(\.app\), html:has\(\.app\) body\{height:100%; overflow:hidden\}/, "existing shell: .content is the only scroll container");
  });
  test("Recent Transactions / Transactions page render mobile cards from the SAME rows as the desktop table (no second fetch), with a real details chevron", () => {
    const cards = read("components/branch-manager/TransactionCards.tsx");
    assert.match(cards, /rows: BranchTransactionRow\[\]/); assert.doesNotMatch(cards, /prisma|fetch\(|use client/);
    assert.match(cards, /<details key=/); assert.match(cards, /bm-tx-card-chev/); assert.match(cards, /\{r\.relative\}/);
    for (const f of ["BranchRecentTransactions", "BranchTransactionsTable"]) {
      const src = read(`components/branch-manager/${f}.tsx`);
      assert.match(src, /<TransactionCards rows=\{(transactions\.data|rows)\} \/>/, f);
      assert.match(src, /bm-tx bm-desktop-only/, `${f}: desktop table hidden on phones`);
    }
    const c = css();
    assert.match(c, /\.bm-tx-cards,\.bm-report-cards\{display:none\}/); assert.match(c, /\.bm-desktop-only\{display:none\}\s*\.bm-tx-cards\{display:block\}/);
  });
  test("Transactions page: search + Filter + type chips are URL filters over the branch-scoped feed; Daily Reports page: All / Submitted / Approved chips (the existing statuses) + cards", () => {
    const tx = read("components/branch-manager/BranchTransactionsTable.tsx");
    assert.match(tx, /<form method="get" className="card bm-filters">/); assert.match(tx, /name="q"/); assert.match(tx, /<details className="bm-filter-more"/);
    assert.match(tx, /chipHref\(filters, ""\)/); assert.match(tx, /kinds\.map\(\(k\) => <Link key=\{k\} href=\{chipHref\(filters, k\)\}/);
    assert.doesNotMatch(tx, /branchId/, "no branch id anywhere in the filter UI");
    const dr = read("components/branch-manager/BranchDailyReportsTable.tsx");
    assert.match(dr, /\{ value: "", label: "All" \}, \{ value: "pending", label: "Submitted" \}, \{ value: "approved", label: "Approved" \}/);
    assert.match(dr, /bm-report-cards/); assert.match(dr, /<ReportRowActions row=\{r\}/);
    assert.match(read("app/(app)/branch-manager/daily-reports/page.tsx"), /sp\.status === "pending" \|\| sp\.status === "approved" \? sp\.status : ""/);
    assert.match(read("lib/branchManagerDashboard.ts"), /\.\.\.\(status \? \{ status \} : \{\}\)/, "status filter applied in the database query");
  });
  test("getBranchDailyReportRows honours the status filter for MY branch only", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const f: Fx = { branchIds: [], userIds: [], productIds: [] };
    try {
      const other = await makeBranch(f, "other"); const b = await makeBranch(f, "mine");
      await prisma.dailyReport.create({ data: { branchId: b.id, date: D("2026-09-10"), cashCdf: 1, cashUsd: 0, status: "approved" } });
      await prisma.dailyReport.create({ data: { branchId: b.id, date: D("2026-09-11"), cashCdf: 2, cashUsd: 0, status: "pending" } });
      await prisma.dailyReport.create({ data: { branchId: other.id, date: D("2026-09-12"), cashCdf: 3, cashUsd: 0, status: "pending" } });
      const tz = "Africa/Lubumbashi";
      assert.equal((await getBranchDailyReportRows(b.id, tz)).length, 2);
      assert.deepEqual((await getBranchDailyReportRows(b.id, tz, "pending")).map((r) => r.cashCdf), [2]);
      assert.deepEqual((await getBranchDailyReportRows(b.id, tz, "approved")).map((r) => r.cashCdf), [1]);
    } finally { await cleanup(f); }
  });
  test("empty / loading / error states: exact wording, skeletons on every page, per-widget Retry", () => {
    assert.match(read("components/branch-manager/LatestActivityPanel.tsx"), /No recent activity/);
    assert.match(read("components/branch-manager/BranchRecentTransactions.tsx"), /No transactions found/);
    assert.match(read("components/branch-manager/BranchTransactionsTable.tsx"), /title="No transactions found"/);
    assert.match(read("components/branch-manager/BranchDailyReportsTable.tsx"), /title="No daily reports yet"/);
    assert.match(read("components/branch-manager/BranchKpiRow.tsx"), /Rank unavailable/);
    for (const pg of ["dashboard", "my-branch", "daily-reports", "transactions"]) {
      const src = read(`app/(app)/branch-manager/${pg}/page.tsx`);
      assert.match(src, /<Suspense fallback=\{<Skeleton \/>\}>/, `${pg}: streams behind a skeleton`);
      assert.match(src, /className="card skel"/, `${pg}: skeleton cards, never placeholder zeros`);
    }
    assert.match(read("components/branch-manager/WidgetErrorBoundary.tsx"), /Unable to load this information\.[\s\S]*Retry/);
  });
  test("desktop and mobile consume ONE loader: no mobile-only data module, endpoint or duplicate loader exists", () => {
    const walk = (d: string): string[] => fs.readdirSync(path.join(__dirname, "..", d), { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(`${d}/${e.name}`) : /\.(ts|tsx)$/.test(e.name) ? [`${d}/${e.name}`] : []);
    const all = [...walk("lib"), ...walk("app"), ...walk("components")];
    assert.deepEqual(all.filter((f) => /mobile(Mock|Transactions|Balance|Rank|Reports)|branch-manager\/.*\/route\.ts/i.test(f)), []);
    for (const f of all.filter((f) => f.startsWith("components/branch-manager/"))) assert.doesNotMatch(read(f), /mobileMockData|mobileTransactions|mobileBalance|mobileRank|mobileReports|fetch\(/, f);
    const myBranch = read("app/(app)/branch-manager/my-branch/page.tsx");
    assert.match(myBranch, /getBranchManagerDashboardData\(userId, roleKey\)/, "My Branch reads the exact same loader as the Dashboard");
    assert.doesNotMatch(myBranch, /<select|<option|\?branchId|searchParams/, "no branch selector");
  });
});

describe("§9 SCOPE: the Branch Manager UI wraps the EXISTING Daily Report workflow — nothing in it was rebuilt", () => {
  test("the existing ReportWizard is unchanged apart from the removed Expenses step (2026-09-27): Setup → Stock In → Branch Payment → Review, with the Goods Dispatch 'Confirm Received' step", () => {
    const wizard = read("components/daily-reports/ReportWizard.tsx");
    assert.match(wizard, /const STEP_LABELS = \["Setup", "Stock In", "Branch Payment", "Review"\];/);
    assert.match(wizard, /the EXACT Goods Dispatched form from Branches → Goods Dispatched/);
    const receipt = read("components/daily-reports/DispatchReceiptConfirm.tsx");
    assert.match(receipt, /Goods dispatched to this branch/); assert.match(receipt, /Confirm Received/);
    assert.match(read("app/(app)/layout.tsx"), /<ReportWizard branches=\{branches\} tz=\{tz\} \/>/, "the one global wizard is still mounted for every role");
  });
  test("no Branch Manager wizard/form exists; the Branch Manager screens only COMPOSE NewReportButton (→ openReportWizard) and ReportRowActions", () => {
    const walk = (d: string): string[] => fs.readdirSync(path.join(__dirname, "..", d), { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(`${d}/${e.name}`) : [`${d}/${e.name}`]);
    const all = [...walk("app"), ...walk("components"), ...walk("lib")];
    assert.deepEqual(all.filter((f) => /BranchManager(Report|DailyReport)(Wizard|Form)|branch-manager.*(wizard|Wizard)/.test(f)), [], "no duplicate wizard/form file");
    const bmFiles = all.filter((f) => f.startsWith("components/branch-manager/") || f.startsWith("app/(app)/branch-manager/"));
    for (const f of bmFiles) {
      const src = read(f).split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
      assert.doesNotMatch(src, /createDailyReport|updateDailyReport|deleteDailyReport|approveDailyReport|confirmBranchGoodsDispatchReceipt|createBranchGoodsDispatch|createBranchPayment\b/, `${f}: never calls a Daily Report / dispatch / payment action itself`);
      assert.doesNotMatch(src, /STEP_LABELS|DispatchReceiptConfirm|"Stock In"/, `${f}: no re-implemented wizard step`);
    }
    const table = read("components/branch-manager/BranchDailyReportsTable.tsx");
    assert.match(table, /import ReportRowActions from "@\/components\/daily-reports\/ReportRowActions"/);
    assert.match(table, /import NewReportButton from "@\/components\/daily-reports\/NewReportButton"/);
    assert.match(table, /import \{ openReportWizard \} from "@\/lib\/toast"/);
    assert.equal((table.match(/<ReportRowActions row=\{r\} canEdit=\{canEdit && !r\.locked\} canDelete=\{canDelete\} canExport=\{canExport\} \/>/g) ?? []).length, 2, "View/Edit/Delete/Export on both the mobile card and the desktop row are the existing ReportRowActions (no Unlock for a Branch Manager — 2026-09-23)");
    assert.doesNotMatch(table, /setEdit|<form|<input/, "no edit form of its own — Edit is ReportRowActions' existing edit");
  });
  test("Create Daily Report (dashboard quick action, list page button, empty state) all open the EXISTING wizard for the manager's own branch", () => {
    assert.match(read("components/branch-manager/BranchQuickActions.tsx"), /href: "\/branch-manager\/daily-reports\?new=1", label: "Create Daily Report"/);
    const table = read("components/branch-manager/BranchDailyReportsTable.tsx");
    assert.match(table, /if \(wantNew && canCreate\) openReportWizard\(branchId\)/);
    assert.match(table, /<NewReportButton branchId=\{branchId\} \/>/);
    assert.match(read("app/(app)/branch-manager/daily-reports/page.tsx"), /<NewReportButton branchId=\{branchId\} label="New Report" \/>/);
    assert.match(read("components/branch-manager/LatestDailyReportCard.tsx"), /<NewReportButton label="Create New Report" branchId=\{branchId\} \/>/);
    assert.match(read("components/daily-reports/NewReportButton.tsx"), /onClick=\{\(\) => openReportWizard\(branchId\)\}/, "the existing button opens the existing wizard");
  });
  test("Daily Report server actions and permissions are untouched: same requirePermission / checkBranchAccess / lock rules", () => {
    const actions = read("app/actions.ts");
    const body = (fn: string) => { const s = actions.indexOf(`export async function ${fn}(`); assert.ok(s > 0, fn); return actions.slice(s, s + 1500); };
    assert.match(body("createDailyReport"), /requirePermission\("daily-reports", "create"\)/);
    assert.match(body("updateDailyReport"), /requirePermission\("daily-reports", "edit"\)[\s\S]*existing\.locked/);
    assert.match(body("confirmBranchGoodsDispatchReceipt"), /requirePermission\(/, "Confirm Received keeps its own guard");
    const bm = roleDefaultMap("branch_manager");
    assert.deepEqual({ v: bm["daily-reports"].view, c: bm["daily-reports"].create, e: bm["daily-reports"].edit, a: bm["daily-reports"].approve }, { v: true, c: true, e: true, a: false }, "role defaults: approve removed 2026-09-23 (Branch Manager cannot approve), the rest unchanged");
  });
});

describe("§10 Branch Manager Dashboard shows no Available Cash card (2026-09-23 final UI fix)", () => {
  test("dashboard renders four cards — Outstanding Balance, Goods on Hand, Last Daily Report, Your Branch Rank — with the cash card removed, not replaced; My Branch and the Admin Dashboard keep theirs", () => {
    const page = read("app/(app)/branch-manager/dashboard/page.tsx");
    assert.match(page, /<BranchKpiRow kpis=\{data\.kpis\} rank=\{data\.rank\} latestReport=\{data\.latestReport\} showCash=\{false\} \/>/);
    assert.match(page, /className="bm-kpi-row bm-kpi-row-4">\{\[0, 1, 2, 3\]\.map/, "skeleton has four cards too");
    const row = read("components/branch-manager/BranchKpiRow.tsx");
    assert.match(row, /\{showCash && \(\s*<Kpi icon="finance" tone="info" label="Available Cash">/, "the card exists only behind showCash");
    for (const label of ["Outstanding Balance", "Goods on Hand", "Last Daily Report", "Your Branch Rank"]) assert.match(row, new RegExp(`label="${label}"`), label);
    assert.doesNotMatch(row, /label="(Cash Flow|Revenue|Sales|Profit)"/, "nothing replaced the cash card");
    assert.match(read("app/(app)/branch-manager/my-branch/page.tsx"), /<BranchKpiRow kpis=\{data\.kpis\} rank=\{data\.rank\} latestReport=\{data\.latestReport\} \/>/, "My Branch: default showCash");
    assert.match(read("lib/branchManagerDashboard.ts"), /viewFinance \? getAvailableCash\(\) : Promise\.resolve\(null\)/, "loader and canonical cash chain untouched");
    assert.match(read("components/dashboard/DashboardFilteredSection.tsx"), /Available Cash/, "Admin Dashboard still carries Available Cash");
    assert.match(read("app/globals.css"), /\.bm-kpi-row-4\{grid-template-columns:repeat\(4,1fr\)\}/);
  });
});
