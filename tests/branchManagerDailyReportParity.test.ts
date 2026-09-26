// "Final Branch Manager Daily Report regression + Stock In fix" (2026-09-23) — the parity matrix.
//
// The Branch Manager has NO Daily Report implementation of their own: /branch-manager/daily-reports
// is a list that opens the one global ReportWizard (create), renders the one ReportRowActions
// (view / edit / delete / print) — never an approval control — all of which call
// the same server actions every other role calls. Each row of the ticket's matrix is verified here
// from the code that actually runs — never assumed. Server actions need a session, so their gates,
// dedup and audit calls are proven by source inspection; the data rules (drafts and pending rows
// outside the balance, expenses outside cash) are proven against a real database.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getBranchGoodsBalanceOnly, getAvailableCash } from "../lib/metrics";
import { getBranchDailyReportRows } from "../lib/branchManagerDashboard";
import { mapDailyReportRow, DAILY_REPORT_INCLUDE } from "../lib/dailyReports";
import { reportNumber } from "../lib/format";
import { roleDefaultMap, REPORT_EXPORT_ROLE_KEYS, canExportReports } from "../lib/permissionTypes";
import { storedOpeningBalanceSign } from "../lib/accountSigns";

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
const wizard = read("components/daily-reports/ReportWizard.tsx");
const rowActions = read("components/daily-reports/ReportRowActions.tsx");
const bmPage = read("app/(app)/branch-manager/daily-reports/page.tsx");
const bmTable = read("components/branch-manager/BranchDailyReportsTable.tsx");
const fn = (name: string) => { const s = actions.indexOf(`export async function ${name}(`); assert.ok(s >= 0, name); const e = actions.indexOf("\nexport ", s + 10); return actions.slice(s, e < 0 ? undefined : e); };
const walk = (d: string): string[] => fs.readdirSync(path.join(root, d), { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(`${d}/${e.name}`) : [`${d}/${e.name}`]);
const bmFiles = () => [...walk("components/branch-manager"), ...walk("app/(app)/branch-manager"), "lib/branchManagerDashboard.ts", "lib/branchManagerAccess.ts"];

describe("ONE implementation: the Branch Manager surface only composes the existing Daily Report components", () => {
  test("no Branch Manager wizard / edit / view / delete / export / approval implementation exists anywhere", () => {
    const all = [...walk("app"), ...walk("components"), ...walk("lib")];
    assert.deepEqual(all.filter((f) => /BranchManager(Report|DailyReport|Edit|View)|branch-manager\/.*(Wizard|Edit|Approval)/i.test(f)), []);
    for (const f of bmFiles()) {
      const src = code(f);
      assert.doesNotMatch(src, /createDailyReport|updateDailyReport|softDeleteReport|unlockReport|approveReport|getDailyReportsExportData|createBranchGoodsDispatch|createLinkedBranchPaymentForReport|audit\(/, `${f} never calls a Daily Report action or writes an audit row itself`);
      assert.doesNotMatch(src, /prisma\.(dailyReport|branchPayment|branchGoodsDispatch|branchExpense)\.(create|update|delete|upsert)/, `${f} never writes a report/payment/dispatch/expense`);
      assert.doesNotMatch(src, /Math\.abs\(/, `${f}: no Math.abs`);
      assert.doesNotMatch(src, /toISOString\(\)\.slice|T00:00:00/, `${f}: business dates only through the existing utilities`);
    }
    assert.match(bmTable, /import ReportRowActions from "@\/components\/daily-reports\/ReportRowActions"/);
        assert.match(bmTable, /import NewReportButton from "@\/components\/daily-reports\/NewReportButton"/);
    assert.match(read("app/(app)/layout.tsx"), /<ReportWizard branches=\{branches\} tz=\{tz\} \/>/, "the one wizard, mounted once for every role");
    assert.doesNotMatch(code("components/daily-reports/ReportWizard.tsx"), /branch_manager|roleKey|isBranchManager/, "the wizard has no role branching at all");
  });
});

describe("Matrix rows — each verified from the code that runs", () => {
  test("SETUP: same wizard Step 1 — scoped branch list (auto-selected + disabled for one branch), business-date default, createDailyReport gate + own-branch + unique(branch,date)", () => {
    assert.match(read("app/(app)/layout.tsx"), /prisma\.branch\.findMany\(\{ where: \{ type: "branch", active: true, \.\.\.branchIdWhere\(access\) \}/);
    assert.match(wizard, /value=\{branchId\} disabled=\{branches\.length <= 1\}/);
    assert.match(wizard, /useState\(todayInZone\(tz\)\)/);
    const create = fn("createDailyReport");
    assert.match(create, /requirePermission\("daily-reports", "create"\)/); assert.match(create, /checkBranchAccess\(user\.id, user\.roleRef\?\.key, input\.branchId\)/);
    assert.match(create, /const date = parseBusinessDate\(input\.date\);/);
    assert.match(read("database/prisma/schema.prisma"), /@@unique\(\[branchId, date\]\)/); assert.match(create, /err\.code === "P2002"/);
    assert.match(bmTable, /openReportWizard\(branchId\)/, "Branch Manager 'New Report' opens that same wizard on their own branch");
  });
  test("STOCK IN: same embedded RecordBranchDispatchForm, same createBranchGoodsDispatch/updateBranchGoodsDispatch (gate: branches:create OR daily-reports:create, then own branch), Confirm Received untouched for other contexts", () => {
    assert.match(wizard, /<RecordBranchDispatchForm\s+key=\{dispatchKey\} ref=\{dispatchFormRef\}/);
    assert.match(fn("getDailyReportDispatchFormContext"), /requirePermission\("daily-reports", "create"\)[\s\S]*checkBranchAccess\(user\.id, user\.roleRef\?\.key, branchId\)\) return denied;/);
    assert.doesNotMatch(fn("getDailyReportDispatchFormContext"), /hasPermission\(user\.id, "branches", "create"\)/);
    assert.match(fn("createBranchGoodsDispatch"), /requireBranchDispatchRecorder\("create"\)[\s\S]*checkBranchAccess\(user\.id, user\.roleRef\?\.key, v\.branch\.id\)[\s\S]*recentSubmitWindow\(\)[\s\S]*await audit\(user\.id, "create", "BranchGoodsDispatch"/);
    assert.match(fn("updateBranchGoodsDispatch"), /if \(viaDailyReport && existing\.createdById !== user\.id\) return \{ ok: false/);
    assert.match(read("components/daily-reports/DispatchReceiptConfirm.tsx"), /Confirm Received/); assert.match(fn("confirmBranchGoodsDispatchReceipt"), /requirePermission\("daily-reports", "create"\)/);
    assert.match(wizard, /!dispatchContext\.canDispatch \? \(\s*<DispatchReceiptConfirm/, "still rendered whenever the context denies the form");
    assert.deepEqual(roleDefaultMap("branch_manager").branches, { view: true, create: false, edit: false, delete: false, approve: false, export: false, print: false }, "no role default changed");
  });
  test("BRANCH PAYMENT: same wizard Step 3 — canonical balance + computeBranchPaymentEffect preview; saved by createDailyReport through createLinkedBranchPaymentForReport (same validation, dedup, dailyReportId link, pending until approval)", () => {
    assert.match(wizard, /getBranchGoodsBalanceForForm\(branchId\)/); assert.match(wizard, /computeBranchPaymentEffect\(balance\.balanceCdf, balance\.balanceUsd, cdfVal, usdVal, rateVal \|\| null\)/);
    assert.match(wizard, /if \(rateVal <= 0\) return "Enter the exchange rate\.";/);
    assert.match(fn("createDailyReport"), /createLinkedBranchPaymentForReport\(tx, user\.id, input\.branchId, date, input\.payment!, created\.id\)/);
    const link = read("lib/branchDailyLink.ts");
    assert.match(link, /validateBothCurrencyPaymentAmounts\(amountCdf, amountUsd, exchangeRate\)/); assert.match(link, /const dup = await tx\.branchPayment\.findFirst\(\{ where: \{ branchId, date, amountCdf, amountUsd, createdAt: \{ gte: recentSubmitWindow\(\) \} \} \}\);/);
    assert.match(link, /createdById: userId, dailyReportId,/);
  });
  test("NO EXPENSES STEP (2026-09-27): the wizard collects no expenses, create/update neither read nor write them, and historical Branch Expenses are carried over unchanged; no balance/cash code reads them", () => {
    assert.doesNotMatch(code("components/daily-reports/ReportWizard.tsx"), /BRANCH_EXPENSE_CATEGORIES|Add another expense|Expenses today|expenses:|Total Branch Expenses/);
    assert.doesNotMatch(fn("createDailyReport"), /normalizeBranchExpenseLines|input\.expenses/); assert.doesNotMatch(fn("updateDailyReport"), /normalizeBranchExpenseLines|input\.expenses|branchExpense\.(deleteMany|createMany)/);
    assert.match(fn("createDailyReport"), /carriedExpenses/, "a resubmit re-attaches the replaced report's historical expenses");
    const metrics = code("lib/metrics.ts");
    assert.doesNotMatch(metrics, /branchExpense\.|BranchExpense\b/, "no balance/cash code reads Branch Expenses");
  });
  test("REVIEW + SUBMIT: same wizard last step (dispatch summary from the saved dispatch, payment effect) and the same Submit (createDailyReport → status pending, audit, revalidate); Submit button disabled while saving", () => {
    assert.match(wizard, /dispatchSummary\.lines\.map/); assert.match(wizard, /Total Goods Dispatched/);
    assert.match(wizard, /if \(step === LAST_STEP\) \{ submit\(\); return; \}/); assert.match(wizard, /const res = await createDailyReport\(\{/);
    assert.match(wizard, /disabled=\{saving \|\| advancing \|\| \(step === 1 && !dispatchContext\)\}/);
    assert.match(fn("createDailyReport"), /status: "pending"/); assert.match(fn("createDailyReport"), /withAdvisoryLock\(LOCK\.CREATE_DEDUP, input\.branchId/);
    assert.match(fn("createDailyReport"), /await audit\(user\.id, "create", "DailyReport"/); assert.match(fn("createDailyReport"), /revalidatePath\("\/reports-daily"\)/);
  });
  test("VIEW / EDIT / DELETE / EXPORT: the one ReportRowActions — view modal, edit modal → updateDailyReport (locked/trash/own-branch rules), delete → softDeleteReport (Trash, audit), print → /print/custom; export roles unchanged", () => {
    assert.match(rowActions, /import \{ updateDailyReport, softDeleteReport, unlockReport \} from "@\/app\/actions";/);
    assert.match(rowActions, /window\.open\(`\/print\/custom\?\$\{qs\}`, "_blank"\)/);
    assert.equal((bmTable.match(/<ReportRowActions row=\{r\} canEdit=\{canEdit && !r\.locked\} canDelete=\{canDelete\} canExport=\{canExport\} \/>/g) ?? []).length, 2, "mobile card + desktop row, both the existing actions (Edit only while pending — no Unlock for the Branch Manager)");
    assert.doesNotMatch(bmTable, /setEdit|setView|confirmDelete|<form|window\.open/, "no row action of its own");
    const upd = fn("updateDailyReport");
    assert.match(upd, /requirePermission\("daily-reports", "edit"\)/); assert.match(upd, /existing\.deletedAt\) return/); assert.match(upd, /existing\.locked\) return/); assert.match(upd, /checkBranchAccess\(admin\.id, admin\.roleRef\?\.key, existing\.branchId\)/);
    const del = fn("softDeleteReport");
    assert.match(del, /requirePermission\("daily-reports", "delete"\)/); assert.match(del, /existing\.locked\) return/); assert.match(del, /checkBranchAccess\(admin\.id, admin\.roleRef\?\.key, existing\.branchId\)/);
    assert.match(del, /data: \{ deletedAt: new Date\(\), deletedById: admin\.id \}/); assert.match(del, /await audit\(admin\.id, "delete", "DailyReport"/);
    assert.deepEqual([...REPORT_EXPORT_ROLE_KEYS], ["super_admin", "general_admin"]); assert.equal(canExportReports("branch_manager"), false);
    assert.match(bmPage, /canExport=\{canExportReports\(roleKey\)\}/, "same export rule as /reports-daily (a Branch Manager gets no export/print, exactly as before)");
    assert.match(fn("getDailyReportsExportData"), /requirePermission\("daily-reports", "view"\)/);
  });
  test("APPROVAL / STATUS: the existing statuses are pending and approved (+ Trash via deletedAt); approveReport locks, unlockReport reverts, both own-branch + audited; the Branch Manager page shows status only — never an approval control", () => {
    assert.match(read("lib/dailyReports.ts"), /status: \(r\.status === "approved" \? "approved" : "pending"\) as "approved" \| "pending"/);
    const appr = fn("approveReport");
    assert.match(appr, /requirePermission\("daily-reports", "approve"\)/); assert.match(appr, /checkBranchAccess\(user\.id, user\.roleRef\?\.key, existing\.branchId\)/);
    assert.match(appr, /data: \{ status: "approved", locked: true, approvedAt: new Date\(\), approvedById: user\.id \}/); assert.match(appr, /await audit\(user\.id, "approve", "DailyReport"/);
    assert.match(fn("unlockReport"), /requirePermission\("daily-reports", "edit"\)[\s\S]*status: "pending", locked: false/);
    assert.match(read("components/daily-reports/DailyReportApprovalPanel.tsx"), /import \{ approveReport \} from "@\/app\/actions";/);
    // Branch Manager: NO approval surface (2026-09-23) — see branchManagerCannotApprove.test.ts.
    assert.doesNotMatch(code("components/branch-manager/BranchDailyReportsTable.tsx"), /DailyReportApprovalPanel|ApproveButton|canApprove/); assert.doesNotMatch(code("app/(app)/branch-manager/daily-reports/page.tsx"), /canApprove/);
    assert.match(bmTable, /\{ value: "", label: "All" \}, \{ value: "pending", label: "Submitted" \}, \{ value: "approved", label: "Approved" \}/, "no invented statuses");
  });
  test("PERMISSIONS: daily-reports view/create/edit/delete/approve + the role-based export rule — the same names the actions use; nothing new", () => {
    assert.match(bmPage, /requireBranchManagerPage\("daily-reports", "view"\)/);
    assert.match(bmPage, /getEffectivePermissions\(userId\)/);
    for (const a of ["create", "edit", "delete"]) assert.match(bmPage, new RegExp(`permissions\\["daily-reports"\\]\\.${a}`), a);
    const used = new Set([...actions.matchAll(/requirePermission\("daily-reports", "(\w+)"\)/g)].map((m) => m[1]));
    assert.deepEqual([...used].sort(), ["approve", "create", "delete", "edit", "view"]);
    assert.deepEqual(roleDefaultMap("branch_manager")["daily-reports"], { view: true, create: true, edit: true, delete: false, approve: false, export: false, print: false });
  });
  test("BRANCH ACCESS: the page's branch is the guard's own-branch result, the list query is bound to it, no client id is read; every report action re-checks checkBranchAccess", () => {
    assert.match(bmPage, /const \{ user, allowed, branch \} = await requireBranchManagerPage/); assert.match(bmPage, /<Body branchId=\{branch\.id\}/);
    assert.match(bmPage, /getBranchDailyReportRows\(branchId, tz, status\)/);
    assert.doesNotMatch(bmPage, /sp\.branchId|searchParams\.branchId|\?branchId/);
    assert.match(read("lib/branchManagerDashboard.ts"), /prisma\.dailyReport\.findMany\(\{ where: \{ branchId, deletedAt: null, \.\.\.\(status \? \{ status \} : \{\}\) \}/);
    for (const name of ["createDailyReport", "updateDailyReport", "softDeleteReport", "approveReport", "unlockReport", "createBranchGoodsDispatch", "getDailyReportDispatchFormContext", "confirmBranchGoodsDispatchReceipt"]) assert.match(fn(name), /checkBranchAccess\(/, name);
  });
  test("BUSINESS DATE / CURRENCY / ACCOUNTING / CASH: the wizard and the actions use todayInZone + parseBusinessDate, currencySettlementMath, and the fold/cash chain that reads APPROVED rows only", () => {
    assert.match(wizard, /todayInZone\(tz\)/); assert.doesNotMatch(code("components/daily-reports/ReportWizard.tsx"), /toISOString\(\)\.slice|T00:00:00|new Date\(\)\.toLocale/);
    assert.match(fn("createDailyReport"), /parseBusinessDate\(input\.date\)/);
    assert.match(wizard, /import \{ computeBranchPaymentEffect \} from "@\/lib\/currencySettlementMath";/);
    const metrics = read("lib/metrics.ts");
    assert.match(metrics, /goodsDispatches: \{ where: \{ status: "approved" \}/); assert.match(metrics, /payments: \{ where: \{ status: "approved" \}/);
    assert.match(read("lib/branchManagerDashboard.ts"), /getBranchesWithGoodsBalances\(\[branch\.id\]/); assert.match(read("lib/branchManagerDashboard.ts"), /getAvailableCash\(\)/);
  });
  test("AUDIT: create / update / delete / approve / unlock / dispatch each write the existing audit row; the Branch Manager surface adds none of its own", () => {
    for (const [name, verb] of [["createDailyReport", "create"], ["updateDailyReport", "update"], ["softDeleteReport", "delete"], ["approveReport", "approve"], ["unlockReport", "unlock"]] as const) assert.match(fn(name), new RegExp(`await audit\\(\\w+\\.id, "${verb}", "DailyReport"`), name);
    assert.match(fn("createBranchGoodsDispatch"), /await audit\(user\.id, "create", "BranchGoodsDispatch"/);
  });
});

describe("Data parity against a real database", () => {
  test("a submitted (pending) report with a linked pending payment, expenses and a draft dispatch: the Branch Manager list shows the same mapped row as /reports-daily; balance and Available Cash move only on approval", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const b = await prisma.branch.create({ data: { name: `[test] parity ${uniq()}`, type: "branch" } });
    try {
      await prisma.branchGoodsOpeningBalance.create({ data: { branchId: b.id, amountCdf: storedOpeningBalanceSign() * 5_000_000, amountUsd: 0, effectiveDate: new Date("2026-09-01"), convention: "legacy" } });
      const bal0 = await getBranchGoodsBalanceOnly(b.id); const cash0 = await getAvailableCash();
      // Exactly what createDailyReport writes for a wizard submission with Step 2 + Step 3 + Step 4 filled.
      const report = await prisma.dailyReport.create({ data: { branchId: b.id, date: new Date("2026-09-10"), cashCdf: 700_000, cashUsd: 0, status: "pending", expenses: { create: [{ category: "Transport", description: "Fuel", amount: 50_000, currency: "CDF" }] } } });
      const payment = await prisma.branchPayment.create({ data: { branchId: b.id, date: new Date("2026-09-10"), amountCdf: 700_000, amountUsd: 0, settlementDirection: "both", flowDirection: "branch_to_us", exchangeRate: null, status: "pending", dailyReportId: report.id } });
      const dispatch = await prisma.branchGoodsDispatch.create({ data: { branchId: b.id, date: new Date("2026-09-10"), totalValue: 300_000, currency: "CDF", status: "draft", exchangeRate: null } });
      const bal1 = await getBranchGoodsBalanceOnly(b.id); const cash1 = await getAvailableCash();
      assert.equal(bal1.balanceCdf, bal0.balanceCdf, "pending payment + draft dispatch + expense: balance unchanged");
      assert.equal(cash1.cdf, cash0.cdf, "pending payment + expense: Available Cash unchanged");
      const [bmRow] = await getBranchDailyReportRows(b.id, "Africa/Lubumbashi");
      const raw = await prisma.dailyReport.findUniqueOrThrow({ where: { id: report.id }, include: DAILY_REPORT_INCLUDE });
      const adminRow = mapDailyReportRow(raw);
      assert.deepEqual({ id: bmRow.id, date: bmRow.date, cashCdf: bmRow.cashCdf, expCdf: bmRow.expCdf, status: bmRow.status, linked: bmRow.linkedPaymentCount }, { id: adminRow.id, date: adminRow.date, cashCdf: adminRow.cashCdf, expCdf: adminRow.expCdf, status: adminRow.status, linked: adminRow.linkedPaymentCount }, "same mapper, same row");
      assert.equal(bmRow.number, reportNumber(b.name, new Date("2026-09-10"))); assert.equal(bmRow.linkedPaymentCount, 1);
      assert.equal(await prisma.dailyReport.count({ where: { branchId: b.id } }), 1, "one report record, no duplicate model");
      // Approval (what approveReport writes): payment approved → balance and cash move by the canonical amounts.
      await prisma.branchPayment.update({ where: { id: payment.id }, data: { status: "approved", locked: true } });
      await prisma.branchGoodsDispatch.update({ where: { id: dispatch.id }, data: { status: "approved" } });
      const bal2 = await getBranchGoodsBalanceOnly(b.id); const cash2 = await getAvailableCash();
      assert.equal(bal2.balanceCdf - bal0.balanceCdf, -700_000 + 300_000, "− payment + dispatch, through the fold");
      assert.equal(cash2.cdf - cash0.cdf, 700_000, "payment enters Available Cash; the 50,000 expense never does");
    } finally {
      await prisma.branchExpense.deleteMany({ where: { report: { branchId: b.id } } });
      await prisma.branchPayment.deleteMany({ where: { branchId: b.id } });
      await prisma.dailyReport.deleteMany({ where: { branchId: b.id } });
      await prisma.branchGoodsDispatch.deleteMany({ where: { branchId: b.id } });
      await prisma.branchGoodsOpeningBalance.deleteMany({ where: { branchId: b.id } });
      await prisma.branch.delete({ where: { id: b.id } });
    }
  });
});
