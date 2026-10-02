// 2026-10-02 "Remove the Receipt column and completely remove Daily Reports".
// UI-only removals: the Goods Dispatched table/modal/exports no longer show the branch receipt
// acknowledgement, and the Daily Reports feature has no routes, navigation, dashboard cards,
// shortcuts, links or frontend components left. Everything underneath is preserved: the DailyReport
// / BranchExpense / BranchGoodsDispatch.receivedAt data and schema, the server actions and their
// permission + branch guards, the permission module itself, and every financial calculation.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { MODULES, ROLE_DEFAULTS } from "../lib/permissionTypes";
import { normalizeBranchExpenseLines } from "../lib/branchExpenses";

const root = path.join(__dirname, "..");
const exists = (f: string) => fs.existsSync(path.join(root, f));
const read = (f: string) => fs.readFileSync(path.join(root, f), "utf8");
const code = (f: string) => read(f).split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*|\/\*)/.test(l)).join("\n");
const walk = (d: string): string[] => fs.readdirSync(path.join(root, d), { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(`${d}/${e.name}`) : [`${d}/${e.name}`]);
const uiFiles = () => [...walk("app"), ...walk("components"), ...walk("lib")].filter((f) => /\.(ts|tsx)$/.test(f));

describe("1. Goods Dispatched — the Receipt column is gone from the table, the detail modal and every export", () => {
  test("no Receipt header, sorter, badge or 'Awaiting branch' state; the remaining columns are exactly Reference · Date · Warehouse · Branch · USD · CDF · Rate · Status · actions", () => {
    const t = code("components/branches/accounts/BranchDispatchesTable.tsx");
    assert.doesNotMatch(t, /Receipt|Awaiting branch|receivedAt|receivedByName|receipt:/);
    assert.match(t, /\{h\("Rate", "rate"\)\}\s*\{h\("Status", "status"\)\}<th><\/th>/);
    const headers = [...t.slice(t.indexOf("<thead>"), t.indexOf("</thead>")).matchAll(/(?:h\("([^"]+)"|label="([^"]+)"|<th><\/th>)/g)].map((m) => m[1] ?? m[2] ?? "(actions)");
    assert.deepEqual(headers, ["Reference", "Date", "Warehouse", "Branch", "USD Amount", "CDF Amount", "Rate", "Status", "(actions)"]);
    assert.match(t, /<td colSpan=\{4\}>TOTAL DISPATCH VALUE<\/td>[\s\S]*?<td colSpan=\{3\}><\/td>/, "footer spans 4 + 2 + 3 = the 9 columns");
    assert.match(t, /const exportColumns = \["Reference", "Date", "Warehouse", "Branch", "Goods \/ Products", "USD Amount", "CDF Amount", "Rate", "Status", "Notes"\];/, "CSV / Excel / PDF columns carry no receipt (print uses this same table)");
    assert.doesNotMatch(code("components/branches/accounts/BranchDispatchDetailModal.tsx"), /Branch Receipt|receivedAt|Awaiting branch/);
    assert.doesNotMatch(code("components/branches/accounts/BranchDispatchRowActions.tsx"), /receivedAt|receivedByName/, "the row type no longer carries the receipt fields");
    for (const f of ["app/(app)/branches/accounts/dispatch/page.tsx", "app/(app)/branch-manager/receive-goods/page.tsx"]) assert.doesNotMatch(code(f), /receivedAt|receivedBy/, `${f}: nothing maps the receipt into the row`);
    const exp = code("app/actions.ts"); const i = exp.indexOf("export async function getBranchGoodsDispatchesExportData(");
    assert.ok(i > 0); assert.doesNotMatch(exp.slice(i, i + 3000), /receivedAt|receivedBy/, "the 'export everything' path has no receipt either");
  });
  test("the receipt DATA and its action are untouched: schema fields, confirmBranchGoodsDispatchReceipt with its daily-reports:create + own-branch guard, approval/settlement/inventory code", () => {
    const schema = read("database/prisma/schema.prisma");
    const model = schema.slice(schema.indexOf("model BranchGoodsDispatch {"), schema.indexOf("\n}\n", schema.indexOf("model BranchGoodsDispatch {")));
    assert.match(model, /receivedAt\s+DateTime\?/); assert.match(model, /receivedById\s+String\?/);
    const a = read("app/actions.ts");
    const fn = a.slice(a.indexOf("export async function confirmBranchGoodsDispatchReceipt("), a.indexOf("export async function approveReport("));
    assert.match(fn, /requirePermission\("daily-reports", "create"\)/); assert.match(fn, /checkBranchAccess\(user\.id, user\.roleRef\?\.key, branchId\)/);
    assert.match(read("lib/distribution.ts"), /export async function confirmDispatchesReceived\(/);
    for (const name of ["createBranchGoodsDispatch", "updateBranchGoodsDispatch", "approveBranchGoodsDispatch", "createBranchGoodsSettlement", "createBranchPayment"]) assert.match(a, new RegExp(`export async function ${name}\\(`), name);
  });
});

describe("2. Daily Reports — no routes, navigation, cards, shortcuts, links or frontend components remain", () => {
  test("the pages and components are deleted", () => {
    for (const f of ["app/(app)/reports-daily", "app/(app)/branch-manager/daily-reports", "components/daily-reports", "components/branch-manager/BranchDailyReportsTable.tsx", "components/branch-manager/LatestDailyReportCard.tsx"]) assert.equal(exists(f), false, `${f} still exists`);
  });
  test("no UI file links to /reports-daily or /branch-manager/daily-reports; no file imports a daily-report component; the wizard launcher helper is gone", () => {
    const offenders: string[] = [];
    for (const f of uiFiles()) {
      const src = code(f).split("\n").filter((l) => !/revalidatePath\(|"\/reports-daily", "\/reports-daily\/trash"/.test(l)).join("\n");
      if (/\/reports-daily|branch-manager\/daily-reports|components\/daily-reports|LatestDailyReportCard|BranchDailyReportsTable|ReportWizard\b|NewReportButton|DispatchReceiptConfirm|openReportWizard/.test(src)) offenders.push(f);
    }
    assert.deepEqual(offenders, []);
    assert.doesNotMatch(read("lib/toast.ts"), /openReportWizard|faraj:new-report/);
  });
  test("sidebar (every role), mobile bottom nav, workspace tiles, dashboard cards/alerts/notifications/search and the AI panel carry no Daily Reports entry", () => {
    const sb = code("components/layout/Sidebar.tsx");
    assert.doesNotMatch(sb, /Daily Reports|reports-daily|ClipboardList|badgeKey|pending/);
    assert.equal((sb.match(/group: "/g) ?? []).length, 4, "the four admin groups remain");
    const mbn = read("components/layout/MobileBottomNav.tsx");
    assert.doesNotMatch(mbn, /Daily Report|pending|mbn-badge/);
    assert.doesNotMatch(read("app/(app)/layout.tsx"), /dailyReport|reportsToday|pending=/, "the shell no longer counts today's reports");
    assert.doesNotMatch(code("components/workspace/Workspace.tsx"), /daily-reports|reports-daily/);
    assert.doesNotMatch(code("lib/workspace.ts"), /daily-reports|reports-daily|getMissingReportsSummary/);
    assert.doesNotMatch(code("lib/smartAlerts.ts"), /missing-reports|reports-daily|Daily Reports/);
    assert.doesNotMatch(code("lib/notifications.ts"), /reports-daily|getSubmittedTodayCount|key: "daily-reports"/);
    assert.doesNotMatch(code("lib/search.ts"), /reports-daily|module: "Daily Reports"/);
    assert.doesNotMatch(code("components/dashboard/DashboardFilteredSection.tsx"), /reports-daily/);
    assert.doesNotMatch(code("components/layout/FarajAIPanel.tsx"), /daily-reports|reports-daily/);
    assert.doesNotMatch(code("lib/ai.ts").slice(code("lib/ai.ts").indexOf("export type LinkType"), code("lib/ai.ts").indexOf("export type LinkType") + 400), /daily-reports/);
    assert.doesNotMatch(code("lib/aiKnowledge.ts"), /key: "daily-reports"|reports-daily/);
    assert.doesNotMatch(code("components/expenses/BranchExpensesTable.tsx"), /reports-daily|dailyReportHref/);
    assert.doesNotMatch(code("app/(app)/dashboard/page.tsx"), /getSubmittedTodayCount|totalBranches/);
    assert.match(code("lib/smartAlerts.ts"), /export async function getSmartAlerts\(\s*userId: string,\s*access: BranchAccess,\s*\)/);
  });
  test("Branch Manager screens: no Last Daily Report card, no daily-report link; the KPI row is Goods on Hand · Rank (+ Available Cash on My Branch)", () => {
    for (const f of ["app/(app)/branch-manager/dashboard/page.tsx", "app/(app)/branch-manager/my-branch/page.tsx", "app/(app)/branch-manager/reports/page.tsx", "components/branch-manager/BranchKpiRow.tsx"]) assert.doesNotMatch(code(f), /daily-reports|Daily Report|latestReport|LatestDailyReportCard/, f);
    const row = code("components/branch-manager/BranchKpiRow.tsx");
    for (const label of ["Available Cash", "Goods on Hand", "Your Branch Rank"]) assert.match(row, new RegExp(`label="${label}"`), label);
    assert.match(read("app/globals.css"), /\.bm-kpi-row-2\{grid-template-columns:repeat\(2,1fr\)\}/);
  });
});

describe("3. Preserved — data, server actions, permissions and unrelated features", () => {
  test("DailyReport / BranchExpense models and the create/update/approve/unlock/delete actions keep their guards; no table or history is dropped", () => {
    const schema = read("database/prisma/schema.prisma");
    assert.match(schema, /model DailyReport \{/); assert.match(schema, /model BranchExpense \{/);
    const model = schema.slice(schema.indexOf("model DailyReport {"), schema.indexOf("model DailyReportReceiptLine"));
    assert.match(model, /status\s+String\s+@default\("pending"\) \/\/ pending \| approved/);
    const migrations = fs.readdirSync(path.join(root, "database/prisma/migrations")).filter((d) => /daily|report/i.test(d) && /drop|remove/i.test(d));
    assert.deepEqual(migrations, [], "no migration drops Daily Report data");
    const a = read("app/actions.ts");
    const body = (fn: string, next: string) => a.slice(a.indexOf(`export async function ${fn}(`), a.indexOf(`export async function ${next}(`));
    assert.match(body("createDailyReport", "updateDailyReport"), /requirePermission\("daily-reports", "create"\)[\s\S]*checkBranchAccess\(/);
    assert.match(body("updateDailyReport", "deleteDailyReport"), /requirePermission\("daily-reports", "edit"\)/);
    const approve = body("approveReport", "unlockReport");
    assert.match(approve, /requirePermission\("daily-reports", "approve"\)/); assert.match(approve, /checkBranchAccess\(user\.id, user\.roleRef\?\.key, existing\.branchId\)/);
    assert.doesNotMatch(a, /export async function rejectReport\(/);
    const writers = [...code("app/actions.ts").matchAll(/dailyReport\.update\(\{[^)]*status: "approved"/g)];
    assert.equal(writers.length, 1, "approveReport is still the only writer of status 'approved'");
    assert.match(read("lib/dailyReports.ts"), /approvedByName: r\.approvedBy\?\.name \?\? null,/);
    assert.doesNotMatch(code("lib/dailyReports.ts"), /\.(create|update|delete|upsert)\(/, "the row mapper is read-only");
    assert.match(read("lib/branchManagerDashboard.ts"), /include: DAILY_REPORT_INCLUDE/, "the Branch Manager loader still reads the branch's reports (data untouched)");
  });
  test("the daily-reports permission module and every role default are unchanged; the permission matrix still lists it", () => {
    assert.ok((MODULES as readonly string[]).includes("daily-reports"));
    assert.deepEqual([...(ROLE_DEFAULTS.branch_manager["daily-reports"] ?? [])], ["view", "create", "edit"]);
    assert.deepEqual([...(ROLE_DEFAULTS.accountant["daily-reports"] ?? [])], ["view"]);
    assert.match(read("components/users/PermissionMatrixForm.tsx"), /daily-reports/);
  });
  test("Branch Expense (historical) contract and the unrelated branch workflows are untouched", () => {
    const r = normalizeBranchExpenseLines([{ category: "Transport", description: "", amount: 500, currency: "CDF" }]);
    assert.ok(r.ok); assert.equal(r.lines[0].description, "Transport");
    for (const f of ["app/(app)/branch-manager/expense/page.tsx", "app/(app)/branch-manager/payments/page.tsx", "app/(app)/branch-manager/goods-settlement/page.tsx", "app/(app)/branch-manager/receive-goods/page.tsx", "app/(app)/branches/accounts/dispatch/page.tsx", "app/(app)/finance/expenses/page.tsx"]) assert.ok(exists(f), f);
    assert.match(read("components/expenses/BranchExpensesTable.tsx"), /\{h\("Daily Report", "report"\)\}\{h\("Status", "status"\)\}/, "the historical Branch Expenses tab still shows its report number and status, as text");
  });
});
