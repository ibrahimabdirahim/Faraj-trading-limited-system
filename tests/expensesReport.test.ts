// /finance/expenses/report — 2026-10-02 "Add a complete Expenses Report", redesigned 2026-10-05
// into an accounting statement (BBF → approved expenses with a running balance → Current bal).
// Pinned: the statement layout (and that the KPI dashboard is gone), the controls, the running
// balance walking from the canonical opening balance to the canonical ending balance
// (getExpenseCategoryBalances), CDF/USD kept as separate statements, branch scoping on the server,
// the permission gates, the exports, and that generating the report changes nothing.
import { test, describe, before, after, mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getExpenseReportRows, getExpenseStatement, buildExpenseStatement, buildUnifiedStatement, buildConvertedStatement, statementAmountIn, expenseStatementDescription, expenseTypeOf, resolveSubjectBranch, type ExpenseReportFilters, type ExpenseStatementFilters } from "../lib/expensesReport";
import { getExpenseCategoryBalances, type CompanyExpenseListRow } from "../lib/expenses";
import { expenseStatementExport } from "../components/expenses/ExpensesReportView";
import { getBranchGoodsBalanceOnly, getAvailableCash, getCashLedger } from "../lib/metrics";
import { getBranchStatement } from "../lib/statementBuilders";
import { parseBusinessDate, formatBusinessDateInput } from "../lib/businessDate";
import { todayInZone } from "../lib/format";
import { getConfiguredTimezone, businessDateOfInstant } from "../lib/timezone";

const read = (f: string) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const code = (f: string) => read(f).split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*|\/\*)/.test(l)).join("\n");
const row = (o: Partial<CompanyExpenseListRow>): CompanyExpenseListRow => ({
  id: "x", seq: 1, date: "2026-09-01", categoryName: "Rent", description: "", vendorName: "", branchId: null, branchName: null, currency: "CDF", amount: 0,
  paymentMethod: "Cash", status: "approved", createdByName: "u", affectsBranchBalance: false, balanceEffect: "increase", exchangeRate: null, notes: "", ...o,
});
const FILES = ["lib/expensesReport.ts", "components/expenses/ExpensesReportView.tsx", "app/(app)/finance/expenses/report/page.tsx"];

describe("1. statement (pure) — BBF, running balance, current balance; one statement per currency", () => {
  test("lines run in date order from the opening balance; each balance is the previous one plus that expense; Current bal is the canonical ending balance", () => {
    const rows = [
      row({ id: "c", seq: 3, date: "2026-10-10", description: "Transport", amount: 500 }),
      row({ id: "a", seq: 1, date: "2026-10-02", description: "Hamali", amount: 3_000 }),
      row({ id: "b", seq: 2, date: "2026-10-04", description: "", affectsBranchBalance: true, branchName: "Luilu 1", amount: 1_000 }),
    ];
    const [s, ...rest] = buildExpenseStatement(rows, [{ currency: "CDF", openingBalance: 20_000, endingBalance: 22_500 }], "CDF");
    assert.equal(rest.length, 0);
    assert.equal(s.currency, "CDF"); assert.equal(s.broughtForward, 20_000);
    assert.deepEqual(s.lines.map((l) => [l.date, l.description, l.expense, l.balance]), [
      ["2026-10-02", "Rent", 3_000, 23_000], ["2026-10-04", "Settlement — Luilu 1", 1_000, 22_000], ["2026-10-10", "Rent", 500, 22_500],
    ]);
    assert.equal(s.currentBalance, 22_500, "a general expense adds, a settlement subtracts"); assert.equal(s.lines.at(-1)!.balance, s.currentBalance);
    assert.equal(expenseTypeOf(rows[2]), "settlement");
  });
  test("the reference statement: BBF 20,000 · Hamali +3,000 → 23,000 · Settlement −1,000 → 22,000 · Transport −500 → 21,500 · Current bal 21,500", () => {
    const rows = [
      row({ id: "a", seq: 1, date: "2026-10-02", description: "Hamali", amount: 3_000, balanceEffect: "increase", currency: "USD" }),
      row({ id: "b", seq: 2, date: "2026-10-04", description: "", affectsBranchBalance: true, branchName: "Luilu 1", amount: 1_000, balanceEffect: "decrease", currency: "USD" }),
      row({ id: "c", seq: 3, date: "2026-10-10", description: "Transport", amount: 500, balanceEffect: "decrease", currency: "USD" }),
    ];
    const [s] = buildExpenseStatement(rows, [{ currency: "USD", openingBalance: 20_000, endingBalance: 21_500 }], "USD");
    assert.equal(s.broughtForward, 20_000);
    assert.deepEqual(s.lines.map((l) => [l.date, l.description, l.expense, l.balance]), [
      ["2026-10-02", "Rent", 3_000, 23_000], ["2026-10-04", "Settlement — Luilu 1", 1_000, 22_000], ["2026-10-10", "Rent", 500, 21_500],
    ], "the Expense column is the amount as recorded; the Balance follows each line's direction");
    assert.equal(s.lines.at(-1)!.balance, s.currentBalance); assert.equal(s.currentBalance, 21_500);
    assert.ok(s.lines.every((l) => l.expense !== null && l.expense > 0), "amounts are never negated for display");
    const exp = expenseStatementExport([s], "2026-10-01"), pdf = expenseStatementExport([s], "2026-10-01", true);
    assert.deepEqual(exp.rows.map((r) => [r[2], r[3]]), [["", 20_000], [3_000, 23_000], [1_000, 22_000], [500, 21_500], ["", 21_500]]);
    assert.deepEqual(pdf.rows.map((r) => r[3]), ["20,000.00", "23,000.00", "22,000.00", "21,500.00", "21,500.00 USD"]);
  });
  test("the direction rule is THIS REPORT's alone: General Expense adds (unless recorded as Decrease), Expense Settlement always subtracts — and the canonical helper other modules use is untouched", async () => {
    const { statementEffect } = await import("../lib/expensesReport");
    const { expenseBalanceEffect } = await import("../lib/expenses");
    assert.equal(statementEffect({ amount: 3_000, affectsBranchBalance: false, balanceEffect: "increase" }), 3_000, "General Expense → ADD");
    assert.equal(statementEffect({ amount: 500, affectsBranchBalance: false, balanceEffect: "decrease" }), -500, "a general expense recorded as Decrease (e.g. Transport in the reference) → SUBTRACT");
    assert.equal(statementEffect({ amount: 1_000, affectsBranchBalance: true, balanceEffect: "decrease" }), -1_000, "Expense Settlement → SUBTRACT");
    assert.equal(statementEffect({ amount: 1_000, affectsBranchBalance: true, balanceEffect: "increase" }), -1_000, "a settlement stored as 'increase' still subtracts IN THE REPORT — no row is rewritten");
    // ISOLATION: the canonical helper (Reports Center's fold) knows nothing about the expense type.
    assert.equal(expenseBalanceEffect({ amount: 1_000, balanceEffect: "increase", affectsBranchBalance: true } as never), 1_000, "the canonical fold still follows only the stored balanceEffect");
    const fold = code("lib/expenses.ts");
    assert.match(fold, /return e\.balanceEffect === "decrease" \? -e\.amount : e\.amount;/, "lib/expenses.ts: the canonical sign rule is unchanged");
    assert.doesNotMatch(fold, /expenseDirection|statementEffect/, "the report's rule did not leak into the canonical reader");
    assert.match(code("app/actions.ts"), /const balanceEffect = settlement \? \(input\.balanceEffect \?\? "increase"\) : "increase";/, "a settlement stores what was recorded (never rewritten to Decrease); a General Expense is always stored with the neutral default — it has no category-balance control");
    // No module other than the report reads the report's rule.
    const users = ["lib/metrics.ts", "lib/reports.ts", "lib/expenses.ts", "app/actions.ts", "lib/balanceReportTables.ts"].filter((f) => /statementEffect|expensesReport/.test(code(f)));
    assert.deepEqual(users, [], "cash, ledger, cash flow, branch/supplier/customer balances and the Reports Center never import the report's calculation");
  });
  test("same-date rows keep one deterministic order (record sequence) — the order shown is the order the balance was calculated in", () => {
    const rows = [row({ id: "c", seq: 9, date: "2026-10-02", description: "third", amount: 30 }), row({ id: "a", seq: 3, date: "2026-10-02", description: "first", amount: 10 }), row({ id: "b", seq: 5, date: "2026-10-02", description: "second", amount: 20, balanceEffect: "decrease" }), row({ id: "z", seq: 1, date: "2026-10-03", description: "next day", amount: 5 })];
    const [s] = buildExpenseStatement(rows, [{ currency: "CDF", openingBalance: 100, endingBalance: 125 }], "CDF");
    assert.deepEqual(s.lines.map((l) => [l.id, l.balance]), [["a", 110], ["b", 90], ["c", 120], ["z", 125]]);
    assert.deepEqual(buildExpenseStatement([...rows].reverse(), [{ currency: "CDF", openingBalance: 100, endingBalance: 125 }], "CDF")[0].lines.map((l) => l.id), ["a", "b", "c", "z"], "input order never matters");
  });
  test("a record without a direction (every expense saved before the field existed) is an increase", async () => {
    const { expenseBalanceEffect } = await import("../lib/expenses");
    assert.equal(expenseBalanceEffect({ amount: 500 }), 500); assert.equal(expenseBalanceEffect({ amount: 500, balanceEffect: null }), 500);
    assert.equal(expenseBalanceEffect({ amount: 500, balanceEffect: "increase" }), 500); assert.equal(expenseBalanceEffect({ amount: 500, balanceEffect: "decrease" }), -500);
    assert.equal(expenseBalanceEffect({ amount: 500, balanceEffect: "anything-else" }), 500, "an unknown value on a general expense never subtracts");
    const sql = read("database/prisma/migrations/20261006090000_company_expense_balance_effect/migration.sql");
    assert.match(sql, /ALTER TABLE "CompanyExpense" ADD COLUMN "balanceEffect" TEXT NOT NULL DEFAULT 'increase';/);
    assert.doesNotMatch(sql.split("\n").filter((l) => !l.startsWith("--")).join("\n"), /DROP|DELETE|UPDATE|TRUNCATE/i, "additive only — no existing row is rewritten");
  });
  test("description (final rule): a normal expense shows its OWN category's exact name; a settlement shows 'Settlement — <its branch>'; never the generic 'General Expense'", () => {
    // Normal company expense → ExpenseCategory.name, exactly as stored on the record's category.
    for (const name of ["rent", "Transport", "Hamali", "Office Supplies", "Operating exp"]) {
      assert.equal(expenseStatementDescription(row({ categoryName: name })), name, name);
      assert.equal(expenseStatementDescription(row({ categoryName: name, description: name })), name);
      assert.equal(expenseStatementDescription(row({ categoryName: name, description: "something the user typed" })), name, "always the category name");
    }
    assert.equal(expenseStatementDescription(row({ categoryName: "rent" })), "rent", "exact — case and spelling as stored, not 'Rent'");
    assert.equal(expenseStatementDescription(row({ categoryName: "rent", branchName: "Luilu 1" })), "rent", "a normal expense never borrows a branch");
    // Expense Settlement → transaction type + the branch stored on the record.
    assert.equal(expenseStatementDescription(row({ affectsBranchBalance: true, branchName: "Luilu 1", categoryName: "rent", description: "rent" })), "Settlement — Luilu 1");
    assert.equal(expenseStatementDescription(row({ affectsBranchBalance: true, branchName: "Luilu 2" })), "Settlement — Luilu 2");
    assert.equal(expenseStatementDescription(row({ affectsBranchBalance: true, branchName: "  Branch A " })), "Settlement — Branch A");
    assert.equal(expenseStatementDescription(row({ affectsBranchBalance: true, branchName: "Luilu 1", description: "August rent share" })), "Settlement — Luilu 1", "type + branch, nothing else");
    for (const name of ["Luilu 1", "Luilu 2", "Kinshasa", "Mipeto 1"]) {
      const d = expenseStatementDescription(row({ affectsBranchBalance: true, branchName: name }));
      assert.equal(d, `Settlement — ${name}`); assert.notEqual(d, name, "never the branch alone"); assert.ok(!d.startsWith("Expense Settlement"), "never the long form");
    }
    assert.equal(expenseStatementDescription(row({ affectsBranchBalance: true, branchName: null })), "Settlement", "only for a record that genuinely has no branch — the app never saves one");
    const fn = code("lib/expensesReport.ts"); const body = fn.slice(fn.indexOf("export function expenseStatementDescription"), fn.indexOf("export function buildExpenseStatement"));
    assert.match(body, /if \(!r\.affectsBranchBalance\) return r\.categoryName;/, "from the record's own category — not from the filter");
    assert.match(body, /const branch = r\.branchName\?\.trim\(\);\s*return branch \? `\$\{SETTLEMENT_ROW_LABEL\} — \$\{branch\}` : SETTLEMENT_ROW_LABEL;/, "type + the settlement's own branch relation");
    assert.doesNotMatch(body, /EXPENSE_TYPE_LABEL|General Expense|Expense Settlement|Luilu|Kinshasa|Mipeto|Head Office|rent|Transport|Hamali/, "no generic label, no long form, no hard-coded category or branch name");
    assert.doesNotMatch(code("app/(app)/finance/expenses/report/page.tsx"), /name="branchId"|sp\.branchId|>Branch<\/label>/, "naming the branch on a row adds no branch control or filter");
  });
  test("the reference 'rent' statement: BBF 0 → Settlement — Luilu 1 → Settlement — Luilu 2 → rent; an All-categories statement names each row's own category", () => {
    const rows = [
      row({ id: "a", seq: 1, date: "2026-09-27", categoryName: "rent", description: "rent", affectsBranchBalance: true, branchName: "Luilu 1", amount: 1_000 }),
      row({ id: "b", seq: 2, date: "2026-09-27", categoryName: "rent", description: "rent", affectsBranchBalance: true, branchName: "Luilu 2", amount: 1_000 }),
      row({ id: "c", seq: 3, date: "2026-09-27", categoryName: "rent", description: "rent", amount: 1_000 }),
    ];
    const [s] = buildExpenseStatement(rows, [{ currency: "CDF", openingBalance: 0, endingBalance: -1_000 }], "CDF");
    assert.deepEqual([["BBF", s.broughtForward], ...s.lines.map((l) => [l.date, l.description, l.expense, l.balance])], [
      ["BBF", 0], ["2026-09-27", "Settlement — Luilu 1", 1_000, -1_000], ["2026-09-27", "Settlement — Luilu 2", 1_000, -2_000], ["2026-09-27", "rent", 1_000, -1_000],
    ]);
    assert.equal(s.currentBalance, -1_000);
    const exp = expenseStatementExport([s], "2026-09-01"), pdf = expenseStatementExport([s], "2026-09-01", true);
    assert.deepEqual(exp.rows.map((r) => r[1]), ["BBF", "Settlement — Luilu 1", "Settlement — Luilu 2", "rent", "Current bal"], "Excel / CSV carry the same descriptions");
    assert.deepEqual(pdf.rows.map((r) => r[1]), exp.rows.map((r) => r[1]), "…and so does the PDF");
    const mixed = buildExpenseStatement([row({ id: "t", seq: 1, categoryName: "Transport", amount: 5 }), row({ id: "h", seq: 2, categoryName: "Hamali", amount: 7 })], [], "CDF")[0];
    assert.deepEqual(mixed.lines.map((l) => l.description), ["Transport", "Hamali"], "resolved per record, never from the selected filter");
  });
  test("CDF and USD are two statements with their own BBF and balance — never one figure; several opening rows of one currency add up; a negative opening stays negative", () => {
    const rows = [row({ id: "a", currency: "CDF", amount: 100 }), row({ id: "b", currency: "USD", amount: 40 })];
    const bal = [{ currency: "CDF" as const, openingBalance: -50, endingBalance: 50 }, { currency: "CDF" as const, openingBalance: 10, endingBalance: 10 }, { currency: "USD" as const, openingBalance: 5, endingBalance: 45 }];
    const both = buildExpenseStatement(rows, bal);
    assert.deepEqual(both.map((s) => [s.currency, s.broughtForward, s.lines.map((l) => l.balance), s.currentBalance]), [["CDF", -40, [60], 60], ["USD", 5, [45], 45]]);
    assert.deepEqual(buildExpenseStatement(rows, bal, "USD").map((s) => s.currency), ["USD"]);
    assert.deepEqual(buildExpenseStatement([rows[0]], [bal[0]]).map((s) => s.currency), ["CDF"], "a currency with no opening and no expense gets no section");
    assert.deepEqual(buildExpenseStatement([], []), [{ currency: "CDF", broughtForward: 0, lines: [], currentBalance: 0 }], "an empty report is one empty CDF statement");
    assert.deepEqual(buildExpenseStatement([], [], "USD").map((s) => [s.currency, s.currentBalance]), [["USD", 0]]);
  });
  test("ONE table in ONE currency: every approved row is listed once; the other currency's rows are expressed at their OWN stored rate; a rate-less row is listed but moves nothing", () => {
    const rows = [
      row({ id: "a", seq: 1, date: "2026-10-02", amount: 1_000_000 }),                                                                                  // CDF general            → +
      row({ id: "b", seq: 2, date: "2026-10-03", amount: 500, currency: "USD", exchangeRate: 1500 }),                                                   // USD general @ 1,500    → +750,000 CDF
      row({ id: "c", seq: 3, date: "2026-10-04", amount: 300_000, affectsBranchBalance: true, branchName: "Luilu 1", exchangeRate: 1500 }),             // CDF settlement         → −
      row({ id: "d", seq: 4, date: "2026-10-05", amount: 100, currency: "USD", affectsBranchBalance: true, branchName: "Luilu 2", exchangeRate: 2000 }), // USD settlement @ 2,000 → −200,000 CDF
      row({ id: "e", seq: 5, date: "2026-10-06", amount: 40, currency: "USD" }),                                                                        // USD general, NO rate
    ];
    const cdf = buildConvertedStatement(rows, 0, "CDF");
    assert.deepEqual(cdf.lines.map((l) => [l.id, l.expense, l.balance]), [["a", 1_000_000, 1_000_000], ["b", 750_000, 1_750_000], ["c", 300_000, 1_450_000], ["d", 200_000, 1_250_000], ["e", null, 1_250_000]]);
    assert.equal(cdf.currentBalance, 1_250_000); assert.equal(cdf.lines.length, rows.length, "every transaction, exactly once");
    assert.deepEqual(cdf.lines[1].original, { amount: 500, currency: "USD", rate: 1500 }); assert.equal(cdf.lines[0].original, undefined);
    assert.deepEqual(cdf.lines[4].original, { amount: 40, currency: "USD", rate: null }, "no stored rate → not converted, never guessed");
    const usd = buildConvertedStatement(rows, 10, "USD");
    assert.deepEqual(usd.lines.map((l) => [l.id, l.expense]), [["a", null], ["b", 500], ["c", 200], ["d", 100], ["e", 40]], "each row at ITS OWN rate: 300,000 CDF @ 1,500 = 200 USD; the first CDF row has none");
    assert.deepEqual(usd.lines.map((l) => l.balance), [10, 510, 310, 210, 250]); assert.equal(usd.currentBalance, 250);
    assert.equal(statementAmountIn({ amount: 500, currency: "USD", exchangeRate: 0 }, "CDF"), null, "a zero rate is no rate");
    assert.equal(statementAmountIn({ amount: 500, currency: "USD", exchangeRate: 2290 }, "USD"), 500, "own currency is never touched by the rate");
  });
  test("CDF & USD: still ONE table — each transaction once, in date order, an Expense and a Balance per currency, nothing converted, the two balances never combined", () => {
    const rows = [
      row({ id: "b", seq: 2, date: "2026-10-03", amount: 500, currency: "USD", exchangeRate: 1500 }),
      row({ id: "a", seq: 1, date: "2026-10-02", amount: 1_000_000 }),
      row({ id: "d", seq: 4, date: "2026-10-05", amount: 100, currency: "USD", affectsBranchBalance: true, branchName: "Luilu 2", exchangeRate: 2000 }),
      row({ id: "c", seq: 3, date: "2026-10-04", amount: 300_000, affectsBranchBalance: true, branchName: "Luilu 1", exchangeRate: 1500 }),
    ];
    const u = buildUnifiedStatement(rows, { CDF: 20_000, USD: 5 });
    assert.deepEqual(u.lines.map((l) => [l.id, l.currency, l.expense, l.balance.CDF, l.balance.USD]), [["a", "CDF", 1_000_000, 1_020_000, 5], ["b", "USD", 500, 1_020_000, 505], ["c", "CDF", 300_000, 720_000, 505], ["d", "USD", 100, 720_000, 405]]);
    assert.deepEqual(u.currentBalance, { CDF: 720_000, USD: 405 }); assert.deepEqual(u.broughtForward, { CDF: 20_000, USD: 5 });
    assert.equal(new Set(u.lines.map((l) => l.id)).size, rows.length, "no transaction twice");
  });
  test("no exchange rate, no sign tricks, no second balance formula anywhere in the report reader, view or page", () => {
    for (const f of FILES) {
      const src = code(f);
      assert.doesNotMatch(src, /getCurrentExchangeRate|getExchangeRateHistory|prisma\.exchangeRate|applyCurrencySettlement|fxRate|\* *rate\b|\/ *rate\b|Math\.abs/i, `${f}: never today's rate, no rate lookup, no conversion formula of its own, no Math.abs`);
      assert.doesNotMatch(src, /lib\/metrics|getCashLedger|getAvailableCash|getBranchGoodsBalance|statementBuilders|prisma\.\w+\.(create|update|upsert|delete)/, `${f}: reads no cash/branch-balance reader, writes nothing`);
    }
    const lib = code("lib/expensesReport.ts");
    // Both ends are THIS REPORT's own balance: stored openings + statementEffect of the approved rows.
    assert.match(lib, /getExpenseCategoryBalances\(start, start, scope\),\s*getCompanyExpenses\(\{ from: start, to: untilExclusive, status: "approved", \.\.\.scope \}\),/, "BBF reads the stored openings (empty period) and every earlier approved expense");
    assert.match(lib, /openings\[o\.currency\] \+= o\.openingBalance;/, "only the canonical reader's OPENING figure is used — never its ending balance");
    assert.doesNotMatch(lib, /\.endingBalance \+|\+ r\.endingBalance|periodActivity/, "the canonical ending balance is not what the statement is measured by");
    // Conversion: the ONE expense rule (lib/expenseCurrency.ts: saved rate → Finance rate on the date → missing) — nothing else.
    assert.match(lib, /convertExpenseAmount\(/); assert.doesNotMatch(lib, /convertOneWay\(|\* rate\b|\/ rate\b/, "no second conversion rule in the report");
    assert.match(lib, /if \(c\.value !== null\) running = addMoney\(running, statementEffect\(\{ \.\.\.r, amount: c\.value \}\)\);/, "a converted amount keeps the direction its own type gives it; a rate-less one moves nothing");
    assert.match(lib, /running\[currency\] \+= statementEffect\(r\);/, "CDF & USD: each row moves only its own currency's balance");
    assert.match(lib, /const approved = periodRows\.filter\(\(r\) => r\.status === "approved"\);/, "only approved expenses are statement lines");
    assert.equal((lib.match(/-r\.amount/g) ?? []).length, 1, "exactly one place in the report decides a sign: statementEffect");
    assert.match(lib, /return r\.affectsBranchBalance \? -r\.amount : expenseBalanceEffect\(r\);/, "a settlement subtracts; a general expense keeps its recorded direction");
    assert.match(lib, /running \+= statementEffect\(r\);/, "each line moves the balance by the report's own rule");
    const fold = code("lib/expenses.ts");
    assert.match(fold, /const effectOf = \(e: \{ amount: number; balanceEffect: string; affectsBranchBalance: boolean \}\) => \(filters\.settlementSubtracts \? expenseReportEffect\(e\) : expenseBalanceEffect\(e\)\);[\s\S]*?const effect = effectOf\(e\);\s*if \(existing\) \{ existing\.periodActivity \+= effect; existing\.endingBalance \+= effect; continue; \}/, "the canonical fold: the stored direction, plus the report-only settlementSubtracts switch (off by default, 2026-10-29)");
    assert.equal((fold.match(/\? -e\.amount/g) ?? []).length, 2, "the stored-direction rule plus the one report-only settlementSubtracts switch — no other sign rule in the canonical reader");
  });
});

describe("2. page — statement layout, controls, permissions, exports (source)", () => {
  const page = code("app/(app)/finance/expenses/report/page.tsx");
  const view = code("components/expenses/ExpensesReportView.tsx");
  const css = read("app/globals.css");
  const paper = code("components/shared/StatementPaper.tsx");
  test("the paper: Expense report, expense category, Date, optional Branch, the four columns per currency, BBF line, Current bal", () => {
    assert.match(view, /<StatementPaper\s+companyName=\{companyName\} title="Expense report"/);
    assert.match(view, /meta=\{\[\{ label: "Expense category", value: categoryName \}, \{ label: "Date", value: dateLabel \}, \{ label: "Currency", value: currencyLabel \}\]\}/);
    assert.match(view, /amountLabel="Expense" runningLabel="Balance" closingLabel="Current bal" plainColumnHeads/, "the columns are headed Expense / Balance — never 'Expense (USD)'");
    assert.match(view, /opening: \{ date: from, label: "BBF", running: s\.broughtForward \}/, "BBF = the canonical opening balance");
    assert.match(view, /amount: l\.expense \?\? 0, \.\.\.\(l\.expense === null \? \{ amountText: noRateText\(l\) \} : \{\}\), running: l\.balance \}\)\),\s*closing: s\.currentBalance,/, "a relabelling of the computed statement — no arithmetic in the view");
    assert.match(paper, /<h2 className="exr-title">\{title\}<\/h2>/);
    assert.match(paper, /<div key=\{m\.label\} className="exr-meta-row"><dt>\{m\.label\}<\/dt><dd>\{m\.value\}<\/dd><\/div>/);
    assert.match(paper, /<th>Date<\/th><th>Description<\/th><th className="num">\{plainColumnHeads \? amountLabel : `\$\{amountLabel\} \(\$\{s\.currency\}\)`\}<\/th><th className="num">\{plainColumnHeads \? runningLabel : `\$\{runningLabel\} \(\$\{s\.currency\}\)`\}<\/th>/);
    assert.match(paper, /\{plainColumnHeads && sections\.length > 1 && <h3 className="exr-section-cur">\{s\.currency\}<\/h3>\}/, "with two currencies each statement is named once, above its table");
    assert.match(paper, /<tr className="exr-bbf"><td>\{fmtDate\(s\.opening\.date\)\}<\/td><td>\{s\.opening\.label\}<\/td><td className="num">—<\/td>/, "the opening line is a balance line — its Expense cell is a dash, never an amount");
    assert.match(paper, /<div className="exr-current"><span>\{closingLabel\}<\/span><b>\{statementClosing\(s\)\}<\/b><\/div>/);
    assert.match(paper, /`\$\{fmt\(s\.closing, 2\)\} \$\{s\.currency === "USD" \? "USD" : "FC"\}`/, "21,500.00 FC / 450.00 USD");
    assert.doesNotMatch(paper, /prisma|lib\/(expenses|expensesReport|metrics|db)|\+=|reduce\(|Math\.abs/i, "the shared paper is presentation only — it reads and computes nothing");
    assert.match(page, /filters\.categoryId \? .* : "All categories"/);
    assert.match(css, /\.exr-current\{[^}]*border-top:1\.5px solid var\(--text\);border-bottom:4px double var\(--text\)/, "single rule above, double rule below");
    assert.match(css, /\.exr-meta\{[^}]*border-bottom:1\.5px solid var\(--text\)/, "the header separator is a CSS border");
  });
  test("the KPI dashboard is gone: no summary cards, badges, type chips, row actions or analytics note", () => {
    for (const src of [view, page, paper]) assert.doesNotMatch(src, /SummaryCard|StatusBadge|kpi-val|mini-stats|exr-summary|icon-btn|Total Expense Settlement|Total General Expense|Total Recorded Expenses|Total CDF Amount|Total USD Amount/);
    assert.doesNotMatch(css, /\.exr-summary|\.exr-card-note|\.exr-type-/);
  });
  test("one compact control bar: Branch, Expense Category, Date, Currency as URL parameters of a GET form; View Report; title, subtitle, breadcrumb and Back to Expenses", () => {
    assert.match(page, /<form method="get" id="exr-form" className="exr-fields"/);
    for (const n of ['name="categoryId"', 'name="from"', 'name="currency"']) assert.ok(page.includes(n), n);
    // 2026-10-06: NO branch control — the company statement is category → date → currency.
    assert.doesNotMatch(page, /name="branchId"|exr-branch|>Branch<\/label>|All branches|sp\.branchId|branchName|prisma\.branch\./, "no branch selector, no branch parameter, no branch in the header");
    assert.doesNotMatch(view, /branchName|label: "Branch"/, "the paper has no Branch row");
    assert.deepEqual([...page.matchAll(/<label className="field-label" htmlFor="exr-(\w+)">/g)].map((m) => m[1]), ["category", "from", "currency"], "the controls, in order: Expense Category, Date, Currency");
    for (const n of ['name="type"', 'name="status"', 'name="q"']) assert.ok(!page.includes(n), `${n} is not a statement control`);
    for (const l of [">Expense Category</label>", ">Date</label>", ">Currency</label>"]) assert.ok(page.includes(l), l);
    assert.match(page, /<button type="submit" form="exr-form" className="btn btn-primary">.*View Report<\/button>/);
    assert.match(page, /title="Expenses Report"/); assert.doesNotMatch(page, /subtitle=/, "2026-10-19 UI text cleanup: the Expenses Report header carries no subtitle");
    assert.match(page, /<Link href="\/finance\/expenses" className="btn">← Back to Expenses<\/Link>/);
    assert.match(page, /<Link href="\/finance">Finance<\/Link>.*<Link href="\/finance\/expenses">Expenses<\/Link>.*Expenses Report/);
    assert.match(page, /isValidBusinessDate\(sp\.from\)/); assert.match(page, /const today = todayInZone\(tz\);/, "business timezone, never the browser's");
    assert.match(code("app/(app)/finance/expenses/page.tsx"), /<Link href="\/finance\/expenses\/report" className="btn btn-primary">.*Expenses Report/);
  });
  test("server-side authorization: expense-management:view to open, :export for the toolbar, branch access bounds the statement and the branch picker", () => {
    assert.match(page, /checkPageAccess\("expense-management", "view"\)/); assert.match(page, /if \(!allowed\) return <AccessDenied/);
    assert.match(page, /hasPermission\(user\.id, "expense-management", "export"\)/);
    assert.match(page, /const restrict = access\.allBranches \? undefined : access\.branchIds;/);
    assert.match(page, /getExpenseStatementWithNotes\(filters, restrict\)/);
    assert.match(page, /getBranchAccess\(user\.id, user\.roleRef\?\.key\)/, "a branch-restricted user's statement is still bounded by their own branch access — on the server, with nothing to pick");
    assert.match(page, /const filename = `expenses-report-\$\{filters\.from\}-\$\{filters\.to\}`;/);
    assert.match(page, /\{canExport && <>\s*<ExportToolbar filename=\{filename\} title="Expense report" columns=\{pdf\.columns\} rows=\{pdf\.rows\} formats=\{\["print", "pdf"\]\} pdfLayout=\{pdfLayout\} \/>\s*<ExportToolbar filename=\{filename\} title="Expense report" columns=\{exp\.columns\} rows=\{exp\.rows\} formats=\{\["excel", "csv"\]\} pdfLayout=\{pdfLayout\} \/>/, "Print / PDF / Excel / CSV, all behind :export");
    assert.match(read("app/api/export/route.ts"), /getCurrentUser\(/, "the export route is session-gated");
    assert.deepEqual([resolveSubjectBranch("b", ["a"]), resolveSubjectBranch("a", ["a"]), resolveSubjectBranch("b"), resolveSubjectBranch(undefined, ["a"])], [undefined, "a", "b", undefined]);
  });
  test("print: everything but the paper is .no-print, the company name is print-only above the title", () => {
    assert.match(page, /<div className="no-print">\s*<nav className="exr-crumbs"/); assert.match(page, /<div className="card exr-bar no-print">/);
    assert.match(paper, /<div className="exr-company print-only">\{companyName\}<\/div>\s*<h2 className="exr-title">/);
    assert.match(page, /companyName=\{settings\.companyName\}/);
    assert.match(css, /@media print\{\s*\.exr-paper\{border:none!important/);
    assert.match(css, /\.sidebar,\.topbar,\.head-actions,\.export-toolbar,\.rank-filter-bar,\.bulk-actions-bar,\.mobile-bottom-nav,\s*\.btn,\.icon-btn,button\{display:none!important\}/, "the app-wide print rule hides the chrome — including the mobile tab bar, which a narrow printed page would otherwise show");
  });
  test("exports carry the statement: BBF, the lines, Current bal — one currency = Date/Description/Expense/Balance, two = the two statements with a Currency column", () => {
    const cdf = { currency: "CDF" as const, broughtForward: 20_000, lines: [{ id: "a", date: "2026-10-02", description: "Hamali", expense: 3_000, balance: 23_000 }], currentBalance: 23_000 };
    const usd = { currency: "USD" as const, broughtForward: 0, lines: [{ id: "b", date: "2026-10-03", description: "Fuel", expense: 12.5, balance: 12.5 }], currentBalance: 12.5 };
    const one = expenseStatementExport([cdf], "2026-10-01");
    assert.deepEqual(one.columns, ["Date", "Description", "Expense", "Balance"], "Expense = the transaction amount, Balance = the balance after it — no currency in the column names");
    assert.deepEqual(expenseStatementExport([usd], "2026-10-01").columns, ["Date", "Description", "Expense", "Balance"]);
    assert.deepEqual(expenseStatementExport([usd], "2026-10-01").rows[1], ["03 Oct 2026", "Fuel", 12.5, 12.5], "a USD amount is exported exactly as recorded — no conversion");
    assert.deepEqual(one.rows, [["01 Oct 2026", "BBF", "", 20_000], ["02 Oct 2026", "Hamali", 3_000, 23_000], ["", "Current bal", "", 23_000]]);
    assert.deepEqual(one.columnAlign, ["left", "left", "right", "right"]);
    assert.deepEqual(expenseStatementExport([cdf], "2026-10-01", true).rows, [["01 Oct 2026", "BBF", "", "20,000"], ["02 Oct 2026", "Hamali", "3,000", "23,000"], ["", "Current bal", "", "23,000.00 FC"]], "the PDF shows the figures as the paper does");
    assert.deepEqual(expenseStatementExport([usd], "2026-10-01", true).rows.at(-1), ["", "Current bal", "", "12.50 USD"]);
    // "CDF & USD": ONE table, each transaction once, an Expense and a Balance column per currency.
    const mixed = [row({ id: "a", seq: 1, date: "2026-10-02", amount: 3_000, categoryName: "Hamali" }), row({ id: "b", seq: 2, date: "2026-10-03", amount: 12.5, currency: "USD", categoryName: "Fuel" })];
    const unified = buildUnifiedStatement(mixed, { CDF: 20_000, USD: 0 });
    const two = expenseStatementExport([], "2026-10-01", false, unified);
    assert.deepEqual(two.columns, ["Date", "Description", "Expense (CDF)", "Expense (USD)", "Balance (CDF)", "Balance (USD)"]);
    assert.deepEqual(two.rows, [["01 Oct 2026", "BBF", "", "", 20_000, 0], ["02 Oct 2026", "Hamali", 3_000, "", 23_000, 0], ["03 Oct 2026", "Fuel", "", 12.5, 23_000, 12.5], ["", "Current bal", "", "", 23_000, 12.5]], "each transaction once; the other currency's balance is carried, never converted or added");
    assert.deepEqual(expenseStatementExport([], "2026-10-01", true, unified).rows.at(-1), ["", "Current bal", "", "", "23,000.00 FC", "12.50 USD"]);
  });
});

// ---- real database ------------------------------------------------------------------------------
let dbAvailable = false, skipReason = "database not reachable";
const tag = `[test] exr ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
let fx: { a: string; b: string; cat: string; cat2: string; ids: string[]; obs: string[] } | null = null;
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skipReason = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { skipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; return; }
  dbAvailable = true;
  const a = await prisma.branch.create({ data: { name: `${tag} A`, type: "branch" } });
  const b = await prisma.branch.create({ data: { name: `${tag} B`, type: "branch" } });
  const cat = await prisma.expenseCategory.create({ data: { name: `${tag} Fuel` } });
  const cat2 = await prisma.expenseCategory.create({ data: { name: `${tag} Rent` } });
  const mk = (d: Partial<Parameters<typeof prisma.companyExpense.create>[0]["data"]>) => prisma.companyExpense.create({ data: { date: parseBusinessDate("2026-09-10"), categoryId: cat.id, description: `${tag} x`, currency: "CDF", amount: 1, ...d } as never });
  const rows = await Promise.all([
    mk({ branchId: a.id, affectsBranchBalance: true, status: "approved", amount: 100_000, exchangeRate: 2800, description: `${tag} settle A` }),
    mk({ branchId: a.id, affectsBranchBalance: true, status: "submitted", amount: 5_000, exchangeRate: 2800 }),
    mk({ branchId: b.id, affectsBranchBalance: true, status: "approved", amount: 40, currency: "USD", exchangeRate: 2800, categoryId: cat2.id, description: `${tag} settle B` }),
    mk({ branchId: null, affectsBranchBalance: false, status: "approved", amount: 20_000, date: parseBusinessDate("2026-09-20"), description: `${tag} general HO` }),
    mk({ branchId: null, affectsBranchBalance: false, status: "rejected", amount: 99, currency: "USD", categoryId: cat2.id }),
    mk({ branchId: null, affectsBranchBalance: false, status: "approved", amount: 777, date: parseBusinessDate("2026-10-01") }),
  ]);
  const ob = (d: { branchId: string | null; currency: string; amount: number }) => prisma.expenseOpeningBalance.create({ data: { categoryId: cat.id, effectiveDate: parseBusinessDate("2026-01-01"), ...d } });
  const obs = await Promise.all([ob({ branchId: a.id, currency: "CDF", amount: 220_000 }), ob({ branchId: null, currency: "CDF", amount: 7_000 }), ob({ branchId: a.id, currency: "USD", amount: 15 })]);
  fx = { a: a.id, b: b.id, cat: cat.id, cat2: cat2.id, ids: rows.map((r) => r.id), obs: obs.map((o) => o.id) };
});
after(async () => {
  if (fx) {
    await prisma.companyExpense.deleteMany({ where: { id: { in: fx.ids } } });
    await prisma.expenseOpeningBalance.deleteMany({ where: { id: { in: fx.obs } } });
    await prisma.expenseCategory.deleteMany({ where: { id: { in: [fx.cat, fx.cat2] } } });
    await prisma.branch.deleteMany({ where: { id: { in: [fx.a, fx.b] } } });
  }
  await prisma.$disconnect();
});
const base: ExpenseReportFilters = { from: "2026-09-01", to: "2026-09-30", type: "all" };
const mine = async (f: Partial<ExpenseReportFilters>, restrict?: string[]) =>
  (await getExpenseReportRows({ ...base, ...f }, restrict)).filter((r) => r.description.startsWith(tag) || r.categoryName.startsWith(tag));

describe("3. filters and branch scoping (real database)", () => {
  test("date range is inclusive on both ends; type / branch / category / currency / status / search each narrow the one list; combined view lists each record once", async (t) => {
    if (!dbAvailable || !fx) return t.skip(skipReason);
    const all = await mine({});
    assert.equal(all.length, 5, "September only — the 1 Oct row is out"); assert.equal(new Set(all.map((r) => r.id)).size, 5, "no duplicates in the combined view");
    assert.equal((await mine({ to: "2026-10-01" })).length, 6, "to is inclusive");
    assert.equal((await mine({ from: "2026-09-20" })).length, 1);
    assert.deepEqual((await mine({ type: "settlement" })).map((r) => r.affectsBranchBalance), [true, true, true]);
    assert.deepEqual((await mine({ type: "general" })).map((r) => r.affectsBranchBalance), [false, false]);
    assert.deepEqual((await mine({ branchId: fx.b })).map((r) => r.amount), [40]);
    assert.equal((await mine({ categoryId: fx.cat2 })).length, 2);
    assert.deepEqual((await mine({ currency: "USD" })).map((r) => r.amount).sort(), [40, 99]);
    assert.deepEqual((await mine({ status: "approved" })).map((r) => r.amount).sort((x, y) => x - y), [40, 20_000, 100_000]);
    assert.deepEqual((await mine({ q: "settle b" })).map((r) => r.amount), [40], "search is case-insensitive over description");
  });
  test("a branch-restricted caller sees only their branches — never Head Office rows — and a foreign branchId in the URL does not widen that", async (t) => {
    if (!dbAvailable || !fx) return t.skip(skipReason);
    const onlyA = await mine({}, [fx.a]);
    assert.deepEqual(onlyA.map((r) => r.branchId), [fx.a, fx.a]);
    assert.deepEqual((await mine({ branchId: fx.b }, [fx.a])).map((r) => r.branchId), [fx.a, fx.a], "the foreign subject branch is ignored");
    assert.deepEqual((await mine({ branchId: fx.b }, [fx.a, fx.b])).map((r) => r.branchId), [fx.b], "an authorized subject branch narrows");
  });
});

describe("3b. statement over real rows — approved only, canonical opening and ending balance, per currency, per branch access", () => {
  const sf: ExpenseStatementFilters = { from: "2026-09-01", to: "2026-09-30" };
  test("category statement: BBF = the category's opening balances, lines = its approved September expenses in date order, last balance = Current bal = getExpenseCategoryBalances' ending balance", async (t) => {
    if (!dbAvailable || !fx) return t.skip(skipReason);
    const [cdf, ...rest] = await getExpenseStatement({ ...sf, categoryId: fx.cat, currency: "CDF" });
    assert.equal(rest.length, 0);
    assert.equal(cdf.broughtForward, 227_000, "220,000 (branch A) + 7,000 (Head Office)");
    assert.deepEqual(cdf.lines.map((l) => [l.date, l.expense, l.balance]), [["2026-09-10", 100_000, 127_000], ["2026-09-20", 20_000, 147_000]], "the approved SETTLEMENT of 100,000 takes the balance down, the GENERAL expense of 20,000 takes it up; the submitted 5,000 is not a line; the 1 Oct row is out of the period");
    assert.equal(cdf.currentBalance, 147_000); assert.equal(cdf.lines.at(-1)!.balance, cdf.currentBalance);
    const canonical = (await getExpenseCategoryBalances(parseBusinessDate("2026-09-01"), parseBusinessDate("2026-10-01"), { categoryId: fx.cat })).filter((b) => b.currency === "CDF");
    assert.equal(canonical.reduce((a, b) => a + b.endingBalance, 0), 347_000, "ISOLATION: the Reports Center's category balance still counts the settlement the way it always did (227,000 + 100,000 + 20,000) — the report's rule does not reach it");
    assert.equal(cdf.lines[0].description, `Settlement — ${tag} A`, "the settlement row is its type and its own branch");
    const later = await getExpenseStatement({ from: "2026-09-20", to: "2026-10-01", categoryId: fx.cat, currency: "CDF" });
    assert.deepEqual(later[0].lines.map((l) => l.expense), [20_000, 777], "Date narrows the lines; to is inclusive");
  });
  test("mixed currencies stay two statements; the Currency control keeps one; a rejected USD record never appears", async (t) => {
    if (!dbAvailable || !fx) return t.skip(skipReason);
    const both = await getExpenseStatement({ ...sf, categoryId: fx.cat });
    assert.deepEqual(both.map((s) => [s.currency, s.broughtForward, s.currentBalance]), [["CDF", 227_000, 147_000], ["USD", 15, 15]]);
    const usd = await getExpenseStatement({ ...sf, categoryId: fx.cat2, currency: "USD" });
    assert.deepEqual(usd.map((s) => [s.currency, s.lines.map((l) => l.expense), s.currentBalance]), [["USD", [40], -40]], "the approved 40 is a settlement, so it takes the balance down; the rejected 99 is out");
    assert.equal(usd[0].lines[0].description, `Settlement — ${tag} B`);
  });
  test("branch filter and branch access: a restricted caller's statement holds only their branches (no Head Office opening or expense), and a foreign branch id changes nothing", async (t) => {
    if (!dbAvailable || !fx) return t.skip(skipReason);
    const mineOnly = await getExpenseStatement({ ...sf, categoryId: fx.cat, currency: "CDF" }, [fx.a]);
    assert.deepEqual(mineOnly.map((s) => [s.broughtForward, s.lines.map((l) => l.expense), s.currentBalance]), [[220_000, [100_000], 120_000]]);
    assert.deepEqual(await getExpenseStatement({ ...sf, categoryId: fx.cat, currency: "CDF", branchId: fx.b }, [fx.a]), mineOnly, "the foreign subject branch is ignored");
    const picked = await getExpenseStatement({ ...sf, categoryId: fx.cat, currency: "CDF", branchId: fx.a });
    assert.deepEqual(picked.map((s) => [s.broughtForward, s.currentBalance]), [[220_000, 120_000]]);
    assert.deepEqual((await getExpenseStatement({ ...sf, categoryId: fx.cat2, branchId: fx.b }, [fx.a, fx.b])).map((s) => [s.currency, s.currentBalance]), [["USD", -40]]);
  });
});

describe("3c. accounting statement workflow — a true balance brought forward, every line, one dataset for every output (real database)", () => {
  // Fixture (category "Fuel"): opening 20,000 (branch A) + 7,000 (Head Office) CDF, 15 USD (branch A).
  // Approved: 10 Sep 100,000 (A, settlement) · 20 Sep 20,000 (HO, general) · 1 Oct 777 (HO). Submitted: 10 Sep 5,000.
  test("a statement that starts later carries the earlier approved expenses in BBF — nothing is silently left out of the balance", async (t) => {
    if (!dbAvailable || !fx) return t.skip(skipReason);
    const [s] = await getExpenseStatement({ from: "2026-09-20", to: "2026-10-01", categoryId: fx.cat, currency: "CDF" });
    assert.equal(s.broughtForward, 127_000, "227,000 opening − the 100,000 settlement approved on 10 Sep (the submitted 5,000 never counts)");
    assert.deepEqual(s.lines.map((l) => [l.date, l.expense, l.balance]), [["2026-09-20", 20_000, 147_000], ["2026-10-01", 777, 147_777]], "every applicable row, oldest first, balance after each");
    assert.equal(s.currentBalance, 147_777); assert.equal(s.lines.at(-1)!.balance, s.currentBalance, "Current bal = the last running balance");
    // ISOLATION: the canonical reader (Reports Center) is not moved by the report's settlement rule.
    const canonical = (await getExpenseCategoryBalances(parseBusinessDate("1970-01-01"), parseBusinessDate("2026-10-02"), { categoryId: fx.cat })).filter((b) => b.currency === "CDF").reduce((a, b) => a + b.endingBalance, 0);
    assert.equal(canonical, 347_777, "227,000 + 100,000 + 20,000 + 777 — exactly as before the report existed");
    // Wherever the statement starts, it ends on the same balance: BBF absorbs what the lines no longer show.
    for (const from of ["2026-01-01", "2026-09-10", "2026-09-11", "2026-09-21", "2026-10-01"]) {
      const [x] = await getExpenseStatement({ from, to: "2026-10-01", categoryId: fx.cat, currency: "CDF" });
      assert.equal(x.currentBalance, 147_777, from); assert.equal(x.lines.length ? x.lines.at(-1)!.balance : x.broughtForward, 147_777, `${from}: the running balance arrives at Current bal`);
      assert.equal(new Set(x.lines.map((l) => l.id)).size, x.lines.length, "no duplicate rows");
    }
  });
  test("with no applicable rows in the period the BBF-only statement is correct — and it is the brought-forward balance, not the bare opening", async (t) => {
    if (!dbAvailable || !fx) return t.skip(skipReason);
    const [s] = await getExpenseStatement({ from: "2026-10-02", to: "2026-10-05", categoryId: fx.cat, currency: "CDF" });
    assert.deepEqual([s.broughtForward, s.lines.length, s.currentBalance], [147_777, 0, 147_777]);
    const [usd] = await getExpenseStatement({ from: "2026-09-01", to: "2026-10-01", categoryId: fx.cat, currency: "USD" });
    // USD selected: EVERY approved expense is listed. The 100,000 CDF settlement carries its own stored rate (2,800)
    // → 35.71 USD, subtracted; the two general expenses store no rate, so they are listed but cannot move the USD balance.
    assert.equal(usd.broughtForward, 15); assert.equal(usd.lines.length, 3, "nothing disappears because it was recorded in CDF");
    assert.deepEqual(usd.lines.map((l) => [l.expense, l.original]), [[35.71, { amount: 100_000, currency: "CDF", rate: 2800 }], [null, { amount: 20_000, currency: "CDF", rate: null }], [null, { amount: 777, currency: "CDF", rate: null }]]);
    assert.equal(usd.currentBalance, -20.71); assert.equal(usd.lines.at(-1)!.balance, usd.currentBalance);
  });
  test("…and the report says what it could not include and why: not approved, or no stored exchange rate — the Currency control hides nothing", async (t) => {
    if (!dbAvailable || !fx) return t.skip(skipReason);
    const { getExpenseStatementWithNotes } = await import("../lib/expensesReport");
    const cdf = await getExpenseStatementWithNotes({ from: "2026-09-01", to: "2026-09-30", categoryId: fx.cat, currency: "CDF" });
    const counts = (x: typeof cdf.exclusions) => ({ notApproved: x.notApproved, unconverted: x.unconverted && { lines: x.unconverted.lines, broughtForward: x.unconverted.broughtForward, opening: x.unconverted.opening } });
    assert.deepEqual(counts(cdf.exclusions), { notApproved: [{ status: "submitted", count: 1 }], unconverted: { lines: 0, broughtForward: 0, opening: { amount: 15, currency: "USD" } } }, "Finance had no rate on the opening's date: the 15 USD opening is reported, not converted");
    assert.deepEqual(cdf.exclusions.unconverted!.items.map((i) => [i.kind, i.amount, i.currency]), [["opening", 15, "USD"]], "named with its own amount and currency");
    assert.equal(cdf.unified, null);
    const usd = await getExpenseStatementWithNotes({ from: "2026-09-01", to: "2026-09-30", categoryId: fx.cat, currency: "USD" });
    assert.deepEqual(counts(usd.exclusions), { notApproved: [{ status: "submitted", count: 1 }], unconverted: { lines: 1, broughtForward: 0, opening: { amount: 227_000, currency: "CDF" } } });
    assert.deepEqual(usd.exclusions.unconverted!.items.map((i) => [i.kind, i.date, i.amount, i.currency]).filter((i) => i[0] === "expense"), [["expense", "2026-09-20", 20_000, "CDF"]], "date, original amount and currency");
    assert.equal(usd.sections.length, 1); assert.equal(usd.sections[0].lines.length, 2, "both approved CDF expenses are listed in the USD statement");
    // A later start: the rate-less general expense of 20 Sep moves from the lines into "not in BBF".
    const later = await getExpenseStatementWithNotes({ from: "2026-09-25", to: "2026-09-30", categoryId: fx.cat, currency: "USD" });
    assert.deepEqual([later.sections[0].broughtForward, later.exclusions.unconverted?.broughtForward, later.exclusions.unconverted?.lines], [-20.71, 1, 0]);
    const both = await getExpenseStatementWithNotes({ from: "2026-09-01", to: "2026-09-30", categoryId: fx.cat });
    assert.equal(both.exclusions.unconverted, null, "CDF & USD converts nothing, so nothing can be unconvertible");
    assert.deepEqual(both.sections.map((x) => [x.currency, x.lines.length]), [["CDF", 2], ["USD", 0]]);
    assert.deepEqual([both.unified!.broughtForward, both.unified!.lines.map((l) => [l.currency, l.expense, l.balance.CDF, l.balance.USD]), both.unified!.currentBalance],
      [{ CDF: 227_000, USD: 15 }, [["CDF", 100_000, 127_000, 15], ["CDF", 20_000, 147_000, 15]], { CDF: 147_000, USD: 15 }], "ONE table: each transaction once, the USD balance carried untouched");
    const view = code("components/expenses/ExpensesReportView.tsx");
    assert.match(view, /only approved expenses move the balance/); assert.match(view, /no rate is assumed|never assumed|Missing exchange rate/i);
    assert.match(view, /<p className="exr-note no-print" role="note">/, "guidance on screen, not part of the printed document");
  });
  test("unrelated categories never enter a selected category's statement; All categories is the same statement over every category", async (t) => {
    if (!dbAvailable || !fx) return t.skip(skipReason);
    const [fuel] = await getExpenseStatement({ from: "2026-09-01", to: "2026-10-01", categoryId: fx.cat, currency: "USD" });
    assert.ok(fuel.lines.length > 0 && fuel.lines.every((l) => l.original?.currency === "CDF"), "only this category's own (CDF) expenses — the 40 USD approved under the other category is not here");
    const [rent] = await getExpenseStatement({ from: "2026-09-01", to: "2026-10-01", categoryId: fx.cat2, currency: "USD" });
    assert.deepEqual(rent.lines.map((l) => l.expense), [40]); assert.deepEqual([rent.broughtForward, rent.currentBalance], [0, -40]);
    // All categories, restricted to this fixture's own branch so other data in the database cannot interfere.
    const all = await getExpenseStatement({ from: "2026-09-01", to: "2026-10-01", branchId: fx.a });
    assert.deepEqual(all.map((x) => [x.currency, x.broughtForward, x.lines.map((l) => l.expense), x.currentBalance]), [["CDF", 220_000, [100_000], 120_000], ["USD", 15, [], 15]]);
  });
  test("screen, Print, PDF, Excel and CSV are one dataset: same rows, same order, same closing balance", async (t) => {
    if (!dbAvailable || !fx) return t.skip(skipReason);
    const sections = await getExpenseStatement({ from: "2026-09-20", to: "2026-10-01", categoryId: fx.cat });
    const cdf = sections[0];
    const plain = expenseStatementExport([cdf], "2026-09-20"), pdf = expenseStatementExport([cdf], "2026-09-20", true);
    assert.deepEqual(plain.rows, [["20 Sep 2026", "BBF", "", 127_000], ["20 Sep 2026", cdf.lines[0].description, 20_000, 147_000], ["01 Oct 2026", cdf.lines[1].description, 777, 147_777], ["", "Current bal", "", 147_777]], "Excel / CSV");
    assert.deepEqual(pdf.rows.map((r) => r[3]), ["127,000", "147,000", "147,777", "147,777.00 FC"], "PDF: the same figures, formatted as on the paper");
    assert.deepEqual(pdf.rows.map((r) => [r[0], r[1]]), plain.rows.map((r) => [r[0], r[1]]), "same rows in the same order");
    assert.equal(plain.rows[0][2], "", "BBF is a balance line, never an expense amount");
    const page = code("app/(app)/finance/expenses/report/page.tsx");
    assert.match(page, /const exp = expenseStatementExport\(sections, filters\.from, false, unified, exclusions\), pdf = expenseStatementExport\(sections, filters\.from, true, unified, exclusions\);/, "the exports are built from the statement on screen, missing-rate rows included");
    assert.match(page, /<ExpensesReportView sections=\{sections\} unified=\{unified\} exclusions=\{exclusions\}/, "…and so is the paper that Print uses");
    const { unified } = await (await import("../lib/expensesReport")).getExpenseStatementWithNotes({ from: "2026-09-20", to: "2026-10-01", categoryId: fx.cat });
    const two = expenseStatementExport(sections, "2026-09-20", false, unified);
    assert.deepEqual(two.rows.filter((r) => r[1] === "Current bal"), [["", "Current bal", "", "", 147_777, 15]], "one closing line, two balances — never added together");
    assert.equal(two.rows.length, 4, "BBF + the two transactions (once each) + Current bal");
  });
});

describe("3d. a Decrease expense (real database): the canonical balance, the Reports Center figure and the statement all go down by it; cash and branch balance ignore the direction", () => {
  test("recording the same approved general expense as Decrease instead of Increase changes only the category balance", async (t) => {
    if (!dbAvailable || !fx) return t.skip(skipReason);
    const cat = await prisma.expenseCategory.create({ data: { name: `${tag} Operating` } });
    const ob = await prisma.expenseOpeningBalance.create({ data: { categoryId: cat.id, currency: "CDF", amount: 20_000, effectiveDate: parseBusinessDate("2026-09-01") } });
    const mk = (date: string, description: string, amount: number, o: object = {}) => prisma.companyExpense.create({ data: { date: parseBusinessDate(date), categoryId: cat.id, description, currency: "CDF", amount, status: "approved", ...o } as never });
    try {
      const cashBefore = JSON.stringify(await getAvailableCash()), branchBefore = JSON.stringify(await getBranchGoodsBalanceOnly(fx.a));
      const hamali = await mk("2026-09-02", `${tag} Hamali`, 3_000);
      const settle = await mk("2026-09-04", "", 1_000, { balanceEffect: "decrease", affectsBranchBalance: true, branchId: fx.a, exchangeRate: 2800 });
      const transport = await mk("2026-09-10", `${tag} Transport`, 500, { balanceEffect: "decrease" });
      const [s] = await getExpenseStatement({ from: "2026-09-01", to: "2026-09-30", categoryId: cat.id, currency: "CDF" });
      assert.equal(s.broughtForward, 20_000);
      assert.deepEqual(s.lines.map((l) => [l.date, l.expense, l.balance]), [["2026-09-02", 3_000, 23_000], ["2026-09-04", 1_000, 22_000], ["2026-09-10", 500, 21_500]]);
      assert.equal(s.currentBalance, 21_500); assert.equal(s.lines.at(-1)!.balance, s.currentBalance);
      // The canonical reader — what the Reports Center prints — agrees: 20,000 + 3,000 − 1,000 − 500.
      const canonical = await getExpenseCategoryBalances(parseBusinessDate("2026-09-01"), parseBusinessDate("2026-10-01"), { categoryId: cat.id });
      assert.equal(canonical.reduce((a, b) => a + b.periodActivity, 0), 1_500); assert.equal(canonical.reduce((a, b) => a + b.endingBalance, 0), 21_500);
      // A later start carries the decreases in BBF too.
      const [later] = await getExpenseStatement({ from: "2026-09-05", to: "2026-09-30", categoryId: cat.id, currency: "CDF" });
      assert.deepEqual([later.broughtForward, later.lines.map((l) => l.balance), later.currentBalance], [22_000, [21_500], 21_500]);
      // Direction is the category balance only: the two general expenses are still cash OUTflows of their full
      // amount, and the settlement still RAISES branch A's balance — exactly as if they were Increase.
      const cashAfter = await getAvailableCash(), cash0 = JSON.parse(cashBefore) as { cdf: number; usd: number };
      assert.equal(cashAfter.cdf, cash0.cdf - 3_000 - 500, "Hamali and Transport both left cash, whatever their direction");
      const b0 = JSON.parse(branchBefore) as { balanceCdf: number }, b1 = await getBranchGoodsBalanceOnly(fx.a);
      assert.equal(b1.balanceCdf, b0.balanceCdf + 1_000, "the settlement increased the branch's outstanding balance by its amount");
      await prisma.companyExpense.deleteMany({ where: { id: { in: [hamali.id, settle.id, transport.id] } } });
      assert.equal(JSON.stringify(await getAvailableCash()), cashBefore);
    } finally {
      await prisma.companyExpense.deleteMany({ where: { categoryId: cat.id } });
      await prisma.expenseOpeningBalance.deleteMany({ where: { id: ob.id } });
      await prisma.expenseCategory.deleteMany({ where: { id: cat.id } });
    }
  });
});

describe("3e. category switch, date switch and the business-date boundary (real database)", () => {
  test("switching category rebuilds the whole statement; switching date moves rows between BBF and the lines; at 00:30 CAT the report's 'today' is the CAT day", async (t) => {
    if (!dbAvailable || !fx) return t.skip(skipReason);
    const op = await prisma.expenseCategory.create({ data: { name: `${tag} Operating exp` } });
    const tr = await prisma.expenseCategory.create({ data: { name: `${tag} Transport` } });
    const obs = [await prisma.expenseOpeningBalance.create({ data: { categoryId: op.id, currency: "USD", amount: 20_000, effectiveDate: parseBusinessDate("2026-10-01") } }),
      await prisma.expenseOpeningBalance.create({ data: { categoryId: tr.id, currency: "USD", amount: 900, effectiveDate: parseBusinessDate("2026-10-01") } })];
    const mk = (c: string, date: string, description: string, amount: number, o: object = {}) => prisma.companyExpense.create({ data: { date: parseBusinessDate(date), categoryId: c, description, currency: "USD", amount, status: "approved", ...o } as never });
    try {
      // The reference flow, with no description typed on the first two — so the rows say what they ARE.
      await mk(op.id, "2026-10-02", `${tag} Operating exp`, 3_000);                                                          // General Expense → +
      await mk(op.id, "2026-10-04", `${tag} Operating exp`, 1_000, { affectsBranchBalance: true, branchId: fx.a, exchangeRate: 2800 }); // Expense Settlement (stored 'increase' on purpose) → −
      await mk(op.id, "2026-10-05", "Transport", 500, { balanceEffect: "decrease" });                                         // general, recorded as Decrease → −
      await mk(tr.id, "2026-10-03", "Truck hire", 70);
      const branchA = (await prisma.branch.findUniqueOrThrow({ where: { id: fx.a } })).name;
      const [s] = await getExpenseStatement({ from: "2026-10-01", to: "2026-10-05", categoryId: op.id, currency: "USD" });
      assert.deepEqual([["BBF", s.broughtForward], ...s.lines.map((l) => [l.date, l.description, l.expense, l.balance])], [
        ["BBF", 20_000], ["2026-10-02", `${tag} Operating exp`, 3_000, 23_000], ["2026-10-04", `Settlement — ${branchA}`, 1_000, 22_000], ["2026-10-05", `${tag} Operating exp`, 500, 21_500],
      ], "20,000 + 3,000 = 23,000 · − 1,000 = 22,000 · − 500 = 21,500");
      assert.equal(s.currentBalance, 21_500); assert.equal(s.lines.at(-1)!.balance, s.currentBalance);
      // The canonical reader (Reports Center) for the same category, currency and period.
      const rc = await getExpenseCategoryBalances(parseBusinessDate("2026-10-01"), parseBusinessDate("2026-10-06"), { categoryId: op.id });
      assert.equal(rc.filter((r) => r.currency === "USD").reduce((a, r) => a + r.endingBalance, 0), 23_500, "ISOLATION: Reports Center still reads the stored direction (20,000 + 3,000 + 1,000 − 500); only the report subtracts the settlement");
      // Category switch: nothing of Operating exp remains.
      const [other] = await getExpenseStatement({ from: "2026-10-01", to: "2026-10-05", categoryId: tr.id, currency: "USD" });
      assert.deepEqual([other.broughtForward, other.lines.map((l) => [l.description, l.balance]), other.currentBalance], [900, [[`${tag} Transport`, 970]], 970]);
      // Date switch: rows before the new date leave the lines and enter BBF; the closing balance is the same.
      const [later] = await getExpenseStatement({ from: "2026-10-05", to: "2026-10-05", categoryId: op.id, currency: "USD" });
      assert.deepEqual([later.broughtForward, later.lines.map((l) => [l.date, l.balance]), later.currentBalance], [22_000, [["2026-10-05", 21_500]], 21_500]);
      const [early] = await getExpenseStatement({ from: "2026-10-01", to: "2026-10-03", categoryId: op.id, currency: "USD" });
      assert.deepEqual([early.broughtForward, early.lines.length, early.currentBalance], [20_000, 1, 23_000], "a row after the period is neither a line nor in the balance");
      // CDF selected: all three USD expenses are listed. Only the settlement stores a rate (2,800): 1,000 USD → 2,800,000 CDF,
      // subtracted. The two general expenses have no stored rate — listed, not converted, balance untouched. No rate is invented.
      const [inCdf, ...none] = await getExpenseStatement({ from: "2026-10-01", to: "2026-10-05", categoryId: op.id, currency: "CDF" });
      assert.equal(none.length, 0);
      assert.deepEqual([inCdf.currency, inCdf.broughtForward, inCdf.lines.map((l) => [l.expense, l.balance]), inCdf.currentBalance], ["CDF", 0, [[null, 0], [2_800_000, -2_800_000], [null, -2_800_000]], -2_800_000]);

      // Business-date boundary: UTC 04 Oct 22:30 is 05 Oct 00:30 in Africa/Lubumbashi — the report's "today"
      // (the end of the statement) is the 5th, so the 05 Oct row is in; a UTC-day "today" would have cut it off.
      mock.timers.enable({ apis: ["Date"], now: new Date("2026-10-04T22:30:00Z").getTime() });
      const today = todayInZone("Africa/Lubumbashi");
      mock.timers.reset();
      assert.equal(today, "2026-10-05");
      const [upToToday] = await getExpenseStatement({ from: `${today.slice(0, 7)}-01`, to: today, categoryId: op.id, currency: "USD" });
      assert.deepEqual(upToToday.lines.map((l) => l.date), ["2026-10-02", "2026-10-04", "2026-10-05"], "dates are the stored business dates — none shifted");
      const [utcDay] = await getExpenseStatement({ from: "2026-10-01", to: "2026-10-04", categoryId: op.id, currency: "USD" });
      assert.equal(utcDay.lines.some((l) => l.date === "2026-10-05"), false);
      const page = code("app/(app)/finance/expenses/report/page.tsx");
      assert.match(page, /const today = todayInZone\(tz\);/); assert.match(page, /to: sp\.to && isValidBusinessDate\(sp\.to\) \? sp\.to : today,/, "the statement ends on the business day, in the configured timezone");
    } finally {
      mock.timers.reset();
      await prisma.companyExpense.deleteMany({ where: { categoryId: { in: [op.id, tr.id] } } });
      await prisma.expenseOpeningBalance.deleteMany({ where: { id: { in: obs.map((o) => o.id) } } });
      await prisma.expenseCategory.deleteMany({ where: { id: { in: [op.id, tr.id] } } });
    }
  });
});

// ---- DATA + DATE INTEGRITY (2026-10-06) ---------------------------------------------------------
// The statement is correct only when it equals the database. This reads the records a second,
// INDEPENDENT way (plain Prisma queries and arithmetic written here — none of the report's own
// code) and requires the statement to match it record for record: same ids, once each, same
// dates, same descriptions, same amounts, same direction, same running balance, same closing
// balance — and the same closing balance the Reports Center's reader gives.
async function independentStatement(categoryId: string | null, currency: "CDF" | "USD", from: string, to: string) {
  const start = parseBusinessDate(from), endExclusive = new Date(parseBusinessDate(to).getTime() + 86_400_000);
  const scope = categoryId ? { categoryId } : {};
  // The row's amount in the statement's currency, to cents: its own amount, else at ITS OWN stored rate, else at the latest Finance rate entered on or before its date; null = neither.
  const rates = await prisma.exchangeRate.findMany({ orderBy: [{ effectiveAt: "asc" }, { createdAt: "asc" }] });
  const tz = await getConfiguredTimezone();
  const rateOn = (day: string) => rates.filter((r) => r.rate > 0 && businessDateOfInstant(r.effectiveAt, tz) <= day).at(-1)?.rate ?? null;
  const convert = (amount: number, own: string, day: string, saved: number | null) => {
    if (own === currency) return amount;
    const rate = saved && saved > 0 ? saved : rateOn(day);
    return rate ? Math.round((currency === "CDF" ? amount * rate : amount / rate) * 100 + 1e-7) / 100 : null;
  };
  const inCur = (e: { amount: number; currency: string; exchangeRate: number | null; date: Date }) => convert(e.amount, e.currency, formatBusinessDateInput(e.date), e.exchangeRate);
  const signed = (e: { amount: number; currency: string; exchangeRate: number | null; date: Date; affectsBranchBalance: boolean; balanceEffect: string }) => { const a = inCur(e); return a === null ? 0 : e.affectsBranchBalance || e.balanceEffect === "decrease" ? -a : a; };
  const openings = await prisma.expenseOpeningBalance.findMany({ where: scope });
  const earlier = await prisma.companyExpense.findMany({ where: { ...scope, status: "approved", date: { lt: start } } });
  const inPeriod = await prisma.companyExpense.findMany({ where: { ...scope, status: "approved", date: { gte: start, lt: endExclusive } }, include: { category: true, branch: true }, orderBy: [{ date: "asc" }, { seq: "asc" }] });
  const bbf = openings.reduce((a, o) => a + (convert(o.amount, o.currency, formatBusinessDateInput(o.effectiveDate), null) ?? 0), 0) + earlier.reduce((a, e) => a + signed(e), 0);
  let running = bbf;
  const rows = inPeriod.map((e) => {
    running += signed(e);
    return { id: e.id, date: formatBusinessDateInput(e.date), description: e.affectsBranchBalance ? (e.branch ? `Settlement — ${e.branch.name}` : "Settlement") : e.category.name, expense: inCur(e), balance: running, currency: e.currency, status: e.status, categoryId: e.categoryId };
  });
  return { bbf, rows, closing: running, hasAnything: openings.length + earlier.length + inPeriod.length > 0 };
}

describe("3f. reconciliation — DATABASE = statement rows = running balance = Current bal; Reports Center untouched (real database, read-only)", () => {
  test("for EVERY expense category in the database, in CDF and in USD, over two periods: every applicable record appears exactly once, with its own date, description, amount and effect", async (t) => {
    if (!dbAvailable || !fx) return t.skip(skipReason);
    const categories = await prisma.expenseCategory.findMany({ select: { id: true, name: true } });
    assert.ok(categories.length >= 2);
    const today = todayInZone("Africa/Lubumbashi");
    let checkedStatements = 0, checkedRows = 0;
    for (const period of [{ from: "2026-09-01", to: today }, { from: "2026-09-20", to: "2026-10-01" }, { from: "1970-01-01", to: today }]) {
      for (const c of [...categories.map((x) => x.id), null]) {
        for (const currency of ["CDF", "USD"] as const) {
          const db = await independentStatement(c, currency, period.from, period.to);
          const [s, ...rest] = await getExpenseStatement({ ...period, categoryId: c ?? undefined, currency });
          const where = `${c ? categories.find((x) => x.id === c)!.name : "All categories"} · ${currency} · ${period.from}…${period.to}`;
          assert.equal(rest.length, 0, where); assert.equal(s.currency, currency, where);
          // count and identity: database applicable records = statement transaction rows (BBF is not a transaction)
          assert.equal(s.lines.length, db.rows.length, `${where}: row count`);
          assert.deepEqual(s.lines.map((l) => l.id), db.rows.map((r) => r.id), `${where}: the same records, in the same order`);
          assert.equal(new Set(s.lines.map((l) => l.id)).size, s.lines.length, `${where}: no record twice`);
          // every field of every row
          assert.deepEqual(s.lines.map((l) => [l.date, l.description]), db.rows.map((r) => [r.date, r.description]), `${where}: date, description`);
          s.lines.forEach((l, k) => { const e = db.rows[k].expense; assert.ok(l.expense === null ? e === null : e !== null && Math.abs(l.expense - e) < 1e-6, `${where}: amount of row ${k + 1} (own amount, saved rate, or the Finance rate on its date)`); });
          const close = (a: number, b: number) => Math.abs(a - b) < 1e-6; // float tolerance only — never a sign
          assert.ok(close(s.broughtForward, db.bbf), `${where}: BBF ${s.broughtForward} vs database ${db.bbf}`);
          s.lines.forEach((l, k) => assert.ok(close(l.balance, db.rows[k].balance), `${where}: running balance after row ${k + 1}`));
          assert.ok(close(s.currentBalance, db.closing), `${where}: Current bal ${s.currentBalance} vs database ${db.closing}`);
          assert.ok(close(s.lines.length ? s.lines.at(-1)!.balance : s.broughtForward, s.currentBalance), `${where}: Current bal = the last running balance`);
          assert.ok(s.lines.every((l) => l.expense === null || l.expense > 0), `${where}: the Expense column is never negated`);
          if (c) assert.ok(db.rows.every((r) => r.categoryId === c && r.status === "approved"), `${where}: only this category, approved — in whichever currency it was recorded`);
          // Reports Center's reader for the same category, currency and "everything up to the end of the period"
          const rc = (await getExpenseCategoryBalances(parseBusinessDate("1970-01-01"), new Date(parseBusinessDate(period.to).getTime() + 86_400_000), c ? { categoryId: c } : {})).filter((r) => r.currency === currency).reduce((a, r) => a + r.endingBalance, 0);
          // ISOLATION: the reader is its own native-currency fold over the STORED direction — recomputed here straight from
          // the database, with no reference to the statement, its conversion or its settlement rule.
          const until = new Date(parseBusinessDate(period.to).getTime() + 86_400_000);
          const nativeOpen = (await prisma.expenseOpeningBalance.findMany({ where: { currency, ...(c ? { categoryId: c } : {}) } })).reduce((a, o) => a + o.amount, 0);
          const nativeStored = (await prisma.companyExpense.findMany({ where: { status: "approved", currency, date: { lt: until }, ...(c ? { categoryId: c } : {}) } })).reduce((a, e) => a + (e.balanceEffect === "decrease" ? -e.amount : e.amount), 0);
          assert.ok(close(rc, nativeOpen + nativeStored), `${where}: Reports Center ${rc} is untouched by the report's rules (expected ${nativeOpen + nativeStored})`);
          checkedStatements++; checkedRows += s.lines.length;
        }
      }
    }
    assert.ok(checkedStatements >= 18 && checkedRows > 0, `${checkedStatements} statements, ${checkedRows} rows reconciled`);
  });
  test("BBF cutoff is exact: a record dated the day before the period is in BBF and not a row; one dated on the first day is a row and not in BBF; one after the last day is in neither", async (t) => {
    if (!dbAvailable || !fx) return t.skip(skipReason);
    const cat = await prisma.expenseCategory.create({ data: { name: `${tag} cutoff` } });
    const mk = (date: string, amount: number) => prisma.companyExpense.create({ data: { date: parseBusinessDate(date), categoryId: cat.id, description: `${tag} cutoff`, currency: "CDF", amount, status: "approved" } });
    try {
      const [before, first, last, after] = [await mk("2026-09-30", 1), await mk("2026-10-01", 20), await mk("2026-10-05", 300), await mk("2026-10-06", 4_000)];
      const [s] = await getExpenseStatement({ from: "2026-10-01", to: "2026-10-05", categoryId: cat.id, currency: "CDF" });
      assert.equal(s.broughtForward, 1, "30 Sep is brought forward"); assert.deepEqual(s.lines.map((l) => [l.id, l.date, l.balance]), [[first.id, "2026-10-01", 21], [last.id, "2026-10-05", 321]]);
      assert.equal(s.currentBalance, 321, "6 Oct is outside the period"); assert.ok(!s.lines.some((l) => l.id === before.id || l.id === after.id));
      assert.equal(s.lines[0].description, `${tag} cutoff`, "a normal expense is described by its own category's exact name");
    } finally { await prisma.companyExpense.deleteMany({ where: { categoryId: cat.id } }); await prisma.expenseCategory.deleteMany({ where: { id: cat.id } }); }
  });
  test("the business day at 00:00, 01:00, 01:59 and 02:00 CAT is the CAT calendar day — a transaction dated that day is neither dropped nor shown as the day before", async (t) => {
    if (!dbAvailable || !fx) return t.skip(skipReason);
    const cat = await prisma.expenseCategory.create({ data: { name: `${tag} boundary` } });
    try {
      const e = await prisma.companyExpense.create({ data: { date: parseBusinessDate("2026-10-05"), categoryId: cat.id, description: "x", currency: "CDF", amount: 50, status: "approved" } });
      for (const [utc, cat0] of [["2026-10-04T21:59:00Z", "23:59 CAT on the 4th"], ["2026-10-04T22:00:00Z", "00:00 CAT"], ["2026-10-04T22:30:00Z", "00:30 CAT"], ["2026-10-04T23:00:00Z", "01:00 CAT"], ["2026-10-04T23:59:00Z", "01:59 CAT"], ["2026-10-05T00:00:00Z", "02:00 CAT"]] as const) {
        mock.timers.enable({ apis: ["Date"], now: new Date(utc).getTime() });
        const today = todayInZone("Africa/Lubumbashi");
        mock.timers.reset();
        assert.equal(today, utc.startsWith("2026-10-04T21") ? "2026-10-04" : "2026-10-05", cat0);
        const [s] = await getExpenseStatement({ from: "2026-10-01", to: today, categoryId: cat.id, currency: "CDF" });
        if (today === "2026-10-05") assert.deepEqual(s.lines.map((l) => [l.id, l.date]), [[e.id, "2026-10-05"]], `${cat0}: in the statement, dated the 5th`);
        else assert.equal(s.lines.length, 0, `${cat0}: the 5th has not started`);
      }
      // filter date and displayed date are the same value: asking for exactly the 5th returns the row labelled the 5th.
      const [only] = await getExpenseStatement({ from: "2026-10-05", to: "2026-10-05", categoryId: cat.id, currency: "CDF" });
      assert.deepEqual(only.lines.map((l) => l.date), ["2026-10-05"]);
      assert.equal((await getExpenseStatement({ from: "2026-10-04", to: "2026-10-04", categoryId: cat.id, currency: "CDF" }))[0].lines.length, 0);
      assert.equal((await prisma.companyExpense.findUniqueOrThrow({ where: { id: e.id } })).date.toISOString(), "2026-10-05T00:00:00.000Z", "the stored date was not touched");
    } finally { mock.timers.reset(); await prisma.companyExpense.deleteMany({ where: { categoryId: cat.id } }); await prisma.expenseCategory.deleteMany({ where: { id: cat.id } }); }
  });
  test("only two record types can move an expense category's balance — a company expense that is a General Expense or an Expense Settlement — plus the opening balance; branch expense records never enter", () => {
    const fold = code("lib/expenses.ts"); const reader = fold.slice(fold.indexOf("export async function getExpenseCategoryBalances("));
    assert.deepEqual([...new Set([...reader.matchAll(/prisma\.(\w+)\.findMany/g)].map((m) => m[1]))].sort(), ["companyExpense", "expenseOpeningBalance"], "the canonical reader reads exactly these two tables");
    assert.match(reader, /status: "approved", date: \{ gte: from, lt: to \}/, "approved only; draft / submitted / rejected / cancelled move nothing");
    for (const f of ["lib/expenses.ts", "lib/expensesReport.ts"]) assert.doesNotMatch(code(f), /branchExpenseRecord|branchExpenseCategory/i, f);
  });
});

describe("4. accounting isolation — generating the report changes nothing", () => {
  test("branch balance, available cash, cash ledger and branch statement are identical before and after; the rows themselves are untouched", async (t) => {
    if (!dbAvailable || !fx) return t.skip(skipReason);
    const from = parseBusinessDate("2026-01-01"), to = parseBusinessDate("2027-01-01");
    const snap = async () => JSON.stringify({
      a: await getBranchGoodsBalanceOnly(fx!.a), b: await getBranchGoodsBalanceOnly(fx!.b), cash: await getAvailableCash(),
      ledger: (await getCashLedger({})).map((r) => [r.date, r.type, r.inCdf, r.outCdf, r.inUsd, r.outUsd, r.balanceCdf, r.balanceUsd]),
      st: await getBranchStatement({ branchId: fx!.a, from, to }),
      rows: await prisma.companyExpense.findMany({ where: { id: { in: fx!.ids } }, orderBy: { seq: "asc" } }),
      obs: await prisma.expenseOpeningBalance.findMany({ where: { id: { in: fx!.obs } }, orderBy: { id: "asc" } }),
    }, (k, v) => (/generatedAt/i.test(k) ? undefined : v));
    const before = await snap();
    for (const f of [{}, { type: "settlement" }, { type: "general" }, { status: "approved" }, { currency: "USD" }] as Partial<ExpenseReportFilters>[]) await mine(f);
    for (const f of [{ categoryId: fx.cat }, { categoryId: fx.cat, currency: "USD" as const }, { branchId: fx.a }]) await getExpenseStatement({ from: "2026-09-01", to: "2026-09-30", ...f });
    assert.equal(await snap(), before);
    // The two expense types' own rules, proven on the readers themselves: the approved settlement is in
    // the branch balance (not cash); the approved general expense is a cash-ledger outflow.
    const bal = await getBranchGoodsBalanceOnly(fx.a);
    assert.ok(bal.balanceCdf >= 100_000, "approved settlement increased branch A's outstanding balance");
    const ledger = (await getCashLedger({ from: parseBusinessDate("2026-09-01"), to: parseBusinessDate("2026-10-01") })).filter((r) => r.type === "Company Expense");
    assert.equal(ledger.some((r) => r.outCdf === 100_000 && /Fuel/.test(JSON.stringify(r))), false, "the settlement is NOT in the cash ledger");
    assert.ok(ledger.some((r) => r.outCdf === 20_000 && new RegExp(tag.replace(/[[\]]/g, "\\$&")).test(JSON.stringify(r))), "the approved general expense IS in the cash ledger");
  });
});

describe("3g. the Reports Center's expense balances use the SAME direction as this statement (2026-10-29, real database)", () => {
  test("with settlementSubtracts the Reports Center's category balance equals the statement's Current bal; the default (canonical) fold is unchanged", async (t) => {
    if (!dbAvailable || !fx) return t.skip(skipReason);
    const [s] = await getExpenseStatement({ from: "2026-09-01", to: "2026-09-30", categoryId: fx.cat, currency: "CDF" });
    const sum = (rows: Awaited<ReturnType<typeof getExpenseCategoryBalances>>) => rows.filter((b) => b.currency === "CDF").reduce((a, b) => a + b.endingBalance, 0);
    const range: [Date, Date] = [parseBusinessDate("2026-09-01"), parseBusinessDate("2026-10-01")];
    assert.equal(sum(await getExpenseCategoryBalances(...range, { categoryId: fx.cat, settlementSubtracts: true })), s.currentBalance, "reports = statement (227,000 − 100,000 + 20,000)");
    assert.equal(sum(await getExpenseCategoryBalances(...range, { categoryId: fx.cat })), 347_000, "the default fold still adds the settlement");
    assert.match(code("lib/reports.ts"), /getExpenseCategoryBalances\(from, to, \{ \.\.\.scope, settlementSubtracts: true, rollForward: true \}\)/);
  });
});
