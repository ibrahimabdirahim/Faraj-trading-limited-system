// 2026-12-11 "Expense currency accounting" — a report in USD shows every amount in USD, a report in CDF every amount in CDF, by ONE rule:
// the rate saved on the expense → else the Finance rate in force on the expense's own date → else Missing exchange rate (listed, never added).
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../lib/db";
import { addMoney, convertExpenseAmount, financeRateOn, missingTotals } from "../lib/expenseCurrency";
import { getCompanyExpenses, getExpenseCategoryBalances, getExpenseCategoryBalancesIn, getExpenseCategoryDisplayBalances, withReportingAmounts } from "../lib/expenses";
import { getExpenseStatement, getExpenseStatementWithNotes } from "../lib/expensesReport";
import { expenseStatementExport } from "../components/expenses/ExpensesReportView";
import { branchExpenseRecordsIn } from "../lib/branchExpenseRecords";
import { buildExpenseRateAudit, expenseRateAuditCsv } from "../lib/expenseRateAudit";
import { getReportTable } from "../lib/reports";
import { getAvailableCash } from "../lib/metrics";
import { noTestDatabase } from "./testDb";

const history = [{ day: "2026-03-01", rate: 2_320 }, { day: "2026-06-01", rate: 2_500 }];
const conv = (amount: number, currency: string, target: "CDF" | "USD", date = "2026-03-10", savedRate: unknown = null, h = history) => convertExpenseAmount({ amount, currency, date, savedRate }, target, h);

describe("the one expense conversion rule (pure)", () => {
  test("CDF → USD, USD → CDF, and same currency passes through exactly with no rate", () => {
    assert.equal(conv(60_500, "CDF", "USD").value, 26.08);
    assert.equal(conv(100, "USD", "CDF").value, 232_000);
    for (const c of ["CDF", "USD"] as const) { const r = conv(1234.567, c, c); assert.deepEqual([r.value, r.source, r.rate], [1234.567, "same-currency", null]); }
  });
  test("the saved rate wins over Finance", () => {
    const r = conv(50_000, "CDF", "USD", "2026-03-10", 2_000);
    assert.deepEqual([r.value, r.source, r.rate], [25, "saved", 2_000]);
    assert.equal(conv(10, "USD", "CDF", "2026-03-10", 2_000).value, 20_000);
  });
  test("no saved rate: the Finance rate in force on the expense's date — the last one entered on or before it", () => {
    for (const [date, rate, since] of [["2026-03-01", 2_320, "2026-03-01"], ["2026-05-31", 2_320, "2026-03-01"], ["2026-06-01", 2_500, "2026-06-01"], ["2027-01-01", 2_500, "2026-06-01"]] as const) {
      const r = conv(100, "USD", "CDF", date);
      assert.deepEqual([r.source, r.rate, r.financeRateDay, r.value], ["finance-historical", rate, since, 100 * rate], date);
    }
  });
  test("a rate entered after the expense's date is never applied: Missing, with the date, amount and currency", () => {
    const r = conv(60_500, "CDF", "USD", "2026-02-28");
    assert.deepEqual([r.value, r.source, r.rate, r.date, r.originalAmount, r.originalCurrency], [null, "missing", null, "2026-02-28", 60_500, "CDF"]);
    assert.equal(financeRateOn(history, "2026-02-28"), null);
    assert.equal(conv(100, "USD", "CDF", "2026-03-10", null, []).value, null);
  });
  test("an invalid saved rate is not used: it falls back to Finance, or is Missing", () => {
    for (const bad of [0, -5, NaN, Infinity, "", "abc", undefined]) {
      assert.equal(conv(60_500, "CDF", "USD", "2026-03-10", bad).source, "finance-historical", String(bad));
      assert.equal(conv(60_500, "CDF", "USD", "2026-02-01", bad).value, null, String(bad));
    }
  });
  test("decimal arithmetic: half-up to cents, once; sums carry no floating-point residue", () => {
    assert.equal(conv(2.01, "CDF", "USD", "2026-03-10", 2).value, 1.01);
    assert.equal(conv(-60_500, "CDF", "USD").value, -26.08);
    assert.equal(addMoney(0.1, 0.2), 0.3); assert.equal(addMoney(...Array<number>(100).fill(0.01)), 1);
  });
  test("what is missing is totalled per currency, never added across currencies", () => {
    const item = (amount: number, currency: "CDF" | "USD") => ({ kind: "expense" as const, ref: "x", date: "2026-01-01", amount, currency });
    assert.deepEqual(missingTotals([item(5_000, "CDF"), item(7, "USD"), item(1_000, "CDF")]), [{ currency: "CDF", amount: 6_000, count: 2 }, { currency: "USD", amount: 7, count: 1 }]);
  });
  test("branch managers' records: converted at the Finance rate on their date; one with none is set aside, not added", () => {
    const rec = (id: string, date: string, amount: number, currency: "CDF" | "USD") => ({ id, seq: 1, date, categoryId: null, categoryName: "Fuel", amount, currency, notes: "", createdByName: "x" });
    const out = branchExpenseRecordsIn([rec("a", "2026-03-10", 60_500, "CDF"), rec("b", "2026-03-10", 5, "USD"), rec("c", "2026-01-01", 900, "CDF")], "USD", history);
    assert.deepEqual(out.rows.map((r) => [r.id, r.amount, r.currency]), [["a", 26.08, "USD"], ["b", 5, "USD"]]);
    assert.deepEqual(out.missing.map((r) => [r.id, r.amount, r.currency]), [["c", 900, "CDF"]]); assert.equal(out.financeRated, 1);
  });
});

// Dated 1993 so that no other rate in the test database is in force: the two rates below are the whole history for these records.
describe("every category, every view, both currencies (database)", () => {
  let ok = false, skip = "database not reachable";
  const tag = `[test] xcur ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
  const names = ["Operating Expenses", "Transport", "Salaries", "Rent"];
  const cats: { id: string; name: string }[] = [];
  const rateIds: string[] = [];
  const D = (s: string) => new Date(`${s}T00:00:00.000Z`);
  const from = "1993-01-01", to = "1993-12-31";
  const range = { from: D(from), to: D("1994-01-01") };

  before(async () => {
    try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skip = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
    if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) { skip = "not a local test database"; return; }
    for (const [rate, at] of [[2_320, "1993-03-01T10:00:00Z"], [2_500, "1993-06-01T10:00:00Z"]] as const) rateIds.push((await prisma.exchangeRate.create({ data: { rate, effectiveAt: new Date(at), notes: tag } })).id);
    for (const n of names) {
      const c = await prisma.expenseCategory.create({ data: { name: `${tag} ${n}` } });
      cats.push(c);
      for (const [currency, amount] of [["USD", 10], ["CDF", 23_200]] as const) await prisma.expenseOpeningBalance.create({ data: { categoryId: c.id, currency, amount, effectiveDate: D("1993-03-05") } });
      for (const [date, amount, currency, exchangeRate] of [
        ["1993-02-15", 5_000, "CDF", null], ["1993-02-16", 7, "USD", null],        // before any Finance rate
        ["1993-03-10", 60_500, "CDF", null], ["1993-03-11", 100, "USD", null],     // Finance 2,320
        ["1993-06-10", 50_000, "CDF", 2_000], ["1993-06-11", 25_000, "CDF", null], // saved 2,000 · Finance 2,500
      ] as const) await prisma.companyExpense.create({ data: { description: `${tag} ${date}`, categoryId: c.id, status: "approved", currency, amount, date: D(date), exchangeRate, affectsBranchBalance: false } as never });
    }
    ok = true;
  });
  after(async () => {
    if (await noTestDatabase()) return;
    const ids = cats.map((c) => c.id);
    await prisma.companyExpense.deleteMany({ where: { categoryId: { in: ids } } });
    await prisma.expenseOpeningBalance.deleteMany({ where: { categoryId: { in: ids } } });
    await prisma.expenseCategory.deleteMany({ where: { id: { in: ids } } });
    await prisma.exchangeRate.deleteMany({ where: { id: { in: rateIds } } });
    await prisma.$disconnect();
  });

  const snapshot = async () => JSON.stringify([
    await prisma.companyExpense.findMany({ where: { categoryId: { in: cats.map((c) => c.id) } }, orderBy: { id: "asc" } }),
    await prisma.expenseOpeningBalance.findMany({ where: { categoryId: { in: cats.map((c) => c.id) } }, orderBy: { id: "asc" } }),
  ]);
  const expected = {
    USD: { broughtForward: 20, lines: [null, 7, 26.08, 100, 25, 10], running: [20, 27, 53.08, 153.08, 178.08, 188.08], closing: 188.08, missing: { amount: 5_000, currency: "CDF" } },
    CDF: { broughtForward: 46_400, lines: [5_000, null, 60_500, 232_000, 50_000, 25_000], running: [51_400, 51_400, 111_900, 343_900, 393_900, 418_900], closing: 418_900, missing: { amount: 7, currency: "USD" } },
  } as const;

  for (const currency of ["USD", "CDF"] as const) {
    test(`${currency}: in every category the statement, its export, the Reports table, the category balance and the expense list all give the same figures`, async (t) => {
      if (!ok) return t.skip(skip);
      const before = await snapshot(), cash = await getAvailableCash();
      const want = expected[currency];
      const table = await getReportTable("company-expense", { ...range, currency });
      const display = await getExpenseCategoryDisplayBalances();
      for (const c of cats) {
        const { sections, unified, exclusions } = await getExpenseStatementWithNotes({ from, to, categoryId: c.id, currency });
        const [s] = sections;
        assert.equal(s.currency, currency);
        assert.deepEqual([s.broughtForward, s.lines.map((l) => l.expense), s.lines.map((l) => l.balance), s.currentBalance], [want.broughtForward, want.lines, want.running, want.closing], c.name);
        assert.deepEqual(exclusions.unconverted!.items.map((i) => [i.amount, i.currency]), [[want.missing.amount, want.missing.currency]], `${c.name}: the one record with no rate is named`);

        const exp = expenseStatementExport(sections, from, false, unified, exclusions);
        assert.equal(exp.rows.at(-1)!.at(-1), want.closing, `${c.name}: Excel / CSV closing`);
        assert.ok(exp.rows.some((r) => r.join(" ").includes("NOT INCLUDED — missing exchange rate")), `${c.name}: the export says what it left out`);

        assert.doesNotMatch(table.reportingPeriod, /exchange rate|saved rate/i, "the header's Period stays a period, with the rate notes below it");
        assert.match(table.reportingPeriod, /1993/);
        const row = table.rows.filter((r) => r[0] === c.name);
        assert.deepEqual(row.map((r) => [r[2], r[5]]), [[currency, want.closing]], `${c.name}: Reports table`);
        const bal = await getExpenseCategoryBalancesIn(range.from, range.to, currency, { categoryId: c.id });
        assert.deepEqual(bal.rows.map((r) => [r.currency, r.endingBalance, addMoney(r.openingBalance, r.periodActivity)]), [[currency, want.closing, want.closing]], `${c.name}: opening + period = ending`);
        assert.equal(bal.missing.length, 1);
        assert.equal(display.get(c.id)![currency].amount, want.closing, `${c.name}: Manage Categories`);
        assert.equal(display.get(c.id)![currency].notConverted, want.missing.amount);

        const listed = await withReportingAmounts(await getCompanyExpenses({ categoryId: c.id }));
        const openings = currency === "USD" ? 20 : 46_400;
        assert.equal(addMoney(openings, ...listed.map((e) => e.reporting[currency].value ?? 0)), want.closing, `${c.name}: expense list, each record once`);
      }
      assert.equal(await snapshot(), before, "reporting writes nothing: amounts, currencies, dates and saved rates are untouched");
      assert.deepEqual(await getAvailableCash(), cash, "company cash is not moved by a report");
    });
  }

  test("with a later start, earlier expenses move into the brought-forward figure at their own dates' rates and the closing balance is unchanged", async (t) => {
    if (!ok) return t.skip(skip);
    const [s] = await getExpenseStatement({ from: "1993-06-01", to, categoryId: cats[0].id, currency: "USD" });
    assert.deepEqual([s.broughtForward, s.currentBalance], [153.08, 188.08]);
  });

  test("with no currency chosen, CDF and USD stay separate and as recorded", async (t) => {
    if (!ok) return t.skip(skip);
    const rows = await getExpenseCategoryBalances(range.from, range.to, { categoryId: cats[0].id, settlementSubtracts: true, rollForward: true });
    assert.deepEqual(rows.map((r) => [r.currency, r.endingBalance]).sort(), [["CDF", 163_700], ["USD", 117]]);
  });

  test("the audit lists each record with its rate source and writes nothing", async (t) => {
    if (!ok) return t.skip(skip);
    const before = await snapshot();
    const audit = await prisma.$transaction(async (tx) => { await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY"); return buildExpenseRateAudit(tx); });
    const mine = audit.filter((r) => r.category === cats[0].name && r.kind === "Company expense");
    assert.deepEqual(mine.map((r) => [r.originalAmount, r.originalCurrency, r.savedRate, r.financeRate, r.reportingCurrency, r.convertedAmount, r.status]), [
      [5_000, "CDF", null, null, "USD", null, "Missing Rate"], [7, "USD", null, null, "CDF", null, "Missing Rate"],
      [60_500, "CDF", null, 2_320, "USD", 26.08, "Finance Historical Rate"], [100, "USD", null, 2_320, "CDF", 232_000, "Finance Historical Rate"],
      [50_000, "CDF", 2_000, 2_500, "USD", 25, "Saved Rate"], [25_000, "CDF", null, 2_500, "USD", 10, "Finance Historical Rate"],
    ]);
    assert.match(expenseRateAuditCsv(mine).split("\n")[0], /^Expense ID,Reference,Record Type,Date,Category,/);
    assert.equal(expenseRateAuditCsv(mine).trim().split("\n").length, 7);
    assert.equal(await snapshot(), before);
  });
});
