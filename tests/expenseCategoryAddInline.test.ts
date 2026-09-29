// 2026-09-27 "Add Category directly from the New Expense form".
//
// The Category select gets a last, visually distinct "+ Add Category" option that opens a small dialog
// (Category Name, Save Category, Cancel) above the form; on success the new category is selected and
// EVERY other field keeps its value. It reuses createExpenseCategory (server-enforced permission,
// validation and duplicate check) — tightened so duplicates ignore case and extra whitespace — and the
// one shared set of name rules in lib/expenseCategoryName.ts. No expense record or accounting code is
// touched. There is no React renderer in this project, so the form is proven by source inspection; the
// name rules are proven as pure functions, and the duplicate rule against the real (local test) table.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { EXPENSE_CATEGORY_NAME_MAX, normalizeCategoryName, categoryNameKey, categoryNameError, findDuplicateCategory } from "../lib/expenseCategoryName";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const strip = (src: string) => src.replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const fnBody = (src: string, name: string) => { const a = src.indexOf(`export async function ${name}`); return src.slice(a, src.indexOf("\n}\n", a)); };

let dbAvailable = false;
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; dbAvailable = true; } catch { return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) dbAvailable = false;
});
after(async () => { await prisma.$disconnect(); });

describe("the name rules (pure)", () => {
  test("normalization trims and collapses whitespace; the comparison key also ignores case", () => {
    assert.equal(normalizeCategoryName("  Office   rent \n"), "Office rent");
    assert.equal(categoryNameKey("  OFFICE   Rent "), "office rent");
    assert.equal(normalizeCategoryName(undefined as unknown as string), "");
  });
  test("a name is required and length-limited", () => {
    assert.equal(categoryNameError(""), "Category name is required."); assert.equal(categoryNameError("   \t "), "Category name is required.");
    assert.equal(categoryNameError("Rent"), null); assert.equal(categoryNameError("x".repeat(EXPENSE_CATEGORY_NAME_MAX)), null);
    assert.match(categoryNameError("x".repeat(EXPENSE_CATEGORY_NAME_MAX + 1))!, /can't be longer than 60 characters/);
  });
  test("duplicates are found ignoring case and extra whitespace; a different name is not a duplicate", () => {
    const list = [{ name: "Rent" }, { name: "Fuel  costs" }, { name: "Transport" }];
    assert.equal(findDuplicateCategory(list, "rent")?.name, "Rent"); assert.equal(findDuplicateCategory(list, "  RENT  ")?.name, "Rent");
    assert.equal(findDuplicateCategory(list, "fuel costs")?.name, "Fuel  costs", "internal whitespace differences don't hide a duplicate");
    assert.equal(findDuplicateCategory(list, "Rents"), null); assert.equal(findDuplicateCategory([], "Rent"), null);
  });
});

describe("the server action: one shared rule set, server-enforced", () => {
  const actions = read("app/actions.ts");
  const create = strip(fnBody(actions, "createExpenseCategory"));
  test("permission is checked first; validation, normalization and the case/whitespace-insensitive duplicate check run server-side; the race is handled; the new name is returned", () => {
    assert.match(create, /^export async function createExpenseCategory\(input: ExpenseCategoryInput\) \{\s*const user = await requirePermission\("expense-management", "create"\);/);
    assert.match(create, /categoryNameError\(input\.name\)/); assert.match(create, /const name = normalizeCategoryName\(input\.name\)/);
    assert.match(create, /findDuplicateCategory\(await prisma\.expenseCategory\.findMany\(\{ select: \{ name: true, status: true \} \}\), name\)/);
    assert.match(create, /archived — reactivate it from Manage Categories/); assert.match(create, /err\.code === "P2002"/);
    assert.match(create, /data: \{ name, code:/); assert.match(create, /return \{ ok: true, id: c\.id, name: c\.name \}/);
    assert.doesNotMatch(create, /findUnique\(\{ where: \{ name/, "the old case-sensitive lookup is gone");
  });
  test("the Categories page still uses the very same action (no second creation path)", () => {
    // 2026-09-29 "Add Opening Balance and Currency to Expense Category Edit" — NewCategoryForm's
    // own state (`f`) now also carries obCurrency/obAmount (opening-balance fields, saved through
    // the SEPARATE saveExpenseOpeningBalance action); createExpenseCategory itself still receives
    // only the category's own fields, destructured out first.
    assert.match(read("components/expenses/NewCategoryForm.tsx"), /createExpenseCategory\(categoryFields\)/);
    assert.equal((actions.match(/export async function createExpenseCategory/g) ?? []).length, 1);
  });
  test("DATABASE: the duplicate rule against the real table — an existing category is found by any case/spacing variant, a new name is free", async (t) => {
    if (!dbAvailable) return t.skip("no local test database");
    const tag = `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
    const c = await prisma.expenseCategory.create({ data: { name: `[test] Office Rent ${tag}` } });
    try {
      const all = await prisma.expenseCategory.findMany({ select: { name: true, status: true } });
      assert.ok(findDuplicateCategory(all, `  [TEST]  office rent ${tag} `), "variant found");
      assert.equal(findDuplicateCategory(all, `[test] Office Rent ${tag}2`), null);
    } finally { await prisma.expenseCategory.delete({ where: { id: c.id } }); }
  });
});

describe("the New Expense form", () => {
  const form = strip(read("components/expenses/NewExpenseForm.tsx"));
  const dialog = strip(read("components/expenses/AddExpenseCategoryDialog.tsx"));
  test("the Category select lists every existing category, then a separator and a distinct '+ Add Category' option last", () => {
    assert.match(form, /\{categoryList\.map\(\(c\) => <option key=\{c\.id\} value=\{c\.id\}>\{c\.name\}<\/option>\)\}\s*<option disabled>──────────<\/option>\s*<option value=\{ADD_CATEGORY\} style=\{\{ fontWeight: 700, color: "var\(--brand\)" \}\}>＋ Add Category<\/option>/);
    assert.match(form, /const ADD_CATEGORY = "__add_category__"/);
  });
  test("choosing it only opens the dialog — it never becomes the category value, so Cancel leaves the previous selection untouched", () => {
    assert.match(form, /if \(e\.target\.value === ADD_CATEGORY\) setAddingCategory\(true\); else set\("categoryId", e\.target\.value\)/);
    assert.match(form, /\{open && addingCategory && <AddExpenseCategoryDialog existing=\{categoryList\} onCreated=\{onCategoryCreated\} onClose=\{\(\) => setAddingCategory\(false\)\} \/>\}/);
  });
  test("the dialog: Category Name (required, length-limited), Save Category, Cancel; Enter submits; backdrop/× close it; it sits above the form (below toasts)", () => {
    for (const s of ["Add Category", "Category Name", "Save Category", "onSubmit={save}", 'type="submit"', "maxLength={EXPENSE_CATEGORY_NAME_MAX}", "onClick={onClose}", "zIndex: 150", 'role="dialog"', 'role="alert"', "autoFocus", "e.target === e.currentTarget"]) assert.ok(dialog.includes(s), s);
    assert.match(dialog, /disabled=\{saving \|\| !name\.trim\(\)\}/);
  });
  test("saving: client pre-check with the shared rules, the EXISTING server action; server rejections are shown in the dialog; success hands the created category back", () => {
    assert.match(dialog, /categoryNameError\(name\) \?\? \(findDuplicateCategory\(existing, name\)/);
    assert.match(dialog, /await createExpenseCategory\(\{ name, code: "", description: "", icon: "", color: "" \}\)/);
    assert.match(dialog, /setError\(res\.error \?\? "Could not create this category\."\)/);
    assert.match(dialog, /onCreated\(created\)/);
    assert.match(dialog, /import \{ createExpenseCategory \} from "@\/app\/actions";/, "no second creation path");
  });
  test("on success the new category joins the list (sorted) and is selected, and ONLY categoryId changes — no reset, no refresh, no other field setter", () => {
    const handler = form.slice(form.indexOf("function onCategoryCreated"), form.indexOf("async function onFile"));
    assert.match(handler, /setCategoryList\(\(p\) => \[\.\.\.p, created\]\.sort\(\(a, b\) => a\.name\.localeCompare\(b\.name\)\)\)/);
    assert.match(handler, /set\("categoryId", created\.id\);\s*setAddingCategory\(false\);/);
    assert.doesNotMatch(handler, /reset\(|setF\(|router\.refresh|set\("(date|branchId|amount|exchangeRate|paymentMethod|receiptImage|notes|currency)"/);
    assert.match(form, /useEffect\(\(\) => \{\s*if \(open\) reset\(\);\s*\}, \[open\]\)/, "the form resets only when it opens, never when a category is added");
  });
  test("cancelling creates nothing and changes nothing: the dialog just closes", () => {
    assert.doesNotMatch(form, /createExpenseCategory/);
    assert.match(dialog, /onClick=\{onClose\}/);
  });
  test("scope: the expense create/update actions and the accounting code are untouched by this feature", () => {
    const actions = read("app/actions.ts");
    assert.doesNotMatch(strip(fnBody(actions, "createCompanyExpense")), /createExpenseCategory|categoryName/);
    assert.match(strip(fnBody(actions, "createCompanyExpense")), /description: v\.description/);
  });
});
