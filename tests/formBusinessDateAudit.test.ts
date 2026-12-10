// 2026-10-05 "Business date standard — mandatory for all forms". Every form in Faraj OS that
// holds a date is DISCOVERED here from the source tree (not from a hand-kept list) and must be
// classified in FORM_AUDIT below. A new form with a date input fails this file until someone
// records where its date comes from — which is the whole point: the rule cannot be skipped.
//
// The standard (docs/FARAJ_OS_SYSTEM_CONTEXT.md §9):
//   • a NEW record that defaults to today  → todayInZone(tz)   (tz = the configured business zone)
//   • an EDIT form                          → the stored date, never today
//   • a date the user picks                 → preserved exactly, past or future
//   • a timestamp                           → an instant, never a business date
//   • never the browser clock, the server clock, UTC getters or a UTC fallback
import { setSessionToken, restoreNextStub } from "./nextRequestStub";
import { test, describe, before, after, mock, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getCompanyExpenses } from "../lib/expenses";
import { getExpenseStatement } from "../lib/expensesReport";
import { todayInZone } from "../lib/format";
import { parseBusinessDate } from "../lib/businessDate";

const root = path.join(__dirname, "..");
const read = (f: string) => fs.readFileSync(path.join(root, f), "utf8");
const code = (f: string) => read(f).split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*|\/\*)/.test(l)).join("\n");
const walk = (dir: string, out: string[] = []): string[] => {
  for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = path.join(dir, e.name);
    if (e.isDirectory()) walk(rel, out); else if (/\.tsx$/.test(e.name)) out.push(rel);
  }
  return out;
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const A = () => require("../app/actions") as typeof import("../app/actions");

// today  = a new record defaults to todayInZone(tz)
// stored = an edit form: shows the record's own stored date
// today|stored = one form for both: stored when editing, todayInZone(tz) when new
// empty  = no default; the user must pick (optional or opening dates)
// url    = a filter: the value is the URL / a prop resolved on the server, default empty or server-resolved
// server = defaults resolved on the server from todayInZone(tz) and passed down
type Source = "today" | "stored" | "today|stored" | "empty" | "empty|stored" | "url" | "server";
const FORM_AUDIT: Record<string, { fields: string; source: Source }> = {
  // ---- create / edit forms -------------------------------------------------------------------
  "components/branch-manager/BranchExpenseForm.tsx": { fields: "Date", source: "today" },
  "components/branchProfit/BranchOpeningBalanceForm.tsx": { fields: "Effective date", source: "today|stored" },
  "components/branches/ValuationForm.tsx": { fields: "Period ending", source: "today" },
  "components/branches/accounts/BranchGoodsOpeningBalanceForm.tsx": { fields: "Effective date", source: "today|stored" },
  "components/branches/accounts/RecordBranchDispatchForm.tsx": { fields: "Date", source: "today|stored" },
  "components/branches/accounts/RecordBranchGoodsSettlementForm.tsx": { fields: "Date", source: "today|stored" },
  "components/branches/accounts/RecordBranchPaymentForm.tsx": { fields: "Date (Branch Payment / Give Cash)", source: "today|stored" },
  "components/branches/accounts/RecordBranchToBranchPaymentForm.tsx": { fields: "Date", source: "today|stored" },
  "components/inventory/DeclarerStockAdjustmentForm.tsx": { fields: "Adjustment date", source: "today" },
  "components/customers/CustomerForm.tsx": { fields: "Opening balance effective date", source: "empty|stored" },
  "components/customers/ReceiveCustomerPaymentForm.tsx": { fields: "Date", source: "today|stored" },
  "components/customers/RecordSaleForm.tsx": { fields: "Date", source: "today|stored" },
  "components/expenses/ExpenseOpeningBalanceForm.tsx": { fields: "Effective date", source: "today|stored" },
  "components/expenses/NewExpenseForm.tsx": { fields: "Date (Expense Settlement / General Expense)", source: "today|stored" },
  "components/finance/AddConvertedUsdForm.tsx": { fields: "Date", source: "today" },
  "components/finance/EditConversionForm.tsx": { fields: "Date", source: "stored" },
  "components/finance/OpeningBalanceForm.tsx": { fields: "Effective date (Opening Cash Balance)", source: "today|stored" },
  "components/inventory/DriverForm.tsx": { fields: "Opening balance effective date", source: "empty|stored" },
  "components/suppliers/AddSupplierForm.tsx": { fields: "Opening balance effective date", source: "empty" },
  "components/suppliers/DeclarerDispatchForm.tsx": { fields: "Date; Arrival date", source: "today|stored" },
  "components/suppliers/DeclarerForm.tsx": { fields: "Opening balance effective date; Opening stock date", source: "empty|stored" },
  "components/suppliers/PayDeclarerForm.tsx": { fields: "Date", source: "today|stored" },
  "components/suppliers/PaySupplierForm.tsx": { fields: "Date (Pay Supplier / Receive Cash)", source: "today|stored" },
  "components/suppliers/PayTransportButton.tsx": { fields: "Date", source: "today" },
  "components/suppliers/EditDriverPaymentButton.tsx": { fields: "Date", source: "stored" },
  "components/suppliers/RecordGoodsSettlementForm.tsx": { fields: "Date", source: "today|stored" },
  "components/suppliers/RecordPurchaseForm.tsx": { fields: "Date; Due date", source: "today|stored" },
  "components/suppliers/RecordTransportButton.tsx": { fields: "Date", source: "today" },
  "components/suppliers/RecordTransportForm.tsx": { fields: "Date", source: "today" },
  "components/suppliers/RecordTransportPaymentForm.tsx": { fields: "Date", source: "today|stored" },
  "components/suppliers/SupplierRowActions.tsx": { fields: "Opening balance effective date (edit supplier)", source: "empty|stored" },
  "components/suppliers/TransportOpeningBalanceForm.tsx": { fields: "Effective date", source: "today|stored" },
  "components/tasksGoals/CreateGoalWizard.tsx": { fields: "Start date; Target date", source: "empty|stored" },
  "components/tasksGoals/CreateTaskWizard.tsx": { fields: "Due date; Reminder date", source: "empty|stored" },
  // ---- report / list date-range controls -------------------------------------------------------
  "app/(app)/branch-manager/expense/page.tsx": { fields: "From; To", source: "url" },
  "app/(app)/branch-manager/expense/report/page.tsx": { fields: "From; To", source: "server" },
  "app/(app)/finance/expenses/report/page.tsx": { fields: "Date", source: "server" },
  "components/audit/AuditLogTable.tsx": { fields: "From; To", source: "url" },
  "components/audit/UsageDashboard.tsx": { fields: "From; To (usage period)", source: "url" },
  "components/branch-manager/BranchTransactionsTable.tsx": { fields: "From; To", source: "url" },
  "components/branches/accounts/BranchCashGivenTable.tsx": { fields: "From; To", source: "url" },
  "components/branches/accounts/BranchDispatchesTable.tsx": { fields: "From; To", source: "url" },
  "components/branches/accounts/BranchGoodsSettlementsTable.tsx": { fields: "From; To", source: "url" },
  "components/branches/accounts/BranchPaymentsTable.tsx": { fields: "From; To", source: "url" },
  "components/branches/accounts/BranchToBranchPaymentsTable.tsx": { fields: "From; To", source: "url" },
  "components/customers/CustomerPaymentsTable.tsx": { fields: "From; To", source: "url" },
  "components/customers/SalesTable.tsx": { fields: "From; To", source: "url" },
  "components/dashboard/DashboardFilteredSection.tsx": { fields: "Single date; From; To", source: "server" },
  "components/expenses/BranchExpensesTable.tsx": { fields: "From; To", source: "url" },
  "components/expenses/ExpensesTable.tsx": { fields: "From; To", source: "url" },
  "components/farajAi/FarajAIAnalyticsPanel.tsx": { fields: "From; To", source: "url" },
  "components/inventory/StockAdjustmentsTable.tsx": { fields: "From; To", source: "url" },
  "components/inventory/DeclarerStockAdjustmentsTable.tsx": { fields: "From; To", source: "url" },
  "components/inventory/ValuationHistoryTable.tsx": { fields: "From; To", source: "url" },
  "components/reports/CashFlowPanel.tsx": { fields: "From; To", source: "server" },
  "components/reports/GeneralReportPeriodToolbar.tsx": { fields: "Single date; From; To", source: "server" },
  "components/reports/ReportHistoryPageClient.tsx": { fields: "From; To", source: "url" },
  "components/reports/ReportToolbar.tsx": { fields: "From; To", source: "server" },
  "components/reports/StatementWorkspace.tsx": { fields: "From; To", source: "url" },
  "components/suppliers/DeclarerPaymentsTable.tsx": { fields: "From; To", source: "url" },
  "components/suppliers/GoodsSettlementsTable.tsx": { fields: "From; To", source: "url" },
  "components/suppliers/PaymentsTable.tsx": { fields: "From; To", source: "url" },
  "components/suppliers/PurchasesTable.tsx": { fields: "From; To", source: "url" },
  "components/suppliers/SavedTransportPaymentsPanel.tsx": { fields: "From; To", source: "url" },
  "components/suppliers/TransportPayableTable.tsx": { fields: "From; To", source: "url" },
};
// Forms that establish a date WITHOUT a date input.
const NO_INPUT_FORMS: Record<string, string> = {
  "components/expenses/NewCategoryForm.tsx": "category opening balance: the stored effective date when one exists, else todayInZone(tz)",
  "components/branchProfit/ProfitEntryForm.tsx": "month / year default: currentMonthYear(tz) built on todayInZone(tz)",
  "components/inventory/StockAdjustmentForm.tsx": "no date sent: the server stamps the instant; readers convert it with storedDateToBusinessDate",
};

// What may never appear in a file that holds a date field. CreateTaskWizard's offset preview does
// wall-clock arithmetic on the user's own typed date + time (parsed and re-read with the same
// local getters, so the zone cancels out) — its reviewed exception is in scripts/dateTimeAudit.ts.
const FORBIDDEN: [RegExp, string][] = [
  [/useState\((\(\)\s*=>\s*)?[^)\n]*\bnew Date\(\)/, "a state default taken from new Date()"],
  [/[dD]ate\w*\s*:\s*(new Date\(\)|Date\.now\(\))/, "a date field defaulted to the current instant"],
  [/(fmtDateInput|formatBusinessDateInput|fmtDate)\(\s*new Date\(\s*\)/, "fmtDateInput(new Date()) — the UTC day, the original bug"],
  [/toISOString\(\)\s*\.\s*(slice|split|substring)\(/, "an ISO slice — the UTC day"],
  [/\.getUTC(FullYear|Month|Date)\(\)/, "UTC calendar getters"],
  [/todayInZone\(\s*["'`]|\btz\s*(\?\?|\|\|)\s*["'`]/, "a hard-coded or fallback timezone instead of the configured one"],
  [/\btodayInZone\(tz\)\s*\?\?/, "today taking precedence over a stored date"],
];
const LOCAL_GETTERS = /\.get(FullYear|Month|Date|Hours)\(\)/;

describe("1. discovery — every file with a date input is known and classified", () => {
  const discovered = [...walk("components"), ...walk("app")].filter((f) => /type="date"/.test(read(f))).sort();
  test("the audit covers exactly the date-input files that exist — a new one must be added with its date source", () => {
    const known = Object.keys(FORM_AUDIT).sort();
    assert.deepEqual(discovered.filter((f) => !known.includes(f)), [], "unclassified: add each to FORM_AUDIT in this file, stating where its date comes from");
    assert.deepEqual(known.filter((f) => !discovered.includes(f)), [], "classified but gone: remove from FORM_AUDIT");
    assert.ok(discovered.length >= 61);
    for (const f of Object.keys(NO_INPUT_FORMS)) assert.ok(fs.existsSync(path.join(root, f)), f);
  });
  test("none of them — form or filter — derives a date from the device clock, the server clock, UTC getters or a fallback zone", () => {
    for (const f of [...discovered, ...Object.keys(NO_INPUT_FORMS)]) {
      const src = code(f);
      for (const [re, why] of FORBIDDEN) assert.doesNotMatch(src, re, `${f}: ${why}`);
      if (f !== "components/tasksGoals/CreateTaskWizard.tsx") assert.doesNotMatch(src, LOCAL_GETTERS, `${f}: process-local calendar getters`);
    }
  });
  test("each classification is true of the source", () => {
    for (const [f, { source }] of Object.entries(FORM_AUDIT)) {
      const src = code(f);
      if (source.includes("today")) assert.match(src, /todayInZone\(tz\)/, `${f}: a new record defaults to todayInZone(tz)`);
      if (source === "today|stored") assert.match(src, /(\?\.|\.)\w*[dD]ate\w* \?\? todayInZone\(tz\)|\? existing\.\w+ : todayInZone\(tz\)|: (existing|d)\.\w*[dD]ate\w*/, `${f}: the stored date wins when editing`);
      if (source === "stored") { assert.match(src, /useState\(\w+\.date\)/, `${f}: starts from the stored date`); assert.doesNotMatch(src, /useState\(todayInZone/, `${f}: never today`); }
      if (source.startsWith("empty")) assert.doesNotMatch(src, /todayInZone\(/, `${f}: no today default — the user picks`);
      // The goal wizard receives its stored dates from the detail view (checked just below).
      if (source === "empty|stored" && f !== "components/tasksGoals/CreateGoalWizard.tsx") assert.match(src, /\w+\.\w*([dD]ate|EffectiveDate)\w* \?\? ""|\?\.\w*[dD]ate\w* \?\? ""|task\.\w*Date \?\? ""|goal\.\w*Date|startDate: \w+\.startDate/, `${f}: an edit shows the stored date, a new record starts empty`);
      // (A filter may still read the canonical today for a row flag — e.g. "overdue" in PurchasesTable — never the clock.)
      if (source === "url") assert.doesNotMatch(src, /new Date\(\)|Date\.now\(\)/, `${f}: a filter holds only what the user or the URL gave it`);
      assert.match(src, /type="date"/);
    }
    assert.match(code("components/tasksGoals/GoalDetailView.tsx"), /startDate: fmtDateInput\(goal\.startDate\), targetDate: fmtDateInput\(goal\.targetDate\)/, "editing a goal shows its stored start / target dates");
    for (const [f, why] of Object.entries(NO_INPUT_FORMS)) assert.ok(why.length > 20, f);
    assert.match(code("components/expenses/NewCategoryForm.tsx"), /effectiveDate: existingOb\?\.effectiveDate \?\? todayInZone\(tz\)/);
    assert.match(code("components/expenses/NewCategoryForm.tsx"), /openingBalances\?: OpeningBalance\[\]; tz: string;/, "the timezone is required — no fallback");
    assert.match(code("components/branchProfit/ProfitEntryForm.tsx"), /const \[y, m\] = todayInZone\(tz\)\.split\("-"\)\.map\(Number\);/);
    assert.doesNotMatch(code("components/inventory/StockAdjustmentForm.tsx"), /\bdate\b\s*:/, "sends no date");
  });
  test("server-resolved defaults come from todayInZone(tz) with the configured timezone; a URL date is validated as a calendar date", () => {
    for (const f of ["app/(app)/finance/expenses/report/page.tsx", "app/(app)/branch-manager/expense/report/page.tsx"]) {
      const p = code(f);
      assert.match(p, /getConfiguredTimezone\(\)/); assert.match(p, /const today = todayInZone\(tz\);/); assert.match(p, /isValidBusinessDate\(sp\.from\)/);
    }
    assert.match(code("app/(app)/branch-manager/expense/page.tsx"), /sp\.from && isValidBusinessDate\(sp\.from\) \? sp\.from : ""/);
    assert.match(read("components/reports/ReportToolbar.tsx"), /todayInZone\(tz\)/);
  });
  test("every page that mounts a create form passes it the configured timezone — never a literal", () => {
    const users = [...walk("app"), ...walk("components")];
    for (const f of users) {
      const src = code(f);
      assert.doesNotMatch(src, /\btz=("[^"]*"|\{["'`][^}]*["'`]\})/, `${f}: a literal timezone passed to a component`);
    }
  });
});

describe("2. edit forms preserve the stored date (source)", () => {
  test("every form that can edit an existing record initialises its date from that record first", () => {
    const expected: [string, RegExp][] = [
      ["components/suppliers/PaySupplierForm.tsx", /useState\(payment\?\.date \?\? todayInZone\(tz\)\)/],
      ["components/suppliers/PayDeclarerForm.tsx", /useState\(payment\?\.date \?\? todayInZone\(tz\)\)/],
      ["components/suppliers/RecordPurchaseForm.tsx", /useState\(purchase\?\.date \?\? todayInZone\(tz\)\)/],
      ["components/suppliers/RecordGoodsSettlementForm.tsx", /useState\(settlement\?\.date \?\? todayInZone\(tz\)\)/],
      ["components/suppliers/DeclarerDispatchForm.tsx", /useState\(dispatch\?\.date \?\? todayInZone\(tz\)\)/],
      ["components/suppliers/RecordTransportPaymentForm.tsx", /useState\(payment\?\.date \?\? todayInZone\(tz\)\)/],
      ["components/suppliers/TransportOpeningBalanceForm.tsx", /useState\(existing\?\.effectiveDate \?\? todayInZone\(tz\)\)/],
      ["components/customers/RecordSaleForm.tsx", /useState\(sale\?\.date \?\? todayInZone\(tz\)\)/],
      ["components/customers/ReceiveCustomerPaymentForm.tsx", /useState\(payment\?\.date \?\? todayInZone\(tz\)\)/],
      ["components/branches/accounts/RecordBranchPaymentForm.tsx", /useState\(payment\?\.date \?\? todayInZone\(tz\)\)/],
      ["components/branches/accounts/RecordBranchGoodsSettlementForm.tsx", /useState\(settlement\?\.date \?\? todayInZone\(tz\)\)/],
      ["components/branches/accounts/RecordBranchDispatchForm.tsx", /useState\(dispatch\?\.date \?\? todayInZone\(tz\)\)/],
      ["components/branches/accounts/BranchGoodsOpeningBalanceForm.tsx", /setEffectiveDate\(row\?\.effectiveDate \?\? todayInZone\(tz\)\)/],
      ["components/branchProfit/BranchOpeningBalanceForm.tsx", /setEffectiveDate\(row\?\.effectiveDate \?\? todayInZone\(tz\)\)/],
      ["components/finance/OpeningBalanceForm.tsx", /useState\(existing \? existing\.effectiveDate : todayInZone\(tz\)\)/],
      ["components/finance/EditConversionForm.tsx", /useState\(conversion\.date\)/],
      ["components/expenses/ExpenseOpeningBalanceForm.tsx", /effectiveDate: existing\.effectiveDate/],
      ["components/expenses/NewExpenseForm.tsx", /date: d\.date/],
    ];
    for (const [f, re] of expected) assert.match(code(f), re, f);
  });
});

// ---- the whole lifecycle through the real server actions ----------------------------------------
let dbAvailable = false, skipReason = "database not reachable";
const tag = `[test] fbd ${`${Date.now()}${Math.floor(Math.random() * 1e6)}`.replace(/\d/g, (d) => String.fromCharCode(97 + Number(d)))}`;
let fx: { user: string; cat: string } | null = null;
afterEach(() => mock.timers.reset());
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skipReason = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { skipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; return; }
  dbAvailable = true;
  const role = await prisma.role.findUniqueOrThrow({ where: { key: "general_admin" } });
  const user = await prisma.user.create({ data: { name: `${tag} admin`, email: `${tag.replace(/[^a-z0-9]/gi, "")}@test.invalid`, passwordHash: "x", roleId: role.id, allBranches: true } });
  await prisma.session.create({ data: { token: `${tag}-s`, userId: user.id, expiresAt: new Date(Date.now() + 3_600_000) } });
  const cat = await prisma.expenseCategory.create({ data: { name: `${tag} cat` } });
  fx = { user: user.id, cat: cat.id };
  setSessionToken(`${tag}-s`);
});
after(async () => {
  restoreNextStub();
  if (fx) {
    await prisma.companyExpense.deleteMany({ where: { categoryId: fx.cat } });
    await prisma.expenseCategory.deleteMany({ where: { id: fx.cat } });
    await prisma.auditLog.deleteMany({ where: { userId: fx.user } });
    await prisma.notification.deleteMany({ where: { userId: fx.user } });
    await prisma.session.deleteMany({ where: { userId: fx.user } });
    await prisma.user.deleteMany({ where: { id: fx.user } });
  }
  await prisma.$disconnect();
});

describe("3. form → action → database → list → edit form → report: the date never moves (real database)", () => {
  test("historical (01 Oct), today (05 Oct) and future (26 Oct) dates are stored as that calendar day and read back as that calendar day, everywhere — also when read at 00:30 CAT", async (t) => {
    if (!dbAvailable || !fx) return t.skip(skipReason);
    const base = { type: "general" as const, categoryId: fx.cat, branchId: "", currency: "CDF", paymentMethod: "Cash", receiptImage: "", notes: "" };
    const ids: Record<string, string> = {};
    for (const [date, amount] of [["2026-10-01", 101], ["2026-10-05", 105]] as const) {
      const res = await A().createCompanyExpense({ ...base, date, amount, description: `${tag} ${date}` });
      assert.equal(res.ok, true, JSON.stringify(res)); ids[date] = (res as { id: string }).id;
    }
    // 26 Oct stands for a future-dated record that already exists (entered before the FUTURE
    // TRANSACTION DATE POLICY — tests/futureDatePolicy.test.ts — began refusing new ones): it is
    // written directly, exactly as the action used to store it, and must keep reading as 26 Oct.
    ids["2026-10-26"] = (await prisma.companyExpense.create({ data: { date: parseBusinessDate("2026-10-26"), categoryId: fx.cat, description: `${tag} 2026-10-26`, currency: "CDF", amount: 126, status: "draft" } })).id;
    for (const [date, id] of Object.entries(ids)) {
      const row = await prisma.companyExpense.findUniqueOrThrow({ where: { id } });
      assert.equal(row.date.toISOString(), `${date}T00:00:00.000Z`, "stored: that calendar day at UTC midnight — a date-only value, not an instant");
      assert.notEqual(row.date.getTime(), row.createdAt.getTime(), "the transaction date is not the creation timestamp");
    }
    const check = async (when: string) => {
      const list = (await getCompanyExpenses({ categoryId: fx!.cat })).map((r) => [r.date, r.amount]).sort();
      assert.deepEqual(list, [["2026-10-01", 101], ["2026-10-05", 105], ["2026-10-26", 126]], `${when}: the list`);
      for (const [date, id] of Object.entries(ids)) assert.equal((await A().getCompanyExpenseDetailAction(id))?.date, date, `${when}: the edit form loads the stored date, not today`);
    };
    await check("midday");
    // 00:30 CAT on 05 Oct = 22:30 UTC on 04 Oct — the hour the old bug lived in.
    mock.timers.enable({ apis: ["Date"], now: new Date("2026-10-04T22:30:00Z").getTime() });
    assert.equal(todayInZone("Africa/Lubumbashi"), "2026-10-05");
    await check("00:30 CAT");
    mock.timers.reset();

    // An edit that changes only the amount keeps the date it was given.
    const before = await prisma.companyExpense.findUniqueOrThrow({ where: { id: ids["2026-10-01"] } });
    const upd = await A().updateCompanyExpense({ ...base, id: before.id, version: before.version, date: "2026-10-01", amount: 111, description: `${tag} 2026-10-01` });
    assert.equal(upd.ok, true, JSON.stringify(upd));
    assert.equal((await prisma.companyExpense.findUniqueOrThrow({ where: { id: before.id } })).date.toISOString(), "2026-10-01T00:00:00.000Z");
    // …and an edit that moves it to another day stores exactly that day.
    const v2 = await prisma.companyExpense.findUniqueOrThrow({ where: { id: before.id } });
    assert.equal((await A().updateCompanyExpense({ ...base, id: v2.id, version: v2.version, date: "2026-09-30", amount: 111, description: `${tag} moved` })).ok, true);
    assert.equal((await prisma.companyExpense.findUniqueOrThrow({ where: { id: before.id } })).date.toISOString(), "2026-09-30T00:00:00.000Z");

    // The report: once approved, the 05 Oct expense is a line dated 05 Oct in a 05 Oct – 05 Oct statement — and the 26 Oct one is not in it.
    await prisma.companyExpense.updateMany({ where: { id: { in: [ids["2026-10-05"], ids["2026-10-26"]] } }, data: { status: "approved" } });
    const day = await getExpenseStatement({ from: "2026-10-05", to: "2026-10-05", categoryId: fx.cat, currency: "CDF" });
    assert.deepEqual(day[0].lines.map((l) => [l.date, l.expense]), [["2026-10-05", 105]]);
    const future = await getExpenseStatement({ from: "2026-10-26", to: "2026-10-26", categoryId: fx.cat, currency: "CDF" });
    assert.deepEqual(future[0].lines.map((l) => [l.date, l.expense]), [["2026-10-26", 126]], "a future-dated record stays on the day the user chose");
  });
  test("a malformed or impossible date is refused by the server — never silently replaced with today", async (t) => {
    if (!dbAvailable || !fx) return t.skip(skipReason);
    const base = { type: "general" as const, categoryId: fx.cat, branchId: "", currency: "CDF", amount: 5, paymentMethod: "Cash", receiptImage: "", notes: "", description: `${tag} bad` };
    const count = () => prisma.companyExpense.count({ where: { categoryId: fx!.cat } });
    const n = await count();
    for (const bad of ["", "05/10/2026", "2026-02-30", "today"]) {
      const res = await A().createCompanyExpense({ ...base, date: bad }).catch((e: unknown) => ({ ok: false, error: String(e) }));
      assert.equal(res.ok, false, `"${bad}" must be rejected`);
    }
    assert.equal(await count(), n, "nothing was stored");
  });
});
