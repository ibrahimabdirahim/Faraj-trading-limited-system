// 2026-11-04 — the General Report's EXPENSES and TRANSPORT rows are the detailed reports' FINAL balances valued at HISTORICAL rates, never the current company rate:
//   Expenses  = USD Ending Balance (as is) + Σ over every CDF movement of (its signed effect ÷ the CDF-per-USD rate stored on THAT expense)
//   Transport = USD Outstanding (as is)    + Σ over every CDF obligation of (its outstanding ÷ the rate stored on its source Declarer Dispatch / purchase)
// A CDF amount with no stored rate (an opening balance, a rate-less expense / dispatch, an Other driver payment) is NOT converted and NOT guessed: it is listed by record.
// Every assertion compares against the detailed report's own output on the same database; temporary current-rate rows prove the current rate is ignored.
// Real local test DB; [test] fixtures removed after.
import { totalsOf, cellAmounts } from "./helpers/transportReport";
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { prisma } from "../lib/db";
import { getGeneralReportExpenses, getGeneralReportUsd, getManagementSummary } from "../lib/managementSummary";
import { getExpenseEndingBalanceBreakdown, getExpenseReportEndingBalances } from "../lib/expenses";
import { getTransportOutstandingHistorical, getTransportReportOutstanding } from "../lib/transport";
import { getDriversOutstandingHistorical } from "../lib/drivers";
import { getReportTable } from "../lib/reports";
import { fmtUsdCell } from "../lib/format";
import { parseReportMoney } from "../lib/reportCellSort";
import { getActiveFinanceRate } from "../lib/rateResolution";
import { financeRateOn, getFinanceRateHistory } from "../lib/expenseCurrency";
import { unconvertedCdfNote } from "../lib/balanceReportTables";
import { noTestDatabase } from "./testDb";

let ready = false, skip = "database not reachable";
const tag = `[test] grfb ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
let categoryId = "", branchA = "", branchB = "", declarerId = "", day = 0;
const dispatchIds: string[] = [];
const D = (s: string) => new Date(`${s}T00:00:00.000Z`);
const RANGE = { from: D("2031-03-01"), to: D("2031-04-01") }; // far-future window: the as-of day is 2031-03-31
const AS_OF = "2031-03-31";
const near = (a: number, b: number, m = "") => assert.ok(Math.abs(a - b) < 0.005, `${m} ${a} vs ${b}`);
// A CURRENT company rate newer than every real one — it must change nothing below.
const setCurrentRate = async (rate: number) => { await prisma.exchangeRate.create({ data: { rate, effectiveAt: new Date(Date.UTC(2099, 0, ++day)), notes: tag } }); };

before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skip = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) { skip = "not a local test database"; return; }
  categoryId = (await prisma.expenseCategory.create({ data: { name: `${tag} cat` } })).id;
  branchA = (await prisma.branch.create({ data: { name: `${tag} A`, type: "branch" } as never })).id;
  branchB = (await prisma.branch.create({ data: { name: `${tag} B`, type: "branch" } as never })).id;
  declarerId = (await prisma.declarer.create({ data: { name: `${tag} decl` } })).id;
  ready = true;
});
after(async () => {
  if (await noTestDatabase()) return;
  await prisma.companyExpense.deleteMany({ where: { description: { startsWith: tag } } });
  await prisma.expenseOpeningBalance.deleteMany({ where: { categoryId } }).catch(() => {});
  await prisma.transport.deleteMany({ where: { transporterName: tag } }).catch(() => {}); // payments cascade
  await prisma.declarerDispatch.deleteMany({ where: { id: { in: dispatchIds } } }).catch(() => {});
  await prisma.exchangeRate.deleteMany({ where: { notes: tag } }).catch(() => {});
  if (declarerId) await prisma.declarer.delete({ where: { id: declarerId } }).catch(() => {});
  if (categoryId) await prisma.expenseCategory.delete({ where: { id: categoryId } }).catch(() => {});
  await prisma.branch.deleteMany({ where: { id: { in: [branchA, branchB].filter(Boolean) } } }).catch(() => {});
  await prisma.$disconnect();
});

type X = { currency: string; amount: number; date: string; rate?: number | null; settlement?: boolean; decrease?: boolean; branchId?: string; status?: string };
const mk = (n: string, o: X) => prisma.companyExpense.create({ data: { description: `${tag} ${n}`, categoryId, status: o.status ?? "approved", currency: o.currency, amount: o.amount, date: D(o.date), branchId: o.branchId ?? null, exchangeRate: o.rate ?? null, affectsBranchBalance: !!o.settlement, balanceEffect: o.decrease ? "decrease" : "increase" } as never });
const opening = (currency: string, amount: number, branchId?: string) => prisma.expenseOpeningBalance.create({ data: { categoryId, currency, amount, branchId: branchId ?? null, effectiveDate: D("2031-01-01") } });
const reportTotal = async () => { // the Expense Report's TOTAL row, "Ending Balance" cell
  const out = { CDF: 0, USD: 0 };
  for (const part of String((await getReportTable("company-expense", { from: RANGE.from, to: RANGE.to })).totals![5]).split(" · ")) { const m = /^(CDF|USD) (-?[\d,.]+)$/.exec(part.trim()); if (m) out[m[1] as "CDF" | "USD"] = Number(m[2].replace(/,/g, "")); }
  return out;
};

describe("General Report → Expenses at each expense's OWN recorded rate", () => {
  test("1/2/3/6/8 expenses created at different rates keep their own; USD is not converted again; openings once; direction kept; reconciles with the Expense Report", async (t) => {
    if (!ready) return t.skip(skip);
    const base = await getGeneralReportExpenses({ range: RANGE });
    await opening("USD", 1_000); await opening("CDF", 560_000); // the opening stores NO rate
    await mk("A-2300", { currency: "CDF", amount: 230_000, date: "2031-03-05", rate: 2_300 });                      // +100
    await mk("B-2450", { currency: "CDF", amount: 245_000, date: "2031-03-06", rate: 2_450 });                      // +100
    await mk("C-settlement", { currency: "CDF", amount: 46_000, date: "2031-03-07", rate: 2_300, settlement: true, branchId: branchA }); // −20
    await mk("D-usd", { currency: "USD", amount: 100, date: "2031-03-08", rate: 2_300 });                           // +100, never ÷ 2,300
    await mk("E-usd-decrease", { currency: "USD", amount: 30, date: "2031-03-09", decrease: true });                // −30
    for (const status of ["draft", "submitted", "rejected", "cancelled"]) await mk(status, { status, currency: "CDF", amount: 9_999_999, date: "2031-03-10", rate: 2_300 });
    await mk("after-asof", { currency: "CDF", amount: 5_000_000, date: "2031-04-01", rate: 2_300 });
    const g = await getGeneralReportExpenses({ range: RANGE });
    const fr = financeRateOn(await getFinanceRateHistory(), "2031-01-01")?.rate;   // an opening balance stores no rate: it is valued at the Finance rate in force on its effective date, else left unconverted
    near(g.usd - base.usd, 1_000 + 100 + 100 + 100 - 20 - 30 + (fr ? 560_000 / fr : 0), "USD equivalent: each CDF at its own rate; openings USD once; the CDF opening via the fallback only");
    assert.equal(g.unconvertedCdf - base.unconvertedCdf, fr ? 0 : 560_000, "no Finance rate → the CDF opening is unconverted and listed");
    assert.equal(g.balance.CDF - base.balance.CDF, 560_000 + 230_000 + 245_000 - 46_000, "the CDF ending balance is still the report's");
    // reconciliation: the report's own TOTAL row, and convertedCdf + unconvertedCdf = ending balance CDF
    const total = await reportTotal(); near(g.balance.CDF, total.CDF, "CDF = report TOTAL"); near(g.balance.USD, total.USD, "USD = report TOTAL");
    const bd = await getExpenseEndingBalanceBreakdown(AS_OF); assert.deepEqual(bd.balance, await getExpenseReportEndingBalances(AS_OF));
    near(bd.convertedCdf + bd.unconvertedCdf, bd.balance.CDF, "CDF reconciles");
  });

  test("4 changing the CURRENT company rate never changes a record that carries its own rate — only the labelled fallback part follows it", async (t) => {
    if (!ready) return t.skip(skip);
    await mk("rate-probe", { currency: "CDF", amount: 230_000, date: "2031-03-12", rate: 2_300 });
    const own = (g: Awaited<ReturnType<typeof getGeneralReportExpenses>>) => g.usd - g.fallback.reduce((a, f) => a + f.usd, 0);
    await setCurrentRate(2_800); const a = await getGeneralReportExpenses({ range: RANGE });
    await setCurrentRate(1_500); const b = await getGeneralReportExpenses({ range: RANGE });
    near(own(b), own(a), "everything with a saved rate is identical at 2,800 and 1,500"); assert.deepEqual(b.balance, a.balance);
    await prisma.companyExpense.updateMany({ where: { description: `${tag} rate-probe` }, data: { exchangeRate: 2_000 } }); // only the record's OWN rate moves its valuation
    near(own(await getGeneralReportExpenses({ range: RANGE })) - own(a), 230_000 / 2_000 - 230_000 / 2_300, "only the expense's own rate counts");
  });

  test("5/7 a CDF expense with no saved rate: valued at the Finance rate in force on ITS date and LABELLED (or, with none on that date, left unconverted and listed); a later rate never moves it", async (t) => {
    if (!ready) return t.skip(skip);
    if (!financeRateOn(await getFinanceRateHistory(), "2031-03-13")) {   // runs only while the database has no Finance rate on or before that day
      const before = await getGeneralReportExpenses({ range: RANGE });
      await mk("no-rate-none", { currency: "CDF", amount: 3_300, date: "2031-03-13", rate: null });
      const after = await getGeneralReportExpenses({ range: RANGE });
      near(after.usd, before.usd, "no rate on its date → excluded from USD"); assert.equal(after.unconvertedCdf - before.unconvertedCdf, 3_300);
      assert.ok(after.missing.some((m) => m.kind === "expense" && m.cdf === 3_300 && /no Finance exchange rate/.test(m.reason)));
    }
    await prisma.exchangeRate.create({ data: { rate: 2_800, effectiveAt: new Date("2031-03-14T08:00:00Z"), notes: tag } });
    const before = await getGeneralReportExpenses({ range: RANGE });
    await mk("no-rate", { currency: "CDF", amount: 70_000, date: "2031-03-14", rate: null });
    const after = await getGeneralReportExpenses({ range: RANGE });
    near(after.usd - before.usd, 70_000 / 2_800, "valued at the rate in force on 14 Mar 2031");
    const f = after.fallback.find((x) => x.cdf === 70_000 && x.kind === "expense"); assert.ok(f, "identified as a fallback, by expense number"); near(f.usd, 25);
    assert.equal(after.unconvertedCdf, before.unconvertedCdf, "nothing unconverted while a rate applies");
    await setCurrentRate(1_234); // dated 2099 — after the expense
    near((await getGeneralReportExpenses({ range: RANGE })).usd, after.usd, "a later rate changes nothing");
  });

  test("8/9 the rendered General Report row, its cell and every export are the same figure; branch scope and zero-USD hold", async (t) => {
    if (!ready) return t.skip(skip);
    const usd = await getGeneralReportUsd(await getManagementSummary(undefined, RANGE), { range: RANGE });
    const row = (await getReportTable("general", { from: RANGE.from, to: RANGE.to })).rows.find((r) => r[0] === "Expenses")![1];
    assert.equal(row, fmtUsdCell(usd.expenses)); near(usd.expenses, (await getGeneralReportExpenses({ range: RANGE })).usd);
    // branch B has CDF activity only → its USD balance is 0 but its CDF is valued at its own rate
    await mk("b-cdf", { currency: "CDF", amount: 460_000, date: "2031-03-15", rate: 2_300, branchId: branchB });
    const onlyB = await getGeneralReportExpenses({ range: RANGE, branchIds: [branchB] });
    assert.equal(onlyB.balance.USD, 0); near(onlyB.usd, 200, "zero USD does not hide the CDF");
    await mk("b-settle", { currency: "CDF", amount: 920_000, date: "2031-03-16", rate: 2_300, settlement: true, branchId: branchB });
    near((await getGeneralReportExpenses({ range: RANGE, branchIds: [branchB] })).usd, -200, "negative stays negative"); // 200 − 400
  });
});

describe("General Report → Transport at the rate stored on each obligation's source", () => {
  const recent = () => { const d = new Date(); d.setUTCDate(d.getUTCDate() - 10); d.setUTCHours(0, 0, 0, 0); return d; };
  const dispatch = async (rate: number | null) => { const d = await prisma.declarerDispatch.create({ data: { declarerId, driverName: tag, date: recent(), status: "approved", locked: true, exchangeRate: rate } as never }); dispatchIds.push(d.id); return d.id; };
  const obligation = (amount: number, currency: string, dispatchId?: string) => prisma.transport.create({ data: { transporterName: tag, amount, currency, date: recent(), dispatchId: dispatchId ?? null } });
  const payment = (transportId: string, amount: number, currency: string, status: string) => prisma.transportPayment.create({ data: { transportId, amount, currency, date: recent(), status } as never });
  const reportTotal = async () => { const o = totalsOf(await getReportTable("transport", {})).outstanding; return { USD: o.USD, CDF: o.CDF }; }; // simplified report (2026-11-19): one Outstanding cell with its currencies

  test("3/5/6/8 each Declarer Dispatch's own rate values its own obligation; payments are not revalued; USD native; reconciles with the All Transport total", async (t) => {
    if (!ready) return t.skip(skip);
    const base = await getTransportOutstandingHistorical();
    const d1 = await dispatch(2_350), d2 = await dispatch(2_400);
    const o1 = await obligation(235_000, "CDF", d1); await obligation(240_000, "CDF", d2);
    await obligation(40, "USD", d1);
    await payment(o1.id, 47_000, "CDF", "approved"); await payment(o1.id, 999_999, "CDF", "pending"); // pending moves nothing
    const h = await getTransportOutstandingHistorical();
    // (235,000 − 47,000) ÷ 2,350 = 80   +   240,000 ÷ 2,400 = 100   +   40 USD native
    near(h.usdEquivalent - base.usdEquivalent, 80 + 100 + 40, "each obligation at ITS OWN dispatch's rate");
    assert.equal(h.unconvertedCdf, base.unconvertedCdf, "nothing here lacks a rate");
    near(h.convertedCdf - base.convertedCdf, 188_000 + 240_000);
    // the report's own totals
    const rep = await reportTotal(), single = await getTransportReportOutstanding();
    // 2026-11-19 owner decision: the Transport Report's Total row is the NET DRIVER OUTSTANDING (the same signed figure as the Drivers List / Dashboard / General Report), no longer the company-wide basis.
    // These fixtures hang on driverless dispatches, so they move the company-wide loaders (h, single) but NOT the report total, which stays equal to the drivers' net.
    const dhNet = await getDriversOutstandingHistorical();
    near(dhNet.outstanding.CDF, rep.CDF, "report Total row = Net Driver Outstanding"); near(dhNet.outstanding.USD, rep.USD, "report Total row = Net Driver Outstanding (USD)");
    near(h.outstanding.CDF, single.CDF, "company-wide loaders agree with each other"); near(h.outstanding.USD, single.USD);
    near(h.convertedCdf + h.unconvertedCdf, h.outstanding.CDF, "CDF reconciles with the report");
    const cell = (await getReportTable("general", {})).rows.find((r) => r[0] === "Transport")![1];
    // 2026-11-05 owner rule: the General Report Transport is the SUM OF THE DRIVERS' balances. These obligations hang on driverless dispatches (no Managed Driver), so they are
    // part of the All Transport total above but are reported SEPARATELY, not added to the General Report.
    const dh = await getDriversOutstandingHistorical();
    assert.equal(cell, fmtUsdCell(-dh.usdEquivalent), "the General Report cell is −(the sum of the drivers' balances): company perspective");
    assert.ok(dh.separate.unassigned.CDF >= 188_000 + 240_000 && dh.separate.unassigned.USD >= 40, "driverless obligations are listed separately, not silently added");
  });

  test("4 changing the current company rate never changes an obligation whose dispatch has a saved rate; that saved rate is the only thing that moves it", async (t) => {
    if (!ready) return t.skip(skip);
    const d = await dispatch(2_000); await obligation(100_000, "CDF", d);
    const own = (h: Awaited<ReturnType<typeof getTransportOutstandingHistorical>>) => h.usdEquivalent - h.fallback.reduce((a, f) => a + f.usd, 0);
    await setCurrentRate(2_900); const a = await getTransportOutstandingHistorical();
    await setCurrentRate(1_100); const b = await getTransportOutstandingHistorical();
    near(own(b), own(a), "identical at 2,900 and 1,100 (only labelled fallbacks follow the active rate)"); assert.deepEqual(b.outstanding, a.outstanding);
    await prisma.declarerDispatch.update({ where: { id: d }, data: { exchangeRate: 2_500 } });
    near(own(await getTransportOutstandingHistorical()) - own(a), 100_000 / 2_500 - 100_000 / 2_000);
  });

  test("7 an obligation whose dispatch has no saved rate (or whose source is gone): active Finance rate, labelled — never silent; with no Finance rate at all, unconverted and listed", async (t) => {
    if (!ready) return t.skip(skip);
    if (!(await getActiveFinanceRate())) {
      const before = await getTransportOutstandingHistorical();
      const dn = await dispatch(null); await obligation(7_700, "CDF", dn);
      const after = await getTransportOutstandingHistorical();
      near(after.usdEquivalent, before.usdEquivalent, "no rate anywhere → excluded"); assert.equal(after.unconvertedCdf - before.unconvertedCdf, 7_700);
      assert.ok(after.missing.some((m) => m.kind === "obligation" && m.cdf === 7_700));
    }
    await setCurrentRate(2_800);
    const before = await getTransportOutstandingHistorical();
    const d = await dispatch(null); await obligation(56_000, "CDF", d);
    await obligation(28_000, "CDF"); // no dispatch, no purchase → source deleted
    const after = await getTransportOutstandingHistorical();
    near(after.usdEquivalent - before.usdEquivalent, 56_000 / 2_800 + 28_000 / 2_800, "both at the active rate 2,800");
    assert.ok(after.fallback.some((f) => f.cdf === 56_000 && /Declarer Dispatch has no saved rate/.test(f.why)) && after.fallback.some((f) => f.cdf === 28_000 && /source was deleted/.test(f.why)), "each is labelled with WHY it fell back");
    assert.equal(after.unconvertedCdf, before.unconvertedCdf);
  });
});

describe("source pins: no second formula, no current rate", () => {
  const src = (p: string) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
  test("the General Report values Expenses / Transport through the historical breakdowns", () => {
    const m = src("lib/managementSummary.ts");
    assert.match(m, /getExpenseEndingBalanceBreakdown\(asOf, scope\.branchIds\)/); assert.match(m, /getTransportPayablePosition\(\)/); // 2026-11-17: the one position built on getDriversOutstandingHistorical (lib/drivers.ts)
    assert.doesNotMatch(m.slice(m.indexOf("export async function getGeneralReportExpenses"), m.indexOf("export async function getGeneralReportUsd")), /getCurrentExchangeRate/, "Expenses never read the current rate");
    const e = src("lib/expenses.ts"), seg = e.slice(e.indexOf("export async function getExpenseEndingBalanceBreakdown"));
    assert.doesNotMatch(seg.slice(0, seg.indexOf("\n}\n")), /getCurrentExchangeRate|ExchangeRate\b/, "the breakdown never reads the current rate");
    assert.match(e, /effectOf = [^\n]*expenseReportEffect\(e\)/, "one direction rule shared with the Expense Report");
    const tr = src("lib/transport.ts"), tseg = tr.slice(tr.indexOf("export async function getTransportOutstandingHistorical"));
    assert.doesNotMatch(tseg.slice(0, tseg.indexOf("\n}\n")), /getCurrentExchangeRate/, "Transport never reads the current rate");
    assert.match(tr, /sourceExchangeRate: t\.dispatch \? t\.dispatch\.exchangeRate : t\.purchase \? t\.purchase\.exchangeRate : null/);
    for (const r of ["csv", "excel", "pdf", "json"]) assert.match(src(`app/api/reports/[type]/${r}/route.ts`), /getReportTable/, `${r} export reads the same table`);
  });
  test("parseReportMoney reads the General Report cells back unchanged", () => { for (const n of [-2247.57, 22.65, 0]) near(parseReportMoney(fmtUsdCell(n))!, n); });
});

describe("2026-11-04 — no banner; every row is its detailed report's total; Variance adds up; missing rates live in the detailed reports", () => {
  const src = (p: string) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
  const cellOf = async (label: string, filters: object = {}) => (await getReportTable("general", filters as never)).rows.find((r) => r[0] === label)![1];

  test("the red CDF banner is gone from the screen and from every export (no caption, no note, no 'CDF amounts not included' text)", async (t) => {
    const dash = src("components/reports/ManagementDashboard.tsx");
    assert.doesNotMatch(dash, /missingRateNote|unconvertedEntries|role="alert"|CDF amounts not included/);
    const rep = src("lib/reports.ts");
    const gt = rep.slice(rep.indexOf("async function generalTable"), rep.indexOf("async function dailyTable")); assert.doesNotMatch(gt, /tableCaption|rateNote/); assert.equal((gt.match(/notes:/g) ?? []).length, 1, "2026-11-19: the Management USD Exposure notes are gone — the ONLY note is the selected-period basis sentence (live vs period rows), present only when a period is selected"); assert.match(gt, /generalReportBasisNote\(/); assert.doesNotMatch(gt, /managementExposureLines/);
    if (!ready) return t.skip(skip);
    const table = await getReportTable("general", {});
    assert.equal(table.tableCaption, undefined); assert.equal(table.notes?.length, 1, "the ONLY note is the 2026-11-19 reporting-basis sentence"); assert.match(table.notes![0], /^Reporting basis: /);
    assert.doesNotMatch(JSON.stringify({ ...table, notes: undefined }), /CDF amounts not included|exchange rate/i); assert.doesNotMatch(JSON.stringify(table), /CDF amounts not included/);
  });

  test("1-5 Suppliers / Branches / Customers / Declarers = their detailed report's Total USD; Expenses / Transport = their historical valuations", async (t) => {
    if (!ready) return t.skip(skip);
    const usd = await getGeneralReportUsd(await getManagementSummary());
    for (const [slug, value] of [["outstanding-balance", usd.suppliers], ["branch-settlement", usd.branches], ["customer-balance", usd.customers], ["declarer-balance", usd.declarers]] as const) {
      const d = await getReportTable(slug, {}); near(value, parseReportMoney(d.totals![d.columns.findIndex((c) => c.includes("USD"))])!, slug);
    }
    near(usd.expenses, (await getGeneralReportExpenses({})).usd); near(usd.transport, -(await getDriversOutstandingHistorical()).usdEquivalent);
  });

  test("6 changing the current company rate changes none of the party rows (Suppliers / Branches / Customers / Declarers — stored per-transaction rates); Expenses / Transport move only by their labelled fallback", async (t) => {
    if (!ready) return t.skip(skip);
    const rows = ["Suppliers", "Branches", "Customers", "Declarers"];
    await setCurrentRate(2_100); const a = await Promise.all(rows.map((r) => cellOf(r)));
    await setCurrentRate(3_300); const b = await Promise.all(rows.map((r) => cellOf(r)));
    assert.deepEqual(b, a);
  });

  test("7/8 no NaN or undefined anywhere; Variance equals the sum of the displayed rows, to the cent, on the table every export reads", async (t) => {
    if (!ready) return t.skip(skip);
    for (const rate of [null, 2_300]) {
      if (rate) await setCurrentRate(rate);
      const table = await getReportTable("general", {});
      assert.doesNotMatch(JSON.stringify(table), /NaN|undefined/);
      const shown = table.rows.map((r) => parseReportMoney(r[1])!);
      near(parseReportMoney(table.totals![1])!, Math.round(shown.reduce((a, v) => a + v, 0) * 100) / 100, "Variance = Σ displayed rows");
    }
  });

  test("the missing-rate information lives in the detailed reports (Transport, Expenses, balance reports), not on the General Report", async (t) => {
    assert.equal(unconvertedCdfNote([{ name: "A", unconvertedCdf: 0 }]), "");
    // 2026-11-19: the party report itself carries the conversion information — the ≈ estimate at the Finance rate, or NOT CONVERTED when there is none
    assert.match(unconvertedCdfNote([{ name: "Customer X", unconvertedCdf: 34_000 }], 2_350), /^ — CDF with no stored exchange rate .*Customer X 34,000 FC — estimate: 34,000 FC ≈ \$14\.47 at the active Finance exchange rate 2,350 FC per \$1/);
    assert.match(unconvertedCdfNote([{ name: "Customer X", unconvertedCdf: 34_000 }]), /^ — CDF with no stored exchange rate .*Customer X 34,000 FC — NOT CONVERTED: no active Finance exchange rate/);
    if (!ready) return t.skip(skip);
    const dId = (await prisma.declarerDispatch.create({ data: { declarerId, driverName: tag, date: new Date(), status: "approved", locked: true, exchangeRate: null } as never })).id; dispatchIds.push(dId);
    await prisma.transport.create({ data: { transporterName: tag, amount: 9_100, currency: "CDF", date: new Date(), dispatchId: dId } });
    const tr = await getReportTable("transport", {});
    // 2026-11-19: the simplified report carries no valuation note; the unvalued CDF stays in its own row and in the CDF figures (its USD valuation / fallback is the General Report's and the Dashboard's concern)
    assert.equal(tr.notes, undefined);
    assert.ok(tr.rows.some((r) => r[3] === tag && cellAmounts(r[4]).CDF >= 9_100), "the full CDF stays in the report row");
    await mk("note-no-rate", { currency: "CDF", amount: 4_200, date: "2031-03-20", rate: null });
    const ex = await getReportTable("company-expense", { from: RANGE.from, to: RANGE.to });
    assert.match(ex.subtitle!, /Valued at the Finance rate in force on their date \(no saved rate\)|Missing exchange rate \(kept in CDF, excluded from USD\)/);
  });

  test("9 screen, PDF, Excel, CSV and print read the SAME General Report table (one builder, one set of strings)", () => {
    for (const r of ["csv", "excel", "pdf", "json"]) assert.match(src(`app/api/reports/[type]/${r}/route.ts`), /getReportTable/);
    assert.match(src("components/reports/ManagementDashboard.tsx"), /fmtUsdCell\(r\.value\)/);
  });
});
