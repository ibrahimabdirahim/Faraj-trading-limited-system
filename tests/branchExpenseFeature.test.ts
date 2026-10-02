// 2026-10-02 "Complete Branch Manager Expense feature". Branch Expenses are DOCUMENTATION records
// for the manager's own branch: saved exactly once, scoped to the session's assigned branch on the
// server, visible in the branch's history / details / informational report — and never read by any
// financial calculation. Server actions are called DIRECTLY for real users (session cookie stubbed
// in; permissions, Prisma and audit real) so validation, branch scoping and accounting isolation
// are proven on the server, not by hidden buttons.
import { setSessionToken, restoreNextStub } from "./nextRequestStub";
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getBranchGoodsBalanceOnly, getAvailableCash, getCashAtHand, getCashLedger } from "../lib/metrics";
import { getManagementSummary, getGeneralReportUsd } from "../lib/managementSummary";
import { getCompanyExpenseBreakdown } from "../lib/expenses";
import { getBranchStatement } from "../lib/statementBuilders";
import { getBranchExpenseRecords, getBranchExpenseRecord, sumBranchExpenseRecords } from "../lib/branchExpenseRecords";
import { parseBusinessDate } from "../lib/businessDate";

const read = (f: string) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const code = (f: string) => read(f).split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const A = () => require("../app/actions") as typeof import("../app/actions");
// Snapshot of a financial reader's output with its generation timestamps removed.
const snap = (v: unknown) => JSON.parse(JSON.stringify(v, (k, x) => (/generatedAt|asOf|computedAt/i.test(k) ? undefined : x)));

let dbAvailable = false, expenseTable = false, skipReason = "database not reachable";
const tag = `[test] bxf ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
type Fx = { mine: string; other: string; manager: string; manager2: string; viewer: string; admin: string; catA: string; catB: string; catOff: string; otherFuel: string };
let fx: Fx | null = null;
const as = (userId: string) => setSessionToken(`${tag}-${userId}`);

before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skipReason = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { skipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; return; }
  dbAvailable = true;
  expenseTable = (await prisma.$queryRaw<{ c: string }[]>`SELECT table_name AS c FROM information_schema.tables WHERE table_name = 'BranchExpenseRecord'`).length === 1;
  if (!expenseTable) { skipReason = "migration 20261001120000_branch_expense_record is not applied to this database"; return; }
  const mine = await prisma.branch.create({ data: { name: `${tag} mine`, type: "branch" } });
  const other = await prisma.branch.create({ data: { name: `${tag} other`, type: "branch" } });
  const bm = await prisma.role.findUniqueOrThrow({ where: { key: "branch_manager" } });
  const admin = await prisma.role.findUniqueOrThrow({ where: { key: "general_admin" } });
  const viewer = await prisma.role.upsert({ where: { key: "viewer" }, update: {}, create: { key: "viewer", name: "Viewer" } });
  const mk = (n: string, roleId: string, branchId?: string) => prisma.user.create({ data: { name: `${tag} ${n}`, email: `${tag.replace(/[^a-z0-9]/gi, "")}-${n}@test.invalid`, passwordHash: "x", roleId, allBranches: !branchId, ...(branchId ? { branches: { create: [{ branchId }] } } : {}) } });
  const [m1, m2, v, a] = await Promise.all([mk("m1", bm.id, mine.id), mk("m2", bm.id, other.id), mk("viewer", viewer.id, mine.id), mk("admin", admin.id)]);
  for (const u of [m1, m2, v, a]) await prisma.session.create({ data: { token: `${tag}-${u.id}`, userId: u.id, expiresAt: new Date(Date.now() + 3_600_000) } });
  // Branch-OWN categories (2026-10-02): A/B belong to `mine`, the archived one too; `other` gets its own "Fuel".
  const [catA, catB, catOff] = await Promise.all([
    prisma.branchExpenseCategory.create({ data: { branchId: mine.id, name: `${tag} Fuel`, nameKey: `${tag} fuel`.toLowerCase() } }),
    prisma.branchExpenseCategory.create({ data: { branchId: mine.id, name: `${tag} Repairs`, nameKey: `${tag} repairs`.toLowerCase() } }),
    prisma.branchExpenseCategory.create({ data: { branchId: mine.id, name: `${tag} Archived`, nameKey: `${tag} archived`.toLowerCase(), status: "Archived" } }),
  ]);
  const otherFuel = await prisma.branchExpenseCategory.create({ data: { branchId: other.id, name: `${tag} Fuel`, nameKey: `${tag} fuel`.toLowerCase() } });
  fx = { mine: mine.id, other: other.id, manager: m1.id, manager2: m2.id, viewer: v.id, admin: a.id, catA: catA.id, catB: catB.id, catOff: catOff.id, otherFuel: otherFuel.id };
});
after(async () => {
  restoreNextStub();
  if (fx) {
    const users = [fx.manager, fx.manager2, fx.viewer, fx.admin];
    await prisma.branchExpenseRecord.deleteMany({ where: { branchId: { in: [fx.mine, fx.other] } } });
    await prisma.auditLog.deleteMany({ where: { userId: { in: users } } });
    await prisma.notification.deleteMany({ where: { userId: { in: users } } });
    await prisma.session.deleteMany({ where: { userId: { in: users } } });
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await prisma.branchExpenseCategory.deleteMany({ where: { branchId: { in: [fx.mine, fx.other] } } });
    await prisma.branch.deleteMany({ where: { id: { in: [fx.mine, fx.other] } } });
  }
  await prisma.$disconnect();
});
const ready = (t: { skip: (r: string) => void }) => { if (!dbAvailable || !expenseTable || !fx) { t.skip(skipReason); return false; } return true; };

describe("1. New Expense form — validation on the server, branch from the session, saved exactly once", () => {
  test("required fields and amounts: empty/invalid date, zero/negative/NaN/malformed/infinite amounts, missing/inactive category, bad currency are all refused", async (t) => {
    if (!ready(t)) return;
    as(fx!.manager);
    const base = { date: "2026-09-05", categoryId: fx!.catA, amount: 10, currency: "CDF" };
    const bad: [string, Record<string, unknown>][] = [
      ["no date", { ...base, date: "" }], ["invalid date", { ...base, date: "2026-13-40" }], ["malformed date", { ...base, date: "05/09/2026" }],
      ["zero", { ...base, amount: 0 }], ["negative", { ...base, amount: -5 }], ["NaN", { ...base, amount: NaN }], ["Infinity", { ...base, amount: Infinity }],
      ["string amount", { ...base, amount: "12abc" }], ["empty amount", { ...base, amount: "" }],
      ["no category", { ...base, categoryId: "" }], ["unknown category", { ...base, categoryId: "nope" }], ["archived category", { ...base, categoryId: fx!.catOff }],
      ["another branch's category", { ...base, categoryId: fx!.otherFuel }],
      ["bad currency", { ...base, currency: "EUR" }],
    ];
    for (const [why, input] of bad) {
      const res = await A().createBranchExpenseRecord(input as Parameters<ReturnType<typeof A>["createBranchExpenseRecord"]>[0]);
      assert.equal(res.ok, false, `${why} must be refused`); assert.ok("error" in res && res.error.length > 0, `${why}: a clear message`);
    }
    assert.equal(await prisma.branchExpenseRecord.count({ where: { branchId: fx!.mine } }), 0, "nothing was saved");
  });
  test("a valid expense saves once for the SESSION's branch; a client branchId is ignored; the row is exactly what was entered", async (t) => {
    if (!ready(t)) return;
    as(fx!.manager);
    const res = await A().createBranchExpenseRecord({ date: "2026-09-05", categoryId: fx!.catA, amount: 1234.5, currency: "USD", notes: "  Generator diesel  ", branchId: fx!.other } as never);
    assert.equal(res.ok, true, (res as { error?: string }).error);
    const row = await prisma.branchExpenseRecord.findUniqueOrThrow({ where: { id: (res as { id: string }).id } });
    assert.equal(row.branchId, fx!.mine, "the assigned branch, not the branchId the client sent");
    assert.equal(row.amount, 1234.5); assert.equal(row.currency, "USD"); assert.equal(row.notes, "Generator diesel"); assert.equal(row.createdById, fx!.manager);
    assert.equal(row.branchCategoryId, fx!.catA); assert.equal(row.categoryName, `${tag} Fuel`, "the category name is snapshotted on the record"); assert.equal(row.categoryId, null, "never the company-wide ExpenseCategory");
    assert.equal(row.date.toISOString(), parseBusinessDate("2026-09-05").toISOString());
    assert.equal(await prisma.branchExpenseRecord.count({ where: { branchId: fx!.other } }), 0);
  });
  test("repeated submission of the same form is ONE record (duplicate → the saved id); a different expense is a new record", async (t) => {
    if (!ready(t)) return;
    as(fx!.manager);
    const input = { date: "2026-09-06", categoryId: fx!.catB, amount: 7000, currency: "CDF", notes: "tyre" };
    const first = await A().createBranchExpenseRecord(input); const second = await A().createBranchExpenseRecord(input); const third = await A().createBranchExpenseRecord({ ...input });
    assert.equal(first.ok && second.ok && third.ok, true);
    assert.equal((second as { id: string }).id, (first as { id: string }).id); assert.equal((second as { duplicate?: boolean }).duplicate, true);
    assert.equal((third as { id: string }).id, (first as { id: string }).id);
    assert.equal(await prisma.branchExpenseRecord.count({ where: { branchId: fx!.mine, branchCategoryId: fx!.catB } }), 1, "saved exactly once");
    const differ = await A().createBranchExpenseRecord({ ...input, notes: "second tyre" });
    assert.equal(differ.ok, true); assert.notEqual((differ as { id: string }).id, (first as { id: string }).id);
    assert.equal(await prisma.branchExpenseRecord.count({ where: { branchId: fx!.mine, branchCategoryId: fx!.catB } }), 2);
    assert.match(code("app/actions.ts"), /createdAt: \{ gte: new Date\(Date\.now\(\) - 15_000\) \}/, "the guard is a short identical-row window, not a permanent uniqueness rule");
  });
  test("the form: opens straight from the dashboard tile (?new=1), disables Save while saving, ignores a second tap, drops ?new=1 after saving, shows success + errors; calls ONLY createBranchExpenseRecord", () => {
    const f = code("components/branch-manager/BranchExpenseForm.tsx");
    assert.match(f, /const \[open, setOpen\] = useState\(autoOpen\);/); assert.match(f, /disabled=\{saving\}/); assert.match(f, /if \(inFlight\.current\) return;/);
    assert.match(f, /if \(autoOpen\) router\.replace\("\/branch-manager\/expense"\);/); assert.match(f, /router\.refresh\(\)/);
    assert.match(f, /toast\(res\.duplicate \? "Already saved" : "Expense recorded"/); assert.match(f, /\{error && <p role="alert"/);
    assert.match(f, /useState\(todayInZone\(tz\)\)/, "date defaults to today in the business timezone");
    assert.deepEqual([...f.matchAll(/from "@\/app\/actions"/g)].length, 1); assert.match(f, /import \{ createBranchExpenseRecord, createBranchExpenseCategory \} from "@\/app\/actions";/, "no payment / cash / general-expense action");
    assert.doesNotMatch(f, /branchId/, "the form never sends a branch");
    assert.match(read("components/branch-manager/BranchQuickActions.tsx"), /href: "\/branch-manager\/expense\?new=1", label: "Branch Expense"/);
    assert.match(read("app/(app)/branch-manager/expense/page.tsx"), /const autoOpen = sp\.new === "1";[\s\S]*<BranchExpenseForm [\s\S]*?autoOpen=\{autoOpen\}/);
  });
});

describe("2. Branch isolation — reads and writes are bound to the session's branch", () => {
  test("each manager sees only their own branch's records; another branch's record id is 'not found' through the detail reader and the details page", async (t) => {
    if (!ready(t)) return;
    as(fx!.manager2);
    const theirs = await A().createBranchExpenseRecord({ date: "2026-09-07", categoryId: fx!.otherFuel, amount: 99, currency: "USD" });
    assert.equal((await A().createBranchExpenseRecord({ date: "2026-09-07", categoryId: fx!.catA, amount: 1, currency: "USD" })).ok, false, "the other manager cannot file under MY branch's category");
    assert.equal(theirs.ok, true);
    const mineRows = await getBranchExpenseRecords(fx!.mine); const otherRows = await getBranchExpenseRecords(fx!.other);
    assert.ok(mineRows.length >= 3 && mineRows.every((r) => !["99"].includes(String(r.amount))));
    assert.deepEqual(otherRows.map((r) => r.amount), [99], "the other manager's branch holds only their own record");
    const foreignId = (theirs as { id: string }).id;
    assert.equal(await getBranchExpenseRecord(fx!.mine, foreignId), null, "my branch cannot open the other branch's record");
    const own = await getBranchExpenseRecord(fx!.other, foreignId);
    assert.equal(own?.branchName, `${tag} other`); assert.equal(own?.amount, 99); assert.equal(own?.createdByName, `${tag} m2`); assert.ok(own?.createdAt instanceof Date);
    const page = code("app/(app)/branch-manager/expense/[id]/page.tsx");
    assert.match(page, /requireBranchManagerPage\("expense-management", "view"\)/); assert.match(page, /getBranchExpenseRecord\(branch\.id, id\)/); assert.match(page, /if \(!record\) notFound\(\);/);
    assert.doesNotMatch(page, /searchParams|branchId=|sp\.branch/, "the branch is never a URL input");
    for (const f of ["app/(app)/branch-manager/expense/page.tsx", "app/(app)/branch-manager/expense/report/page.tsx"]) assert.match(code(f), /getBranchExpenseRecords\(branch\.id,/, `${f} reads the server-resolved branch`);
  });
  test("direct server-action calls: no branches:create → rejected; an all-branches admin has no single branch to record for; no edit/delete action exists to bypass", async (t) => {
    if (!ready(t)) return;
    as(fx!.viewer);
    await assert.rejects(A().createBranchExpenseRecord({ date: "2026-09-05", categoryId: fx!.catA, amount: 5, currency: "CDF" }), "a viewer holds no branches:create");
    as(fx!.admin);
    const adm = await A().createBranchExpenseRecord({ date: "2026-09-05", categoryId: fx!.catA, amount: 5, currency: "CDF" });
    assert.equal(adm.ok, false);
    assert.doesNotMatch(code("app/actions.ts"), /export async function (update|edit|delete|remove)BranchExpenseRecord/, "the model is append-only in this feature");
    assert.equal(await prisma.branchExpenseRecord.count({ where: { createdById: { in: [fx!.viewer, fx!.admin] } } }), 0);
  });
});

describe("3. Accounting isolation — recorded expenses move NO financial figure, and DO appear in the history and report", () => {
  test("several expenses (dates, categories, currencies) leave branch balance, available cash, cash at hand, cash ledger, management summary, General Report, General Expense breakdown and branch statement byte-identical", async (t) => {
    if (!ready(t)) return;
    const from = parseBusinessDate("2026-01-01"), to = parseBusinessDate("2027-01-01");
    const readAll = async () => ({
      balance: await getBranchGoodsBalanceOnly(fx!.mine),
      availableCash: await getAvailableCash(),
      cashAtHand: await getCashAtHand().then(snap).catch((e) => `unavailable: ${e instanceof Error ? e.message : e}`),
      ledger: snap(await getCashLedger({})),
      branchLedger: snap(await getCashLedger({ branchId: fx!.mine })),
      summary: snap(await getManagementSummary()),
      generalReport: snap(await getGeneralReportUsd(await getManagementSummary())),
      generalExpenses: snap(await getCompanyExpenseBreakdown(from, to)),
      statement: snap(await getBranchStatement({ branchId: fx!.mine, from, to })),
    });
    const before = await readAll();
    as(fx!.manager);
    const batch = [
      { date: "2026-08-30", categoryId: fx!.catA, amount: 45_000, currency: "CDF", notes: "fuel" },
      { date: "2026-09-01", categoryId: fx!.catB, amount: 25, currency: "USD", notes: "repairs" },
      { date: "2026-09-15", categoryId: fx!.catA, amount: 15_000, currency: "CDF" },
    ];
    for (const b of batch) assert.equal((await A().createBranchExpenseRecord(b)).ok, true);
    const after = await readAll();
    assert.deepEqual(after, before, "no financial reader changed");
    // …and the records are exactly where they should be: the branch's own history and report.
    const sept = await getBranchExpenseRecords(fx!.mine, { from: "2026-09-01", to: "2026-09-30" });
    assert.deepEqual(sept.map((r) => [r.date, r.amount, r.currency]), [["2026-09-15", 15_000, "CDF"], ["2026-09-06", 7000, "CDF"], ["2026-09-06", 7000, "CDF"], ["2026-09-05", 1234.5, "USD"], ["2026-09-01", 25, "USD"]], "newest first, this branch only, the period only");
    const totals = sumBranchExpenseRecords(sept);
    assert.deepEqual(totals, { cdf: 15_000 + 7000 + 7000, usd: 1234.5 + 25 }, "the report total is a plain sum of the recorded amounts, per currency, for the period");
    const aug = await getBranchExpenseRecords(fx!.mine, { from: "2026-08-01", to: "2026-08-31" });
    assert.deepEqual(aug.map((r) => r.amount), [45_000]);
    assert.deepEqual((await getBranchExpenseRecords(fx!.other)).map((r) => r.amount), [99], "the other branch's history is untouched");
  });
  test("no financial reader imports the branch-expense table; the report page is a plain list with display totals and no financial import", () => {
    for (const f of ["lib/metrics.ts", "lib/managementSummary.ts", "lib/statementBuilders.ts", "lib/reports.ts", "lib/expenses.ts", "lib/distribution.ts", "lib/branchManagerDashboard.ts", "lib/dashboardOverview.ts", "lib/transport.ts"]) {
      if (fs.existsSync(path.join(__dirname, "..", f))) assert.doesNotMatch(code(f), /branchExpenseRecord/i, `${f} never reads branch expense records`);
    }
    const r = code("app/(app)/branch-manager/expense/report/page.tsx");
    assert.match(r, /sumBranchExpenseRecords\(rows\)/); assert.doesNotMatch(r, /lib\/metrics|lib\/managementSummary|lib\/statementBuilders|lib\/expenses"|getCashLedger|getAvailableCash|companyExpense/i);
    assert.match(r, /not cash spent, not a balance change/);
    assert.match(r, /formats=\{\["print"\]\}/, "print only — over the rows on screen (same branch, same period)");
    assert.doesNotMatch(code("components/branch-manager/BranchExpenseTable.tsx"), /<th[^>]*>(Status|Payment|Cash|Approved|Balance)/i, "no payment/approval/cash status column on a documentation record");
  });
});
