// "Daily Report UI — separate submission from approval". A layout/placement change only: every
// approval control moved off the submission side into its own panel. These tests pin that split and
// prove no logic, state, permission or transaction path changed.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const code = (p: string) => read(p).split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*)/.test(l)).join("\n");
const table = code("components/daily-reports/DailyReportsTable.tsx");
const panel = code("components/daily-reports/DailyReportApprovalPanel.tsx");
const wizard = code("components/daily-reports/ReportWizard.tsx");
const actions = read("app/actions.ts");

describe("submission side carries no approval control", () => {
  test("the reports list no longer imports or renders Approve / bulk approve / approveReport", () => {
    assert.doesNotMatch(table, /ApproveButton|approveReport|Approve selected|BulkActionsBar|bulkApprove/);
  });

  test("the wizard's bottom primary action is 'Submit Daily Report', with no approval control beside it", () => {
    assert.match(wizard, /"Submit Daily Report"/);
    assert.doesNotMatch(wizard, /approveReport|ApproveButton|>Approve<|Reject/);
    // The footer is the `footer={…}` prop of the shared FormWorkspace (2026-09-24 full-screen workspace).
    const foot = wizard.slice(wizard.indexOf("footer={"));
    assert.match(foot, /Back<\/button>/); assert.match(foot, /Submit Daily Report/);
  });

  test("submitting still goes through the one existing createDailyReport call — nothing added", () => {
    assert.equal(wizard.match(/createDailyReport\(/g)?.length, 1);
  });
});

describe("approval side is separate and permission-gated", () => {
  test("the panel is rendered on the OTHER side, and only when the viewer already holds daily-reports:approve", () => {
    assert.match(table, /\{canApprove && <DailyReportApprovalPanel rows=\{rows\} \/>\}/);
    assert.match(table, /<div className="dr-submission">/);
    // 2026-09-23 "Branch Manager cannot approve": the same effective permission, through the one hard
    // role rule (canApproveDailyReports) that approveReport itself applies server-side.
    assert.match(read("app/(app)/reports-daily/page.tsx"), /canApprove=\{canApproveDailyReports\(user\.roleRef\?\.key, permissions\["daily-reports"\]\.approve\)\}/);
  });

  test("it reuses the existing approve action and the existing view modal — no new approval path", () => {
    assert.match(panel, /<ApproveButton id=\{r\.id\}/);
    assert.match(panel, /<ReportRowActions row=\{r\} canEdit=\{false\} canDelete=\{false\} canExport=\{false\} reviewOnly \/>/);
    assert.match(panel, /approveReport\(r\.id\)/);
    assert.doesNotMatch(panel, /prisma|createDailyReport|createBranch|updateDailyReport|reject/i);
  });

  test("shows report, branch, date, submitted-by, status — and approver + time for recent approvals", () => {
    for (const s of ["reportNumber(r.branchName, r.date)", "r.branchName", "fmtDate(r.date)", "Submitted by {r.createdByName}", "Pending review", "r.approvedByName", "r.approvedAtLabel"]) assert.ok(panel.includes(s), s);
  });

  test("UI hiding is not the authorization: approveReport still checks permission AND branch server-side", () => {
    const fn = actions.slice(actions.indexOf("export async function approveReport("), actions.indexOf("export async function unlockReport("));
    assert.match(fn, /requirePermission\("daily-reports", "approve"\)/);
    assert.match(fn, /checkBranchAccess\(user\.id, user\.roleRef\?\.key, existing\.branchId\)/);
  });
});

describe("nothing underneath changed", () => {
  test("Daily Report still has exactly two states and no reject action was invented", () => {
    const schema = read("database/prisma/schema.prisma");
    const model = schema.slice(schema.indexOf("model DailyReport {"), schema.indexOf("model DailyReportReceiptLine"));
    assert.match(model, /status\s+String\s+@default\("pending"\) \/\/ pending \| approved/);
    assert.doesNotMatch(actions, /export async function rejectReport\(/);
  });

  test("the approver fields are read-only additions to the row mapper", () => {
    const lib = read("lib/dailyReports.ts");
    assert.match(lib, /approvedBy: \{ select: \{ name: true \} \}/);
    assert.match(lib, /approvedByName: r\.approvedBy\?\.name \?\? null,/);
    assert.doesNotMatch(code("lib/dailyReports.ts"), /\.(create|update|delete|upsert)\(/);
  });

  test("layout stacks on narrow screens with submission first", () => {
    const css = read("app/globals.css");
    assert.match(css, /\.dr-split\.has-approval\{display:grid;grid-template-columns:minmax\(0,1fr\) 380px/);
    assert.match(css, /@media \(max-width:1280px\)\{\.dr-split\.has-approval\{grid-template-columns:minmax\(0,1fr\)\}/);
    assert.ok(table.indexOf('className="dr-submission"') < table.indexOf("<DailyReportApprovalPanel"), "submission comes first in the DOM, so it is first when stacked");
  });
});
