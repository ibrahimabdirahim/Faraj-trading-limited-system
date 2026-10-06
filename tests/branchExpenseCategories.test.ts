// 2026-10-02 "Independent Branch Manager expense categories". Each branch keeps its OWN
// BranchExpenseCategory list — created, renamed, archived and restored by that branch's manager
// through own-branch server actions — completely apart from the company-wide ExpenseCategory
// (General Expense / Expense Settlement). Records snapshot the category name, so history survives
// a rename or archive. Actions are called DIRECTLY for real users (session cookie stubbed in).
import { setSessionToken, restoreNextStub } from "./nextRequestStub";
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getBranchExpenseCategories, getBranchExpenseRecords, getBranchExpenseRecord, normalizeBranchCategoryName, branchCategoryNameKey } from "../lib/branchExpenseRecords";
import { getBranchGoodsBalanceOnly, getAvailableCash, getCashLedger } from "../lib/metrics";
import { getManagementSummary } from "../lib/managementSummary";
import { getCompanyExpenseBreakdown, getExpenseCategories } from "../lib/expenses";
import { parseBusinessDate } from "../lib/businessDate";

const read = (f: string) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const code = (f: string) => read(f).split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*|\/\*)/.test(l)).join("\n");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const A = () => require("../app/actions") as typeof import("../app/actions");
const snap = (v: unknown) => JSON.parse(JSON.stringify(v, (k, x) => (/generatedAt|asOf|computedAt/i.test(k) ? undefined : x)));

describe("1. name rules (pure)", () => {
  test("normalize trims and collapses whitespace, caps at 60; the key is case-folded so 'Fuel' / 'fuel' / '  FUEL  ' collide", () => {
    assert.equal(normalizeBranchCategoryName("  Office   supplies \n"), "Office supplies");
    assert.equal(normalizeBranchCategoryName("x".repeat(80)).length, 60);
    assert.equal(branchCategoryNameKey("Fuel"), branchCategoryNameKey("fuel")); assert.equal(branchCategoryNameKey("  FUEL  "), "fuel");
    assert.equal(normalizeBranchCategoryName(""), ""); assert.equal(normalizeBranchCategoryName("   "), "");
  });
});

let dbAvailable = false, skipReason = "database not reachable";
const tag = `[test] bxc ${`${Date.now()}${Math.floor(Math.random() * 1e6)}`.replace(/\d/g, (d) => String.fromCharCode(97 + Number(d)))}`;
type Fx = { mine: string; other: string; m1: string; m2: string; viewer: string; admin: string };
let fx: Fx | null = null;
const as = (id: string) => setSessionToken(`${tag}-${id}`);
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skipReason = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { skipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; return; }
  if ((await prisma.$queryRaw<{ c: string }[]>`SELECT table_name AS c FROM information_schema.tables WHERE table_name = 'BranchExpenseCategory'`).length !== 1) { skipReason = "migration 20261002150000_branch_expense_category is not applied"; return; }
  dbAvailable = true;
  const mine = await prisma.branch.create({ data: { name: `${tag} mine`, type: "branch" } });
  const other = await prisma.branch.create({ data: { name: `${tag} other`, type: "branch" } });
  const bm = await prisma.role.findUniqueOrThrow({ where: { key: "branch_manager" } });
  const admin = await prisma.role.findUniqueOrThrow({ where: { key: "general_admin" } });
  const viewer = await prisma.role.upsert({ where: { key: "viewer" }, update: {}, create: { key: "viewer", name: "Viewer" } });
  const mk = (n: string, roleId: string, branchId?: string) => prisma.user.create({ data: { name: `${tag} ${n}`, email: `${tag.replace(/[^a-z0-9]/gi, "")}-${n}@test.invalid`, passwordHash: "x", roleId, allBranches: !branchId, ...(branchId ? { branches: { create: [{ branchId }] } } : {}) } });
  const [m1, m2, v, a] = await Promise.all([mk("m1", bm.id, mine.id), mk("m2", bm.id, other.id), mk("v", viewer.id, mine.id), mk("a", admin.id)]);
  for (const u of [m1, m2, v, a]) await prisma.session.create({ data: { token: `${tag}-${u.id}`, userId: u.id, expiresAt: new Date(Date.now() + 3_600_000) } });
  fx = { mine: mine.id, other: other.id, m1: m1.id, m2: m2.id, viewer: v.id, admin: a.id };
});
after(async () => {
  restoreNextStub();
  if (fx) {
    const users = [fx.m1, fx.m2, fx.viewer, fx.admin];
    await prisma.branchExpenseRecord.deleteMany({ where: { branchId: { in: [fx.mine, fx.other] } } });
    await prisma.branchExpenseCategory.deleteMany({ where: { branchId: { in: [fx.mine, fx.other] } } });
    await prisma.auditLog.deleteMany({ where: { userId: { in: users } } });
    await prisma.notification.deleteMany({ where: { userId: { in: users } } });
    await prisma.session.deleteMany({ where: { userId: { in: users } } });
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await prisma.branch.deleteMany({ where: { id: { in: [fx.mine, fx.other] } } });
  }
  await prisma.$disconnect();
});
const ready = (t: { skip: (r: string) => void }) => { if (!dbAvailable || !fx) { t.skip(skipReason); return false; } return true; };
const err = (r: { ok: boolean; error?: string }) => ("error" in r ? r.error ?? "" : "");

describe("2. create / rename / archive / restore — own branch, duplicate rules, same name elsewhere", () => {
  test("create normalizes the name; duplicates are refused ignoring case and spacing; blank is refused; the other branch may use the same name", async (t) => {
    if (!ready(t)) return;
    as(fx!.m1);
    const a = await A().createBranchExpenseCategory({ name: "  Fuel   and  oil " });
    assert.equal(a.ok, true); assert.equal((a as { name: string }).name, "Fuel and oil");
    for (const dup of ["fuel and oil", "FUEL AND OIL", " Fuel  and oil "]) {
      const r = await A().createBranchExpenseCategory({ name: dup });
      assert.equal(r.ok, false, dup); assert.match(err(r), /already exists/);
    }
    assert.equal((await A().createBranchExpenseCategory({ name: "   " })).ok, false);
    assert.equal(await prisma.branchExpenseCategory.count({ where: { branchId: fx!.mine } }), 1);
    const row = await prisma.branchExpenseCategory.findFirstOrThrow({ where: { branchId: fx!.mine } });
    assert.equal(row.nameKey, "fuel and oil"); assert.equal(row.status, "Active"); assert.equal(row.createdById, fx!.m1);
    as(fx!.m2);
    const b = await A().createBranchExpenseCategory({ name: "Fuel and Oil" });
    assert.equal(b.ok, true, "the same name in a DIFFERENT branch is fine");
    assert.equal((await prisma.branchExpenseCategory.findUniqueOrThrow({ where: { id: (b as { id: string }).id } })).branchId, fx!.other);
  });
  test("rename: own category only, duplicate check against the branch's other names, a record filed earlier keeps its saved name", async (t) => {
    if (!ready(t)) return;
    as(fx!.m1);
    const mine = await prisma.branchExpenseCategory.findFirstOrThrow({ where: { branchId: fx!.mine } });
    const rec = await A().createBranchExpenseRecord({ date: "2026-09-10", categoryId: mine.id, amount: 1500, currency: "CDF", notes: "first" });
    assert.equal(rec.ok, true, err(rec));
    const second = await A().createBranchExpenseCategory({ name: "Repairs" }); assert.equal(second.ok, true);
    assert.equal((await A().updateBranchExpenseCategory({ id: mine.id, name: " repairs " })).ok, false, "would duplicate 'Repairs'");
    const ren = await A().updateBranchExpenseCategory({ id: mine.id, name: "Diesel" });
    assert.equal(ren.ok, true, err(ren));
    assert.equal((await prisma.branchExpenseCategory.findUniqueOrThrow({ where: { id: mine.id } })).name, "Diesel");
    const saved = await prisma.branchExpenseRecord.findUniqueOrThrow({ where: { id: (rec as { id: string }).id } });
    assert.equal(saved.categoryName, "Fuel and oil", "history keeps the name at the time of filing");
    assert.equal((await getBranchExpenseRecord(fx!.mine, saved.id))?.categoryName, "Fuel and oil");
    assert.equal((await getBranchExpenseRecords(fx!.mine, { q: "fuel and oil" })).length, 1, "search finds the saved name");
    // own branch only
    const theirs = await prisma.branchExpenseCategory.findFirstOrThrow({ where: { branchId: fx!.other } });
    assert.equal((await A().updateBranchExpenseCategory({ id: theirs.id, name: "Hijack" })).ok, false);
    assert.equal((await prisma.branchExpenseCategory.findUniqueOrThrow({ where: { id: theirs.id } })).name, "Fuel and Oil");
    assert.equal((await A().updateBranchExpenseCategory({ id: "nope", name: "x" })).ok, false);
  });
  test("archive (not delete): the category leaves the active list, cannot be used for a new expense, keeps its records and name, can be restored; creating the same name again points at the archived one", async (t) => {
    if (!ready(t)) return;
    as(fx!.m1);
    const diesel = await prisma.branchExpenseCategory.findFirstOrThrow({ where: { branchId: fx!.mine, nameKey: "diesel" } });
    const arch = await A().setBranchExpenseCategoryStatus({ id: diesel.id, status: "Archived" });
    assert.equal(arch.ok, true, err(arch));
    assert.deepEqual((await getBranchExpenseCategories(fx!.mine)).map((c) => c.name), ["Repairs"], "active list");
    const all = await getBranchExpenseCategories(fx!.mine, { includeArchived: true });
    assert.deepEqual(all.map((c) => [c.name, c.status, c.recordCount]), [["Repairs", "Active", 0], ["Diesel", "Archived", 1]]);
    const refused = await A().createBranchExpenseRecord({ date: "2026-09-11", categoryId: diesel.id, amount: 5, currency: "CDF" });
    assert.equal(refused.ok, false); assert.match(err(refused), /archived/);
    assert.equal(await prisma.branchExpenseRecord.count({ where: { branchCategoryId: diesel.id } }), 1, "the historical record is still there");
    assert.equal((await getBranchExpenseRecords(fx!.mine, { categoryId: diesel.id }))[0]?.categoryName, "Fuel and oil", "history still resolves");
    const again = await A().createBranchExpenseCategory({ name: "DIESEL" });
    assert.equal(again.ok, false); assert.match(err(again), /archived — restore it/);
    assert.equal((await A().setBranchExpenseCategoryStatus({ id: diesel.id, status: "Archived" })).ok, true, "idempotent");
    assert.equal((await A().setBranchExpenseCategoryStatus({ id: diesel.id, status: "Deleted" as never })).ok, false);
    const back = await A().setBranchExpenseCategoryStatus({ id: diesel.id, status: "Active" });
    assert.equal(back.ok, true); assert.equal((await A().createBranchExpenseRecord({ date: "2026-09-11", categoryId: diesel.id, amount: 5, currency: "CDF" })).ok, true, "usable again");
    assert.doesNotMatch(code("app/actions.ts"), /branchExpenseCategory\.delete/, "no delete path exists");
  });
});

describe("3. authorization and branch isolation", () => {
  test("another branch's manager cannot read, rename, archive or file under my categories; a viewer (no branches:create) is rejected outright; an all-branches admin has no single branch", async (t) => {
    if (!ready(t)) return;
    const mine = await prisma.branchExpenseCategory.findFirstOrThrow({ where: { branchId: fx!.mine, nameKey: "repairs" } });
    as(fx!.m2);
    assert.deepEqual((await getBranchExpenseCategories(fx!.other)).map((c) => c.name), ["Fuel and Oil"], "their own list only");
    assert.equal((await A().setBranchExpenseCategoryStatus({ id: mine.id, status: "Archived" })).ok, false);
    assert.equal((await A().createBranchExpenseRecord({ date: "2026-09-12", categoryId: mine.id, amount: 1, currency: "USD" })).ok, false);
    assert.equal((await prisma.branchExpenseCategory.findUniqueOrThrow({ where: { id: mine.id } })).status, "Active");
    as(fx!.viewer);
    await assert.rejects(A().createBranchExpenseCategory({ name: "Nope" }));
    await assert.rejects(A().updateBranchExpenseCategory({ id: mine.id, name: "Nope" }));
    await assert.rejects(A().setBranchExpenseCategoryStatus({ id: mine.id, status: "Archived" }));
    as(fx!.admin);
    const adm = await A().createBranchExpenseCategory({ name: "Admin cat" });
    assert.equal(adm.ok, false); assert.match(err(adm), /not assigned to exactly one branch/);
    assert.equal(await prisma.branchExpenseCategory.count({ where: { name: { in: ["Nope", "Admin cat"] } } }), 0);
    const act = code("app/actions.ts");
    for (const fn of ["createBranchExpenseCategory", "updateBranchExpenseCategory", "setBranchExpenseCategoryStatus"]) {
      const body = act.slice(act.indexOf(`export async function ${fn}(`), act.indexOf(`export async function ${fn}(`) + 1600);
      assert.match(body, /requireOwnBranchForCategories\(\)/, fn); assert.doesNotMatch(body, /input\.branchId|input\?\.branchId/, `${fn}: never a client branch`);
    }
    assert.match(act, /async function requireOwnBranchForCategories\(\) \{\s*const user = await requirePermission\("branches", "create"\);\s*const branch = await getSingleAssignedBranch\(user\.id, user\.roleRef\?\.key\);/);
    const pt = read("lib/permissionTypes.ts"); const block = pt.slice(pt.indexOf("branch_manager: {"), pt.indexOf("accountant: {"));
    assert.match(block, /"expense-management": \["view"\],/); assert.match(block, /"branches": \["view", "create"\],/, "no permission added");
  });
});

describe("4. company-wide categories and every financial figure are untouched", () => {
  test("ExpenseCategory rows are identical before/after a full category + expense workflow; branch balance, cash, ledger, management summary and General Expense breakdown do not move", async (t) => {
    if (!ready(t)) return;
    const from = parseBusinessDate("2026-01-01"), to = parseBusinessDate("2027-01-01");
    const readAll = async () => snap({
      companyCats: await getExpenseCategories(true),
      companyCatRows: await prisma.expenseCategory.findMany({ orderBy: { name: "asc" } }),
      balMine: await getBranchGoodsBalanceOnly(fx!.mine), balOther: await getBranchGoodsBalanceOnly(fx!.other),
      cash: await getAvailableCash(), ledger: await getCashLedger({}), summary: await getManagementSummary(),
      general: await getCompanyExpenseBreakdown(from, to),
    });
    const before = await readAll();
    as(fx!.m1);
    const c = await A().createBranchExpenseCategory({ name: "Cleaning" }); assert.equal(c.ok, true);
    const id = (c as { id: string }).id;
    assert.equal((await A().createBranchExpenseRecord({ date: "2026-09-20", categoryId: id, amount: 80_000, currency: "CDF", notes: "mop" })).ok, true);
    assert.equal((await A().createBranchExpenseRecord({ date: "2026-09-21", categoryId: id, amount: 12, currency: "USD" })).ok, true);
    assert.equal((await A().updateBranchExpenseCategory({ id, name: "Cleaning & hygiene" })).ok, true);
    assert.equal((await A().setBranchExpenseCategoryStatus({ id, status: "Archived" })).ok, true);
    assert.deepEqual(await readAll(), before);
    assert.equal(await prisma.branchExpenseRecord.count({ where: { branchId: fx!.mine, categoryId: { not: null } } }), 0, "no record points at a company-wide ExpenseCategory");
    for (const f of ["lib/metrics.ts", "lib/managementSummary.ts", "lib/statementBuilders.ts", "lib/reports.ts", "lib/expenses.ts", "lib/expensesReport.ts", "lib/distribution.ts", "lib/branchManagerDashboard.ts", "lib/dashboardOverview.ts"]) {
      if (fs.existsSync(path.join(__dirname, "..", f))) assert.doesNotMatch(code(f), /branchExpenseCategory|branchExpenseRecord/i, `${f} never reads branch expense tables`);
    }
  });
  test("migration + schema: additive, backfill-only; the legacy company category link is kept nullable, never dropped", () => {
    const sql = read("database/prisma/migrations/20261002150000_branch_expense_category/migration.sql");
    assert.match(sql, /CREATE TABLE "BranchExpenseCategory"/); assert.match(sql, /CREATE UNIQUE INDEX "BranchExpenseCategory_branchId_nameKey_key"/);
    assert.match(sql, /ALTER TABLE "BranchExpenseRecord" ALTER COLUMN "categoryId" DROP NOT NULL;/);
    assert.match(sql, /ADD COLUMN "categoryName" TEXT NOT NULL DEFAULT ''/); assert.match(sql, /ADD COLUMN "branchCategoryId" TEXT;/);
    assert.match(sql, /SET "categoryName" = c\."name"[\s\S]*FROM "ExpenseCategory" c/, "backfill snapshots the historical company category name");
    assert.match(sql, /ON CONFLICT \("branchId", "nameKey"\) DO NOTHING/, "duplicate historical names collapse into one branch category");
    assert.doesNotMatch(sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n"), /DROP TABLE|DROP COLUMN|TRUNCATE|DELETE FROM|ALTER TABLE "ExpenseCategory"/i);
    const schema = read("database/prisma/schema.prisma");
    assert.match(schema, /model BranchExpenseCategory \{[\s\S]*?@@unique\(\[branchId, nameKey\]\)/);
    assert.match(schema, /branchCategory   BranchExpenseCategory\? @relation\(fields: \[branchCategoryId\], references: \[id\], onDelete: Restrict\)/);
    assert.match(schema, /categoryId  String\?\n  category    ExpenseCategory\?/);
  });
});

describe("5. UI (source) — form keeps unsaved values while creating a category, empty state, archived never offered; manager page", () => {
  test("BranchExpenseForm: inline category panel inside the same workspace (no second overlay), state for date/amount/currency/notes untouched, new category auto-selected, empty state with a create button", () => {
    const f = code("components/branch-manager/BranchExpenseForm.tsx");
    assert.match(f, /const \[catOpen, setCatOpen\] = useState\(false\);/); assert.match(f, /const \[categories, setCategories\] = useState\(initialCategories\);/);
    const fn = f.slice(f.indexOf("async function saveCategory()"), f.indexOf("async function save()"));
    assert.doesNotMatch(fn, /setDate\(|setAmount\(|setCurrency\(|setNotes\(|reset\(\)/, "creating a category never touches the expense fields");
    assert.match(fn, /setCategoryId\(res\.id\); setCatName\(""\); setCatOpen\(false\);/, "the new category is selected");
    assert.equal((f.match(/className="overlay/g) ?? []).length, 0, "one workspace overlay only (FormWorkspace's) — the category panel is inline, never a second overlay");
    assert.equal((f.match(/<FormWorkspace\s/g) ?? []).length, 1);
    assert.match(f, /Your branch has no expense categories yet\./); assert.match(f, /Create the first category/);
    assert.match(read("app/(app)/branch-manager/expense/page.tsx"), /const activeCategories = allCategories\.filter\(\(c\) => c\.status === "Active"\);[\s\S]*<BranchExpenseForm categories=\{activeCategories\.map/, "archived categories are never offered");
    for (const s of ['const [open, setOpen] = useState(autoOpen);', "disabled={saving}", "if (inFlight.current) return;", 'toast(res.duplicate ? "Already saved" : "Expense recorded"']) assert.ok(f.includes(s), s);
    assert.doesNotMatch(f, /branchId/);
  });
  test("Manage Categories: button on the Expense page; manager with Active/Archived views, Add, rename, archive (confirmation modal), restore; category filter on history and report", () => {
    assert.match(read("app/(app)/branch-manager/expense/page.tsx"), /href="\/branch-manager\/expense\/categories" className="btn">.*Manage Categories/);
    const m = code("components/branch-manager/BranchCategoryManager.tsx");
    for (const s of ["Add Category", 'role="tablist"', "Archived ({archivedCount})", "createBranchExpenseCategory({ name: newName })", "updateBranchExpenseCategory({ id: editing.id, name: editName })", 'status: "Archived"', 'status: "Active"', "<Modal icon=\"alert\"", "Restore"]) assert.ok(m.includes(s), s);
    assert.doesNotMatch(m, /branchId|expenseCategory|NewCategoryForm/);
    for (const f of ["app/(app)/branch-manager/expense/page.tsx", "app/(app)/branch-manager/expense/report/page.tsx"]) {
      const p = code(f);
      assert.match(p, /name="categoryId"/, `${f}: category filter`);
      assert.match(p, /(allCategories|categories)\.some\(\(c\) => c\.id === sp\.categoryId\) \? sp\.categoryId : ""/, `${f}: only this branch's categories are accepted`);
    }
  });
});
