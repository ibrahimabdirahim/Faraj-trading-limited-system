// "Completely remove Expenses from Daily Reports" (2026-09-27) — supersedes the 2026-09-23 "Remove
// Description field from Daily Report Expenses" pins, whose subject (the wizard's Step 4 expense
// row) no longer exists.
//
// What is pinned now: the wizard and the report edit modal collect and submit NO expenses; the
// server contract (BranchExpense table, normalizeBranchExpenseLines' description-defaults-to-
// category rule, the Expenses module) is untouched so historical Branch Expense rows stay valid.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { normalizeBranchExpenseLines } from "../lib/branchExpenses";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const code = (src: string) => src.split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*|\/\*)/.test(l)).join("\n");

describe("Daily Report no longer collects expenses", () => {
  test("the wizard has no expense step, form, line state or payload field", () => {
    const wizard = code(read("components/daily-reports/ReportWizard.tsx"));
    assert.doesNotMatch(wizard, /Expense|expense|exp-line|BRANCH_EXPENSE_CATEGORIES/);
  });
  test("the edit modal has no expense editor, but still lists a historical report's saved expense lines read-only", () => {
    const rowActions = read("components/daily-reports/ReportRowActions.tsx");
    const c = code(rowActions);
    assert.doesNotMatch(c, /setExpenses|Add another expense|exp-line|BRANCH_EXPENSE_CATEGORIES/);
    assert.match(c, /row\.expenses\.length > 0/, "historical expense lines stay visible");
    assert.doesNotMatch(c, /expenses: expenses/);
  });
  test("the standalone server contract is unchanged: blank description still defaults to the category; the BranchExpense schema is untouched", () => {
    const r = normalizeBranchExpenseLines([{ category: "Transport", description: "", amount: 500, currency: "CDF" }]);
    assert.ok(r.ok); assert.equal(r.lines[0].description, "Transport"); assert.equal(r.lines[0].amount, 500);
    const schema = read("database/prisma/schema.prisma");
    const model = schema.slice(schema.indexOf("model BranchExpense {"), schema.indexOf("\n}\n", schema.indexOf("model BranchExpense {")));
    assert.match(model, /description String\n/); assert.match(model, /onDelete: Cascade/);
  });
});
