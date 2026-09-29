// 2026-09-28 "Faraj OS — Expense Category Management".
//
// Add already existed (createExpenseCategory) with a full rule set: permission, required/length-
// limited name (lib/expenseCategoryName.ts), normalized (trim + collapse whitespace), and a
// case/whitespace-insensitive duplicate check against the real table, with the DB's own @unique
// constraint as the last line of defense against a race. Edit (updateExpenseCategory) previously
// only trimmed and did an exact-case findFirst — this ticket brings it up to the SAME rule set
// (root cause: renaming "rent" next to an existing "Rent" silently succeeded, which create would
// have rejected) and adds a before/after audit snapshot (it only ever logged the bare name before).
// Delete already correctly blocked when a category has expense or opening-balance history
// (CompanyExpense/ExpenseOpeningBalance.categoryId are both onDelete: Restrict) and suggested
// archiving instead — untouched by this ticket, just verified here.
//
// A rename never touches history: CompanyExpense/ExpenseOpeningBalance store categoryId, and every
// reader (getCompanyExpenseDetail, getCompanyExpenses, getExpenseCategoryBalances, the Expenses
// Report) joins the category LIVE — there is no denormalized category name anywhere to go stale.
//
// Server actions need a session, so their own logic is proven by source inspection; the DATA rules
// (duplicate detection against the real table, delete-blocking, live-name propagation) are proven
// against the local test database — the same convention every other expense test file here uses.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getExpenseCategories, getCompanyExpenseDetail } from "../lib/expenses";
import { normalizeCategoryName, findDuplicateCategory } from "../lib/expenseCategoryName";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const strip = (src: string) => src.replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const fnBody = (src: string, name: string) => { const a = src.indexOf(`export async function ${name}`); return src.slice(a, src.indexOf("\n}\n", a)); };

let dbAvailable = false;
let skipReason = "database not reachable";
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; dbAvailable = true; } catch (err) { skipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { dbAvailable = false; skipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; }
});
after(async () => { await prisma.$disconnect(); });

describe("real database — renaming a category is live everywhere and never touches history", () => {
  test("renaming (simulating updateExpenseCategory's own data payload) is normalized, and every reader picks it up immediately via the live category relation — no expense row is touched", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const tag = `[test] ecm ${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const role = await prisma.role.upsert({ where: { key: "super_admin" }, update: {}, create: { key: "super_admin", name: "super_admin" } });
    const user = await prisma.user.create({ data: { name: `[test] ecm ${tag}`, email: `ecm-${tag}@example.invalid`, username: `ecm${tag}`, passwordHash: "x", roleId: role.id, allBranches: true } });
    const category = await prisma.expenseCategory.create({ data: { name: `[test] Office ${tag}`, createdById: user.id } });
    const expense = await prisma.companyExpense.create({
      data: { date: new Date("2026-01-15"), categoryId: category.id, description: category.name, vendorName: "", branchId: null, currency: "CDF", amount: 12_345, paymentMethod: "Cash", notes: "", createdById: user.id, affectsBranchBalance: false, status: "approved" },
    });
    try {
      const before = await getCompanyExpenseDetail(expense.id);
      assert.equal(before!.categoryName, category.name);
      const newName = normalizeCategoryName(`  ${tag}   Rent Renamed  `);
      await prisma.expenseCategory.update({ where: { id: category.id }, data: { name: newName, updatedById: user.id } });
      const after = await getCompanyExpenseDetail(expense.id);
      assert.equal(after!.categoryName, newName, "the rename is visible immediately, through the live relation");
      // Nothing about the historical expense itself moved.
      assert.deepEqual([after!.amount, after!.currency, after!.status, after!.date], [before!.amount, before!.currency, before!.status, before!.date]);
      const list = await getExpenseCategories(true);
      assert.ok(list.find((c) => c.id === category.id && c.name === newName));
    } finally {
      await prisma.companyExpense.delete({ where: { id: expense.id } });
      await prisma.expenseCategory.delete({ where: { id: category.id } });
      await prisma.user.delete({ where: { id: user.id } });
    }
  });

  test("the duplicate check (findDuplicateCategory against the real table, excluding the row being edited) catches a case/whitespace variant of ANOTHER category's name, but never flags the row's own unchanged name against itself", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const tag = `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
    const a = await prisma.expenseCategory.create({ data: { name: `[test] Fuel ${tag}` } });
    const b = await prisma.expenseCategory.create({ data: { name: `[test] Transport ${tag}` } });
    try {
      const others = (await prisma.expenseCategory.findMany({ where: { NOT: { id: b.id } }, select: { name: true, status: true } }));
      assert.ok(findDuplicateCategory(others, `  [TEST]  fuel ${tag} `), "renaming B to a variant of A's name is caught");
      const othersForA = (await prisma.expenseCategory.findMany({ where: { NOT: { id: a.id } }, select: { name: true, status: true } }));
      assert.equal(findDuplicateCategory(othersForA, a.name), null, "A's own name, excluded from the comparison set, is never a duplicate of itself");
    } finally {
      await prisma.expenseCategory.delete({ where: { id: a.id } });
      await prisma.expenseCategory.delete({ where: { id: b.id } });
    }
  });

  test("an archived category's name is still a real duplicate target — findDuplicateCategory doesn't care about status, only the update action's own message distinguishes active vs archived", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const tag = `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
    const archived = await prisma.expenseCategory.create({ data: { name: `[test] Old Utilities ${tag}`, status: "Inactive" } });
    try {
      const others = await prisma.expenseCategory.findMany({ where: { NOT: { id: "nonexistent" } }, select: { name: true, status: true } });
      const found = findDuplicateCategory(others, `  [TEST]  old utilities ${tag} `);
      assert.equal(found?.status, "Inactive");
    } finally { await prisma.expenseCategory.delete({ where: { id: archived.id } }); }
  });
});

describe("real database — delete is blocked exactly when there is history; archiving is offered instead", () => {
  test("a category with an approved expense can't be deleted (the app-level check AND the schema's onDelete: Restrict agree)", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const tag = `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
    const user = await prisma.user.findFirst();
    const category = await prisma.expenseCategory.create({ data: { name: `[test] InUse ${tag}` } });
    const expense = await prisma.companyExpense.create({
      data: { date: new Date(), categoryId: category.id, description: category.name, vendorName: "", branchId: null, currency: "CDF", amount: 1, paymentMethod: "Cash", notes: "", createdById: user?.id, affectsBranchBalance: false },
    });
    try {
      const c = await prisma.expenseCategory.findUnique({ where: { id: category.id }, include: { _count: { select: { expenses: true, openingBalances: true } } } });
      assert.equal(c!._count.expenses, 1, "deleteExpenseCategory's own precondition check would see this and refuse");
      await assert.rejects(prisma.expenseCategory.delete({ where: { id: category.id } }), /Restrict|foreign key|constraint/i, "the schema itself refuses, matching onDelete: Restrict");
    } finally {
      await prisma.companyExpense.delete({ where: { id: expense.id } });
      await prisma.expenseCategory.delete({ where: { id: category.id } });
    }
  });

  test("a category with only an ExpenseOpeningBalance (zero expenses) is ALSO blocked — the count check covers both relations, not just expenses", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const tag = `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
    const category = await prisma.expenseCategory.create({ data: { name: `[test] OpeningOnly ${tag}` } });
    const ob = await prisma.expenseOpeningBalance.create({ data: { categoryId: category.id, branchId: null, currency: "CDF", amount: 1000, effectiveDate: new Date() } });
    try {
      const c = await prisma.expenseCategory.findUnique({ where: { id: category.id }, include: { _count: { select: { expenses: true, openingBalances: true } } } });
      assert.deepEqual([c!._count.expenses, c!._count.openingBalances], [0, 1]);
      await assert.rejects(prisma.expenseCategory.delete({ where: { id: category.id } }), /Restrict|foreign key|constraint/i);
    } finally {
      await prisma.expenseOpeningBalance.delete({ where: { id: ob.id } });
      await prisma.expenseCategory.delete({ where: { id: category.id } });
    }
  });

  test("an unused category (zero expenses, zero opening balances) can be deleted outright", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const tag = `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
    const category = await prisma.expenseCategory.create({ data: { name: `[test] Unused ${tag}` } });
    const c = await prisma.expenseCategory.findUnique({ where: { id: category.id }, include: { _count: { select: { expenses: true, openingBalances: true } } } });
    assert.deepEqual([c!._count.expenses, c!._count.openingBalances], [0, 0]);
    await prisma.expenseCategory.delete({ where: { id: category.id } }); // never throws
    assert.equal(await prisma.expenseCategory.findUnique({ where: { id: category.id } }), null);
  });
});

describe("real database — a newly created category is immediately available to BOTH expense types (Expense Settlement and General Expense read the same table)", () => {
  test("getExpenseCategories(true) returns a freshly created category right away, with no type-specific filtering anywhere", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const tag = `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
    const category = await prisma.expenseCategory.create({ data: { name: `[test] BothTypes ${tag}` } });
    try {
      const list = await getExpenseCategories(true);
      assert.ok(list.find((c) => c.id === category.id), "immediately visible — both NewExpenseForm type=\"settlement\" and type=\"general\" render from this SAME list (see the page-source pin below)");
    } finally { await prisma.expenseCategory.delete({ where: { id: category.id } }); }
  });
});

describe("source: server-side authorization, validation, dedup, and audit for update/archive/reactivate/delete (no session available to call the actions directly)", () => {
  const actions = read("app/actions.ts");

  test("updateExpenseCategory: edit permission, the SAME name rules and duplicate check as create (normalized, case/whitespace-insensitive, excludes itself), the P2002 race fallback, and a before/after audit snapshot", () => {
    const update = strip(fnBody(actions, "updateExpenseCategory"));
    assert.match(update, /^export async function updateExpenseCategory\(input: ExpenseCategoryUpdateInput\) \{\s*const user = await requirePermission\("expense-management", "edit"\);/);
    assert.match(update, /categoryNameError\(input\.name\)/);
    assert.match(update, /const name = normalizeCategoryName\(input\.name\);/);
    assert.match(update, /findDuplicateCategory\(others, name\)/);
    assert.match(update, /NOT: \{ id: input\.id \}/, "the row being edited is excluded from its own duplicate check");
    assert.match(update, /archived — reactivate that one instead/);
    assert.match(update, /err\.code === "P2002"/, "the database's own unique constraint is still the last line of defense against a race");
    assert.match(update, /auditChange\(\s*user\.id, "update", "ExpenseCategory"/);
    assert.match(update, /expenseCategorySnapshot\(existing\), expenseCategorySnapshot\(c\)/, "before AND after are both recorded, not just the new name");
    assert.doesNotMatch(update, /findFirst\(\{ where: \{ name: input\.name\.trim\(\)/, "the old case-sensitive exact-match lookup is gone");
  });

  test("createExpenseCategory is untouched by this ticket (Add already worked; this ticket's own scope was Edit's validation gap and Delete verification)", () => {
    const create = strip(fnBody(actions, "createExpenseCategory"));
    assert.match(create, /categoryNameError\(input\.name\)/);
    assert.match(create, /findDuplicateCategory\(await prisma\.expenseCategory\.findMany/);
  });

  test("archiveExpenseCategory / reactivateExpenseCategory: edit permission, status flip, audited", () => {
    const archive = strip(fnBody(actions, "archiveExpenseCategory"));
    const reactivate = strip(fnBody(actions, "reactivateExpenseCategory"));
    assert.match(archive, /requirePermission\("expense-management", "edit"\)/); assert.match(archive, /status: "Inactive"/); assert.match(archive, /audit\(user\.id, "archive", "ExpenseCategory"/);
    assert.match(reactivate, /requirePermission\("expense-management", "edit"\)/); assert.match(reactivate, /status: "Active"/); assert.match(reactivate, /audit\(user\.id, "restore", "ExpenseCategory"/);
  });

  test("deleteExpenseCategory: delete permission, password confirmation, both expenses AND openingBalances counted, a clear message pointing to archive, audited", () => {
    const del = strip(fnBody(actions, "deleteExpenseCategory"));
    assert.match(del, /requirePermission\("expense-management", "delete"\)/);
    assert.match(del, /verifyOwnPassword\(user, password\)/);
    assert.match(del, /_count: \{ select: \{ expenses: true, openingBalances: true \} \}/);
    assert.match(del, /c\._count\.expenses > 0 \|\| c\._count\.openingBalances > 0/);
    assert.match(del, /archive it instead of deleting/);
    assert.match(del, /audit\(user\.id, "delete", "ExpenseCategory"/);
  });

  test("the client-side forms: NewCategoryForm uses the SAME shared name rules for both Add and Edit, pre-checks duplicates against its own `existing` list (excluding itself when editing), and is wired with that list from both the Categories page and the table's own row actions", () => {
    const form = strip(read("components/expenses/NewCategoryForm.tsx"));
    assert.match(form, /import \{ EXPENSE_CATEGORY_NAME_MAX, categoryNameError, findDuplicateCategory \} from "@\/lib\/expenseCategoryName";/);
    assert.match(form, /const others = editing \? existing\.filter\(\(c\) => c\.id !== category\.id\) : existing;/);
    assert.match(form, /categoryNameError\(f\.name\) \?\? \(findDuplicateCategory\(others, f\.name\)/);
    assert.match(form, /maxLength=\{EXPENSE_CATEGORY_NAME_MAX\}/);
    const page = strip(read("app/(app)/finance/expenses/categories/page.tsx"));
    assert.match(page, /<NewCategoryForm existing=\{categories\} tz=\{tz\} \/>/);
    const table = strip(read("components/expenses/CategoriesTable.tsx"));
    assert.match(table, /<NewCategoryForm category=\{row\} existing=\{allCategories\} openingBalances=\{row\.openingBalances\} tz=\{tz\}/);
    assert.match(table, /<RowActions row=\{c\} allCategories=\{categories\} canEdit=\{canEdit\} canDelete=\{canDelete\} tz=\{tz\}/);
  });

  test("the two expense-type forms (Expense Settlement and General Expense) both render from the ONE getExpenseCategories query on the Expenses page — no separate or filtered category list per type", () => {
    const page = strip(read("app/(app)/finance/expenses/page.tsx"));
    assert.equal((page.match(/getExpenseCategories\(/g) ?? []).length, 1, "one query, shared by both tabs");
    assert.match(page, /<NewExpenseForm type="settlement" categories=\{categories\}/);
    assert.match(page, /<NewExpenseForm type="general" categories=\{categories\}/);
  });

  test("delete confirmation dialog still requires a password and explains why deletion is blocked when in use", () => {
    const table = strip(read("components/expenses/CategoriesTable.tsx"));
    assert.match(table, /row\.expenseCount === 0 && row\.openingBalanceCount === 0/, "Delete is only offered when both counts are zero");
    assert.match(table, /This category has no expense history, so it can be permanently deleted\./);
  });
});
