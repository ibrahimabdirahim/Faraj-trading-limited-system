// 2026-11-05 — the General Report is a summary of the detailed reports' FINAL outstanding balances: every row equals its detailed report's total (same functions, same definitions), Cash follows
// the agreed native-USD rule, stock valuations are untouched, a PENDING record never moves an approved outstanding balance, and Variance is the sum of the rows as displayed.
// Real local test DB; [test] fixtures removed after.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../lib/db";
import { getReportTable } from "../lib/reports";
import { getGeneralReportUsd, getManagementSummary, getGeneralReportExpenses } from "../lib/managementSummary";
import { getTransportOutstandingHistorical } from "../lib/transport";
import { getCashHistorical } from "../lib/metrics";
import { parseReportMoney } from "../lib/reportCellSort";
import { fmtUsdCell } from "../lib/format";

let ready = false, skip = "database not reachable";
const tag = `[test] gre ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
let branchId = "", customerId = "", supplierId = "", categoryId = "", declarerId = "";
const near = (a: number, b: number, m = "") => assert.ok(Math.abs(a - b) < 0.005, `${m} ${a} vs ${b}`);
const cell = async (label: string) => (await getReportTable("general", {})).rows.find((r) => r[0] === label)![1] as string;
const usdCol = (t: Awaited<ReturnType<typeof getReportTable>>) => parseReportMoney(t.totals![t.columns.findIndex((c) => c.includes("USD"))])!;

before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skip = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) { skip = "not a local test database"; return; }
  branchId = (await prisma.branch.create({ data: { name: `${tag} B`, type: "branch" } as never })).id;
  customerId = (await prisma.customer.create({ data: { name: `${tag} cust` } })).id;
  supplierId = (await prisma.supplier.create({ data: { name: `${tag} sup` } })).id;
  declarerId = (await prisma.declarer.create({ data: { name: `${tag} decl` } })).id;
  categoryId = (await prisma.expenseCategory.create({ data: { name: `${tag} cat` } })).id;
  ready = true;
});
after(async () => {
  await prisma.customerPayment.deleteMany({ where: { customerId } }).catch(() => {}); await prisma.customer.deleteMany({ where: { id: customerId } }).catch(() => {});
  await prisma.branchPayment.deleteMany({ where: { branchId } }).catch(() => {}); await prisma.dailyReport.deleteMany({ where: { branchId } }).catch(() => {});
  await prisma.supplierPayment.deleteMany({ where: { supplierId } }).catch(() => {}); await prisma.supplier.deleteMany({ where: { id: supplierId } }).catch(() => {});
  await prisma.declarerPayment.deleteMany({ where: { declarerId } }).catch(() => {}); await prisma.declarer.deleteMany({ where: { id: declarerId } }).catch(() => {});
  await prisma.companyExpense.deleteMany({ where: { categoryId } }).catch(() => {}); await prisma.expenseCategory.deleteMany({ where: { id: categoryId } }).catch(() => {});
  await prisma.branch.deleteMany({ where: { id: branchId } }).catch(() => {});
  await prisma.$disconnect();
});

describe("General Report row = the detailed report's final outstanding balance", () => {
  test("Suppliers / Branches / Customers / Declarers equal their detailed reports' Total USD; Expenses and Transport equal their historical valuations; Cash is the native USD balance", async (t) => {
    if (!ready) return t.skip(skip);
    const usd = await getGeneralReportUsd(await getManagementSummary());
    for (const [slug, v] of [["outstanding-balance", usd.suppliers], ["branch-settlement", usd.branches], ["customer-balance", usd.customers], ["declarer-balance", usd.declarers]] as const) near(v, usdCol(await getReportTable(slug, {})), slug);
    near(usd.expenses, (await getGeneralReportExpenses({})).usd, "expenses"); near(usd.transport, (await getTransportOutstandingHistorical()).usdEquivalent, "transport");
    const c = await getCashHistorical(), cashReport = await getReportTable("cash", {});
    near(Number(cashReport.totals![6]), c.balance.usd, "Cash Report USD balance"); near(Number(cashReport.totals![7]), c.balance.cdf, "Cash Report CDF balance");
    if (c.missing.length > 0) near(usd.cash, Number(cashReport.totals![6]), "General Cash = native USD while any CDF is unvalued");
    // every displayed cell is the same figure the engine computed (rounded to the cent)
    for (const [label, v] of [["Suppliers", usd.suppliers], ["Branches", usd.branches], ["Customers", usd.customers], ["Declarers", usd.declarers], ["Expenses", usd.expenses], ["Cash", usd.cash], ["Transport", usd.transport], ["Central Stock", usd.centralStock], ["Declarer Stock", usd.declarerStock]] as const) assert.equal(await cell(label), fmtUsdCell(v), label);
  });

  test("Variance = the sum of the displayed rows (to the cent); no hidden totals; no NaN", async (t) => {
    if (!ready) return t.skip(skip);
    const table = await getReportTable("general", {});
    assert.doesNotMatch(JSON.stringify(table), /NaN|undefined/);
    near(parseReportMoney(table.totals![1])!, Math.round(table.rows.reduce((a, r) => a + parseReportMoney(r[1])!, 0) * 100) / 100, "Variance");
    assert.equal(table.rows.length, 9, "nine rows, nothing hidden");
  });

  test("a PENDING record never moves an approved outstanding balance: pending customer payment, branch payment, supplier payment, declarer payment and expense leave every row unchanged", async (t) => {
    if (!ready) return t.skip(skip);
    const before = await Promise.all(["Suppliers", "Branches", "Customers", "Declarers", "Expenses", "Cash", "Transport", "Central Stock", "Declarer Stock"].map(cell));
    const d = new Date(); d.setUTCDate(d.getUTCDate() - 1); d.setUTCHours(0, 0, 0, 0);
    await prisma.customerPayment.create({ data: { customerId, date: d, amountCdf: 987_654, amountUsd: 321, exchangeRate: 2_300, status: "pending", branchId } as never });
    await prisma.branchPayment.create({ data: { branchId, date: d, amountCdf: 876_543, amountUsd: 210, exchangeRate: 2_300, status: "pending", settlementDirection: "both", flowDirection: "branch_to_us" } as never });
    await prisma.supplierPayment.create({ data: { supplierId, date: d, amountCdf: 765_432, amountUsd: 109, exchangeRate: 2_300, status: "pending" } as never });
    await prisma.declarerPayment.create({ data: { declarerId, date: d, amountCdf: 654_321, amountUsd: 98, exchangeRate: 2_300, status: "pending" } as never });
    await prisma.companyExpense.create({ data: { categoryId, description: `${tag} pending`, status: "submitted", currency: "USD", amount: 12_345, date: d, exchangeRate: 2_300, affectsBranchBalance: false } as never });
    const after = await Promise.all(["Suppliers", "Branches", "Customers", "Declarers", "Expenses", "Cash", "Transport", "Central Stock", "Declarer Stock"].map(cell));
    assert.deepEqual(after, before, "approved outstanding balances are untouched by pending records");
  });
});

describe("View → General Report: the detailed reports state the USD figure the front page shows", () => {
  test("the Expenses and Transport reports carry the General Report's USD equivalent in their heading (screen, print, PDF, Excel) and as a CSV note — and it is the same number", async (t) => {
    if (!ready) return t.skip(skip);
    const exp = await getReportTable("company-expense", {}), tr = await getReportTable("transport", {});
    const expCell = await cell("Expenses"), trCell = await cell("Transport");
    assert.ok(exp.subtitle!.includes(`as on the Faraj General Report: ${expCell}`), `Expenses heading ${exp.subtitle}`);
    assert.ok(tr.subtitle!.includes(`as on the Faraj General Report: ${trCell}`), `Transport heading ${tr.subtitle}`);
    assert.ok(exp.notes?.[0]?.includes(expCell) && tr.notes?.[0]?.includes(trCell), "the CSV (no heading) carries the same line as a Note row");
  });

  test("independent recomputation from the raw rows (no valuation helper) equals both General Report cells", async (t) => {
    if (!ready) return t.skip(skip);
    const fin = (await prisma.exchangeRate.findFirst({ orderBy: { effectiveAt: "desc" } }))?.rate ?? null;
    // Expenses: openings + approved expenses, settlement / Decrease subtract; each CDF at its own saved rate, else the active Finance rate, else left out
    let exp = 0;
    for (const o of await prisma.expenseOpeningBalance.findMany()) exp += o.currency === "USD" ? o.amount : fin ? o.amount / fin : 0;
    for (const e of await prisma.companyExpense.findMany({ where: { status: "approved" } })) {
      const eff = e.affectsBranchBalance || e.balanceEffect === "decrease" ? -e.amount : e.amount;
      exp += e.currency === "USD" ? eff : (e.exchangeRate && e.exchangeRate > 0 ? eff / e.exchangeRate : fin ? eff / fin : 0);
    }
    // Transport: obligations of approved sources minus approved payments, + company opening, − approved Other payments; each CDF obligation at its source dispatch / purchase rate, else the Finance rate
    let trn = 0;
    for (const o of await prisma.transportOpeningBalance.findMany()) trn += o.currency === "USD" ? o.amount : fin ? o.amount / fin : 0;
    for (const x of await prisma.transport.findMany({ where: { OR: [{ dispatchId: null }, { dispatch: { status: "approved" } }]}, include: { payments: true, dispatch: { select: { exchangeRate: true } }, purchase: { select: { exchangeRate: true } } } })) {
      const out = x.amount - x.payments.filter((p) => p.status === "approved").reduce((a, p) => a + p.amount, 0);
      const sr = x.dispatch ? x.dispatch.exchangeRate : x.purchase ? x.purchase.exchangeRate : null;
      trn += x.currency === "USD" ? out : (sr && sr > 0 ? out / sr : fin ? out / fin : 0);
    }
    for (const d of await prisma.driverPayment.findMany({ where: { status: "approved" } })) trn -= d.currency === "USD" ? d.amount : fin ? d.amount / fin : 0;
    const eng = await getGeneralReportUsd(await getManagementSummary());
    near(eng.expenses, exp, "General Report Expenses = the raw-row recomputation"); near(eng.transport, trn, "General Report Transport = the raw-row recomputation");
    assert.equal(await cell("Expenses"), fmtUsdCell(exp)); assert.equal(await cell("Transport"), fmtUsdCell(trn));
  });
});
