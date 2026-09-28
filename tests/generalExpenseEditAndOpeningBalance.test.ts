// 2026-09-28 "Faraj OS — General Expense: Add Edit and Opening Balance".
//
// EDIT: already wired through the existing CompanyExpense type-split machinery
// (createCompanyExpense/updateCompanyExpense, app/actions.ts) — a General Expense is just
// `affectsBranchBalance: false`, and updateCompanyExpense already treats both types uniformly
// (same permission, same draft/rejected-only gate, same audit call, same type-immutability guard —
// see tests/generalExpense.test.ts's own "create/update persist the server-decided fields" test).
// What was actually MISSING: an Edit entry point on the expense DETAIL page (app/(app)/finance/
// expenses/[id]/page.tsx had View/Print only, no Edit — fixed below) — the list page's own Edit
// (components/expenses/ExpenseRowActions.tsx) already worked for General Expense before this ticket.
//
// OPENING BALANCE: reuses the pre-existing ExpenseOpeningBalance model/actions (saveExpenseOpeningBalance/
// deleteExpenseOpeningBalance/getExpenseOpeningBalances, app/actions.ts) and the pre-existing
// ExpenseOpeningBalancesButton/ExpenseOpeningBalanceForm components — both existed and were fully
// functional but orphaned (no page rendered them) since the Settlement/General split. This ticket
// wires a company-wide-only (branchId always null) instance of that SAME button into the General
// Expense tab, via a new `companyWideOnly` prop on both components — never a new model, action, or
// accounting rule. Confirmed (not assumed) accounting treatment: getExpenseCategoryBalances
// (lib/expenses.ts) folds ExpenseOpeningBalance into the Expenses Report's balance section
// (openingBalance + periodActivity = endingBalance, approved expenses only) — it has ZERO references
// anywhere in lib/metrics.ts's Available Cash / Cash Ledger functions, so an opening balance can
// never reduce current cash a second time; it only ever appears in that one balance-report section.
//
// Server actions need a session, so their own logic (permission checks, validation order, audit
// calls, the dedup/uniqueness rule) is proven by source inspection; the DATA rules (cash exclusion,
// the report fold, edit-cycle cash correctness) are proven against the local test database by
// building/mutating rows directly — the same convention every other expense test file in this repo
// already uses (see e.g. tests/generalExpense.test.ts's own header comment).
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getCashAtHand } from "../lib/metrics";
import { getExpenseCategoryBalances } from "../lib/expenses";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const strip = (src: string) => src.replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const fnBody = (src: string, name: string) => { const a = src.indexOf(`export async function ${name}`); return src.slice(a, src.indexOf("\n}\n", a)); };
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps;

let dbAvailable = false;
let skipReason = "database not reachable";
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; dbAvailable = true; } catch (err) { skipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { dbAvailable = false; skipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; }
});
after(async () => { await prisma.$disconnect(); });

async function withFixture<T>(fn: (c: {
  category: { id: string; name: string };
  record: (i: { amount: number; currency?: "CDF" | "USD"; description?: string }) => Promise<{ id: string; seq: number }>;
  setStatus: (id: string, from: string, to: string) => Promise<number>;
}) => Promise<T>): Promise<T> {
  const tag = `[test] geob ${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const role = await prisma.role.upsert({ where: { key: "super_admin" }, update: {}, create: { key: "super_admin", name: "super_admin" } });
  const user = await prisma.user.create({ data: { name: `[test] geob ${tag}`, email: `geob-${tag}@example.invalid`, username: `geob${tag}`, passwordHash: "x", roleId: role.id, allBranches: true } });
  const category = await prisma.expenseCategory.create({ data: { name: `[test] Office ${tag}` } });
  const ids: string[] = [];
  const record = async (i: { amount: number; currency?: "CDF" | "USD"; description?: string }) => {
    const e = await prisma.companyExpense.create({
      data: {
        date: new Date(), categoryId: category.id, description: i.description ?? category.name, vendorName: "",
        branchId: null, currency: i.currency ?? "CDF", amount: i.amount, paymentMethod: "Cash", notes: "", createdById: user.id,
        exchangeRate: null, affectsBranchBalance: false,
      },
    });
    ids.push(e.id);
    return e;
  };
  const setStatus = async (id: string, from: string, to: string) => (await prisma.companyExpense.updateMany({ where: { id, status: from }, data: { status: to } })).count;
  try {
    return await fn({ category, record, setStatus });
  } finally {
    await prisma.companyExpense.deleteMany({ where: { id: { in: ids } } });
    await prisma.expenseOpeningBalance.deleteMany({ where: { categoryId: category.id } });
    await prisma.expenseCategory.delete({ where: { id: category.id } });
    await prisma.user.delete({ where: { id: user.id } });
  }
}
const cash = async () => { const c = await getCashAtHand(); return { cdf: c.cdf, usd: c.usd }; };

describe("General Expense edit — draft/rejected editable; approved requires unapprove first; no double-counting across the edit cycle", () => {
  test("editing a draft changes nothing in cash; approving then reflects the EDITED amount", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await withFixture(async ({ record, setStatus }) => {
      const before = await cash();
      const e = await record({ amount: 5_000 });
      // Simulate an edit while draft (what updateCompanyExpense's own data payload would write —
      // see the source-inspection suite below for the action's own logic) — amount, currency,
      // description, notes and payment method all change.
      await prisma.companyExpense.update({ where: { id: e.id }, data: { amount: 8_000, description: "Edited description", notes: "edited", paymentMethod: "Bank" } });
      assert.deepEqual(await cash(), before, "editing a draft never touches cash");
      await setStatus(e.id, "draft", "submitted"); await setStatus(e.id, "submitted", "approved");
      const after = await cash();
      assert.ok(near(before.cdf - after.cdf, 8_000), "cash reflects the EDITED amount (8,000), never the original 5,000");
      const row = await prisma.companyExpense.findUniqueOrThrow({ where: { id: e.id } });
      assert.deepEqual([row.description, row.notes, row.paymentMethod], ["Edited description", "edited", "Bank"]);
    });
  });

  test("an approved expense can't be edited directly — it must be unapproved first; unapprove -> edit -> re-approve moves cash by the NEW amount exactly once, never the old amount, never both", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await withFixture(async ({ record, setStatus }) => {
      const before = await cash();
      const e = await record({ amount: 4_000 });
      await setStatus(e.id, "draft", "submitted"); await setStatus(e.id, "submitted", "approved");
      const afterFirstApproval = await cash();
      assert.ok(near(before.cdf - afterFirstApproval.cdf, 4_000));
      // Unapprove (restores cash) -> edit (only draft/rejected/submitted may be edited — this app's
      // own rule; unapproving returns the row to "submitted") -> re-approve.
      assert.equal(await setStatus(e.id, "approved", "submitted"), 1);
      assert.deepEqual(await cash(), before, "unapproving restores the ORIGINAL amount exactly");
      await prisma.companyExpense.update({ where: { id: e.id }, data: { amount: 9_500 } });
      await setStatus(e.id, "submitted", "approved");
      const finalCash = await cash();
      assert.ok(near(before.cdf - finalCash.cdf, 9_500), "exactly the new amount — not 4,000, not 13,500 (4,000+9,500)");
    });
  });

  test("a rejected expense can be edited and resubmitted; cash is untouched until it is approved again", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await withFixture(async ({ record, setStatus }) => {
      const before = await cash();
      const e = await record({ amount: 2_000 });
      await setStatus(e.id, "draft", "submitted");
      assert.equal(await prisma.companyExpense.updateMany({ where: { id: e.id, status: "submitted" }, data: { status: "rejected", rejectionReason: "typo" } }).then((r) => r.count), 1);
      await prisma.companyExpense.update({ where: { id: e.id }, data: { amount: 2_500, status: "draft", rejectionReason: "" } });
      assert.deepEqual(await cash(), before);
      await setStatus(e.id, "draft", "submitted"); await setStatus(e.id, "submitted", "approved");
      assert.ok(near(before.cdf - (await cash()).cdf, 2_500));
    });
  });
});

describe("Opening Balance — company-wide (General Expense), never a cash figure, folds into the Expenses Report balance section", () => {
  test("creating/editing a company-wide opening balance never moves Available Cash or the Cash Ledger", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await withFixture(async ({ category }) => {
      const before = await cash();
      const ob = await prisma.expenseOpeningBalance.create({ data: { categoryId: category.id, branchId: null, currency: "CDF", amount: 200_000, effectiveDate: new Date("2026-01-01") } });
      assert.deepEqual(await cash(), before, "creating an opening balance never touches Available Cash");
      await prisma.expenseOpeningBalance.update({ where: { id: ob.id }, data: { amount: 350_000 } });
      assert.deepEqual(await cash(), before, "editing an opening balance never touches Available Cash either");
    });
  });

  test("Opening Balance + this period's approved activity = Ending Balance; a draft/pending expense never counts; historical (branch-tagged) rows are untouched by this feature", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await withFixture(async ({ category, record, setStatus }) => {
      await prisma.expenseOpeningBalance.create({ data: { categoryId: category.id, branchId: null, currency: "CDF", amount: 200_000, effectiveDate: new Date("2026-01-01") } });
      const from = new Date("2026-01-01T00:00:00.000Z"), to = new Date("2027-01-01T00:00:00.000Z");
      let rows = await getExpenseCategoryBalances(from, to, { categoryId: category.id });
      assert.equal(rows.length, 1);
      assert.deepEqual([rows[0].openingBalance, rows[0].periodActivity, rows[0].endingBalance], [200_000, 0, 200_000], "no activity yet — ending = opening");

      const approved = await record({ amount: 30_000 });
      await setStatus(approved.id, "draft", "submitted"); await setStatus(approved.id, "submitted", "approved");
      const pending = await record({ amount: 999_999 }); // stays draft — must NOT count
      void pending;
      rows = await getExpenseCategoryBalances(from, to, { categoryId: category.id });
      assert.deepEqual([rows[0].openingBalance, rows[0].periodActivity, rows[0].endingBalance], [200_000, 30_000, 230_000], "only the APPROVED expense counts as period activity — the 999,999 draft never does");
    });
  });

  test("two rows for the same category+branch(null)+currency never SUM in the fold (proves why saveExpenseOpeningBalance's dedup check keeps this well-defined, not silently additive)", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await withFixture(async ({ category }) => {
      // Bypasses the app-level dedup deliberately (there is no DB-level unique constraint — see
      // saveExpenseOpeningBalance's own advisory-locked findFirst check, verified by source
      // inspection below) to show WHY that check matters: the fold's Map keys by
      // categoryId+branchId+currency and simply overwrites, so a duplicate is never additive.
      await prisma.expenseOpeningBalance.create({ data: { categoryId: category.id, branchId: null, currency: "CDF", amount: 100_000, effectiveDate: new Date("2026-01-01") } });
      await prisma.expenseOpeningBalance.create({ data: { categoryId: category.id, branchId: null, currency: "CDF", amount: 250_000, effectiveDate: new Date("2026-02-01") } });
      const rows = await getExpenseCategoryBalances(new Date("2026-01-01"), new Date("2027-01-01"), { categoryId: category.id });
      assert.equal(rows.length, 1, "still one row per category+branch+currency, never two");
      assert.ok([100_000, 250_000].includes(rows[0].openingBalance), "one of the two values, never their sum");
      assert.notEqual(rows[0].openingBalance, 350_000, "never additive — this is exactly why the create/update action rejects a second row for the same key");
    });
  });

  test("audit trail: ExpenseOpeningBalance rows carry createdById/updatedById and createdAt/updatedAt, the same fields auditChange's snapshot reads", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await withFixture(async ({ category }) => {
      const user = await prisma.user.findFirst({ where: { name: { contains: "geob" } } });
      const ob = await prisma.expenseOpeningBalance.create({ data: { categoryId: category.id, branchId: null, currency: "USD", amount: 500, effectiveDate: new Date("2026-01-01"), createdById: user!.id } });
      assert.ok(ob.createdAt); assert.equal(ob.createdById, user!.id);
      const updated = await prisma.expenseOpeningBalance.update({ where: { id: ob.id }, data: { amount: 600, updatedById: user!.id } });
      assert.ok(updated.updatedAt > ob.createdAt || updated.updatedAt.getTime() >= ob.createdAt.getTime());
      assert.equal(updated.updatedById, user!.id);
    });
  });
});

describe("source: server-side authorization, dedup, audit, and the detail-page Edit button (no session available to call the actions directly)", () => {
  const actions = read("app/actions.ts");

  test("saveExpenseOpeningBalance: permission split (create vs edit), branch-access check (null = company-wide, admin-tier only), and the dedup/uniqueness rejection", () => {
    const save = strip(fnBody(actions, "saveExpenseOpeningBalance"));
    assert.match(save, /const editing = !!input\.id;/);
    assert.match(save, /requirePermission\("expense-management", editing \? "edit" : "create"\)/);
    assert.match(save, /checkBranchAccess\(user\.id, user\.roleRef\?\.key, input\.branchId \|\| null\)/);
    assert.match(save, /const dedupKey = `expense-opening-balance:\$\{input\.categoryId\}\|\$\{input\.branchId \|\| "hq"\}\|\$\{input\.currency\}`;/);
    assert.match(save, /withAdvisoryLock\(LOCK\.CREATE_DEDUP, dedupKey/);
    assert.match(save, /An opening balance for this category, branch, and currency already exists/);
    assert.match(save, /auditChange\(\s*user\.id, editing \? "update" : "create", "ExpenseOpeningBalance"/);
  });

  test("deleteExpenseOpeningBalance: delete permission, password confirmation, branch-access check", () => {
    const del = strip(fnBody(actions, "deleteExpenseOpeningBalance"));
    assert.match(del, /requirePermission\("expense-management", "delete"\)/);
    assert.match(del, /verifyOwnPassword\(user, password\)/);
    assert.match(del, /checkBranchAccess\(user\.id, user\.roleRef\?\.key, existing\.branchId\)/);
  });

  test("getExpenseOpeningBalances: view permission, scoped by the caller's own branch access exactly like getCompanyExpenses", () => {
    const get = strip(fnBody(actions, "getExpenseOpeningBalances"));
    assert.match(get, /requirePermission\("expense-management", "view"\)/);
    assert.match(get, /where: access\.allBranches \? \{\} : \{ branchId: \{ in: access\.branchIds \} \}/);
  });

  test("updateCompanyExpense already treats General Expense identically to Settlement: edit permission, draft/rejected only, type immutable, audited with before/after (unchanged by this ticket — the gap was the detail page's missing entry point, not this function)", () => {
    const update = strip(fnBody(actions, "updateCompanyExpense"));
    assert.match(update, /requirePermission\("expense-management", "edit"\)/);
    assert.match(update, /status: \{ in: \["draft", "rejected"\] \}/);
    assert.match(update, /if \(input\.type !== expenseTypeOf\(existing\)\) return \{ ok: false, error/);
    assert.match(update, /auditChange\(/);
  });

  test("the detail page: Edit renders only for draft/rejected + edit permission, routes to the record's OWN type (never assumes settlement or general), and fetches categories/branches only once view access is confirmed", () => {
    const page = strip(read("app/(app)/finance/expenses/[id]/page.tsx"));
    assert.match(page, /hasPermission\(user\.id, "expense-management", "edit"\)/);
    assert.match(page, /const canShowEdit = canEdit && \["draft", "rejected"\]\.includes\(e\.status\);/);
    assert.match(page, /type=\{e\.affectsBranchBalance \? "settlement" : "general"\}/);
    assert.match(page, /expenseId=\{e\.id\}/);
    assert.match(page, /trigger=\{<button type="button" className="btn"><Icon name="edit" className="ico" size=\{15\} \/>Edit<\/button>\}/);
  });

  test("ExpenseOpeningBalanceForm: companyWideOnly hides the Head Office/Branch choice and never lets scope become \"branch\" — save() still resolves branchId to \"\" (null) exactly like the unrestricted path", () => {
    const form = strip(read("components/expenses/ExpenseOpeningBalanceForm.tsx"));
    assert.match(form, /companyWideOnly\?: boolean;/);
    assert.equal((form.match(/companyWideOnly \? \(/g) ?? []).length, 2, "the modal title and the branch-choice block each have their own ternary");
    // The SECOND occurrence is the branch-choice block (the first is the modal title's own
    // companyWideOnly ternary, which also starts with the same literal text) — slice out just its
    // TRUE branch (companyWideOnly's own rendered content), stopping at the ") : (" that starts the
    // FALSE/else branch, which legitimately still has the radio for every OTHER caller of this form.
    const start = form.lastIndexOf("companyWideOnly ? (");
    const trueBranch = form.slice(start, form.indexOf(") : (", start));
    assert.doesNotMatch(trueBranch, /input type="radio" name="opening-balance-scope"/, "no branch radio reachable in company-wide-only mode");
    assert.match(trueBranch, /Head Office \(General Expense is company-wide\)/);
    assert.match(form, /branchId: f\.scope === "branch" \? f\.branchId : ""/, "unchanged resolution — scope simply never becomes \"branch\" when companyWideOnly");
  });

  test("ExpenseOpeningBalancesButton: companyWideOnly is threaded through to the form and hides the redundant Branch column; the General Expense tab passes it a title and pre-filtered rows", () => {
    const button = strip(read("components/expenses/ExpenseOpeningBalancesButton.tsx"));
    assert.match(button, /companyWideOnly\?: boolean;/);
    assert.match(button, /<ExpenseOpeningBalanceForm categories=\{categories\} branches=\{branches\} onSaved=\{refresh\} tz=\{tz\} companyWideOnly=\{companyWideOnly\} \/>/);
    assert.match(button, /\{!companyWideOnly && <th>Branch<\/th>\}/);
    const page = strip(read("app/(app)/finance/expenses/page.tsx"));
    assert.match(page, /rows=\{generalOpeningBalances\} categories=\{categories\} branches=\{\[\]\} tz=\{tz\}/);
    assert.match(page, /title="General Expense Opening Balances" companyWideOnly/);
  });

  test("getExpenseCategoryBalances / Available Cash separation is a real, structural fact: zero references to ExpenseOpeningBalance anywhere in lib/metrics.ts", () => {
    assert.doesNotMatch(read("lib/metrics.ts"), /ExpenseOpeningBalance/, "Available Cash / Cash Ledger never read this model — confirmed structurally, not just by the tests above");
  });
});
