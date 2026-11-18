// 2026-09-29 "Add Opening Balance and Currency to Expense Category Edit".
//
// The category Edit form (components/expenses/NewCategoryForm.tsx) gains an EDIT-only Opening
// Balance section — Currency dropdown + Amount — that manages the category's own COMPANY-WIDE
// (branchId null) ExpenseOpeningBalance row, one per currency, through the pre-existing
// saveExpenseOpeningBalance action (app/actions.ts) — the SAME action and model the General
// Expense tab's own ExpenseOpeningBalancesButton already uses (see tests/
// generalExpenseEditAndOpeningBalance.test.ts for that action's own dedup/permission/audit pins,
// not repeated here). No new model, no new action, no branch field: the currency dropdown selects
// WHICH of the category's (at most one per currency) rows is loaded; saving touches only that row,
// so the other currency's row — if any — is never read, deleted or recreated.
//
// Server actions need a session, so their own logic is proven by source inspection; the DATA rules
// (multi-currency rows coexisting untouched, the live grouping the categories page feeds the form,
// and that Available Cash/the Cash Ledger never move) are proven against the local test database.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getExpenseCategoryBalances } from "../lib/expenses";
import { getCashAtHand } from "../lib/metrics";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const strip = (src: string) => src.replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
// getExpenseOpeningBalances (app/actions.ts) needs a session (requirePermission -> cookies()), so
// it can't be called directly from a node:test script — this reproduces its own read/shape exactly
// (findMany + the same field mapping) against the real table, same convention every other test file
// here uses for a server action's data rule.
async function openingBalancesRaw() {
  const rows = await prisma.expenseOpeningBalance.findMany({ orderBy: [{ category: { name: "asc" } }, { currency: "asc" }] });
  return rows.map((r) => ({ id: r.id, categoryId: r.categoryId, branchId: r.branchId, currency: r.currency, amount: r.amount }));
}

let dbAvailable = false;
let skipReason = "database not reachable";
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; dbAvailable = true; } catch (err) { skipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { dbAvailable = false; skipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; }
});
after(async () => { await prisma.$disconnect(); });

describe("real database — a category can carry one opening balance PER currency, edited independently", () => {
  test("CDF and USD opening balances on the SAME category coexist; updating one (simulating what the form's Save does for the selected currency) never touches the other", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const tag = `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
    const category = await prisma.expenseCategory.create({ data: { name: `[test] cobe ${tag}` } });
    const cdf = await prisma.expenseOpeningBalance.create({ data: { categoryId: category.id, branchId: null, currency: "CDF", amount: 500_000, effectiveDate: new Date("2026-01-01") } });
    const usd = await prisma.expenseOpeningBalance.create({ data: { categoryId: category.id, branchId: null, currency: "USD", amount: 200, effectiveDate: new Date("2026-01-01") } });
    try {
      let rows = (await openingBalancesRaw()).filter((r) => r.categoryId === category.id);
      assert.equal(rows.length, 2);
      assert.deepEqual(rows.map((r) => [r.currency, r.amount]).sort(), [["CDF", 500_000], ["USD", 200]]);

      // Edit only the CDF row (what saving the form with obCurrency="CDF" does).
      await prisma.expenseOpeningBalance.update({ where: { id: cdf.id }, data: { amount: 750_000 } });
      rows = (await openingBalancesRaw()).filter((r) => r.categoryId === category.id);
      const cdfRow = rows.find((r) => r.currency === "CDF")!, usdRow = rows.find((r) => r.currency === "USD")!;
      assert.equal(cdfRow.amount, 750_000, "the edited currency changed");
      assert.equal(usdRow.amount, 200, "the OTHER currency's balance is untouched — preserved by construction");
      assert.equal(usdRow.id, usd.id, "same row, never recreated");
    } finally {
      await prisma.expenseOpeningBalance.deleteMany({ where: { categoryId: category.id } });
      await prisma.expenseCategory.delete({ where: { id: category.id } });
    }
  });

  test("adding a FIRST opening balance to a category that has none yet, then a SECOND in a different currency — both end up as independent rows", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const tag = `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
    const category = await prisma.expenseCategory.create({ data: { name: `[test] cobe-add ${tag}` } });
    try {
      assert.deepEqual((await openingBalancesRaw()).filter((r) => r.categoryId === category.id), []);
      const first = await prisma.expenseOpeningBalance.create({ data: { categoryId: category.id, branchId: null, currency: "CDF", amount: 100_000, effectiveDate: new Date("2026-02-01") } });
      let rows = (await openingBalancesRaw()).filter((r) => r.categoryId === category.id);
      assert.deepEqual(rows.map((r) => r.currency), ["CDF"]);
      const second = await prisma.expenseOpeningBalance.create({ data: { categoryId: category.id, branchId: null, currency: "USD", amount: 40, effectiveDate: new Date("2026-02-01") } });
      rows = (await openingBalancesRaw()).filter((r) => r.categoryId === category.id);
      assert.deepEqual(rows.map((r) => r.currency).sort(), ["CDF", "USD"]);
      assert.notEqual(first.id, second.id);
    } finally {
      await prisma.expenseOpeningBalance.deleteMany({ where: { categoryId: category.id } });
      await prisma.expenseCategory.delete({ where: { id: category.id } });
    }
  });

  test("the categories page's own grouping (branchId === null only, keyed by categoryId) matches exactly what a branch-scoped opening balance for the SAME category would be excluded from", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const tag = `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
    const branch = await prisma.branch.create({ data: { name: `[test] cobe-branch ${tag}`, type: "branch" } });
    const category = await prisma.expenseCategory.create({ data: { name: `[test] cobe-mixed ${tag}` } });
    const companyWide = await prisma.expenseOpeningBalance.create({ data: { categoryId: category.id, branchId: null, currency: "CDF", amount: 10_000, effectiveDate: new Date() } });
    const branchScoped = await prisma.expenseOpeningBalance.create({ data: { categoryId: category.id, branchId: branch.id, currency: "CDF", amount: 20_000, effectiveDate: new Date() } });
    try {
      const all = (await openingBalancesRaw()).filter((r) => r.categoryId === category.id);
      assert.equal(all.length, 2, "getExpenseOpeningBalances itself returns both — branch scoping happens in the page, not this action");
      // Reproduces exactly the categories page's own grouping logic (see its own filter: `if (o.branchId !== null) continue;`).
      const companyWideOnly = all.filter((o) => o.branchId === null);
      assert.deepEqual(companyWideOnly.map((r) => r.id), [companyWide.id], "the branch-scoped row is excluded from what the category Edit form ever sees or can touch");
      assert.notEqual(companyWideOnly[0]?.id, branchScoped.id);
    } finally {
      await prisma.expenseOpeningBalance.deleteMany({ where: { categoryId: category.id } });
      await prisma.expenseCategory.delete({ where: { id: category.id } });
      await prisma.branch.delete({ where: { id: branch.id } });
    }
  });
});

describe("real database — accounting: opening balances feed the Expenses Report's balance section only, never Available Cash or the Cash Ledger", () => {
  test("setting/editing a category's opening balance in one currency, while it already has one in another, never moves Available Cash", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const tag = `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
    const category = await prisma.expenseCategory.create({ data: { name: `[test] cobe-cash ${tag}` } });
    await prisma.expenseOpeningBalance.create({ data: { categoryId: category.id, branchId: null, currency: "USD", amount: 300, effectiveDate: new Date("2026-01-01") } });
    try {
      const before = await getCashAtHand();
      const cdf = await prisma.expenseOpeningBalance.create({ data: { categoryId: category.id, branchId: null, currency: "CDF", amount: 900_000, effectiveDate: new Date("2026-01-01") } });
      await prisma.expenseOpeningBalance.update({ where: { id: cdf.id }, data: { amount: 950_000 } });
      const after = await getCashAtHand();
      assert.deepEqual({ cdf: after.cdf, usd: after.usd }, { cdf: before.cdf, usd: before.usd }, "Available Cash is completely unaffected by any opening-balance create/edit");
    } finally {
      await prisma.expenseOpeningBalance.deleteMany({ where: { categoryId: category.id } });
      await prisma.expenseCategory.delete({ where: { id: category.id } });
    }
  });

  test("both currencies correctly feed the Expenses Report's Opening + Activity = Ending fold, independently", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const tag = `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
    const user = await prisma.user.findFirst();
    const category = await prisma.expenseCategory.create({ data: { name: `[test] cobe-fold ${tag}` } });
    await prisma.expenseOpeningBalance.create({ data: { categoryId: category.id, branchId: null, currency: "CDF", amount: 100_000, effectiveDate: new Date("2026-01-01") } });
    await prisma.expenseOpeningBalance.create({ data: { categoryId: category.id, branchId: null, currency: "USD", amount: 50, effectiveDate: new Date("2026-01-01") } });
    const expenseCdf = await prisma.companyExpense.create({ data: { date: new Date("2026-03-01"), categoryId: category.id, description: category.name, vendorName: "", branchId: null, currency: "CDF", amount: 20_000, paymentMethod: "Cash", notes: "", createdById: user?.id, affectsBranchBalance: false, status: "approved" } });
    try {
      const rows = await getExpenseCategoryBalances(new Date("2026-01-01"), new Date("2027-01-01"), { categoryId: category.id });
      const cdfRow = rows.find((r) => r.currency === "CDF")!, usdRow = rows.find((r) => r.currency === "USD")!;
      assert.deepEqual([cdfRow.openingBalance, cdfRow.periodActivity, cdfRow.endingBalance], [100_000, 20_000, 120_000]);
      assert.deepEqual([usdRow.openingBalance, usdRow.periodActivity, usdRow.endingBalance], [50, 0, 50], "USD has its own opening balance and no activity of its own — never blended with CDF");
    } finally {
      await prisma.companyExpense.delete({ where: { id: expenseCdf.id } });
      await prisma.expenseOpeningBalance.deleteMany({ where: { categoryId: category.id } });
      await prisma.expenseCategory.delete({ where: { id: category.id } });
    }
  });
});

describe("source: the Edit form's Opening Balance section (no session available to call the actions directly)", () => {
  const form = strip(read("components/expenses/NewCategoryForm.tsx"));

  test("the section is EDIT-only — never rendered while creating a new category", () => {
    assert.match(form, /\{editing && \(/);
    assert.match(form, /OPENING BALANCE/);
  });

  test("no branch field anywhere in this form — every save is company-wide (branchId \"\", i.e. null)", () => {
    assert.doesNotMatch(form, /branchId.*select|Branch \/ Scope|Head Office.*Branch.*radio/i);
    assert.match(form, /branchId: ""/);
  });

  test("the currency dropdown only offers CDF/USD; BOTH currencies' amounts are held at once, so switching the dropdown changes only which one is VISIBLE — it never discards a just-typed, unsaved amount for the other currency (2026-09-29 review fix — the original version overwrote the single shared amount field on every switch)", () => {
    assert.match(form, /const CURRENCIES = \["CDF", "USD"\] as const;/);
    assert.match(form, /const obAmounts = Object\.fromEntries\(CURRENCIES\.map\(\(c\) => \[c, String\(openingBalances\.find\(\(b\) => b\.currency === c\)\?\.amount \?\? ""\)\]\)\) as Record<typeof CURRENCIES\[number\], string>;/);
    assert.match(form, /const setObAmount = \(v: string\) => setF\(\(p\) => \(\{ \.\.\.p, obAmounts: \{ \.\.\.p\.obAmounts, \[p\.obCurrency\]: v \} \}\)\);/);
    // setCurrency changes ONLY obCurrency — it must never also touch obAmounts (that would
    // reintroduce the exact bug this fix removes).
    assert.match(form, /const setCurrency = \(cur: typeof CURRENCIES\[number\]\) => setF\(\(p\) => \(\{ \.\.\.p, obCurrency: cur \}\)\);/);
    assert.doesNotMatch(form, /setCurrency[\s\S]{0,120}obAmounts:/, "switching currency must not rewrite the amounts map");
  });

  test("saving always looks up the EXISTING row for the SELECTED currency and passes its id (update) — never omits it when one exists, which is exactly what keeps a re-save from ever colliding with saveExpenseOpeningBalance's own dedup check", () => {
    assert.match(form, /const existingOb = editing \? openingBalances\.find\(\(b\) => b\.currency === f\.obCurrency\) : undefined;/);
    assert.match(form, /id: existingOb\?\.id, categoryId: category!\.id, branchId: "", currency: f\.obCurrency,/);
  });

  test("an untouched amount with no existing balance for that currency is skipped entirely — never creates a spurious zero row; a non-empty but genuinely invalid amount (not just blank) is REJECTED with a validation error before either server call, never silently saved as zero (2026-09-29 review fix)", () => {
    assert.match(form, /const obAmountRaw = f\.obAmounts\[f\.obCurrency\];/);
    assert.match(form, /const amountEntered = obAmountRaw\.trim\(\) !== "";/);
    assert.match(form, /if \(editing && \(existingOb \|\| amountEntered\)\) \{/);
    assert.match(form, /if \(!Number\.isFinite\(parsed\)\) \{ setError\(`Enter a valid \$\{f\.obCurrency\} opening balance amount\.`\); return; \}/);
    // The validation runs BEFORE setSaving(true)/the category save — never after the category
    // already went through, and never coerces garbage input to 0.
    const validationIndex = form.indexOf("if (!Number.isFinite(parsed))");
    const savingIndex = form.indexOf("setSaving(true);");
    assert.ok(validationIndex > 0 && savingIndex > 0 && validationIndex < savingIndex, "amount validation happens before any save attempt");
  });

  test("the existing row's effectiveDate and notes are PRESERVED on edit — only amount/currency change from the user's input; a brand-new row defaults its date to today in the configured timezone", () => {
    // 2026-10-05: no `?? "UTC"` fallback any more — UTC's calendar day is yesterday from 00:00 to
    // 01:59 CAT, so a missing timezone must be a type error, not a silent wrong date. `tz` is required.
    assert.match(form, /effectiveDate: existingOb\?\.effectiveDate \?\? todayInZone\(tz\),/);
    assert.match(form, /notes: existingOb\?\.notes \?\? "",/);
  });

  test("the category's own fields (name/description/etc.) and the opening balance are saved through the SAME two pre-existing actions, never a new endpoint — a partial failure (category saved, balance rejected) is reported precisely, not silently swallowed", () => {
    assert.match(form, /import \{ createExpenseCategory, updateExpenseCategory, saveExpenseOpeningBalance \} from "@\/app\/actions";/);
    assert.match(form, /Category saved, but the opening balance could not be saved: \$\{obRes\.error/);
  });

  test("a THROWN failure from saveExpenseOpeningBalance (e.g. requirePermission denying access — it throws rather than returning { ok: false }) is caught in its OWN try/catch and reported with the SAME precise 'Category saved, but...' message — never the generic outer-catch message, which would wrongly let a real category save look like a total failure (2026-09-29 review fix)", () => {
    const saveFn = strip(form.slice(form.indexOf("async function save()"), form.indexOf("\n  return (")));
    // Two independent catch blocks: the outer one (around the whole save) and an inner one scoped
    // to JUST the opening-balance call.
    assert.equal((saveFn.match(/} catch \(/g) ?? []).length, 2, "an inner try/catch around saveExpenseOpeningBalance, plus the original outer one");
    assert.match(saveFn, /} catch \(obErr\) \{\s*if \(isNextRedirectError\(obErr\)\) throw obErr;\s*if \(isStaleActionError\(obErr\)\) return reloadForStaleAction\(\);\s*setError\(`Category saved, but the opening balance could not be saved: \$\{obErr instanceof Error \? obErr\.message : "something went wrong"\}`\);\s*router\.refresh\(\);\s*return;\s*\}/);
  });

  test("when another currency already has a balance, the form says so and states it will be preserved", () => {
    assert.match(form, /also has an opening balance of.*switch currency above to edit it; it is preserved either way\./);
  });

  test("the categories page filters getExpenseOpeningBalances to branchId === null before grouping by category, and threads openingBalances + tz all the way to the row's own edit form", () => {
    const page = strip(read("app/(app)/finance/expenses/categories/page.tsx"));
    assert.match(page, /if \(o\.branchId !== null\) continue;/);
    assert.match(page, /const categories = categoryRows\.map\(\(c\) => \(\{ \.\.\.c, openingBalances: openingBalancesByCategory\.get\(c\.id\) \?\? \[\], balances: totals\.get\(c\.id\) \?\? \[\], display: /); // 2026-11-18: + the one-currency display balances
    const table = strip(read("components/expenses/CategoriesTable.tsx"));
    assert.match(table, /openingBalances=\{row\.openingBalances\} tz=\{tz\}/);
  });
});
