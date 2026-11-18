// 2026-10-30 — Manage Expense Categories table UI: no Description column; columns Category · Code · Status · Balance · Created By · Created · Actions; per-row icon
// actions View Details (eye) · Edit Category (pencil) · Activate/Deactivate (lock/unlock, behind a confirmation); the full description lives in the details dialog.
// Source-level pins (this repo has no component renderer) + the permission gating; business logic, accounting and the underlying actions are asserted unchanged.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const table = fs.readFileSync("components/expenses/CategoriesTable.tsx", "utf8");
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
const code = strip(table);

describe("Manage Expense Categories table", () => {
  test("header: Category, Code, Status, Balance, Created By, Created, Actions — in that order, no Description column anywhere", () => {
    const head = code.match(/<thead>[\s\S]*?<\/thead>/)![0];
    const order = ['h("Category", "name")', 'h("Code", "code")', 'h("Status", "status")', 'h(`Balance (${currency})`, "balance", "num")', 'h("Created By", "user")', 'h("Created", "created")', ">Actions</th>"].map((t) => head.indexOf(t));
    assert.ok(order.every((i) => i >= 0), `all seven headers present: ${order}`);
    assert.deepEqual(order, [...order].sort((a, b) => a - b), "in the required order");
    assert.doesNotMatch(head, /Description/);
    assert.doesNotMatch(code.match(/<tbody>[\s\S]*<\/tbody>/)![0], /c\.description/, "the description is not a table cell");
    assert.doesNotMatch(code.match(/const SORTERS[\s\S]*?\};/)![0], /description/);
    assert.equal((code.match(/<td[ >]/g) ?? []).length, 7, "seven cells per row");
  });
  test("row actions: eye, pencil, lock/unlock in that order with the required tooltips; Delete (unchanged rule) stays after them", () => {
    const actions = code.match(/function RowActions[\s\S]*?\n\}\n/)![0];
    const at = ["Icon name=\"eye\"", "Icon name=\"edit\"", "Icon name={row.status === \"Active\" ? \"lock\" : \"unlock\"}", "Icon name=\"trash\""].map((t) => actions.indexOf(t));
    assert.ok(at.every((i) => i >= 0)); assert.deepEqual(at, [...at].sort((a, b) => a - b));
    assert.match(actions, /title="View Details"/); assert.match(actions, /title="Edit Category"/); assert.match(actions, /title="Activate\/Deactivate"/);
    assert.match(actions, /row\.expenseCount === 0 && row\.openingBalanceCount === 0/);
    assert.match(actions, /flexWrap: "nowrap"/, "one horizontal row, no wrapping");
  });
  test("permissions: View is available to everyone who can open the page; Edit and Activate/Deactivate need edit permission; Delete needs delete permission", () => {
    const actions = code.match(/function RowActions[\s\S]*?\n\}\n/)![0];
    assert.match(actions, /<button type="button" className="icon-btn" title="View Details"/);
    assert.doesNotMatch(actions.match(/title="View Details"[^\n]*/)![0], /canEdit/);
    assert.match(actions, /\{canEdit && <NewCategoryForm category=\{row\}/);
    assert.match(actions, /\{canEdit && <button[^\n]*title="Activate\/Deactivate"/);
    assert.match(actions, /\{canDelete && row\.expenseCount === 0/);
  });
  test("details dialog: name, code, FULL description as the main focus (all paragraphs and line breaks, never truncated), status, balance, created by, created date — loaded from the database on open", () => {
    const d = code.match(/function CategoryDetailModal[\s\S]*?\n\}\n/)![0];
    for (const f of ["d.name", "d.code", "d.description", "d.status", "d.balances", "d.createdByName", "formatLocalDate(d.createdAt, tz)"]) assert.ok(d.includes(f), f);
    const box = d.match(/data-testid="category-description"[^\n]*/)![0];
    assert.match(box, /whiteSpace: "pre-wrap"/, "paragraphs and line breaks preserved"); assert.match(box, /minHeight: 140/); assert.match(box, /overflowY: "auto"/);
    assert.doesNotMatch(d, /\.slice\(|substring|truncate|line-clamp|textOverflow|WebkitLineClamp|ellipsis/i, "the description is never cut off");
    assert.doesNotMatch(d, /Lorem|sample|placeholder text/i, "no sample or hardcoded description");
    assert.match(d, /getExpenseCategoryDetailAction\(row\.id\)/, "fresh values are read for the SELECTED category each time it opens");
    // the action is a plain read: view permission, one findUnique, no writes
    const src = fs.readFileSync("app/actions.ts", "utf8");
    const act = src.match(/export async function getExpenseCategoryDetailAction[\s\S]*?\n\}\n/)![0];
    assert.match(act, /requirePermission\("expense-management", "view"\)/); assert.match(act, /expenseCategory\.findUnique/); assert.match(act, /description: c\.description/);
    assert.doesNotMatch(act, /\.(create|update|upsert|delete)\w*\(/);
  });
  test("Activate/Deactivate asks for confirmation first and then runs the EXISTING archive / reactivate actions; only the status changes", () => {
    const actions = code.match(/function RowActions[\s\S]*?\n\}\n/)![0];
    assert.match(actions, /onClick=\{\(\) => setShowStatus\(true\)\}/, "the lock button only opens the confirmation");
    assert.match(actions, /onConfirm=\{row\.status === "Active" \? doArchive : doReactivate\}/);
    assert.match(actions, /await archiveExpenseCategory\(row\.id\)/); assert.match(actions, /await reactivateExpenseCategory\(row\.id\)/);
    assert.match(code, /Existing expense records, balances and history are not changed\./);
    // the server actions are untouched and still permission-gated
    const actionsSrc = fs.readFileSync("app/actions.ts", "utf8");
    assert.match(actionsSrc, /export async function archiveExpenseCategory\(id: string\) \{\s*const user = await requirePermission\("expense-management", "edit"\);\s*const c = await prisma\.expenseCategory\.update\(\{ where: \{ id \}, data: \{ status: "Inactive"/);
    assert.match(actionsSrc, /export async function reactivateExpenseCategory\(id: string\) \{\s*const user = await requirePermission\("expense-management", "edit"\);\s*const c = await prisma\.expenseCategory\.update\(\{ where: \{ id \}, data: \{ status: "Active"/);
  });
  test("search, status filter, sorting and the Balance column are unchanged", () => {
    assert.match(code, /useUrlFilters\(FILTER_DEFAULTS\)/); assert.match(code, /useSortableRows\(filtered, SORTERS\[currency\]\)/);
    // 2026-11-18: ONE amount per category in the selected currency (the per-currency lines stay in the Details view)
    assert.match(code, /<BalanceCell c=\{c\} currency=\{currency\} \/>/); assert.match(code, /d\.balances\.map\(\(b\) => <div key=\{b\.currency\}>/);
  });
});
