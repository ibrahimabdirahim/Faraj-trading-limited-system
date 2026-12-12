// 2026-09-27 "Expense Settlement — redesigned Expense form + branch balance".
//
// Rules proven here:
//   • ROOT CAUSE: an expense recorded against a branch never touched that branch's outstanding
//     balance — only Available Cash. Now an APPROVED branch-scoped expense (affectsBranchBalance)
//     INCREASES what the branch owes (Faraj paid on its behalf — same direction as Give Cash) through
//     the ONE canonical fold (foldBranchGoodsBalance's `expenses` term, sign from lib/accountSigns.ts),
//     exactly once: draft/submitted/rejected/cancelled do nothing, a repeated or concurrent approval
//     loses the compare-and-swap, unapproving restores by construction.
//   • ONE amount in ONE currency (the cash side is unchanged), cross-converted at the expense's OWN
//     stored rate for the other currency — never today's rate, never fabricated without a rate.
//   • It has NO cash effect (2026-09-27): Available Cash and the cash ledger never see it.
//   • Every reader agrees: list, single-account reader, statement closing, pop-up ledger, detail context.
//   • Historical rows (affectsBranchBalance false) keep exactly their old behaviour: no balance effect.
//   • Daily Reports stay expense-free.
// Server actions need a session, so their wiring is proven by source inspection; the data rules are
// proven against the local test database (skipped anywhere else, and skipped until the local database
// has had migration 20260926170000_company_expense_branch_balance applied).
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { foldBranchGoodsBalance, getBranchGoodsBalanceOnly, getBranchesWithGoodsBalances, getBranchGoodsDetail, getApprovedCompanyExpensesTotal, getCashAtHand } from "../lib/metrics";
import { getBranchStatement } from "../lib/statementBuilders";
import { buildLedger } from "../lib/branchGoodsLedger";
import { computeBranchExpenseEffect } from "../lib/currencySettlementMath";
import { branchExpenseAccountSign, branchGiveCashAccountSign } from "../lib/accountSigns";
import { companyExpenseNumber } from "../lib/format";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const strip = (src: string) => src.split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*|\/\*)/.test(l)).join("\n").replace(/\/\/.*$/gm, "");
const code = (p: string) => strip(read(p));
const fnBody = (src: string, name: string) => { const a = src.indexOf(`export async function ${name}`); return src.slice(a, src.indexOf("\n}\n", a)); };
const RATE = 2290;
const OPENING_DATE = new Date("2026-01-01T00:00:00.000Z");
const DATE = new Date("2026-09-27T00:00:00.000Z");
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps;

let dbAvailable = false;
let skipReason = "database not reachable";
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; dbAvailable = true; } catch (err) { skipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { dbAvailable = false; skipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; return; }
  const col = await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'CompanyExpense' AND column_name = 'affectsBranchBalance'`;
  if (!col[0]?.n) { dbAvailable = false; skipReason = "the local database has not had migration 20260926170000_company_expense_branch_balance applied yet"; }
});
after(async () => { await prisma.$disconnect(); });

describe("the fold (pure): an expense increases what the branch owes, once, at its own rate", () => {
  const opening = { amountCdf: 1_000_000, amountUsd: 0, effectiveDate: OPENING_DATE, convention: "business" };
  test("sign: Expense = + (same direction as Give Cash); 1,000,000 + 250,000 = 1,250,000 FC, and the USD view moves by 250,000 / rate", () => {
    assert.equal(branchExpenseAccountSign(), 1); assert.equal(branchExpenseAccountSign(), branchGiveCashAccountSign());
    const r = foldBranchGoodsBalance([], [], opening, [], [], [], [], [{ amount: 250_000, currency: "CDF", date: DATE, exchangeRate: RATE }]);
    assert.ok(near(r.balanceCdf, 1_250_000)); assert.ok(near(r.balanceUsd, 250_000 / RATE));
    assert.ok(near(r.expensedCdf, 250_000)); assert.ok(near(r.expensedUsd, 250_000 / RATE));
  });
  test("a USD expense: +$100 on the USD side and +100 × ITS stored rate on the CDF side; a different stored rate gives a different CDF figure", () => {
    const a = foldBranchGoodsBalance([], [], opening, [], [], [], [], [{ amount: 100, currency: "USD", date: DATE, exchangeRate: RATE }]);
    assert.ok(near(a.balanceUsd, 100)); assert.ok(near(a.balanceCdf, 1_000_000 + 100 * RATE));
    const b = foldBranchGoodsBalance([], [], opening, [], [], [], [], [{ amount: 100, currency: "USD", date: DATE, exchangeRate: 3000 }]);
    assert.ok(near(b.balanceCdf, 1_000_000 + 300_000));
  });
  test("no stored rate: only the expense's own currency moves — the other side is never fabricated", () => {
    const r = foldBranchGoodsBalance([], [], opening, [], [], [], [], [{ amount: 250_000, currency: "CDF", date: DATE, exchangeRate: null }]);
    assert.ok(near(r.balanceCdf, 1_250_000)); assert.equal(r.balanceUsd, 0);
  });
  test("an expense dated before the opening balance's effective date is already inside the opening figure and is not counted again", () => {
    const r = foldBranchGoodsBalance([], [], opening, [], [], [], [], [{ amount: 250_000, currency: "CDF", date: new Date("2025-12-31T00:00:00.000Z"), exchangeRate: RATE }]);
    assert.ok(near(r.balanceCdf, 1_000_000));
  });
  test("omitting the new argument keeps every existing caller's result byte-for-byte", () => {
    const withArg = foldBranchGoodsBalance([{ totalValue: 500_000, currency: "CDF", date: DATE, exchangeRate: RATE }], [], opening, [], [], [], [], []);
    const without = foldBranchGoodsBalance([{ totalValue: 500_000, currency: "CDF", date: DATE, exchangeRate: RATE }], [], opening);
    assert.deepEqual(withArg, without); assert.equal(without.expensedCdf, 0);
  });
  test("computeBranchExpenseEffect (the form's preview / the detail context) is exactly the fold's own term", () => {
    const fold = foldBranchGoodsBalance([], [], opening, [], [], [], [], [{ amount: 250_000, currency: "CDF", date: DATE, exchangeRate: RATE }]);
    const e = computeBranchExpenseEffect(1_000_000, 0, 250_000, "CDF", RATE);
    assert.ok(near(e.afterCdf, fold.balanceCdf)); assert.ok(near(e.afterUsd, fold.balanceUsd));
    assert.ok(near(e.appliedCdf, 250_000)); assert.ok(near(e.appliedUsd, 250_000 / RATE));
    const noRate = computeBranchExpenseEffect(1_000_000, 0, 250_000, "CDF", null);
    assert.equal(noRate.appliedUsd, 0);
  });
});

// Two branches (each opening 1,000,000 FC owed, business convention), one category, one user.
// `record` writes exactly what createCompanyExpense writes for a branch expense (one row, the
// server-decided exchangeRate/affectsBranchBalance); `setStatus` is the same compare-and-swap
// approve/unapprove use. Effects are then read through the canonical readers.
async function withFixture(fn: (c: {
  branchId: string; otherBranchId: string; userId: string;
  record: (i: { amount: number; currency?: "CDF" | "USD"; branchId?: string; affects?: boolean; exchangeRate?: number | null; date?: Date }) => Promise<{ id: string; seq: number }>;
  setStatus: (id: string, from: string, to: string) => Promise<number>;
}) => Promise<void>) {
  const tag = `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
  const role = await prisma.role.upsert({ where: { key: "super_admin" }, update: {}, create: { key: "super_admin", name: "super_admin" } });
  const user = await prisma.user.create({ data: { name: `[test] exp ${tag}`, email: `exp-${tag}@example.invalid`, username: `exp${tag}`, passwordHash: "x", roleId: role.id, allBranches: true } });
  const branch = await prisma.branch.create({ data: { name: `[test] exp-branch ${tag}`, type: "branch" } });
  const other = await prisma.branch.create({ data: { name: `[test] exp-other ${tag}`, type: "branch" } });
  const category = await prisma.expenseCategory.create({ data: { name: `[test] Rent ${tag}` } });
  for (const b of [branch, other]) await prisma.branchGoodsOpeningBalance.create({ data: { branchId: b.id, amountCdf: 1_000_000, amountUsd: 0, convention: "business", effectiveDate: OPENING_DATE, createdById: user.id } });
  const ids: string[] = [];
  const record = async (i: { amount: number; currency?: "CDF" | "USD"; branchId?: string; affects?: boolean; exchangeRate?: number | null; date?: Date }) => {
    const e = await prisma.companyExpense.create({
      data: {
        date: i.date ?? DATE, categoryId: category.id, description: category.name, vendorName: "", branchId: i.branchId ?? branch.id,
        currency: i.currency ?? "CDF", amount: i.amount, paymentMethod: "Cash", notes: "", createdById: user.id,
        exchangeRate: i.exchangeRate === undefined ? RATE : i.exchangeRate, affectsBranchBalance: i.affects !== false,
      },
    });
    ids.push(e.id);
    return e;
  };
  const setStatus = async (id: string, from: string, to: string) => (await prisma.companyExpense.updateMany({ where: { id, status: from }, data: { status: to } })).count;
  try {
    await fn({ branchId: branch.id, otherBranchId: other.id, userId: user.id, record, setStatus });
  } finally {
    await prisma.companyExpense.deleteMany({ where: { id: { in: ids } } });
    await prisma.expenseCategory.delete({ where: { id: category.id } });
    await prisma.branchGoodsOpeningBalance.deleteMany({ where: { branchId: { in: [branch.id, other.id] } } });
    await prisma.branch.deleteMany({ where: { id: { in: [branch.id, other.id] } } });
    await prisma.user.delete({ where: { id: user.id } });
  }
}
const stmtClosing = async (branchId: string, currency: "CDF" | "USD") => (await getBranchStatement({ branchId, from: new Date("2026-01-01T00:00:00.000Z"), to: new Date("2026-12-31T00:00:00.000Z") }))!.statements.find((x) => x.currency === currency)!.closingBalance;

describe("real database — approval moves the selected branch's balance exactly once; every reader agrees", () => {
  test("draft and submitted: no effect; approved: +250,000 FC on THIS branch only; list, reader, statement and pop-up ledger all land on the same figure; the Available Cash side still deducts as before", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await withFixture(async ({ branchId, otherBranchId, record, setStatus }) => {
      const cashBefore = await getApprovedCompanyExpensesTotal();
      const cashAtHandBefore = await getCashAtHand().then((c) => ({ cdf: c.cdf, usd: c.usd }));
      const e = await record({ amount: 250_000 });
      assert.deepEqual(await getBranchGoodsBalanceOnly(branchId), { balanceCdf: 1_000_000, balanceUsd: 0 }, "draft: no balance effect");
      assert.equal(await setStatus(e.id, "draft", "submitted"), 1);
      assert.deepEqual(await getBranchGoodsBalanceOnly(branchId), { balanceCdf: 1_000_000, balanceUsd: 0 }, "submitted: no balance effect");
      assert.equal(await setStatus(e.id, "submitted", "approved"), 1);
      const bal = await getBranchGoodsBalanceOnly(branchId);
      assert.ok(near(bal.balanceCdf, 1_250_000), `reader ${bal.balanceCdf}`); assert.ok(near(bal.balanceUsd, 250_000 / RATE));
      assert.deepEqual(await getBranchGoodsBalanceOnly(otherBranchId), { balanceCdf: 1_000_000, balanceUsd: 0 }, "the other branch is untouched");
      const row = (await getBranchesWithGoodsBalances([branchId], undefined, true)).find((b) => b.id === branchId)!;
      assert.ok(near(row.balanceCdf, bal.balanceCdf)); assert.ok(near(row.expensedCdf, 250_000), "the list exposes the expenses total");
      assert.ok(near(await stmtClosing(branchId, "CDF"), bal.balanceCdf), "statement closing = reader");
      assert.ok(near(await stmtClosing(branchId, "USD"), bal.balanceUsd));
      const detail = (await getBranchGoodsDetail(branchId))!;
      assert.ok(near(detail.balanceCdf, bal.balanceCdf));
      const ledger = buildLedger(detail, "CDF");
      assert.ok(near(ledger[ledger.length - 1].balanceAfter, bal.balanceCdf), "pop-up running balance = reader");
      const ledgerRow = ledger.find((x) => x.type === "Expense");
      assert.ok(ledgerRow, "the expense is a traceable history row"); assert.equal(ledgerRow!.reference, companyExpenseNumber(e.seq)); assert.ok(near(ledgerRow!.amount, 250_000));
      const reportingAfter = await getApprovedCompanyExpensesTotal();
      assert.ok(near(reportingAfter.cdf - cashBefore.cdf, 250_000), "the EXPENSE-reporting total includes it once …");
      assert.deepEqual(await getCashAtHand().then((c) => ({ cdf: c.cdf, usd: c.usd })), cashAtHandBefore, "… while Available Cash / Cash at Hand did not move");
    });
  });

  test("repeated approval: the second compare-and-swap changes nothing; two simultaneous approvals: exactly one wins; the balance moved once", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await withFixture(async ({ branchId, record, setStatus }) => {
      const e = await record({ amount: 250_000 });
      await setStatus(e.id, "draft", "submitted");
      const results = await Promise.all([setStatus(e.id, "submitted", "approved"), setStatus(e.id, "submitted", "approved")]);
      assert.deepEqual(results.sort(), [0, 1]);
      assert.equal(await setStatus(e.id, "submitted", "approved"), 0);
      assert.ok(near((await getBranchGoodsBalanceOnly(branchId)).balanceCdf, 1_250_000));
    });
  });

  test("unapprove restores the balance exactly; a repeated reversal does nothing; rejected and cancelled rows never count", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await withFixture(async ({ branchId, record, setStatus }) => {
      const e = await record({ amount: 250_000 });
      await setStatus(e.id, "draft", "submitted"); await setStatus(e.id, "submitted", "approved");
      assert.equal(await setStatus(e.id, "approved", "submitted"), 1); assert.equal(await setStatus(e.id, "approved", "submitted"), 0);
      assert.deepEqual(await getBranchGoodsBalanceOnly(branchId), { balanceCdf: 1_000_000, balanceUsd: 0 });
      const r = await record({ amount: 10_000 }); await setStatus(r.id, "draft", "submitted"); await setStatus(r.id, "submitted", "rejected");
      const c = await record({ amount: 20_000 }); await setStatus(c.id, "draft", "cancelled");
      assert.deepEqual(await getBranchGoodsBalanceOnly(branchId), { balanceCdf: 1_000_000, balanceUsd: 0 });
    });
  });

  test("a failed approval transaction rolls back: the status flip and its balance effect vanish together", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await withFixture(async ({ branchId, record, setStatus }) => {
      const e = await record({ amount: 250_000 });
      await setStatus(e.id, "draft", "submitted");
      await assert.rejects(prisma.$transaction(async (tx) => {
        await tx.companyExpense.updateMany({ where: { id: e.id, status: "submitted" }, data: { status: "approved" } });
        assert.ok(near((await getBranchGoodsBalanceOnly(branchId, tx)).balanceCdf, 1_250_000), "visible inside the transaction");
        throw new Error("simulated failure after the status change");
      }), /simulated failure/);
      assert.deepEqual(await getBranchGoodsBalanceOnly(branchId), { balanceCdf: 1_000_000, balanceUsd: 0 });
      assert.equal((await prisma.companyExpense.findUniqueOrThrow({ where: { id: e.id } })).status, "submitted");
    });
  });

  test("a USD expense increases the USD balance by its amount and the CDF balance at its OWN stored rate", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await withFixture(async ({ branchId, record, setStatus }) => {
      const e = await record({ amount: 100, currency: "USD" });
      await setStatus(e.id, "draft", "submitted"); await setStatus(e.id, "submitted", "approved");
      const bal = await getBranchGoodsBalanceOnly(branchId);
      assert.ok(near(bal.balanceUsd, 100)); assert.ok(near(bal.balanceCdf, 1_000_000 + 100 * RATE));
      assert.ok(near(await stmtClosing(branchId, "USD"), 100));
    });
  });

  test("historical compatibility: an approved branch-tagged expense saved BEFORE the rule (affectsBranchBalance false) still has no balance effect and no history row", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await withFixture(async ({ branchId, record, setStatus }) => {
      const e = await record({ amount: 250_000, affects: false, exchangeRate: null });
      await setStatus(e.id, "draft", "submitted"); await setStatus(e.id, "submitted", "approved");
      assert.deepEqual(await getBranchGoodsBalanceOnly(branchId), { balanceCdf: 1_000_000, balanceUsd: 0 });
      assert.ok(near(await stmtClosing(branchId, "CDF"), 1_000_000));
      const detail = (await getBranchGoodsDetail(branchId))!;
      assert.equal(detail.expenses.length, 0); assert.equal(buildLedger(detail, "CDF").filter((x) => x.type === "Expense").length, 0);
    });
  });
});

describe("simplified form (2026-09-27): the Expense Settlement variant — no Description, Vendor or Expense Scope (a General Expense has its own optional description)", () => {
  const actions = read("app/actions.ts");
  const create = strip(fnBody(actions, "createCompanyExpense")), update = strip(fnBody(actions, "updateCompanyExpense"));
  // JSX comments (multi-line) are prose, not markup — removed before checking what the form renders.
  const form = read("components/expenses/NewExpenseForm.tsx").replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  test("no Vendor, Head Office / Company Expense or scope radios anywhere; a Description input exists ONLY on the General Expense branch of the markup", () => {
    assert.doesNotMatch(form, /Vendor|exp-vendor|Head Office|Company Expense|Expense Scope|expense-scope|type="radio"|f\.scope|branchScoped|vendorName/);
    assert.match(form, /\{general \? \(\s*<div className="fg" style=\{\{ marginTop: 12 \}\}><label className="field-label" htmlFor="exp-description">Description \(optional\)<\/label>/, "description only when general");
    assert.equal((form.match(/exp-description/g) ?? []).length, 2, "one input (id + htmlFor), nowhere else");
    const labels = [...form.matchAll(/<h4>([^<]+)<\/h4>/g)].map((m) => m[1]);
    assert.deepEqual(labels, ["Expense Information", "Current Outstanding Balance", "Amount", '{general ? "Payment Information" : "Payment"}', "Payment Source", "Settlement Summary", "Cash Impact", "Notes"]);
  });
  test("Expense Information is Date, Category and — for a settlement — the searchable Branch (the general branch of the ternary shows the description instead); the branch is required client-side for a settlement", () => {
    const info = form.slice(form.indexOf("<h4>Expense Information</h4>"), form.indexOf("<h4>Current Outstanding Balance</h4>"));
    assert.match(info, /htmlFor="exp-date"/); assert.match(info, /htmlFor="exp-category"/); assert.match(info, /<BranchCombobox/);
    // 2026-10-06: a fifth field — "Effect on category balance" (Increase / Decrease), shown for both types.
    // 2026-12-03: a sixth — "Paid by branch (optional)", General Expense only (the settlement form is unchanged).
    assert.equal((info.match(/<label className="field-label"/g) ?? []).length, 5, "Date, Category, Description (general only), Branch (settlement only), Effect on category balance — the 'Paid by branch' label now lives in the shared selector");
    assert.doesNotMatch(info, /PaidByBranchField/, "the branch selector is no longer in Expense Information");
    assert.match(form, /\{general && \(\s*<section className="ws-section">\s*<div className="ws-section-head">[^\n]*<h4>Payment Source<\/h4>[\s\S]*?<PaidByBranchField branches=\{branches\} value=\{f\.paidByBranchId\}[^\n]*\/>\s*<\/section>\s*\)\}/, "General Expense renders the shared branch selector in its own Payment Source section, after Payment Information");
    assert.ok(form.indexOf("<h4>Payment Source</h4>") < form.indexOf("<h4>Notes</h4>") && form.indexOf("<h4>Payment Source</h4>") > form.indexOf("Payment Information"), "order: Payment Information → Payment Source → … → Notes");
    assert.match(form, /\{!general && \(\s*<div className="fg"[^>]*><label className="field-label" htmlFor="exp-effect">Effect on category balance<\/label>/, "the category-balance control exists on the Expense Settlement form only — a General Expense has none");
    assert.match(form, /data-compact=\{general \? "" : undefined\}/, "the compact General Expense layout (a data attribute, so the shared modal-ws class stays literal)");
    assert.match(info, /<select id="exp-effect" className="field" value=\{f\.balanceEffect\}/);
    assert.match(form, /if \(!general && !f\.branchId\) return "Select the branch this expense belongs to\.";/);
  });
  test("the rest is unchanged: live balance on branch pick, amount/currency, rate + equivalent, method, receipt, summary, notes, Create draft", () => {
    for (const s of ["getBranchGoodsBalanceForExpenseForm(branchId)", "computeBranchExpenseEffect(balance.balanceCdf", "convertOneWay(amount, currency", "PAYMENT_METHODS", "onFile", "Settlement Summary", "EXPENSE_NOTES_MAX", '"Create draft"']) assert.ok(form.includes(s) || read("components/expenses/NewExpenseForm.tsx").includes(s), s);
    assert.match(form, /if \(!open \|\| general \|\| !f\.branchId\) return;/, "settlement only: no balance fetch for a general expense");
  });
  test("server: no vendor in the payload type; the SERVER decides branch/description/type — a settlement's branch is required, a settlement's description is its category name, the client's branchId is never trusted", () => {
    const type = strip(actions.slice(actions.indexOf("export type CompanyExpenseInput"), actions.indexOf("// Every rule the form also applies")));
    assert.doesNotMatch(type, /vendorName/); assert.match(type, /type: CompanyExpenseType;/); assert.match(type, /description\?: string;/);
    // input.branchId/input.type ARE read once each, before validation, only to decide which branch to
    // authorize against (so an unauthorized caller is rejected before deeper validation can reveal
    // anything about a branch or record they aren't cleared for). Past that point only the
    // server-validated v.branchId is ever trusted — never for the actual data written.
    const afterValidate = (f: string) => f.slice(f.indexOf("const v = await validateCompanyExpenseInput"));
    for (const f of [create, update]) {
      assert.doesNotMatch(f, /input\.description|input\.vendorName/);
      assert.doesNotMatch(afterValidate(f), /input\.branchId/, "once validated, only the server-decided v.branchId is trusted");
    }
    assert.match(create, /description: v\.description, vendorName: ""/); assert.match(create, /branchId: v\.branchId,/);
    const validate = strip(actions.slice(actions.indexOf("async function validateCompanyExpenseInput"), actions.indexOf("export async function createCompanyExpense")));
    assert.match(validate, /const description = settlement \? "" : /); assert.match(validate, /description: description \|\| category\.name,/);
  });
  test("historical rows are preserved on edit: a stored description/vendor is kept, only an auto (category-name) description follows a category change", () => {
    assert.match(update, /description: v\.affectsBranchBalance \? \(existing\.description\.trim\(\) === existing\.category\.name \? v\.category\.name : existing\.description\) : v\.description/);
    assert.doesNotMatch(update, /vendorName:/, "vendorName is never written by an edit");
    assert.match(update, /status: \{ in: \["draft", "rejected"\] \}/, "approved rows are still never edited");
  });
  test("historical and list surfaces still work: the list/detail/print/search still read description and vendor; no schema or accounting code changed", () => {
    assert.match(code("components/expenses/ExpensesTable.tsx"), /r\.description/); assert.match(code("app/(app)/finance/expenses/[id]/page.tsx"), /e\.vendorName \|\| "—"/);
    assert.match(code("lib/search.ts"), /description: ci\(k\)/);
    assert.match(read("database/prisma/schema.prisma"), /vendorName    String          @default\(""\)/);
    assert.match(strip(fnBody(actions, "approveCompanyExpense")), /LOCK\.BRANCH_GOODS_BALANCE/);
  });
  test("DATABASE: a description-less, vendor-less branch expense is a normal balance-affecting row (description = category name)", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await withFixture(async ({ branchId, record, setStatus }) => {
      const e = await record({ amount: 250_000 });
      const row = await prisma.companyExpense.findUniqueOrThrow({ where: { id: e.id }, include: { category: true } });
      assert.equal(row.description, row.category.name); assert.equal(row.vendorName === "", true);
      await setStatus(e.id, "draft", "submitted"); await setStatus(e.id, "submitted", "approved");
      assert.ok(near((await getBranchGoodsBalanceOnly(branchId)).balanceCdf, 1_250_000));
    });
  });
});

describe("source: actions, form, readers, schema — and Daily Reports stay expense-free", () => {
  const actions = read("app/actions.ts");
  const approve = strip(fnBody(actions, "approveCompanyExpense")), unapprove = strip(fnBody(actions, "unapproveCompanyExpense"));
  const create = strip(fnBody(actions, "createCompanyExpense")), update = strip(fnBody(actions, "updateCompanyExpense"));
  const validate = strip(actions.slice(actions.indexOf("async function validateCompanyExpenseInput"), actions.indexOf("export async function createCompanyExpense")));

  test("validation: a branch is REQUIRED, with a valid exchange rate and a regular branch; notes are length-limited; the server decides affectsBranchBalance (always true)", () => {
    assert.match(validate, /if \(settlement && !input\.branchId\) return \{ error: "Select the branch this expense belongs to\." \}/);
    assert.match(validate, /if \(settlement && \(rateInput === null \|\| rateInput === 0\)\) return \{ error: "Enter the exchange rate — a branch expense affects the branch's balance in both currencies\." \}/);
    assert.match(validate, /validateOptionalExchangeRate\(rateInput\)/); assert.match(validate, /not a warehouse/);
    assert.match(validate, /EXPENSE_NOTES_MAX/); assert.match(validate, /const description = settlement \? "" : /, "a settlement never carries a description");
    assert.match(validate, /affectsBranchBalance: settlement, branchId: settlement \? input\.branchId : null/); assert.match(validate, /exchangeRate: rateInput/);
    // 2026-12-11: a CDF expense saved without a rate captures the Finance rate in force on the EXPENSE'S date (none if Finance had none); the rate the record carries is never recomputed afterwards.
    assert.match(create, /exchangeRate: v\.exchangeRate \?\? \(input\.currency === "CDF" \? financeRateOn\(await getFinanceRateHistory\(tx\), fmtDateInput\(v\.date\)\)\?\.rate \?\? null : null\), affectsBranchBalance: v\.affectsBranchBalance/);
    assert.match(update, /exchangeRate: v\.exchangeRate, affectsBranchBalance: v\.affectsBranchBalance/);
    assert.match(update, /status: \{ in: \["draft", "rejected"\] \}/, "approved expenses are still never edited");
  });
  test("approval: ONE transaction under the BRANCH lock only (no cash lock, no cash read), status compare-and-swap, stored facts re-validated, branch before/after in the audit; no second balance write", () => {
    assert.match(approve, /withAdvisoryLocks\(locks/); assert.match(approve, /affectsBranch \? \[\[LOCK\.BRANCH_GOODS_BALANCE, existing\.branchId!\]\] : paidBy \? \[\[LOCK\.BRANCH_GOODS_BALANCE, paidBy\]\] : \[\[LOCK\.AVAILABLE_CASH, "global"\]\]/);
    assert.match(approve, /current\.status !== "submitted"/); assert.match(approve, /updateMany\(\{ where: \{ id, status: "submitted" \}/);
    assert.match(approve, /getBranchGoodsBalanceOnly\(current\.branchId, tx\)/); assert.match(approve, /no valid exchange rate/);
    assert.match(approve, /Outstanding CDF: \$\{money\(branchBefore\.balanceCdf/);
    assert.doesNotMatch(approve, /balanceCdf: \{ increment|branchGoodsOpeningBalance\.update|cashGiven\.create/, "the effect is folded from the approved row, never stored as a second adjustment");
    assert.match(unapprove, /updateMany\(\{ where: \{ id, status: "approved" \}/); assert.match(unapprove, /\(no cash effect\) · Outstanding CDF/);
    assert.doesNotMatch(approve + unapprove, /Math\.abs\(/);
  });
  test("every canonical reader passes the branch's approved, balance-affecting expenses to the ONE fold; the sign lives in accountSigns only", () => {
    const m = code("lib/metrics.ts");
    assert.match(m, /expenses: \{ amount: number; currency: string; date: Date; exchangeRate\?: number \| null \}\[\] = \[\]/);
    assert.match(m, /expenseSign \* expensedCdf/); assert.match(m, /export const BRANCH_EXPENSE_FOLD_WHERE = \{ status: "approved", affectsBranchBalance: true \} as const;/);
    assert.match(m, /b\.transfersOut, b\.transfersIn, b\.companyExpenses\)/, "getBranchesWithGoodsBalances");
    assert.match(m, /transfersOut, transfersIn, expenses\);/, "getBranchGoodsBalanceOnly");
    assert.match(m, /bOut, bIn, bExpenses\)/, "trend"); assert.match(m, /upTo\(expenses\.filter\(\(e\) => e\.branchId === branchId\)\)/, "snapshotter");
    assert.match(m, /b\.companyExpenses\.filter\(\(e\) => e\.status === "approved"\)/, "detail");
    assert.match(code("lib/accountSigns.ts"), /export function branchExpenseAccountSign\(\): 1 \| -1 \{\s*return 1;/);
    assert.doesNotMatch(m.replace(/branchExpenseAccountSign/g, ""), /expenseSign = 1|expenseSign = -1/, "no hard-coded sign");
    const st = code("lib/statementBuilders.ts");
    assert.match(st, /companyExpenses: \{ where: \{ status: "approved", affectsBranchBalance: true \}/); assert.match(st, /branch\.companyExpenses\.filter\(\(e\) => e\.date < from\)/);
    assert.match(st, /description: nativeIsUsd \? `\$\{desc\} \(CDF equivalent\)` : desc, debit: applied\.cdf, credit: 0, delta: expenseSign \* applied\.cdf/);
    assert.match(code("lib/branchGoodsLedger.ts"), /type: "Expense", reference: companyExpenseNumber\(e\.seq\)/);
    assert.match(code("scripts/reconcile-account-balances.ts"), /branchExpenseAccountSign\(\)/);
    for (const name of ["getBranchPaymentBalanceContext", "getBranchGoodsSettlementBalanceContext", "getCompanyExpenseBalanceContext"]) assert.match(fnBody(actions, name), /branch\.transfersIn, branch\.companyExpenses\)/, name);
  });
  test("schema/migration: two additive columns with safe defaults and an index; no data rewritten; the migration is not applied by this code", () => {
    const sql = read("database/prisma/migrations/20260926170000_company_expense_branch_balance/migration.sql").replace(/--.*$/gm, "");
    assert.match(sql, /ADD COLUMN "exchangeRate" DOUBLE PRECISION;/); assert.match(sql, /ADD COLUMN "affectsBranchBalance" BOOLEAN NOT NULL DEFAULT false;/);
    assert.doesNotMatch(sql, /UPDATE|DELETE|DROP|TRUNCATE/i);
    assert.match(read("database/prisma/schema.prisma"), /affectsBranchBalance Boolean  @default\(false\)/);
  });
  test("the form: searchable branch picker, live balance (loading + error states), one amount + rate with the equivalent, the canonical projected balance, notes limit, no Math.abs; the detail page shows the impact", () => {
    const f = code("components/expenses/NewExpenseForm.tsx");
    assert.match(f, /role="combobox"/); assert.match(f, /role="listbox"/); assert.match(f, /getBranchGoodsBalanceForExpenseForm\(branchId\)/);
    assert.match(f, /balanceLoading \? "…"/); assert.match(f, /Could not load this branch's balance/);
    assert.match(f, /computeBranchExpenseEffect\(balance\.balanceCdf, balance\.balanceUsd, amount, currency, rateVal\)/);
    assert.match(f, /convertOneWay\(amount, currency, rateVal > 0 \? rateVal : null\)/);
    assert.match(f, /Settlement Summary/); assert.match(f, /Projected Outstanding \(CDF\)/); assert.match(f, /maxLength=\{EXPENSE_NOTES_MAX\}/);
    assert.match(f, /branchId: general \? "" : f\.branchId, currency, amount, exchangeRate: general \? \(rateVal > 0 \? rateVal : null\) : rateVal,/);
    assert.doesNotMatch(f, /Math\.abs\(/);
    const d = code("app/(app)/finance/expenses/[id]/page.tsx");
    assert.match(d, /getCompanyExpenseBalanceContext\(e\.id\)/); assert.match(d, /Outstanding Before/); assert.match(d, /Exchange Rate/);
    assert.match(code("components/branches/accounts/BranchAccountsListTable.tsx"), /Expenses \(CDF\)/);
  });
  test("Daily Reports remain separate: the report actions carry no expense input", () => {
    assert.doesNotMatch(strip(fnBody(actions, "createDailyReport")), /input\.expenses|normalizeBranchExpenseLines/);
  });
});
