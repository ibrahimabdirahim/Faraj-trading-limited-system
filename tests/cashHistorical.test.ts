// 2026-11-04 — Cash on HISTORICAL terms, final rule. getCashHistorical walks the canonical ledger (= Available Cash = the Cash Report's closing): USD as is, every CDF movement at the rate
// movement ÷ the rate stored on ITS OWN source record, never today's company rate; CDF with no stored rate (the Opening Cash Balance, Daily Report revenue,
// Transport / Other driver payments, a payment or expense entered without one) is not converted and not guessed — it is listed and summed as unconverted.
// Assertions are deltas against the same database's own baseline, read through the real functions. Local test DB only; [test] fixtures removed after.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { prisma } from "../lib/db";
import { getCashHistorical, getAvailableCash, getCashLedger, getCanonicalCashWindow, valueCashLedger, type CashLedgerRow } from "../lib/metrics";
import { validRate, captureRevenueRate } from "../lib/branchDailyLink";
import { getGeneralReportUsd, getManagementSummary } from "../lib/managementSummary";
import { getReportTable } from "../lib/reports";
import { fmtUsdCell } from "../lib/format";

let ready = false, skip = "database not reachable", categoryId = "", day = 0, openingId = "";
const tag = `[test] cashh ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const ago = (n: number) => { const d = new Date(); d.setUTCDate(d.getUTCDate() - n); d.setUTCHours(0, 0, 0, 0); return d; };
const near = (a: number, b: number, m = "") => assert.ok(Math.abs(a - b) < 0.005, `${m} ${a} vs ${b}`);
const setCurrentRate = async (rate: number) => { await prisma.exchangeRate.create({ data: { rate, effectiveAt: new Date(Date.UTC(2099, 0, ++day)), notes: tag } }); };

before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skip = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) { skip = "not a local test database"; return; }
  categoryId = (await prisma.expenseCategory.create({ data: { name: `${tag} cat` } })).id;
  ready = true;
});
after(async () => {
  await prisma.companyExpense.deleteMany({ where: { description: { startsWith: tag } } });
  await prisma.currencyConversion.deleteMany({ where: { notes: tag } });
  if (openingId) await prisma.openingCashBalance.delete({ where: { id: openingId } }).catch(() => {});
  await prisma.exchangeRate.deleteMany({ where: { notes: tag } }).catch(() => {});
  if (categoryId) await prisma.expenseCategory.delete({ where: { id: categoryId } }).catch(() => {});
  await prisma.$disconnect();
});

const expense = (n: string, o: { currency: string; amount: number; rate?: number | null; status?: string }) =>
  prisma.companyExpense.create({ data: { description: `${tag} ${n}`, categoryId, status: o.status ?? "approved", currency: o.currency, amount: o.amount, date: ago(1), exchangeRate: o.rate ?? null, affectsBranchBalance: false } as never });

describe("Cash at historical rates", () => {
  test("1/2/3/4 USD stays USD; each CDF movement uses its OWN rate; mixed currencies and different rates", async (t) => {
    if (!ready) return t.skip(skip);
    const b = await getCashHistorical();
    await expense("usd", { currency: "USD", amount: 40, rate: 2_300 }); // USD-native: never ÷ 2,300
    let h = await getCashHistorical();
    near(h.balance.usd - b.balance.usd, -40); near(h.usdEquivalent - b.usdEquivalent, -40, "USD-only: exactly −40"); assert.equal(h.convertedCdf, b.convertedCdf);
    await expense("cdf-2300", { currency: "CDF", amount: 230_000, rate: 2_300 });
    h = await getCashHistorical(); near(h.usdEquivalent - b.usdEquivalent, -40 - 100, "CDF at 2,300");
    await expense("cdf-2450", { currency: "CDF", amount: 245_000, rate: 2_450 });
    h = await getCashHistorical(); near(h.usdEquivalent - b.usdEquivalent, -40 - 100 - 100, "a different rate on the next movement");
    assert.equal(h.balance.cdf - b.balance.cdf, -475_000); near(h.convertedCdf - b.convertedCdf, -475_000);
    assert.equal(h.unconvertedCdf, b.unconvertedCdf, "everything here had a rate");
  });

  test("7/13 a CDF movement with no stored rate is listed, left out of the USD figure, and never silently dropped", async (t) => {
    if (!ready) return t.skip(skip);
    await setCurrentRate(2_800);
    const b = await getCashHistorical();
    await expense("no-rate", { currency: "CDF", amount: 7_000, rate: null });
    const h = await getCashHistorical();
    near(h.usdEquivalent, b.usdEquivalent, "not valued at the current 2,800"); assert.equal(h.unconvertedCdf - b.unconvertedCdf, -7_000);
    assert.equal(h.balance.cdf - b.balance.cdf, -7_000, "the CDF is still in the balance");
    const row = h.missing.find((m) => m.description.includes("Company Expense") && m.cdf === -7_000);
    assert.ok(row, "listed with its description and signed amount");
    near(h.missing.reduce((a, m) => a + m.cdf, 0), h.unconvertedCdf, "Σ listed = unconverted total");
    near(h.convertedCdf + h.unconvertedCdf, h.balance.cdf, "converted + unconverted = the CDF balance");
    assert.ok(Number.isFinite(h.usdEquivalent));
  });

  test("8 pending / rejected movements never count", async (t) => {
    if (!ready) return t.skip(skip);
    const b = await getCashHistorical();
    for (const status of ["draft", "submitted", "rejected", "cancelled"]) await expense(status, { currency: "CDF", amount: 9_999_999, rate: 2_300, status });
    assert.deepEqual(await getCashHistorical(), b);
  });

  test("9 an approved currency conversion counts exactly once, at the rate it was recorded at, with no double valuation", async (t) => {
    if (!ready) return t.skip(skip);
    const b = await getCashHistorical(), w = await getCanonicalCashWindow();
    await prisma.currencyConversion.create({ data: { date: ago(1), type: "CDF_TO_USD", amount: 235_000, exchangeRate: 2_350, convertedAmount: 100, notes: tag, status: "approved", locked: true } as never });
    const h = await getCashHistorical();
    assert.equal(h.balance.cdf - b.balance.cdf, -235_000); assert.equal(h.balance.usd - b.balance.usd, 100);
    near(h.usdEquivalent - b.usdEquivalent, 100 - 100, "USD +100 native, CDF −235,000 ÷ 2,350 = −100 → no change in value");
    const ledger = await getCashLedger({ from: w.from ?? undefined, to: w.to });
    assert.equal(ledger.filter((r) => r.description === "Currency Conversion — CDF to USD" && r.outCdf === 235_000).length, 1, "one ledger row for the conversion");
    near(ledger.find((r) => r.outCdf === 235_000)!.rate!, 2_350, "recorded at its own rate");
  });

  test("10 changing the CURRENT company rate does not change the historical cash", async (t) => {
    if (!ready) return t.skip(skip);
    await setCurrentRate(2_100); const a = await getCashHistorical();
    await setCurrentRate(3_900); const b = await getCashHistorical();
    assert.deepEqual(b, a);
  });

  test("11/12 General Report Cash = the native USD balance while any CDF is unvalued; the Cash Report shows USD and CDF separately and names the unconverted CDF; one table feeds every export", async (t) => {
    if (!ready) return t.skip(skip);
    const h = await getCashHistorical(), av = await getAvailableCash();
    assert.deepEqual(h.balance, av, "closing = Available Cash");
    const usd = await getGeneralReportUsd(await getManagementSummary());
    if (h.missing.length > 0) {
      assert.equal(h.valuation, "native-usd"); near(usd.cash, h.balance.usd, "General Cash = native USD, no partial conversion");
      near(usd.unconvertedCdf.cash, h.balance.cdf, "the whole CDF balance is outside the USD figure — reported, not zeroed");
    } else near(usd.cash, h.usdEquivalent);
    assert.equal((await getReportTable("general", {})).rows.find((r) => r[0] === "Cash")![1], fmtUsdCell(h.generalReportUsd));
    const cash = await getReportTable("cash", {});
    near(Number(cash.totals![6]), h.balance.usd, "Cash Report USD balance"); near(Number(cash.totals![7]), h.balance.cdf, "Cash Report CDF balance");
    near(Number(cash.totals![6]), usd.cash, "General Report Cash = the Cash Report's USD balance (while CDF is unvalued)");
    assert.match(cash.subtitle!, /Balances: \$[\d,.]+ · [\d,]+ FC/);
    assert.match(cash.notes?.[0] ?? "", /^Balances: /, "the CSV (which has no heading) carries the same information as a Note row");
    if (h.missing.length > 0) assert.match(cash.subtitle!, /CDF without a historical exchange rate/);
    assert.doesNotMatch(JSON.stringify(await getReportTable("general", {})), /NaN|undefined|CDF amounts not included/);
    const src = (p: string) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
    for (const r of ["csv", "excel", "pdf", "json"]) assert.match(src(`app/api/reports/[type]/${r}/route.ts`), /getReportTable/);
  });

  test("5/6 Opening Cash Balance: with a recorded rate its CDF is valued at it; without one it stays visible CDF, identified as unconverted — today's rate never applied", async (t) => {
    if (!ready) return t.skip(skip);
    if (await prisma.openingCashBalance.findFirst()) return t.skip("a real Opening Cash Balance exists in this database — not created again");
    await setCurrentRate(2_800);
    openingId = (await prisma.openingCashBalance.create({ data: { amountCdf: 5_000_000, amountUsd: 200, effectiveDate: ago(3), notes: tag } as never })).id;
    let h = await getCashHistorical();
    assert.ok(h.missing.some((m) => m.type === "Opening Balance" && m.cdf === 5_000_000), "no rate → the opening CDF is listed in full as unconverted");
    near(h.missing.reduce((a, m) => a + m.cdf, 0), h.unconvertedCdf); near(h.convertedCdf + h.unconvertedCdf, h.balance.cdf);
    await prisma.openingCashBalance.update({ where: { id: openingId }, data: { exchangeRate: 2_500 } });
    h = await getCashHistorical();
    assert.ok(!h.missing.some((m) => m.type === "Opening Balance"), "with its own snapshot the opening is valued");
    const op = await prisma.openingCashBalance.findUniqueOrThrow({ where: { id: openingId } });
    assert.equal(op.amountCdf, 5_000_000); assert.equal(op.amountUsd, 200); assert.equal(op.exchangeRate, 2_500, "amount untouched, snapshot stored");
  });
});

// ---- the pure valuation rule, on synthetic ledgers (complete vs incomplete rate coverage) ----
describe("valueCashLedger — the rule itself", () => {
  const row = (o: Partial<CashLedgerRow> & { balanceCdf: number; balanceUsd: number }): CashLedgerRow => ({ date: new Date("2026-10-01T00:00:00Z"), type: "Revenue", description: "x", inCdf: 0, outCdf: 0, inUsd: 0, outUsd: 0, ...o });
  const carry = (cdf: number, usd: number) => row({ type: "Opening Balance", description: "BBF", balanceCdf: cdf, balanceUsd: usd });

  test("USD-only: native, no conversion, fully valued", () => {
    const v = valueCashLedger([carry(0, 500), row({ inUsd: 100, balanceCdf: 0, balanceUsd: 600 })], true, null);
    assert.equal(v.valuation, "full"); assert.equal(v.generalReportUsd, 600); assert.equal(v.unconvertedCdf, 0);
  });
  test("CDF inflows AND outflows with their own different rates: fully valued, each at its own rate", () => {
    const v = valueCashLedger([carry(1_000_000, 100), row({ inCdf: 230_000, rate: 2_300, balanceCdf: 1_230_000, balanceUsd: 100 }), row({ outCdf: 245_000, rate: 2_450, balanceCdf: 985_000, balanceUsd: 100 })], true, 2_500);
    near(v.usdEquivalent, 100 + 1_000_000 / 2_500 + 230_000 / 2_300 - 245_000 / 2_450); assert.equal(v.valuation, "full"); near(v.generalReportUsd, v.usdEquivalent);
    near(v.convertedCdf, 985_000); assert.equal(v.unconvertedCdf, 0); assert.deepEqual(v.missing, []);
  });
  test("one unrated CDF inflow → NO partial conversion: the General Report gets native USD only; the CDF stays listed", () => {
    const v = valueCashLedger([carry(0, 100), row({ inCdf: 9_000_000, balanceCdf: 9_000_000, balanceUsd: 100 }), row({ outCdf: 230_000, rate: 2_300, balanceCdf: 8_770_000, balanceUsd: 100 })], true, null);
    assert.equal(v.valuation, "native-usd"); assert.equal(v.generalReportUsd, 100, "the rated outflow is NOT netted in alone");
    assert.equal(v.unconvertedCdf, 9_000_000); assert.equal(v.balance.cdf, 8_770_000); assert.equal(v.missing.length, 1);
    near(v.usdEquivalent, 100 - 100, "the (unused) partial figure is exposed only as usdEquivalent");
  });
  test("opening CDF without a rate blocks full valuation; with one it is valued", () => {
    const without = valueCashLedger([carry(2_000_000, 50)], true, null), withRate = valueCashLedger([carry(2_000_000, 50)], true, 2_000);
    assert.equal(without.valuation, "native-usd"); assert.equal(without.generalReportUsd, 50); assert.equal(without.missing[0].cdf, 2_000_000);
    assert.equal(withRate.valuation, "full"); near(withRate.generalReportUsd, 50 + 1_000);
  });
  test("a zero or invalid rate is never used; no NaN, no silent zero", () => {
    for (const bad of [0, -5, NaN, Infinity]) { const v = valueCashLedger([carry(0, 10), row({ inCdf: 4_000, rate: bad, balanceCdf: 4_000, balanceUsd: 10 })], true, null); assert.equal(v.missing.length, 1, String(bad)); assert.ok(Number.isFinite(v.generalReportUsd)); }
    assert.equal(valueCashLedger([], false, null).generalReportUsd, 0);
  });
});

describe("Daily Report / Opening rate capture (additive columns)", () => {
  test("7 validRate accepts only positive finite numbers; captureRevenueRate prefers the payment's rate, else the company rate, else null — never invented", async (t) => {
    assert.equal(validRate(2_300), 2_300); assert.equal(validRate("2450"), 2_450);
    for (const bad of [0, -1, NaN, Infinity, "", null, undefined, "abc"]) assert.equal(validRate(bad), null, String(bad));
    if (!ready) return t.skip(skip);
    await prisma.$transaction(async (tx) => {
      assert.equal(await captureRevenueRate(tx, 2_222), 2_222, "the rate entered on the payment wins");
      await tx.exchangeRate.create({ data: { rate: 2_777, effectiveAt: new Date(Date.UTC(2099, 11, 31)), notes: tag } });
      assert.equal(await captureRevenueRate(tx, 0), 2_777, "invalid payment rate → the company rate in force");
      assert.equal(await captureRevenueRate(tx, null), 2_777);
    });
  });
  test("9 the migration is additive: both columns nullable with no default, and no existing record was given a rate", async (t) => {
    const mig = fs.readFileSync(new URL("../database/prisma/migrations/20261104090000_cash_historical_rates/migration.sql", import.meta.url), "utf8");
    assert.equal((mig.match(/ADD COLUMN "exchangeRate" DOUBLE PRECISION;/g) ?? []).length, 2); assert.doesNotMatch(mig.replace(/^--.*$/gm, ""), /NOT NULL|DEFAULT|UPDATE|DELETE|DROP/i);
    if (!ready) return t.skip(skip);
    assert.equal(await prisma.dailyReport.count({ where: { exchangeRate: { not: null }, createdAt: { lt: new Date(Date.now() - 3_600_000) } } }), 0, "no Daily Report that existed before this change carries a rate");
    assert.equal(await prisma.openingCashBalance.count({ where: { exchangeRate: { not: null }, notes: { not: tag } } }), 0, "no pre-existing opening carries a rate");
  });
  test("7 sources: every path that first records CDF revenue snapshots the rate once, and none overwrites or back-fills", () => {
    const src = (p: string) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
    const a = src("app/actions.ts"), l = src("lib/branchDailyLink.ts");
    assert.match(a, /captureRevenueRate\(tx, input\.payment!\.exchangeRate\)/); assert.equal((a.match(/captureRevenueRate\(tx, input\.exchangeRate\)/g) ?? []).length, 2);
    assert.match(a, /existing\.exchangeRate == null && existing\.cashCdf === 0 && \(input\.cashCdf \|\| 0\) > 0/);
    assert.match(l, /report\.exchangeRate == null && report\.cashCdf === 0 && cashCdf > 0/);
    assert.match(a, /\.\.\.\(input\.exchangeRate === undefined \? \{\} : \{ exchangeRate: rateResult\.rate \}\)/);
  });
});
