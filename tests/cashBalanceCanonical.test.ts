// Regression tests for the production cash discrepancy (2026-09-22): Dashboard Available Cash
// USD 311,644 vs Cash Report "Cash at Hand" USD 312,645 — CDF identical, USD 1,001 apart.
//
// Cause: two calculations. The Cash Report ran the cash ledger FROM the Opening Cash Balance's
// effective date to the end of today. The Dashboard summed its own aggregates and floored ONLY
// Daily Reports at that date — supplier/declarer/transport payments, company expenses, conversions,
// customer payments and cash given were all-time, with no upper bound either. So a non-report
// transaction dated BEFORE the opening cash date (already inside that counted figure) or in the
// FUTURE moved the Dashboard but not the Report.
//
// Fix: ONE calculation — getCashAtHand = the closing balance of the canonical ledger over the
// canonical window — read by the Dashboard, the General Report, Faraj AI, the audit before/after
// figures and the Cash Report alike. scripts/reconcile-cash-balance.ts re-derives it from raw rows
// and names every out-of-window transaction by id.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getAvailableCash, getCashAtHand, getCanonicalCashWindow, getCashLedger, getOpeningCashBalance, addDays } from "../lib/metrics";
import { getManagementSummary } from "../lib/managementSummary";
import { getReportTable } from "../lib/reports";
import { reconcileCash } from "../scripts/reconcile-cash-balance";

let dbAvailable = false;
let dbSkipReason = "database not reachable";
before(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbAvailable = true;
  } catch (err) {
    dbSkipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`;
    return;
  }
  const databaseUrl = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(databaseUrl) && /test/i.test(databaseUrl))) {
    dbAvailable = false;
    dbSkipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database";
  }
});
after(async () => {
  await prisma.$disconnect();
});

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const uniq = () => `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
// The Cash Report's own "Cash at Hand" totals row: [label, "", inUsd, inCdf, outUsd, outCdf, balanceUsd, balanceCdf].
const reportCash = async () => { const t = await getReportTable("cash", {}); return { usd: Number(t.totals![6]), cdf: Number(t.totals![7]) }; };

describe("the production scenario — a transaction dated before the Opening Cash Balance, and one dated in the future", () => {
  test("old Dashboard formula = Report − 1,001 USD (CDF equal); now Dashboard = Cash Report = General Report = raw, and the culprit rows are named by id", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const window = await getCanonicalCashWindow();
    const opening = await getOpeningCashBalance();
    if (!window.from || !opening) return t.skip("needs an effective Opening Cash Balance in the test database");
    const supplier = await prisma.supplier.create({ data: { name: `[test] cash-canon ${uniq()}` } });
    const category = await prisma.expenseCategory.findFirst();
    const made: { pay: string[]; exp: string[]; conv: string[] } = { pay: [], exp: [], conv: [] };
    try {
      const base = await getCashAtHand(), baseReport = await reportCash();
      assert.deepEqual([base.cdf, base.usd], [baseReport.cdf, baseReport.usd], "starting point: already consistent");

      const beforeOpening = addDays(window.from, -20), inside = addDays(window.to, -2), future = addDays(window.to, 30);
      // 1. USD 1,000 supplier payment dated BEFORE the opening cash date (production: "Hussein bills").
      made.pay.push((await prisma.supplierPayment.create({ data: { supplierId: supplier.id, date: beforeOpening, amountUsd: 1_000, amountCdf: 0, status: "approved", referenceNumber: "Hussein bills" } })).id);
      // 2. A USD 1 pre-opening company expense — together the production-sized 1,001.
      if (category) made.exp.push((await prisma.companyExpense.create({ data: { date: beforeOpening, categoryId: category.id, description: "[test] pre-opening", currency: "USD", amount: 1, status: "approved" } })).id);
      const expected1001 = category ? 1_001 : 1_000;
      // 3. A future-dated payment — has not moved any cash yet.
      made.pay.push((await prisma.supplierPayment.create({ data: { supplierId: supplier.id, date: future, amountUsd: 250, amountCdf: 0, status: "approved" } })).id);
      // 4. An ordinary in-window payment and the production-sized conversion: CDF 137,400,000 -> USD 60,000 @ 2,290.
      made.pay.push((await prisma.supplierPayment.create({ data: { supplierId: supplier.id, date: inside, amountUsd: 40, amountCdf: 5_000, status: "approved" } })).id);
      made.conv.push((await prisma.currencyConversion.create({ data: { date: inside, type: "CDF_TO_USD", amount: 137_400_000, exchangeRate: 2_290, convertedAmount: 60_000, status: "approved" } })).id);

      const dashboard = await getAvailableCash(), report = await reportCash(), general = (await getManagementSummary()).cash;
      const expected = { cdf: base.cdf - 5_000 - 137_400_000, usd: base.usd - 40 + 60_000 };
      assert.deepEqual([dashboard.cdf, dashboard.usd], [expected.cdf, expected.usd], "Dashboard: only the in-window rows moved cash; the conversion is counted ONCE (CDF −137,400,000, USD +60,000)");
      assert.deepEqual([report.cdf, report.usd], [dashboard.cdf, dashboard.usd], "Cash Report 'Cash at Hand' = Dashboard Available Cash, exactly");
      assert.deepEqual([general.cdf, general.usd], [dashboard.cdf, dashboard.usd], "General Report / Financial Position cash = the same figure");

      const r = await reconcileCash();
      assert.deepEqual(r.mismatches, [], "raw rows = Dashboard = Cash Report");
      assert.deepEqual([r.raw.cdf, r.raw.usd], [dashboard.cdf, dashboard.usd]);
      // The reconstructed PRE-FIX Dashboard formula reproduces the production gap.
      assert.equal(r.preFix.cdf - r.canonical.cdf, 0, "CDF difference = 0, as in production");
      assert.equal(r.preFix.usd - r.canonical.usd, -expected1001 - 250, "USD: the old Dashboard was lower by the pre-opening rows (1,001) and the future one (250)");
      const mine = r.outsideWindow.filter((o) => [...made.pay, ...made.exp].includes(o.id));
      assert.equal(mine.length, category ? 3 : 2, "every out-of-window transaction is listed by id");
      assert.ok(mine.find((o) => o.ref.includes("Hussein bills"))!.why.includes("before the Opening Cash Balance"));
      assert.ok(mine.some((o) => o.why.includes("future")));
      assert.ok(mine.every((o) => o.inPreFixDashboard), "and each WAS counted by the old Dashboard formula");
    } finally {
      await prisma.currencyConversion.deleteMany({ where: { id: { in: made.conv } } });
      await prisma.companyExpense.deleteMany({ where: { id: { in: made.exp } } });
      await prisma.supplierPayment.deleteMany({ where: { supplierId: supplier.id } });
      await prisma.supplier.delete({ where: { id: supplier.id } });
    }
  });

  test("the future-dated payment counts from its own business date — the window's end is 'tomorrow', computed in the business timezone", async (t) => {
    assert.match(read("lib/metrics.ts"), /const today = startOfToday\(tz\);\n  return \{ from: opening && opening\.effectiveDate <= today \? opening\.effectiveDate : null, to: addDays\(today, 1\) \};/);
    // getCanonicalCashWindow reads the Opening Cash Balance + configured timezone — a real
    // database read, so (like every other DB assertion here) it is skipped where none exists (CI).
    if (!dbAvailable) return t.skip(dbSkipReason);
    const w = await getCanonicalCashWindow();
    assert.equal(w.to.getTime() % 86_400_000, 0, "UTC-midnight-anchored business date — no hour offsets");
    assert.ok(w.to.getTime() - Date.now() <= 86_400_000 + 3 * 3_600_000 && w.to.getTime() > Date.now() - 86_400_000);
  });
});

describe("ONE canonical cash calculation", () => {
  test("getAvailableCash IS getCashAtHand IS the ledger's closing balance — no second formula remains", async (t) => {
    const metrics = read("lib/metrics.ts");
    const body = metrics.slice(metrics.indexOf("export async function getAvailableCash("));
    assert.match(body.slice(0, body.indexOf("\n}\n")), /const \{ cdf, usd \} = await getCashAtHand\(\);/);
    assert.doesNotMatch(metrics, /openingUsd \+ reportsNet\.usd \+ allTimeBranchPayments\.usd/, "the old aggregate formula is gone");
    assert.match(read("lib/reports.ts"), /const window = await getCanonicalCashWindow\(\);[\s\S]{0,900}if \(defaulted && !filters\.branchId && !filters\.supplierId\) \{[\s\S]{0,900}from = window\.from \?\? undefined;\n    to = window\.to;/, "the Cash Report's default range IS the canonical window");
    if (!dbAvailable) return t.skip(dbSkipReason);
    const [a, b, w] = [await getAvailableCash(), await getCashAtHand(), await getCanonicalCashWindow()];
    const ledger = await getCashLedger({ from: w.from ?? undefined, to: w.to });
    const last = ledger[ledger.length - 1];
    assert.deepEqual([a.cdf, a.usd], [b.cdf, b.usd]);
    assert.deepEqual([a.cdf, a.usd], [last?.balanceCdf ?? 0, last?.balanceUsd ?? 0]);
  });

  test("every reader of company cash goes through getAvailableCash / getCashAtHand / getCashLedger — nobody sums cash on their own", () => {
    const walk = (dir: string, out: string[] = []) => { for (const e of fs.readdirSync(path.join(__dirname, "..", dir), { withFileTypes: true })) { const rel = `${dir}/${e.name}`; if (e.isDirectory()) walk(rel, out); else if (/\.(ts|tsx)$/.test(e.name)) out.push(rel); } return out; };
    const own = [...walk("lib"), ...walk("app"), ...walk("components")].filter((f) => f !== "lib/metrics.ts" && /getSupplierPaymentsTotal\("all"\)|getCurrencyConversionCashImpact\(\)\s*[,;)]|getBranchCashGivenTotal\(\)/.test(read(f).replace(/^\s*\/\/.*$/gm, "")));
    assert.deepEqual(own, [], "no file outside lib/metrics.ts rebuilds a cash total from the individual all-time sums");
  });

  test("the reconciliation script is read-only", () => {
    assert.doesNotMatch(read("scripts/reconcile-cash-balance.ts").replace(/^\s*\/\/.*$/gm, ""), /\.(create|createMany|update|updateMany|upsert|delete|deleteMany|\$executeRaw|\$executeRawUnsafe|\$transaction)\(/);
  });
});
