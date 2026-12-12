// 2026-10-01 "Branch Manager screen redesign and workflow integration".
// The Branch Manager surface is a role-appropriate VIEW of the existing Admin workflows:
//   Receive Goods → BranchGoodsDispatch + the existing receipt acknowledgement
//   Make Payment  → the existing Branch Payment form/action/table
//   Goods Settlement → the existing Goods Settlement form/action/table
//   Branch Expense → a NEW recordkeeping table (BranchExpenseRecord) that nothing financial reads
//   Report → the existing Branch Statement builder pinned to the manager's own branch
// Server actions are exercised DIRECTLY for a real branch_manager user (session cookie stubbed in,
// everything else real) so branch scoping is proven on the server, not by hidden buttons.
import { setSessionToken, restoreNextStub } from "./nextRequestStub";
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { roleDefaultMap } from "../lib/permissionTypes";
import { getBranchAccess, canAccessBranch, getSingleAssignedBranch } from "../lib/branchAccess";
import { getBranchGoodsBalanceOnly, getAvailableCash, getOverallCashCollected, getCashLedger } from "../lib/metrics";
import { getManagementSummary } from "../lib/managementSummary";
import { fetchMergedBranchPayments } from "../lib/branchPaymentsList";
import { getBranchStatement } from "../lib/statementBuilders";
import { getBranchExpenseRecords, isBranchExpenseTableMissing } from "../lib/branchExpenseRecords";
import { parseBusinessDate } from "../lib/businessDate";
import { getCentralStockPrices } from "../lib/distribution";
import { BRANCH_MANAGER_NAV } from "../components/layout/Sidebar";

const read = (f: string) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const code = (f: string) => read(f).split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
const walk = (d: string): string[] => fs.readdirSync(path.join(__dirname, "..", d), { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(`${d}/${e.name}`) : [`${d}/${e.name}`]);

// The request-context stub (tests/nextRequestStub.ts) is the FIRST import above; app/actions is
// required lazily so it loads after it.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const A = () => require("../app/actions") as typeof import("../app/actions");

let dbAvailable = false, expenseTable = false;
let skipReason = "database not reachable";
const tag = `[test] bmwi ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const started = new Date();
type Fx = { mine: { id: string; name: string }; other: { id: string; name: string }; managerId: string; adminId: string };
let fx: Fx | null = null;

before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skipReason = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { skipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; return; }
  dbAvailable = true;
  expenseTable = (await prisma.$queryRaw<{ c: string }[]>`SELECT table_name AS c FROM information_schema.tables WHERE table_name = 'BranchExpenseRecord'`).length === 1;
  const mine = await prisma.branch.create({ data: { name: `${tag} mine`, type: "branch" } });
  const other = await prisma.branch.create({ data: { name: `${tag} other`, type: "branch" } });
  const bmRole = await prisma.role.findUniqueOrThrow({ where: { key: "branch_manager" } });
  const adminRole = await prisma.role.findUniqueOrThrow({ where: { key: "general_admin" } });
  const manager = await prisma.user.create({ data: { name: `${tag} manager`, email: `${tag.replace(/[^a-z0-9]/gi, "")}-m@test.invalid`, passwordHash: "x", roleId: bmRole.id, allBranches: false, branches: { create: [{ branchId: mine.id }] } } });
  const admin = await prisma.user.create({ data: { name: `${tag} admin`, email: `${tag.replace(/[^a-z0-9]/gi, "")}-a@test.invalid`, passwordHash: "x", roleId: adminRole.id, allBranches: true } });
  for (const u of [manager, admin]) await prisma.session.create({ data: { token: `${tag}-${u.id}`, userId: u.id, expiresAt: new Date(Date.now() + 3_600_000) } });
  fx = { mine, other, managerId: manager.id, adminId: admin.id };
});
after(async () => {
  restoreNextStub();
  if (fx) {
    const ids = [fx.mine.id, fx.other.id];
    if (expenseTable) await prisma.branchExpenseRecord.deleteMany({ where: { branchId: { in: ids } } });
    // The branch's own expense categories (BranchExpenseCategory_branchId_fkey) — without this the branch delete below fails and the fixture leaks.
    if (expenseTable) await prisma.branchExpenseCategory.deleteMany({ where: { branchId: { in: ids } } }).catch(() => undefined);
    await prisma.branchPayment.deleteMany({ where: { branchId: { in: ids } } });
    // createBranchPayment links/creates the day's Daily Report for the branch (existing "Via Daily Report" behaviour) — remove it too.
    await prisma.dailyReport.deleteMany({ where: { branchId: { in: ids } } });
    await prisma.branchGoodsDispatch.deleteMany({ where: { branchId: { in: ids } } });
    const products = await prisma.product.findMany({ where: { name: { startsWith: tag } }, select: { id: true } });
    await prisma.stockMovement.deleteMany({ where: { productId: { in: products.map((p) => p.id) } } });
    await prisma.stockReceipt.deleteMany({ where: { productId: { in: products.map((p) => p.id) } } });
    await prisma.product.deleteMany({ where: { id: { in: products.map((p) => p.id) } } });
    await prisma.auditLog.deleteMany({ where: { userId: { in: [fx.managerId, fx.adminId] } } });
    await prisma.notification.deleteMany({ where: { createdAt: { gte: started }, OR: [{ userId: fx.managerId }, { userId: fx.adminId }] } });
    await prisma.session.deleteMany({ where: { userId: { in: [fx.managerId, fx.adminId] } } });
    await prisma.user.deleteMany({ where: { id: { in: [fx.managerId, fx.adminId] } } });
    await prisma.branch.deleteMany({ where: { id: { in: ids } } });
  }
  await prisma.$disconnect();
});
const asManager = () => setSessionToken(`${tag}-${fx!.managerId}`);
const asAdmin = () => setSessionToken(`${tag}-${fx!.adminId}`);

describe("1. sidebar, dashboard actions and the removed New Daily Report", () => {
  test("the Branch Manager sidebar is exactly Dashboard / Expense / Report / My Branch; the mobile nav matches", () => {
    assert.deepEqual(BRANCH_MANAGER_NAV.map((i) => i.label), ["Dashboard", "Expense", "Report", "My Branch"]);
    const mbn = read("components/layout/MobileBottomNav.tsx");
    assert.deepEqual([...mbn.slice(mbn.indexOf("const BRANCH_MANAGER_ITEMS")).matchAll(/label: "([^"]+)"/g)].slice(0, 4).map((m) => m[1]), ["Dashboard", "Expense", "Report", "My Branch"]);
  });
  test("four dashboard actions, each a link to a Branch Manager page that composes the existing workflow", () => {
    const qa = read("components/branch-manager/BranchQuickActions.tsx");
    for (const [href, label] of [["receive-goods", "Receive Goods"], ["payments", "Make Payment"], ["goods-settlement", "Goods Settlement"], ["expense", "Branch Expense"]]) assert.match(qa, new RegExp(`href: "/branch-manager/${href}\\?new=1", label: "${label}"`), label);
    assert.match(read("app/(app)/branch-manager/dashboard/page.tsx"), /<BranchQuickActions branchCreate=\{data\.permissions\.branchCreate\} \/>/);
  });
  test("New Daily Report is gone from Admin and Branch Manager screens; the Daily Report server actions and records remain", () => {
    const launchers = [...walk("app"), ...walk("components")].filter((f) => !/NewReportButton\.tsx$|ReportWizard\.tsx$/.test(f) && /NewReportButton|openReportWizard\(|<ReportWizard /.test(code(f)));
    assert.deepEqual(launchers, [], "no file launches the New Daily Report wizard any more");
    assert.doesNotMatch(code("components/layout/Topbar.tsx"), /New Daily Report/);
    assert.match(read("app/actions.ts"), /export async function createDailyReport\(/);
  });
});

describe("1b. each tile opens the EXISTING form at once — autoOpen from ?new=1, branch locked, Admin usage unchanged", () => {
  test("the three Admin forms (and the expense form) accept autoOpen and lock the branch select when only one branch is offered; the Admin pages never pass autoOpen", () => {
    const dispatch = read("components/branches/accounts/RecordBranchDispatchForm.tsx"), payment = read("components/branches/accounts/RecordBranchPaymentForm.tsx"), settlement = read("components/branches/accounts/RecordBranchGoodsSettlementForm.tsx");
    assert.match(dispatch, /useState\(autoOpen && !embedded\)/);
    assert.match(dispatch, /disabled=\{!!embedded \|\| branches\.length <= 1\}/);
    for (const f of [payment, settlement, read("components/branch-manager/BranchExpenseForm.tsx")]) assert.match(f, /const \[open, setOpen\] = useState\(autoOpen\);/);
    assert.match(payment, /value=\{branchId\} disabled=\{branches\.length <= 1\}/); assert.match(settlement, /value=\{branchId\} disabled=\{branches\.length <= 1\}/);
    for (const f of ["app/(app)/branches/accounts/dispatch/page.tsx", "app/(app)/branches/accounts/payments/page.tsx", "app/(app)/branches/accounts/goods-settlement/page.tsx"]) assert.doesNotMatch(read(f), /autoOpen/, `${f}: Admin page unchanged`);
    // the Branch Manager pages read ?new=1 server-side and hand the SAME form one locked branch
    for (const [p, form] of [["receive-goods", "RecordBranchDispatchForm branches={branches}"], ["payments", "RecordBranchPaymentForm branches={branches}"], ["goods-settlement", "RecordBranchGoodsSettlementForm branches={branches}"], ["expense", "BranchExpenseForm categories"]]) {
      const src = read(`app/(app)/branch-manager/${p}/page.tsx`);
      assert.ok(src.includes('.new === "1"'), `${p}: reads ?new=1`); assert.ok(src.includes(`<${form}`) && src.includes("autoOpen={autoOpen}"), `${p}: ${form} with autoOpen`);
    }
    for (const p of ["receive-goods", "payments", "goods-settlement"]) assert.match(read(`app/(app)/branch-manager/${p}/page.tsx`), /const branches = \[\{ id: branch\.id, name: branch\.name \}\];/, `${p}: exactly the manager's branch is offered`);
    assert.doesNotMatch(read("app/(app)/branch-manager/receive-goods/page.tsx"), /DispatchReceiptConfirm/, "no intermediate confirm-only page");
  });
  test("the Branch Manager's payment form submits as \"Make Payment\"; Admin keeps \"Receive Payment\" — one shared form, one label prop, the same action underneath (2026-10-02)", () => {
    const form = read("components/branches/accounts/RecordBranchPaymentForm.tsx");
    assert.match(form, /submitLabel = "Cash Collection"/, "the default is the Admin wording");
    assert.match(form, /editing \? "Save changes" : submitLabel\}<\/button>/, "the bottom submit button carries the context label");
    assert.match(form, /title=\{giveCash \? \(editing \? "Edit Give Cash" : "Give Cash"\) : editing \? "Edit Cash Collection" : submitLabel\}/, "so does the form title (the workspace header, 2026-10-07)");
    assert.match(read("app/(app)/branch-manager/payments/page.tsx"), /<RecordBranchPaymentForm branches=\{branches\} tz=\{tz\} autoOpen=\{autoOpen\} submitLabel="Make Payment" \/>/);
    assert.doesNotMatch(read("app/(app)/branches/accounts/payments/page.tsx"), /submitLabel|Make Payment/, "the Admin page passes nothing — it still reads Receive Payment");
    assert.doesNotMatch(form, /Receive Payment[^"]/, "no other hard-coded 'Receive Payment' wording remains in the form");
    assert.equal((form.match(/createBranchPayment\(/g) ?? []).length, 1, "one create path, whatever the label");
    const page = code("app/(app)/branch-manager/payments/page.tsx");
    assert.match(page, /import RecordBranchPaymentForm from "@\/components\/branches\/accounts\/RecordBranchPaymentForm";/);
    assert.equal((page.match(/<RecordBranchPaymentForm /g) ?? []).length, 1, "the Branch Manager page renders the ONE shared form exactly once");
  });
});

describe("2. access control — the branch is always the server-resolved assignment", () => {
  test("role defaults: branches view+create only; no approve/edit/delete; reports/expense-management view", () => {
    const bm = roleDefaultMap("branch_manager");
    assert.deepEqual([bm.branches.view, bm.branches.create, bm.branches.edit, bm.branches.approve, bm.branches.delete], [true, true, false, false, false]);
    assert.ok(bm.reports.view && bm["expense-management"].view && !bm["expense-management"].create);
  });
  test("every Branch Manager page resolves its branch through requireBranchManagerPage and never reads a branch id from the request", () => {
    for (const p of ["expense", "expense/categories", "reports", "receive-goods", "payments", "goods-settlement"]) {
      const src = code(`app/(app)/branch-manager/${p}/page.tsx`);
      assert.match(src, /requireBranchManagerPage\(/, p);
      assert.doesNotMatch(src, /searchParams[^\n]*branchId|sp\.branchId|params\.branchId|cookies\(|localStorage/, `${p}: no client branch id`);
    }
    assert.match(code("app/(app)/branch-manager/receive-goods/page.tsx"), /where: \{ branchId: branch\.id \}/);
    assert.match(code("app/(app)/branch-manager/goods-settlement/page.tsx"), /where: \{ branchId: branch\.id \}/);
    assert.match(code("app/(app)/branch-manager/payments/page.tsx"), /filter\(\(r\) => r\.branchId === branch\.id\)/);
    assert.match(code("app/(app)/branch-manager/reports/page.tsx"), /initialKind="branch" initialEntityId=\{branch\.id\} autoGenerate lockEntity/);
    const ws = read("components/reports/StatementWorkspace.tsx");
    assert.match(ws, /\{!lockEntity && <div className="statement-type-toggle">/); assert.match(ws, /\{!lockEntity && <div className="statement-field">/);
    assert.match(code("app/actions.ts"), /export async function getBranchStatementAction[\s\S]*?if \(!canAccessBranch\(access, input\.branchId\)\) return \{ error: "You do not have access to this branch\." \}/);
  });
  test("real database: the manager's access is exactly one branch; another branch is refused; an admin sees every branch", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const access = await getBranchAccess(fx!.managerId, "branch_manager");
    assert.deepEqual(access, { allBranches: false, branchIds: [fx!.mine.id] });
    assert.equal(canAccessBranch(access, fx!.other.id), false);
    assert.deepEqual(await getSingleAssignedBranch(fx!.managerId, "branch_manager"), { id: fx!.mine.id, name: fx!.mine.name });
    assert.deepEqual(await getBranchAccess(fx!.adminId, "general_admin"), { allBranches: true });
  });
});

describe("3. Make Payment = the existing Branch Payment action, visible to Admin (real database, direct action calls)", () => {
  test("a manager records a payment for their branch; the other branch is refused; Admin's merged list and the branch statement show the same single row", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    asManager();
    const ok = await A().createBranchPayment({ branchId: fx!.mine.id, date: "2026-09-20", amountCdf: 50_000, amountUsd: 0, method: "Cash", referenceNumber: `${tag} ref`, notes: "", exchangeRate: 2_800 });
    assert.equal(ok.ok, true, (ok as { error?: string }).error);
    const denied = await A().createBranchPayment({ branchId: fx!.other.id, date: "2026-09-20", amountCdf: 50_000, amountUsd: 0, method: "Cash", referenceNumber: "", notes: "", exchangeRate: 2_800 });
    assert.equal(denied.ok, false); assert.match((denied as { error: string }).error, /not assigned/);
    const mine = await prisma.branchPayment.findMany({ where: { branchId: fx!.mine.id } });
    assert.equal(mine.length, 1, "one transaction, never a duplicate"); assert.equal(mine[0].status, "pending");
    assert.equal(await prisma.branchPayment.count({ where: { branchId: fx!.other.id } }), 0);
    const adminRows = await fetchMergedBranchPayments({ allBranches: true }, 1000);
    assert.equal(adminRows.filter((r) => r.id === mine[0].id).length, 1, "Admin's Branch Payments list shows the manager's row");
    const managerRows = await fetchMergedBranchPayments(await getBranchAccess(fx!.managerId, "branch_manager"), 1000);
    assert.ok(managerRows.every((r) => r.branchId === fx!.mine.id), "the manager's list holds only their own branch");
    // pending → no balance effect yet; approval stays with the admin tier (branches:approve)
    assert.equal((await getBranchGoodsBalanceOnly(fx!.mine.id)).balanceCdf, 0);
    const approveAsManager = await A().approveBranchPayment(mine[0].id).catch((e: Error) => ({ ok: false, error: e.message }));
    assert.equal(approveAsManager.ok, false, "a Branch Manager cannot approve");
    asAdmin();
    assert.equal((await A().approveBranchPayment(mine[0].id)).ok, true);
    assert.equal((await getBranchGoodsBalanceOnly(fx!.mine.id)).balanceCdf, -50_000, "approved once: the existing accounting effect, exactly once");
    const stmt = (await getBranchStatement({ branchId: fx!.mine.id, from: parseBusinessDate("2026-09-01"), to: parseBusinessDate("2026-10-01") }))!.statements.find((s) => s.currency === "CDF")!;
    assert.equal(stmt.closingBalance, -50_000); assert.equal(stmt.rows.filter((r) => r.kind === "payment").length, 1);
  });
});

describe("4. Receive Goods = the existing Goods Dispatch action and rows (real database)", () => {
  test("the manager records a Goods Dispatch for their branch through the existing action (draft, warehouse-side stock movement as always); another branch is refused; Admin's list shows the same row", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    asManager();
    const before = await prisma.branchGoodsDispatch.count();
    const balanceBefore = (await getBranchGoodsBalanceOnly(fx!.mine.id)).balanceCdf;
    // 2026-10-17 Branch Manager price lock (lib/branchPriceLock.ts): for THIS role the server replaces every
    // line's price with Head Office's — so a typed-only line (no catalogue product → no Head Office price) is
    // refused by the lock itself, before the 2026-10-07 Central Stock gate ever runs.
    const typed = await A().createBranchGoodsDispatch({ branchId: fx!.mine.id, date: "2026-09-23", currency: "CDF", notes: `${tag} rg`, lines: [{ productName: `${tag} maize`, quantity: 10, unitPrice: 1_000 }] });
    assert.equal(typed.ok, false); assert.match((typed as { error: string }).error, /^Select a registered product for ".* maize" — prices are set by Head Office/);
    const central = (await prisma.branch.findFirstOrThrow({ where: { type: "warehouse", active: true }, orderBy: { sortOrder: "asc" } }));
    const maize = await prisma.product.create({ data: { name: `${tag} maize`, baseCost: 1_000, currency: "CDF", unit: "bags", status: "Active" } });
    await prisma.stockReceipt.create({ data: { branchId: central.id, productId: maize.id, quantity: 12, date: new Date("2026-09-20T00:00:00.000Z") } });
    // Head Office's price for the manager's lines is the CURRENT Central Stock price (getCentralStockPrices —
    // the figure the Central Stock screen shows; a receipt enters the engine at the catalogue cost).
    const hq = (await getCentralStockPrices()).get(maize.id)?.unitCost;
    assert.ok(hq && hq > 0, "the fixture product carries a Central price");
    // 2026-10-23: the Central Stock availability gate moved from RECORDING to APPROVAL for a Branch Manager — more than on
    // hand can be recorded (nothing is consumed until approval; tests/branchManagerSubmitWithoutCentralStock.test.ts proves the
    // approval refusal). The extra draft is removed here so the counts below stay exactly as before.
    const tooMany = await A().createBranchGoodsDispatch({ branchId: fx!.mine.id, date: "2026-09-23", currency: "CDF", notes: `${tag} rg`, lines: [{ productId: maize.id, productName: maize.name, quantity: 13, unitPrice: 1_000 }] });
    assert.equal(tooMany.ok, true, (tooMany as { error?: string }).error);
    await prisma.stockMovement.deleteMany({ where: { dispatchId: (tooMany as { id: string }).id } }); await prisma.branchGoodsDispatchLine.deleteMany({ where: { dispatchId: (tooMany as { id: string }).id } }); await prisma.branchGoodsDispatch.delete({ where: { id: (tooMany as { id: string }).id } });
    // The client sends a WRONG price (5 000) — the lock stores Head Office's price instead: total 10 × hq.
    const ok = await A().createBranchGoodsDispatch({ branchId: fx!.mine.id, date: "2026-09-23", currency: "CDF", notes: `${tag} rg`, lines: [{ productId: maize.id, productName: maize.name, quantity: 10, unitPrice: 5_000 }] });
    assert.equal(ok.ok, true, (ok as { error?: string }).error);
    const denied = await A().createBranchGoodsDispatch({ branchId: fx!.other.id, date: "2026-09-23", currency: "CDF", notes: "", lines: [{ productName: "x", quantity: 1, unitPrice: 1 }] });
    assert.equal(denied.ok, false); assert.match((denied as { error: string }).error, /not assigned/);
    assert.equal(await prisma.branchGoodsDispatch.count(), before + 1, "exactly one new dispatch");
    const row = await prisma.branchGoodsDispatch.findFirstOrThrow({ where: { branchId: fx!.mine.id, notes: `${tag} rg` }, include: { lines: true } });
    assert.deepEqual([row.status, row.totalValue, row.lines.length, row.createdById], ["draft", 10 * hq!, 1, fx!.managerId], "the existing lifecycle: created as a draft, totals computed server-side — at Head Office's price, not the client's 5 000");
    assert.equal(row.lines[0].unitPrice, hq, "Branch Manager price lock: the stored unit price is Head Office's, never the client's");
    assert.notEqual(row.lines[0].unitPrice, 5_000);
    const adminList = await prisma.branchGoodsDispatch.findMany({ where: {}, select: { id: true } });
    assert.ok(adminList.some((d) => d.id === row.id), "Admin's unrestricted Goods Dispatched query holds the manager's row");
    assert.equal((await getBranchGoodsBalanceOnly(fx!.mine.id)).balanceCdf, balanceBefore, "a draft never moves the balance — approval stays with the admin tier");
  });
  test("the manager confirms receipt of an approved dispatch to their branch (flags only, no new record); another branch's dispatch is refused", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const mk = (branchId: string) => prisma.branchGoodsDispatch.create({ data: { branchId, date: parseBusinessDate("2026-09-21"), currency: "CDF", status: "approved", totalValue: 1_000, lines: { create: [{ productName: "P", quantity: 1, unitPrice: 1_000, lineTotal: 1_000 }] } } });
    const mine = await mk(fx!.mine.id), other = await mk(fx!.other.id);
    asManager();
    const dispatchCount = await prisma.branchGoodsDispatch.count();
    assert.equal((await A().confirmBranchGoodsDispatchReceipt([mine.id])).ok, true);
    const after = await prisma.branchGoodsDispatch.findUniqueOrThrow({ where: { id: mine.id } });
    assert.ok(after.receivedAt && after.receivedById === fx!.managerId, "receipt recorded on the EXISTING dispatch");
    assert.equal(after.status, "approved", "the admin approval lifecycle is untouched");
    assert.equal(await prisma.branchGoodsDispatch.count(), dispatchCount, "no duplicate transaction");
    const denied = await A().confirmBranchGoodsDispatchReceipt([other.id]);
    assert.equal(denied.ok, false);
    assert.equal((await prisma.branchGoodsDispatch.findUniqueOrThrow({ where: { id: other.id } })).receivedAt, null);
  });
});

describe("5. Branch Expense — recordkeeping only, own branch only (real database)", () => {
  test("schema + migration are additive and nothing financial reads the table", () => {
    const schema = read("database/prisma/schema.prisma");
    assert.match(schema, /model BranchExpenseRecord \{[\s\S]*?branchId\s+String[\s\S]*?branchCategoryId\s+String\?[\s\S]*?categoryName\s+String[\s\S]*?amount\s+Float/);
    const sql = read("database/prisma/migrations/20261001120000_branch_expense_record/migration.sql");
    assert.match(sql, /CREATE TABLE "BranchExpenseRecord"/); assert.doesNotMatch(sql, /DROP |TRUNCATE|DELETE FROM|ALTER TABLE "(Branch|DailyReport|BranchExpense|CompanyExpense)" /i);
    const readers = [...walk("lib"), ...walk("app"), ...walk("components")].filter((f) => /branchExpenseRecord/i.test(code(f)));
    assert.deepEqual(readers.sort(), ["app/(app)/branch-manager/expense/page.tsx", "app/(app)/branch-manager/expense/[id]/page.tsx", "app/(app)/branch-manager/expense/report/page.tsx", "app/(app)/branch-manager/expense/categories/page.tsx", "app/actions.ts", "components/branch-manager/BranchExpenseForm.tsx", "components/branch-manager/BranchExpenseTable.tsx", "components/branch-manager/BranchCategoryManager.tsx", "lib/branchExpenseRecords.ts", "lib/expenseRateAudit.ts" /* 2026-12-11: the read-only exchange-rate audit — no screen or balance imports it */].sort(), "only the expense page, its form/table, the create action, its own loader and the read-only audit touch the table");
    for (const f of ["lib/metrics.ts", "lib/managementSummary.ts", "lib/statementBuilders.ts", "lib/reports.ts", "lib/distribution.ts", "lib/branchManagerDashboard.ts", "lib/dashboardOverview.ts"]) assert.doesNotMatch(code(f), /branchExpenseRecord/i, `${f} never reads branch expense records`);
    const act = code("app/actions.ts").slice(code("app/actions.ts").indexOf("export async function createBranchExpenseRecord("), code("app/actions.ts").indexOf("export async function createBranchExpenseRecord(") + 2200);
    assert.match(act, /requirePermission\("branches", "create"\)/); assert.match(act, /getSingleAssignedBranch\(user\.id, user\.roleRef\?\.key\)/, "the branch is the session's assignment");
    assert.doesNotMatch(act, /input\.branchId/, "a client branch id is never read");
    assert.match(act, /amount <= 0\) return/); assert.match(act, /isValidBusinessDate\(input\.date\)/);
    assert.match(read("components/branch-manager/BranchExpenseTable.tsx"), /<th>Date<\/th><th>Expense Category<\/th><th className="num">Amount<\/th><th>Description<\/th><th className="num">Actions<\/th>/, "Date · Category · Amount · Description · Actions (2026-10-02) — no status/payment/cash column");
  });
  test("recording an expense moves NO branch balance, available cash, cash ledger or General Report figure; it is visible only in the branch's own list; another branch cannot see it", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    if (!expenseTable) return t.skip("migration 20261001120000_branch_expense_record is not applied to this database — apply it to run this test");
    const category = await prisma.branchExpenseCategory.create({ data: { branchId: fx!.mine.id, name: `${tag} cat`, nameKey: `${tag} cat`.toLowerCase() } });
    const before = { balance: await getBranchGoodsBalanceOnly(fx!.mine.id), cash: await getAvailableCash(await getOverallCashCollected()), ledger: (await getCashLedger({})).length, summary: await getManagementSummary() };
    asManager();
    const res = await A().createBranchExpenseRecord({ date: "2026-09-22", categoryId: category.id, amount: 12_500, currency: "CDF", notes: "fuel" });
    assert.equal(res.ok, true, (res as { error?: string }).error);
    assert.equal((await A().createBranchExpenseRecord({ date: "2026-09-22", categoryId: category.id, amount: 0, currency: "CDF" })).ok, false, "amount must be > 0");
    assert.equal((await A().createBranchExpenseRecord({ date: "2026-02-30", categoryId: category.id, amount: 5, currency: "CDF" })).ok, false, "invalid date refused");
    const rows = await getBranchExpenseRecords(fx!.mine.id);
    assert.deepEqual(rows.map((r) => [r.date, r.categoryName, r.amount, r.currency]), [["2026-09-22", category.name, 12_500, "CDF"]]);
    assert.deepEqual(await getBranchExpenseRecords(fx!.other.id), [], "another branch's list does not contain it");
    assert.equal((await prisma.branchExpenseRecord.findFirstOrThrow({ where: { branchId: fx!.mine.id } })).createdById, fx!.managerId);
    const after = { balance: await getBranchGoodsBalanceOnly(fx!.mine.id), cash: await getAvailableCash(await getOverallCashCollected()), ledger: (await getCashLedger({})).length, summary: await getManagementSummary() };
    assert.deepEqual(after.balance, before.balance, "branch balance unchanged"); assert.deepEqual(after.cash, before.cash, "available cash unchanged");
    assert.equal(after.ledger, before.ledger, "no cash-ledger row"); assert.deepEqual(after.summary.branches, before.summary.branches); assert.deepEqual(after.summary.expenses, before.summary.expenses); assert.deepEqual(after.summary.cash, before.summary.cash);
    asAdmin();
    const adminTry = await A().createBranchExpenseRecord({ date: "2026-09-22", categoryId: category.id, amount: 5, currency: "CDF" });
    assert.equal(adminTry.ok, false, "an all-branches account has no single assigned branch to record for");
    await prisma.branchExpenseRecord.deleteMany({ where: { branchCategoryId: category.id } }); await prisma.branchExpenseCategory.delete({ where: { id: category.id } });
  });
  test("the loader tolerates a missing table only with the Prisma 'table/column does not exist' codes", () => {
    assert.equal(isBranchExpenseTableMissing(new Error("x")), false);
    assert.match(read("app/(app)/branch-manager/expense/page.tsx"), /isBranchExpenseTableMissing\(err\)/);
  });
});

describe("6. Report — the existing Branch Statement builder, Full/Summary views, own branch only", () => {
  test("the Report page composes StatementWorkspace (Full/Summary selector, currency, dates, exports) locked to the manager's branch; the export route re-checks branch access", () => {
    assert.match(read("components/reports/StatementWorkspace.tsx"), /STATEMENT_VIEWS\.map/);
    assert.match(read("app/api/statement/export/route.ts"), /canAccessBranch\(access, body\.entityId\)/);
    assert.match(read("app/api/statement/export/route.ts"), /restrictToIds: access\.allBranches \? undefined : access\.branchIds/);
  });
  test("real database: the statement action refuses another branch for the manager and serves their own", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    asManager();
    const other = await A().getBranchStatementAction({ branchId: fx!.other.id, preset: "month", currency: "CDF" });
    assert.ok("error" in other && /access/.test(other.error));
    const own = await A().getBranchStatementAction({ branchId: fx!.mine.id, preset: "year", currency: "CDF" });
    assert.ok(!("error" in own)); assert.deepEqual(own.branches.map((b) => b.branch.id), [fx!.mine.id]);
    const all = await A().getBranchStatementAction({ preset: "year", currency: "CDF" });
    assert.ok(!("error" in all) && all.branches.every((b) => b.branch.id === fx!.mine.id), "'all branches' for a manager is only their own branch");
  });
});
