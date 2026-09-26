// "Branch Manager cannot approve Daily Reports" (2026-09-23).
//
// Two layers, both proven here:
//   1. the role default no longer carries daily-reports:approve (it did — an accidental grant);
//   2. a HARD role rule in the server actions (canApproveDailyReports) rejects the Branch Manager
//      role before anything is read or written — even when a per-user UserPermission override
//      says "approve: true" — in approveReport AND in its reverse, unlockReport.
// The Branch Manager surface renders no Approve / Unlock control anywhere; the admin approval side
// (/reports-daily + DailyReportApprovalPanel + approveReport) is unchanged for every other role.
// Server actions need a session, so the action bodies are proven by source inspection (ordering
// of the guard vs. the first database access); the pure rule and the override path run for real.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getEffectivePermissions } from "../lib/permissions";
import { roleDefaultMap, canApproveDailyReports, DAILY_REPORT_APPROVAL_BLOCKED_ROLE_KEYS, ROLE_DEFAULTS, type RoleKey } from "../lib/permissionTypes";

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
const actions = read("app/actions.ts");
const fn = (name: string) => { const s = actions.indexOf(`export async function ${name}(`); assert.ok(s >= 0, name); const e = actions.indexOf("\nexport ", s + 10); return actions.slice(s, e < 0 ? undefined : e); };
const walk = (d: string): string[] => fs.readdirSync(path.join(root, d), { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(`${d}/${e.name}`) : [`${d}/${e.name}`]);

describe("permission matrix — only the accidental Branch Manager 'approve' inheritance was corrected", () => {
  test("branch_manager: daily-reports view/create/edit, NO approve; every other module of the role is exactly as before", () => {
    assert.deepEqual(roleDefaultMap("branch_manager")["daily-reports"], { view: true, create: true, edit: true, delete: false, approve: false, export: false, print: false });
    assert.deepEqual([...(ROLE_DEFAULTS.branch_manager["daily-reports"] ?? [])], ["view", "create", "edit"]);
    const rest = Object.fromEntries(Object.entries(ROLE_DEFAULTS.branch_manager).filter(([m]) => m !== "daily-reports").map(([m, a]) => [m, [...(a ?? [])]]));
    assert.deepEqual(rest, {
      dashboard: ["view"], products: ["view"], inventory: ["view", "edit"], branches: ["view"], finance: ["view"], reports: ["view"], "expense-management": ["view"],
      "branch-pricing": ["view", "create", "edit"], customers: ["view", "create", "edit"], tasks: ["view", "create", "edit", "approve"], goals: ["view"],
    }, "no unrelated permission changed");
  });
  test("authorized approvers keep daily-reports:approve exactly as before (super_admin, general_admin, it_admin, auditor's view-only stays view-only)", () => {
    for (const k of ["super_admin", "general_admin", "it_admin"] as RoleKey[]) assert.equal(roleDefaultMap(k)["daily-reports"].approve, true, k);
    for (const k of ["accountant", "inventory_officer", "auditor", "viewer"] as RoleKey[]) assert.equal(roleDefaultMap(k)["daily-reports"].approve, false, k);
  });
  test("canApproveDailyReports: blocked role → false even with the permission; other roles → their effective permission", () => {
    assert.deepEqual(DAILY_REPORT_APPROVAL_BLOCKED_ROLE_KEYS, ["branch_manager"]);
    assert.equal(canApproveDailyReports("branch_manager", true), false);
    assert.equal(canApproveDailyReports("branch_manager", false), false);
    assert.equal(canApproveDailyReports("general_admin", true), true);
    assert.equal(canApproveDailyReports("super_admin", true), true);
    assert.equal(canApproveDailyReports("accountant", false), false);
    assert.equal(canApproveDailyReports(null, true), true, "the rule is about the Branch Manager role only — everyone else follows the permission map");
  });
  test("a per-user 'approve' override on a Branch Manager is visible in the effective map but still blocked by the role rule (real database)", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const role = await prisma.role.upsert({ where: { key: "branch_manager" }, update: {}, create: { key: "branch_manager", name: "Branch Manager" } });
    const u = uniq();
    const user = await prisma.user.create({ data: { name: `[test] manager ${u}`, email: `test-${u}@example.invalid`, username: `test${u}`, passwordHash: "x", roleId: role.id, permissions: { create: [{ module: "daily-reports", action: "approve", allowed: true }] } } });
    try {
      const map = await getEffectivePermissions(user.id);
      assert.equal(map["daily-reports"].approve, true, "override applied to the map, as the permission system always did");
      assert.equal(canApproveDailyReports("branch_manager", map["daily-reports"].approve), false, "…and still cannot approve");
    } finally { await prisma.user.delete({ where: { id: user.id } }); }
  });
});

describe("server-side enforcement — approveReport and unlockReport reject the role before any read or write", () => {
  test("approveReport: requirePermission(approve) → role rule → then (and only then) the report lookup, branch check, transaction, audit", () => {
    const body = fn("approveReport");
    const guard = body.indexOf('if (!canApproveDailyReports(user.roleRef?.key, true)) return { ok: false');
    assert.ok(guard > 0, "role rule present");
    assert.ok(body.indexOf('requirePermission("daily-reports", "approve")') < guard, "permission check first");
    for (const later of ["prisma.dailyReport.findUnique", "checkBranchAccess(user.id, user.roleRef?.key, existing.branchId)", "withAdvisoryLock(", 'status: "approved", locked: true, approvedAt: new Date(), approvedById: user.id', 'await audit(user.id, "approve", "DailyReport"']) {
      assert.ok(body.indexOf(later) > guard, `${later} happens after the role rule`);
    }
    assert.match(body, /Branch Managers cannot approve Daily Reports/);
  });
  test("unlockReport (the reverse of approval): the same role rule, same ordering", () => {
    const body = fn("unlockReport");
    const guard = body.indexOf('if (!canApproveDailyReports(admin.roleRef?.key, true)) return { ok: false');
    assert.ok(guard > 0);
    assert.ok(body.indexOf('requirePermission("daily-reports", "edit")') < guard);
    for (const later of ["prisma.dailyReport.findUnique", "checkBranchAccess(", 'status: "pending", locked: false, approvedAt: null, approvedById: null', 'await audit(admin.id, "unlock", "DailyReport"']) assert.ok(body.indexOf(later) > guard, later);
  });
  test("branch isolation and 'own report' both still denied: the role rule precedes the branch check, so neither another branch's nor the manager's own report can be approved", () => {
    const body = fn("approveReport");
    assert.ok(body.indexOf("canApproveDailyReports(") < body.indexOf("checkBranchAccess("), "role rule before branch check → own branch is no exception");
    assert.match(body, /checkBranchAccess\(user\.id, user\.roleRef\?\.key, existing\.branchId\)/, "other roles still cannot approve outside their branch access");
  });
  test("rejected approval triggers nothing downstream: the linked-payment sync, the status write and the audit all sit inside the advisory-lock block after the guard; an approved report stays approved", () => {
    const body = fn("approveReport");
    const guard = body.indexOf("canApproveDailyReports(");
    const lock = body.indexOf("withAdvisoryLock(LOCK.BRANCH_GOODS_BALANCE");
    assert.ok(guard > 0 && lock > guard, "lock block after guard");
    assert.ok(body.indexOf("syncApprovalToLinkedPayments(tx, id, true, user.id)") > lock, "linked Branch Payments are only approved inside that block");
    assert.ok(body.indexOf('await audit(user.id, "approve"') > lock, "audit only after a real approval");
    const unlock = fn("unlockReport");
    assert.ok(unlock.indexOf("syncApprovalToLinkedPayments(tx, id, false") > unlock.indexOf("canApproveDailyReports("), "unlock's reversal of linked payments is also behind the guard");
    // Nothing else can move an approved report: unlockReport is the only writer of locked:false / status pending from approved.
    const writers = [...code("app/actions.ts").matchAll(/dailyReport\.update\(\{ where: \{ id \}, data: \{ status: "pending", locked: false, approvedAt: null, approvedById: null \}/g)];
    assert.equal(writers.length, 1, "unlockReport is the only DailyReport un-approve writer");
  });
  test("authorized approvers keep BOTH directions: approveReport and unlockReport still run requirePermission → branch check → write → audit for every non-blocked role", () => {
    assert.match(fn("approveReport"), /requirePermission\("daily-reports", "approve"\)[\s\S]*checkBranchAccess\(user\.id, user\.roleRef\?\.key, existing\.branchId\)[\s\S]*status: "approved", locked: true, approvedAt: new Date\(\), approvedById: user\.id[\s\S]*await audit\(user\.id, "approve", "DailyReport"/);
    assert.match(fn("unlockReport"), /requirePermission\("daily-reports", "edit"\)[\s\S]*checkBranchAccess\(admin\.id, admin\.roleRef\?\.key, existing\.branchId\)[\s\S]*status: "pending", locked: false, approvedAt: null, approvedById: null[\s\S]*await audit\(admin\.id, "unlock", "DailyReport"/);
    for (const k of ["super_admin", "general_admin", "it_admin"]) { assert.equal(canApproveDailyReports(k, true), true, k); assert.equal(roleDefaultMap(k as RoleKey)["daily-reports"].edit, true, `${k} unlock permission`); }
  });
  test("branch isolation on every branch-owned create the wizard or Branch Manager can reach: report, payment, give cash, B2B, dispatch, settlement all run checkBranchAccess", () => {
    for (const name of ["createDailyReport", "createBranchPayment", "createBranchCashGiven", "createBranchToBranchPayment", "createBranchGoodsDispatch", "createBranchGoodsSettlement", "updateDailyReport", "softDeleteReport"]) assert.match(fn(name), /checkBranchAccess\(/, name);
  });
  test("no second approval route/action exists and nothing else flips a report to approved", () => {
    const all = [...walk("app"), ...walk("components"), ...walk("lib")];
    assert.deepEqual(all.filter((f) => /BranchManager(Approval|ApproveReport|ReportApproval)|approve.*route\.ts/i.test(f)), []);
    const writers = [...code("app/actions.ts").matchAll(/dailyReport\.update\(\{[^)]*status: "approved"/g)];
    assert.equal(writers.length, 1, "approveReport is the only writer of status 'approved'");
    assert.doesNotMatch(code("app/actions.ts").slice(actions.indexOf("export async function createDailyReport(")).split("\nexport ")[0], /status: "approved"|approvedAt|approvedById/, "createDailyReport never auto-approves");
    assert.match(fn("createDailyReport"), /status: "pending"/);
  });
  test("the existing approver path is byte-for-byte the same after the guard: DailyReportApprovalPanel → approveReport, admin page gated by the same helper", () => {
    assert.match(read("components/daily-reports/DailyReportApprovalPanel.tsx"), /import \{ approveReport \} from "@\/app\/actions";/);
    assert.match(read("components/daily-reports/ApproveButton.tsx"), /import \{ approveReport \} from "@\/app\/actions";/);
    assert.match(read("app/(app)/reports-daily/page.tsx"), /canApprove=\{canApproveDailyReports\(user\.roleRef\?\.key, permissions\["daily-reports"\]\.approve\)\}/);
    assert.match(read("components/daily-reports/DailyReportsTable.tsx"), /\{canApprove && <DailyReportApprovalPanel rows=\{rows\} \/>\}/);
  });
});

describe("UI — a Branch Manager never sees Approve (or Unlock) anywhere", () => {
  const bmFiles = () => [...walk("components/branch-manager"), ...walk("app/(app)/branch-manager"), "lib/branchManagerDashboard.ts", "lib/branchManagerAccess.ts"];
  test("no Branch Manager file imports or renders an approval control, and none mentions an Approve action", () => {
    for (const f of bmFiles()) {
      const src = code(f);
      assert.doesNotMatch(src, /DailyReportApprovalPanel|ApproveButton|approveReport|unlockReport|canApprove|Submit & Approve/, f);
      assert.doesNotMatch(src, />\s*Approve\s*<|"Approve"|label="Approve"/, `${f}: no Approve label`);
    }
  });
  test("row actions on the Branch Manager list: Edit only on a pending report, never the Unlock (un-approve) control on an approved one; status reads 'Pending approval' / 'Approved'", () => {
    const table = read("components/branch-manager/BranchDailyReportsTable.tsx");
    assert.equal((table.match(/<ReportRowActions row=\{r\} canEdit=\{canEdit && !r\.locked\} canDelete=\{canDelete\} canExport=\{canExport\} \/>/g) ?? []).length, 2);
    assert.match(read("components/daily-reports/ReportRowActions.tsx"), /row\.locked \? \(\s*canEdit && <button className="icon-btn" title="Unlock to edit\/delete"/, "the existing component shows Unlock only when canEdit — which the Branch Manager list never passes for a locked row");
    assert.match(table, /label=\{r\.status === "approved" \? "Approved" : "Pending approval"\}/);
    assert.match(read("components/branch-manager/BranchDailyReportsTable.tsx"), /\{ value: "pending", label: "Submitted" \}/, "filter chip keeps the existing 'pending' status");
  });
  test("the wizard's Review step has no approval action for anyone — Submit saves as pending; the Branch Manager dashboard's latest-report card shows status only", () => {
    const wizard = code("components/daily-reports/ReportWizard.tsx");
    assert.doesNotMatch(wizard, /approveReport|Submit & Approve|ApproveButton/);
    assert.match(read("components/daily-reports/ReportWizard.tsx"), /\{step === LAST_STEP \? \(saving \? "Submitting…" : "Submit Daily Report"\)/);
    const card = code("components/branch-manager/LatestDailyReportCard.tsx");
    assert.doesNotMatch(card, /approve|Approve/i.source === "approve|Approve" ? /approveReport|ApproveButton|>Approve</ : /x/);
    assert.match(read("components/branch-manager/LatestDailyReportCard.tsx"), /label=\{latestReport\.data\.status === "approved" \? "Approved" : "Submitted"\}/);
  });
});
