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

  test("7/13 a CDF movement with no stored rate is valued at the active Finance rate, LABELLED as a fallback (never today's rate over a stored one, never silently dropped)", async (t) => {
    if (!ready) return t.skip(skip);
    await setCurrentRate(2_800);
    const b = await getCashHistorical();
    await expense("no-rate", { currency: "CDF", amount: 7_000, rate: null });
    const h = await getCashHistorical();
    near(h.usdEquivalent - b.usdEquivalent, -7_000 / 2_800, "the rate-less outflow is valued at the active Finance rate 2,800 = −2.50"); assert.equal(h.unconvertedCdf, b.unconvertedCdf, "nothing became unconverted");
    assert.equal(h.balance.cdf - b.balance.cdf, -7_000, "the CDF is still in the balance");
    const row = h.fallback.find((m) => m.description.includes("Company Expense") && m.cdf === -7_000);
    assert.ok(row, "listed as a FALLBACK with its description and signed amount"); near(row!.usd, -7_000 / 2_800); assert.equal(h.financeRate, 2_800);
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

  test("10 changing the active Finance rate never changes a movement that stored its own rate — only the labelled fallbacks follow it", async (t) => {
    if (!ready) return t.skip(skip);
    const own = (h: Awaited<ReturnType<typeof getCashHistorical>>) => h.usdEquivalent - h.fallback.reduce((a, f) => a + f.usd, 0);
    await setCurrentRate(2_100); const a = await getCashHistorical();
    await setCurrentRate(3_900); const b = await getCashHistorical();
    near(own(b), own(a), "own-rated movements and USD are identical at 2,100 and 3,900"); assert.deepEqual(b.balance, a.balance); assert.deepEqual(b.missing, a.missing);
    for (const f of b.fallback) near(f.usd, f.cdf / 3_900, "each fallback is valued at the active rate");
  });

  test("11/12 General Report Cash = Native USD + the CDF ÷ its rate (own rate, else the labelled Finance fallback); the Cash Report still shows USD and CDF separately; one table feeds every export", async (t) => {
    if (!ready) return t.skip(skip);
    const h = await getCashHistorical(), av = await getAvailableCash();
    assert.deepEqual(h.balance, av, "closing = Available Cash");
    const usd = await getGeneralReportUsd(await getManagementSummary());
    if (h.missing.length > 0) {
      assert.equal(h.valuation, "native-usd"); near(usd.cash, h.balance.usd, "General Cash = native USD, no partial conversion");
      near(usd.unconvertedCdf.cash, h.balance.cdf, "the whole CDF balance is outside the USD figure — reported, not zeroed");
    } else { near(usd.cash, h.usdEquivalent, "General Cash = USD + CDF converted"); assert.equal(usd.unconvertedCdf.cash, 0, "no CDF is left out"); }
    assert.equal((await getReportTable("general", {})).rows.find((r) => r[0] === "Cash")![1], fmtUsdCell(h.generalReportUsd));
    const cash = await getReportTable("cash", {});
    near(Number(cash.totals![6]), h.balance.usd, "Cash Report USD balance"); near(Number(cash.totals![7]), h.balance.cdf, "Cash Report CDF balance");
    if (h.valuation === "native-usd") near(Number(cash.totals![6]), usd.cash, "no Finance rate at all: General Report Cash = the Cash Report's native USD balance");
    else near(usd.cash, h.usdEquivalent, "General Report Cash = the Cash Report's USD balance + the converted CDF");
    if (h.fallback.length > 0) assert.match(cash.subtitle!, /FALLBACK/, "the Cash Report names the movements valued at the Finance rate");
    assert.match(cash.subtitle!, /Balances: \$[\d,.]+ · [\d,]+ FC/);
    assert.match(cash.notes?.[0] ?? "", /^Balances: /, "the CSV (which has no heading) carries the same information as a Note row");
    if (h.missing.length > 0) assert.match(cash.subtitle!, /CDF without a historical exchange rate/);
    assert.doesNotMatch(JSON.stringify(await getReportTable("general", {})), /NaN|undefined|CDF amounts not included/);
    const src = (p: string) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
    for (const r of ["csv", "excel", "pdf", "json"]) assert.match(src(`app/api/reports/[type]/${r}/route.ts`), /getReportTable/);
  });

  test("12 independent recomputation: General Report Cash = native USD (Available Cash) + Σ every CDF ledger movement ÷ (its own rate, else the active Finance rate) — and the Dashboard's native balances are untouched", async (t) => {
    if (!ready) return t.skip(skip);
    const w = await getCanonicalCashWindow(), ledger = await getCashLedger({ from: w.from ?? undefined, to: w.to }), av = await getAvailableCash();
    const fin = (await prisma.exchangeRate.findFirst({ orderBy: { effectiveAt: "desc" } }))?.rate ?? null; const opening = await prisma.openingCashBalance.findFirst();
    let indep = av.usd, unvalued = 0;
    ledger.forEach((r, i) => { const carry = !!w.from && i === 0 && r.type === "Opening Balance"; const net = carry ? r.balanceCdf : r.inCdf - r.outCdf; if (net === 0) return; const own = carry ? opening?.exchangeRate : r.rate; const rate = own && own > 0 ? own : fin; if (rate && rate > 0) indep += net / rate; else unvalued += net; });
    const h = await getCashHistorical(), usd = await getGeneralReportUsd(await getManagementSummary());
    assert.deepEqual(h.balance, av, "Dashboard / Cash Report native balances are the same Available Cash");
    if (unvalued === 0) near(usd.cash, indep, "General Report Cash = the independent recomputation"); else near(usd.cash, av.usd, "no rate anywhere for some CDF → native USD, CDF named as unconverted");
  });

  test("5/6 Opening Cash Balance: with a recorded rate its CDF is valued at it; without one at the labelled Finance fallback — never silently dropped", async (t) => {
    if (!ready) return t.skip(skip);
    if (await prisma.openingCashBalance.findFirst()) return t.skip("a real Opening Cash Balance exists in this database — not created again");
    await setCurrentRate(2_800);
    openingId = (await prisma.openingCashBalance.create({ data: { amountCdf: 5_000_000, amountUsd: 200, effectiveDate: ago(3), notes: tag } as never })).id;
    let h = await getCashHistorical();
    assert.ok(h.fallback.some((m) => m.type === "Opening Balance" && m.cdf === 5_000_000), "no snapshot → the opening CDF is valued at the active Finance rate and listed as a fallback");
    assert.ok(!h.missing.some((m) => m.type === "Opening Balance"));
    near(h.convertedCdf + h.unconvertedCdf, h.balance.cdf);
    await prisma.openingCashBalance.update({ where: { id: openingId }, data: { exchangeRate: 2_500 } });
    h = await getCashHistorical();
    assert.ok(!h.missing.some((m) => m.type === "Opening Balance") && !h.fallback.some((m) => m.type === "Opening Balance"), "with its own snapshot the opening is valued at it, not at the fallback");
    const op = await prisma.openingCashBalance.findUniqueOrThrow({ where: { id: openingId } });
    assert.equal(op.amountCdf, 5_000_000); assert.equal(op.amountUsd, 200); assert.equal(op.exchangeRate, 2_500, "amount untouched, snapshot stored");
  });
});

// ---- the pure valuation rule, on synthetic ledgers (complete vs incomplete rate coverage) ----
describe("valueCashLedger — the rule itself", () => {
  const row = (o: Partial<CashLedgerRow> & { balanceCdf: number; balanceUsd: number }): CashLedgerRow => ({ date: new Date("2026-10-01T00:00:00Z"), type: "Revenue", description: "x", inCdf: 0, outCdf: 0, inUsd: 0, outUsd: 0, ...o });
  const carry = (cdf: number, usd: number) => row({ type: "Opening Balance", description: "BBF", balanceCdf: cdf, balanceUsd: usd });

  // ---- 2026-11-05: General Report Cash = Native USD + CDF ÷ rate, hand-calculated ----
  test("the owner's example: USD 1,000 + CDF 10,044,500 at the Finance rate 2,350 → 1,000 + 4,274.26 = 5,274.26 (CDF with no rate of its own is NOT left out)", () => {
    const v = valueCashLedger([carry(10_044_500, 1_000)], true, null, 2_350);
    near(v.generalReportUsd, 5_274.26, "5,274.26"); assert.equal(v.valuation, "full"); assert.equal(v.unconvertedCdf, 0); assert.equal(v.convertedCdf, 10_044_500);
    assert.equal(v.fallback.length, 1, "named as a fallback"); near(v.fallback[0].usd, 10_044_500 / 2_350); assert.equal(v.missing.length, 0);
    assert.deepEqual(v.balance, { cdf: 10_044_500, usd: 1_000 }, "the native balances (Dashboard / Cash Report) are unchanged");
  });
  test("CDF-only cash: 4,700,000 FC at 2,350 = 2,000.00 USD", () => { near(valueCashLedger([carry(4_700_000, 0)], true, null, 2_350).generalReportUsd, 2_000); });
  test("zero balances: 0", () => { const v = valueCashLedger([carry(0, 0)], true, null, 2_350); assert.equal(v.generalReportUsd, 0); assert.equal(v.fallback.length, 0); });
  test("negative balances are kept negative: USD −100, CDF −235,000 at 2,350 → −200", () => { near(valueCashLedger([carry(-235_000, -100)], true, null, 2_350).generalReportUsd, -200); });
  test("an own stored rate always wins over the Finance rate; only the rate-less movement uses the fallback; no double conversion", () => {
    const v = valueCashLedger([carry(0, 100), row({ inCdf: 230_000, rate: 2_300, balanceCdf: 230_000, balanceUsd: 100 }), row({ inCdf: 470_000, balanceCdf: 700_000, balanceUsd: 100 })], true, null, 2_350);
    near(v.generalReportUsd, 100 + 230_000 / 2_300 + 470_000 / 2_350, "100 + 100 + 200 = 400"); assert.equal(v.fallback.length, 1); assert.equal(v.fallback[0].cdf, 470_000);
    assert.equal(v.balance.usd, 100, "USD is never converted again");
  });
  test("opening balance: its own snapshot wins, else the Finance rate", () => {
    near(valueCashLedger([carry(2_350_000, 0)], true, 2_000, 2_350).generalReportUsd, 1_175, "snapshot 2,000"); near(valueCashLedger([carry(2_350_000, 0)], true, null, 2_350).generalReportUsd, 1_000, "Finance fallback");
  });
  test("an invalid Finance rate (0, negative, NaN) is ignored: the CDF is named as unconverted, never guessed", () => {
    for (const bad of [0, -1, NaN, Infinity]) { const v = valueCashLedger([carry(1_000_000, 50)], true, null, bad); assert.equal(v.valuation, "native-usd"); assert.equal(v.generalReportUsd, 50); assert.equal(v.unconvertedCdf, 1_000_000); assert.equal(v.fallback.length, 0); }
  });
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
