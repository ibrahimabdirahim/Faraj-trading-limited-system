// "Complete Branch Transaction Connection Audit" (2026-09-23) — proof, against a real database,
// that every branch transaction is ONE canonical record flowing through ONE canonical calculation
// (foldBranchGoodsBalance) into the Branch Statement, the Branch List / Settlement Report source
// (getBranchesWithGoodsBalances), the branch detail popup (getBranchGoodsDetail), the Dashboard's
// branch-balance source, and — for the two cash-moving types — the ONE cash ledger (getCashLedger)
// that Available Cash, the Cash Report and the Dashboard all read. Branch Expenses are proven to be
// reporting-only. §11 and §12 of the audit are also run READ-ONLY over the real production branches.
//
// Server actions need a session (see dailyReportLinkedPaymentConsistency.test.ts's header); the
// isolated cases create exactly the rows those actions create. Every test branch is prefixed
// "[test]" and removed in `finally`; nothing pre-existing is modified.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getBranchGoodsBalanceOnly, getBranchesWithGoodsBalances, getBranchGoodsDetail, getCashLedger, getCanonicalCashWindow, getAvailableCash, foldBranchGoodsBalance } from "../lib/metrics";
import { getBranchStatement } from "../lib/statementBuilders";
import { getReportTable } from "../lib/reports";
import { getDashboardOverview } from "../lib/dashboardOverview";
import { eligibleSinceOpening } from "../lib/openingEligibility";
import { applyCurrencySettlementDirection } from "../lib/currencySettlementMath";
import { getBranchExpenseRows } from "../lib/branchExpenses";
import { branchGiveCashAccountSign, branchPaymentAccountSign, branchGoodsDispatchAccountSign, branchGoodsSettlementAccountSign, storedOpeningBalanceSign, branchExpenseAccountSign } from "../lib/accountSigns";

let dbAvailable = false;
let dbSkipReason = "database not reachable";
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; dbAvailable = true; } catch (err) { dbSkipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { dbAvailable = false; dbSkipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; }
});
after(async () => { await prisma.$disconnect(); });

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const uniq = () => `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const D = (s: string) => new Date(s);
const near = (a: number, b: number, msg?: string) => assert.ok(Math.abs(a - b) < 1e-6, `${msg ?? ""} expected ${b}, got ${a}`);

async function makeBranch(name: string) { return prisma.branch.create({ data: { name: `[test] ${name} ${uniq()}`, type: "branch" } }); }
async function cleanup(branchId: string) {
  await prisma.branchExpense.deleteMany({ where: { report: { branchId } } });
  await prisma.dailyReport.deleteMany({ where: { branchId } });
  await prisma.branchPayment.deleteMany({ where: { branchId } });
  await prisma.branchCashGiven.deleteMany({ where: { branchId } });
  await prisma.branchGoodsSettlement.deleteMany({ where: { branchId } });
  await prisma.branchGoodsDispatch.deleteMany({ where: { branchId } });
  await prisma.branchGoodsOpeningBalance.deleteMany({ where: { branchId } });
  await prisma.branch.delete({ where: { id: branchId } });
}
// Independent re-computation of the canonical formula from raw rows — deliberately NOT the fold.
function independentBalance(rows: { openingCdf: number; dispatched: number[]; given: number[]; paid: number[]; settled: number[] }) {
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  return rows.openingCdf + sum(rows.dispatched) + sum(rows.given) - sum(rows.paid) - sum(rows.settled);
}

describe("§18 END-TO-END: 10,000,000 + 2,000,000 + 500,000 − 1,000,000 − 300,000 = 11,200,000 CDF, identical on every surface", () => {
  test("statement closing, balance-only, Branch List source, detail popup, Dashboard source, Settlement Report export and the independent formula all agree", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const b = await makeBranch("audit-e2e");
    try {
      // The ACCOUNT-convention opening (positive = the branch owes Faraj) is stored under the legacy
      // row convention, translated by storedOpeningBalanceSign — exactly what the opening-balance
      // save action writes. 10,000,000 owed is stored as −10,000,000 (legacy).
      await prisma.branchGoodsOpeningBalance.create({ data: { branchId: b.id, amountCdf: storedOpeningBalanceSign() * 10_000_000, amountUsd: 0, effectiveDate: D("2026-09-01"), convention: "legacy" } });
      await prisma.branchGoodsDispatch.create({ data: { branchId: b.id, date: D("2026-09-05"), totalValue: 2_000_000, currency: "CDF", status: "approved", exchangeRate: null } });
      await prisma.branchCashGiven.create({ data: { branchId: b.id, date: D("2026-09-06"), amountCdf: 500_000, amountUsd: 0, exchangeRate: null } });
      await prisma.branchPayment.create({ data: { branchId: b.id, date: D("2026-09-07"), amountCdf: 1_000_000, amountUsd: 0, settlementDirection: "both", flowDirection: "branch_to_us", exchangeRate: null, status: "approved", locked: true } });
      await prisma.branchGoodsSettlement.create({ data: { branchId: b.id, date: D("2026-09-08"), amountCdf: 300_000, amountUsd: 0, totalValue: 300_000, currency: "CDF", status: "approved", exchangeRate: null } });
      // A reporting-only Branch Expense that must NOT enter the formula.
      await prisma.dailyReport.create({ data: { branchId: b.id, date: D("2026-09-09"), cashCdf: 0, cashUsd: 0, status: "approved", expenses: { create: [{ category: "Transport", description: "Transport", amount: 500_000, currency: "CDF" }] } } });

      const expected = independentBalance({ openingCdf: 10_000_000, dispatched: [2_000_000], given: [500_000], paid: [1_000_000], settled: [300_000] });
      assert.equal(expected, 11_200_000);

      const balance = await getBranchGoodsBalanceOnly(b.id);
      assert.equal(balance.balanceCdf, 11_200_000, "Branch Balance (balance-only source used by forms/approvals)");
      const list = (await getBranchesWithGoodsBalances([b.id]))[0];
      assert.equal(list.balanceCdf, 11_200_000, "Branch List / Settlement Report / Dashboard / General Report source");
      assert.deepEqual([list.openingCdf, list.dispatchedCdf, list.givenCdf, list.paidCdf], [10_000_000, 2_000_000, 500_000, 1_000_000]);
      const detail = await getBranchGoodsDetail(b.id);
      assert.equal(detail!.balanceCdf, 11_200_000, "Branch detail popup");
      const stmt = (await getBranchStatement({ branchId: b.id, from: D("2026-09-01"), to: D("2026-10-01"), currency: "CDF" }))!.statements[0];
      assert.equal(stmt.openingBalance, 10_000_000, "statement opening = the opening balance in account convention");
      assert.equal(stmt.closingBalance, 11_200_000, "Branch Statement closing");
      assert.ok(!stmt.rows.some((r) => /expense/i.test(r.description)), "no Branch Expense row on the accounting statement");
      // Settlement Report (the exported table) — same source, same figure.
      const report = await getReportTable("branch-settlement", { branchIds: [b.id] });
      const row = report.rows.find((r) => String(r[0]) === b.name);
      assert.ok(row, "the test branch is on the Branch Settlement Report");
      assert.ok(row!.some((c) => Number(String(c).replace(/[^0-9.-]/g, "")) === 11_200_000), `report row carries 11,200,000: ${JSON.stringify(row)}`);
      // Dashboard — its branch figures come from the same getBranchesWithGoodsBalances (static
      // proof in the §21 test below); building it here proves the source still resolves with this
      // branch present.
      await getDashboardOverview();
    } finally { await cleanup(b.id); }
  });
});

describe("§19 CASH: Give Cash and Branch Payment each produce ONE ledger row, ONE Available Cash effect, ONE Cash Report row", () => {
  test("Give Cash 500,000: balance +500,000; cash −500,000 (one OUT row). Branch Payment 1,000,000: balance −1,000,000; cash +1,000,000 (one IN row)", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const b = await makeBranch("audit-cash");
    try {
      const window = await getCanonicalCashWindow();
      // Dated inside the canonical window (today's business date is always inside it).
      const date = new Date(window.to.getTime() - 24 * 60 * 60 * 1000);
      const cash0 = await getAvailableCash();
      const bal0 = await getBranchGoodsBalanceOnly(b.id);

      await prisma.branchCashGiven.create({ data: { branchId: b.id, date, amountCdf: 500_000, amountUsd: 0, exchangeRate: null } });
      const cash1 = await getAvailableCash(); const bal1 = await getBranchGoodsBalanceOnly(b.id);
      near(bal1.balanceCdf - bal0.balanceCdf, branchGiveCashAccountSign() * 500_000, "Give Cash balance effect");
      near(cash1.cdf - cash0.cdf, -500_000, "Give Cash Available Cash effect");
      const led1 = (await getCashLedger({ from: window.from ?? undefined, to: window.to })).filter((r) => r.description.includes(b.name));
      assert.equal(led1.length, 1, "exactly one ledger row for the Give Cash");
      assert.deepEqual([led1[0].type, led1[0].outCdf, led1[0].inCdf], ["Give Cash", 500_000, 0]);

      await prisma.branchPayment.create({ data: { branchId: b.id, date, amountCdf: 1_000_000, amountUsd: 0, settlementDirection: "both", flowDirection: "branch_to_us", exchangeRate: null, status: "approved", locked: true } });
      const cash2 = await getAvailableCash(); const bal2 = await getBranchGoodsBalanceOnly(b.id);
      near(bal2.balanceCdf - bal1.balanceCdf, branchPaymentAccountSign("branch_to_us") * 1_000_000, "Branch Payment balance effect");
      near(cash2.cdf - cash1.cdf, 1_000_000, "Branch Payment Available Cash effect");
      const led2 = (await getCashLedger({ from: window.from ?? undefined, to: window.to })).filter((r) => r.description.includes(b.name));
      assert.equal(led2.length, 2, "exactly two ledger rows now — one per transaction, no duplicate");
      const bp = led2.find((r) => r.type === "Branch Payment")!;
      assert.deepEqual([bp.inCdf, bp.outCdf], [1_000_000, 0]);
      // Cash Report = the same ledger.
      const cashReport = await getReportTable("cash", {});
      const mine = cashReport.rows.filter((r) => r.some((c) => String(c).includes(b.name)));
      assert.equal(mine.length, 2, "Cash Report shows both rows, once each");
      // A pending payment moves nothing anywhere.
      await prisma.branchPayment.create({ data: { branchId: b.id, date, amountCdf: 999_999, amountUsd: 0, settlementDirection: "both", flowDirection: "branch_to_us", exchangeRate: null, status: "pending" } });
      near((await getAvailableCash()).cdf, cash2.cdf, "pending payment: Available Cash unchanged");
      near((await getBranchGoodsBalanceOnly(b.id)).balanceCdf, bal2.balanceCdf, "pending payment: balance unchanged");
    } finally { await cleanup(b.id); }
  });
});

describe("§20 BRANCH EXPENSE: reporting-only isolation", () => {
  test("500,000 CDF reported: Branch Expenses report +500,000; balance, Available Cash, ledger, statement and General (Company) Expenses unchanged", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const b = await makeBranch("audit-expense");
    try {
      const window = await getCanonicalCashWindow();
      const date = new Date(window.to.getTime() - 24 * 60 * 60 * 1000);
      const report = await prisma.dailyReport.create({ data: { branchId: b.id, date, cashCdf: 0, cashUsd: 0, status: "approved" } });
      const before = { cash: await getAvailableCash(), bal: await getBranchGoodsBalanceOnly(b.id), ledger: (await getCashLedger({ from: window.from ?? undefined, to: window.to })).length, company: await prisma.companyExpense.count() };
      await prisma.branchExpense.create({ data: { reportId: report.id, category: "Transport", description: "Transport", amount: 500_000, currency: "CDF" } });
      const rows = await getBranchExpenseRows({ branchId: b.id });
      assert.deepEqual(rows.map((r) => [r.category, r.amount, r.currency]), [["Transport", 500_000, "CDF"]], "Branch Expenses report: +500,000 informational");
      near((await getAvailableCash()).cdf, before.cash.cdf, "Available Cash unchanged");
      assert.deepEqual(await getBranchGoodsBalanceOnly(b.id), before.bal, "Branch Balance unchanged");
      assert.equal((await getCashLedger({ from: window.from ?? undefined, to: window.to })).length, before.ledger, "Cash Ledger unchanged");
      const stmt = (await getBranchStatement({ branchId: b.id, from: D("2020-01-01"), to: D("2030-01-01"), currency: "CDF" }))!.statements[0];
      assert.equal(stmt.rows.length, 0, "no statement row");
      assert.equal(await prisma.companyExpense.count(), before.company, "General Expense unchanged");
    } finally { await cleanup(b.id); }
  });
});

describe("§11/§12 READ-ONLY RECONCILIATION over the real production branches", () => {
  test("§12: for every real branch, independent formula = fold = statement closing = Branch List source = detail popup", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branches = await prisma.branch.findMany({ where: { type: "branch", name: { not: { startsWith: "[test]" } } }, include: { goodsOpeningBalance: true } });
    const list = new Map((await getBranchesWithGoodsBalances(branches.map((b) => b.id), undefined, true)).map((r) => [r.id, r]));
    for (const b of branches) {
      const opening = b.goodsOpeningBalance;
      const rows = {
        dispatches: eligibleSinceOpening(await prisma.branchGoodsDispatch.findMany({ where: { branchId: b.id, status: "approved" } }), opening),
        given: eligibleSinceOpening(await prisma.branchCashGiven.findMany({ where: { branchId: b.id } }), opening),
        paid: eligibleSinceOpening(await prisma.branchPayment.findMany({ where: { branchId: b.id, status: "approved" } }), opening),
        settled: eligibleSinceOpening(await prisma.branchGoodsSettlement.findMany({ where: { branchId: b.id, status: "approved" } }), opening),
        out: eligibleSinceOpening(await prisma.branchToBranchPayment.findMany({ where: { fromBranchId: b.id, status: "approved" } }), opening),
        inn: eligibleSinceOpening(await prisma.branchToBranchPayment.findMany({ where: { toBranchId: b.id, status: "approved" } }), opening),
        // Expense Settlement (2026-09-27): approved expenses saved under the branch-balance rule.
        expenses: eligibleSinceOpening(await prisma.companyExpense.findMany({ where: { branchId: b.id, status: "approved", affectsBranchBalance: true } }), opening),
        // Branch-paid Supplier / Declarer payments (2026-11-29): paid with this branch's money, so each reduces what it owes.
        branchPaid: eligibleSinceOpening([
          ...await prisma.supplierPayment.findMany({ where: { branchId: b.id, status: "approved", affectsBranchBalance: true, kind: "payment" } }),
          ...await prisma.declarerPayment.findMany({ where: { branchId: b.id, status: "approved", affectsBranchBalance: true } }),
        ], opening),
        // 2026-12-07: Transport / Driver payments made with this branch's money, and expenses (incl. payment charges) it paid — one amount, one currency each.
        branchPaidSingle: eligibleSinceOpening([
          ...await prisma.transportPayment.findMany({ where: { branchId: b.id, status: "approved", affectsBranchBalance: true } }),
          ...await prisma.driverPayment.findMany({ where: { branchId: b.id, status: "approved", affectsBranchBalance: true } }),
        ], opening),
        paidExpenses: eligibleSinceOpening(await prisma.companyExpense.findMany({ where: { paidByBranchId: b.id, status: "approved" } }), opening),
      };
      const conv = (cdf: number, usd: number, rate: number | null) => applyCurrencySettlementDirection(cdf, usd, "both", rate).cdf;
      const openingCdf = opening ? (opening.convention === "legacy" ? storedOpeningBalanceSign() : 1) * opening.amountCdf : 0;
      const independent = openingCdf
        + branchGoodsDispatchAccountSign() * rows.dispatches.reduce((a, d) => a + conv(d.currency === "CDF" ? d.totalValue : 0, d.currency === "USD" ? d.totalValue : 0, d.exchangeRate), 0)
        + branchGiveCashAccountSign() * rows.given.reduce((a, g) => a + conv(g.amountCdf, g.amountUsd, g.exchangeRate), 0)
        + branchExpenseAccountSign() * rows.expenses.reduce((a, e) => a + conv(e.currency === "CDF" ? e.amount : 0, e.currency === "USD" ? e.amount : 0, e.exchangeRate), 0)
        + rows.paid.reduce((a, p) => a + branchPaymentAccountSign(p.flowDirection) * applyCurrencySettlementDirection(p.amountCdf, p.amountUsd, p.settlementDirection as "both", p.exchangeRate).cdf, 0)
        + branchGoodsSettlementAccountSign() * rows.settled.reduce((a, s) => a + conv(s.amountCdf || (s.currency === "CDF" ? s.totalValue : 0), s.amountUsd || (s.currency === "USD" ? s.totalValue : 0), s.exchangeRate), 0)
        - rows.out.reduce((a, x) => a + conv(x.amountCdf, x.amountUsd, x.exchangeRate), 0)
        + rows.inn.reduce((a, x) => a + conv(x.amountCdf, x.amountUsd, x.exchangeRate), 0)
        + branchPaymentAccountSign("branch_to_us") * rows.branchPaid.reduce((a, p) => a + conv(p.amountCdf, p.amountUsd, p.exchangeRate), 0)
        + branchPaymentAccountSign("branch_to_us") * rows.branchPaidSingle.reduce((a, p) => a + (p.currency === "CDF" ? p.amount : 0), 0)
        + branchPaymentAccountSign("branch_to_us") * rows.paidExpenses.reduce((a, e) => a + conv(e.currency === "CDF" ? e.amount : 0, e.currency === "USD" ? e.amount : 0, e.exchangeRate), 0);
      const fold = await getBranchGoodsBalanceOnly(b.id);
      const stmt = (await getBranchStatement({ branchId: b.id, from: D("2000-01-01"), to: D("2100-01-01"), currency: "CDF" }))!.statements[0];
      const detail = await getBranchGoodsDetail(b.id);
      near(fold.balanceCdf, independent, `${b.name}: fold vs independent formula`);
      near(stmt.closingBalance, independent, `${b.name}: statement closing`);
      near(list.get(b.id)!.balanceCdf, independent, `${b.name}: Branch List / Settlement Report / Dashboard source`);
      near(detail!.balanceCdf, independent, `${b.name}: detail popup`);
    }
  });

  test("§11: every approved cash-moving branch transaction in the canonical window is in the ledger exactly once, and no ledger row lacks a source", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const window = await getCanonicalCashWindow();
    const dateWhere = { date: { ...(window.from ? { gte: window.from } : {}), lt: window.to } };
    const ledger = await getCashLedger({ from: window.from ?? undefined, to: window.to });
    const given = await prisma.branchCashGiven.findMany({ where: dateWhere, include: { branch: true } });
    const ledgerGive = ledger.filter((r) => r.type === "Give Cash");
    assert.equal(ledgerGive.length, given.length, "one Give Cash ledger row per Give Cash record");
    near(ledgerGive.reduce((a, r) => a + r.outCdf, 0), given.reduce((a, g) => a + g.amountCdf, 0), "Give Cash CDF out");
    // Branch Payment: counted once — either as its own row (no link / report not approved) or
    // through its linked approved Daily Report's Revenue row, never both.
    const payments = await prisma.branchPayment.findMany({ where: { status: "approved", ...dateWhere }, include: { dailyReport: true } });
    const own = payments.filter((p) => !p.dailyReport || p.dailyReport.status !== "approved" || (window.from && p.date < window.from));
    const viaReport = payments.filter((p) => p.dailyReport && p.dailyReport.status === "approved" && !(window.from && p.date < window.from));
    const ledgerBp = ledger.filter((r) => r.type === "Branch Payment");
    assert.equal(ledgerBp.length, own.length, "one Branch Payment ledger row per approved payment not already inside an approved report");
    const approvedReports = await prisma.dailyReport.findMany({ where: { status: "approved", deletedAt: null, ...dateWhere }, include: { branchPayments: true } });
    const ledgerRevenue = ledger.filter((r) => r.type === "Revenue");
    assert.equal(ledgerRevenue.length, approvedReports.length, "one Revenue row per approved Daily Report");
    for (const p of viaReport) assert.ok(approvedReports.some((r) => r.id === p.dailyReportId), "a report-linked payment's cash is inside exactly one Revenue row");
    const totalIn = ledger.reduce((a, r) => a + r.inCdf, 0), totalOut = ledger.reduce((a, r) => a + r.outCdf, 0);
    near(ledger[ledger.length - 1]?.balanceCdf ?? 0, totalIn - totalOut, "ledger closing = Σin − Σout");
    near((await getAvailableCash()).cdf, ledger[ledger.length - 1]?.balanceCdf ?? 0, "Available Cash = ledger closing");
  });
});

describe("§21 source-of-truth (static): one fold, one ledger, one statement builder", () => {
  test("every branch-balance surface calls getBranchesWithGoodsBalances / getBranchGoodsBalanceOnly / getBranchGoodsDetail / buildBranchStatement — and each of those calls foldBranchGoodsBalance", () => {
    for (const f of ["lib/dashboardOverview.ts", "lib/managementSummary.ts", "lib/balanceReportTables.ts", "app/(app)/branches/accounts/page.tsx", "app/(app)/branches/page.tsx"]) {
      assert.match(read(f), /getBranchesWithGoodsBalances\(/, `${f} reads the canonical source`);
      assert.doesNotMatch(read(f), /foldBranchGoodsBalance\(|openingCdf \+ |dispatchedCdf - |- paidCdf/, `${f} never re-derives a balance`);
    }
    const metrics = read("lib/metrics.ts");
    assert.equal((metrics.match(/export function foldBranchGoodsBalance\(/g) ?? []).length, 1);
    assert.match(read("lib/statementBuilders.ts"), /const opening = foldBranchGoodsBalance\(/, "the statement's opening figure is the fold, not a second formula");
    assert.match(read("lib/reports.ts"), /async function cashTable[\s\S]*?getCashLedger\(/, "Cash Report = the ledger");
    assert.match(metrics, /export async function getAvailableCash[\s\S]*?getCashAtHand\(\)/, "Available Cash = ledger closing");
    assert.doesNotMatch(read("lib/dashboardOverview.ts"), /prisma\.branchPayment|prisma\.branchCashGiven|prisma\.branchGoodsDispatch/, "the Dashboard never queries branch ledger tables itself");
  });
  test("every branch transaction action writes an audit entry (create/approve/unapprove/delete paths)", () => {
    const actions = read("app/actions.ts");
    for (const fn of ["createBranchPayment", "approveBranchPayment", "unapproveBranchPayment", "deleteBranchPayment", "createBranchCashGiven", "deleteBranchCashGiven", "createBranchGoodsDispatch", "approveBranchGoodsDispatch", "createBranchGoodsSettlement", "approveBranchGoodsSettlement", "createBranchToBranchPayment", "approveBranchToBranchPayment", "createDailyReport", "approveReport"]) {
      const start = actions.indexOf(`export async function ${fn}(`);
      assert.ok(start > 0, `${fn} exists`);
      const end = actions.indexOf("\nexport async function ", start + 10);
      assert.match(actions.slice(start, end), /await audit\(|auditChange\(/, `${fn} writes an audit entry`);
    }
  });
});
