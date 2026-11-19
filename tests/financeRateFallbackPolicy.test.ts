// 2026-11-19 — System-wide Finance exchange-rate fallback policy. One typed reporting conversion (lib/reportingConversion.ts, re-exported by lib/rateResolution.ts):
//   saved historical rate FIRST → active Finance rate (estimated, ≈) → NOT CONVERTED (never 0, never invented).
// It is a REPORTING/VALUATION policy only: account balances, saved rates, FIFO layers and every record stay exactly as they are.
// Requirement → test map (1–12 of the brief): 1 saved precedence · 2 Finance fallback · 3 NOT CONVERTED · 4 invalid rates · 5 CDF→USD · 6 USD→CDF · 7 no double conversion · 8 totals reconcile ·
// 9 account balances untouched · 10 Transport Dashboard/FP/General Report · 11 screen vs exports (also tests/declarerViewAllCurrency, declarerReferencePriceExport, inventoryDownloads) · 12 changing the Finance rate rewrites nothing.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import Module from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { convertForReporting, sumConversions, validRate, resolveRate, ESTIMATE_MARK, NOT_CONVERTED_LABEL, FALLBACK_NOTE, NOT_CONVERTED_NOTE } from "../lib/rateResolution";
import * as pure from "../lib/reportingConversion";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const M = Module as any; const origLoad = M._load;
M._load = function (request: string, ...rest: unknown[]) {
  if (request === "next/navigation") return { redirect() {}, notFound() {}, useRouter: () => ({ refresh() {}, push() {}, replace() {} }), usePathname: () => "/inventory", useSearchParams: () => new URLSearchParams() };
  if (request === "next/cache") return { revalidatePath() {}, revalidateTag() {}, unstable_cache: (f: unknown) => f };
  if (request === "next/headers") return { cookies: async () => ({ get: () => undefined, set() {}, delete() {}, getAll: () => [] }), headers: async () => ({ get: () => null }) };
  return origLoad.call(this, request, ...rest);
};
const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const code = (p: string) => read(p).split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");

describe("the typed reporting conversion", () => {
  test("1 a valid SAVED rate always wins over the Finance rate (even when they differ), unflagged", () => {
    const c = convertForReporting(2_300_000, "CDF", "USD", 2_300, 2_500);
    assert.deepEqual([c.value, c.basis, c.rate, c.estimated, c.notConverted], [1_000, "SAVED_RATE", 2_300, false, false]);
    assert.deepEqual([c.originalAmount, c.originalCurrency, c.targetCurrency], [2_300_000, "CDF", "USD"], "original amount and currency stay available");
  });
  test("2 no saved rate → the active Finance rate, an ESTIMATE marked ≈", () => {
    for (const saved of [null, undefined, 0, -5, NaN, Infinity, "", "abc"]) { const c = convertForReporting(2_500_000, "CDF", "USD", saved, 2_500); assert.deepEqual([c.value, c.basis, c.estimated], [1_000, "FINANCE_FALLBACK", true], String(saved)); }
    assert.equal(ESTIMATE_MARK, "≈"); assert.match(FALLBACK_NOTE, /≈ = estimated.*active Finance exchange rate.*no saved historical rate/);
  });
  test("3 neither rate → NOT CONVERTED: value null (never 0), flagged, original kept", () => {
    const c = convertForReporting(2_500_000, "CDF", "USD", null, null); assert.deepEqual([c.value, c.basis, c.rate, c.notConverted, c.estimated], [null, "UNAVAILABLE", null, true, false]);
    assert.equal(NOT_CONVERTED_LABEL, "NOT CONVERTED"); assert.match(NOT_CONVERTED_NOTE, /excluded from converted totals/); assert.notEqual(c.value, 0);
  });
  test("4 zero / negative / NaN / Infinity / empty / text rates are rejected everywhere (validRate, resolveRate, the conversion)", () => {
    for (const bad of [0, -1, NaN, Infinity, -Infinity, "", "x", null, undefined, {}]) { assert.equal(validRate(bad), null, String(bad)); assert.equal(convertForReporting(100, "CDF", "USD", bad, bad).basis, "UNAVAILABLE", String(bad)); assert.equal(resolveRate({ own: bad, source: bad, fallback: bad }).source, "none"); }
    assert.equal(validRate("2300"), 2_300, "a numeric string is a valid rate");
  });
  test("5 CDF → USD divides, 6 USD → CDF multiplies (rate = CDF per 1 USD)", () => {
    assert.equal(convertForReporting(2_350_000, "CDF", "USD", 2_350, null).value, 1_000); assert.equal(convertForReporting(1_000, "USD", "CDF", 2_350, null).value, 2_350_000);
    assert.equal(convertForReporting(1_000, "USD", "CDF", null, 2_300).value, 2_300_000); assert.equal(convertForReporting(1_000, "USD", "CDF", null, 2_300).basis, "FINANCE_FALLBACK");
    assert.equal(convertForReporting(0, "CDF", "USD", null, null).value, 0, "a zero amount is exactly 0 (nothing to convert), not NOT CONVERTED");
  });
  test("7 nothing is converted twice: the same currency is returned exactly, through no rate; a converted figure is never re-converted by the total", () => {
    for (const [saved, fin] of [[2_300, 2_500], [null, 2_500], [null, null]]) { const c = convertForReporting(123.45, "USD", "USD", saved, fin); assert.deepEqual([c.value, c.basis, c.rate], [123.45, "SAME_CURRENCY", null]); }
    const parts = [convertForReporting(2_300_000, "CDF", "USD", 2_300, 2_500), convertForReporting(500, "USD", "USD", 2_300, 2_500)]; assert.equal(sumConversions(parts).total, 1_500);
  });
  test("8 a management total reconciles with its components: converted parts add up, NOT CONVERTED parts are excluded AND listed, estimated ones are counted", () => {
    const parts = [convertForReporting(2_300_000, "CDF", "USD", 2_300, 2_500), convertForReporting(2_500_000, "CDF", "USD", null, 2_500), convertForReporting(900_000, "CDF", "USD", null, null)];
    const t = sumConversions(parts); assert.equal(t.total, 1_000 + 1_000); assert.equal(t.estimatedCount, 1); assert.equal(t.notConvertedCount, 1); assert.deepEqual(t.notConverted, [{ amount: 900_000, currency: "CDF" }]);
    assert.equal(t.total, parts.reduce((a, p) => a + (p.value ?? 0), 0), "total = Σ components (the unconverted one contributes nothing and is not a 0 line)");
  });
  test("12 changing the active Finance rate moves ONLY fallback amounts: every saved-rate conversion is identical under any Finance rate (history is never rewritten)", () => {
    for (const fin of [null, 1_000, 2_300, 9_999]) { const c = convertForReporting(4_600_000, "CDF", "USD", 2_300, fin); assert.deepEqual([c.value, c.basis], [2_000, "SAVED_RATE"], `finance ${fin}`); }
    assert.notEqual(convertForReporting(4_600_000, "CDF", "USD", null, 2_300).value, convertForReporting(4_600_000, "CDF", "USD", null, 2_000).value, "only a fallback amount follows the Finance rate");
  });
  test("one implementation: lib/rateResolution re-exports the pure module (no second copy), and the pure module has no database / server-only import (client-safe)", () => {
    assert.equal(convertForReporting, pure.convertForReporting); assert.equal(validRate, pure.validRate);
    const src = code("lib/reportingConversion.ts"); assert.doesNotMatch(src, /from "\.\/db"|@prisma|server-only/);
  });
});

describe("the helper is the ONE place the Finance fallback lives for reporting conversions", () => {
  test("Declarer unit-price / landed-cost / value helpers and Branch Stock both call convertForReporting (no private rate arithmetic left in them)", () => {
    assert.match(code("lib/inventoryExport.ts"), /convertForReporting\(amount, from === "USD" \? "USD" : "CDF", to, rate, fallback \?\? null\)/);
    assert.doesNotMatch(code("lib/inventoryExport.ts"), /convertOneWay/, "inventoryExport no longer has its own conversion arithmetic");
    assert.match(code("lib/distribution.ts"), /convertForReporting\(nativeValue, valuationCur, "CDF", null, rate\)/);
  });
  test("9 account balances are untouched: the Finance fallback exists only in valuation/exposure/report modules — never in the account folds, statements, settlement math or payment allocation", () => {
    for (const f of ["lib/accountSigns.ts", "lib/currencySettlementMath.ts", "lib/customers.ts", "lib/branchBalances.ts", "lib/paymentAllocation.ts", "lib/statementExportRows.ts"]) if (fs.existsSync(path.join(__dirname, "..", f))) assert.doesNotMatch(code(f), /getActiveFinanceRate|convertForReporting|finance-fallback/, f);
    const metrics = code("lib/metrics.ts"); assert.equal((metrics.match(/getActiveFinanceRate/g) ?? []).length, 2, "metrics.ts: the import and the ONE cash-valuation call (getCashHistorical) — the supplier/branch/customer/declarer folds never read it");
    assert.match(metrics, /getCashHistorical[\s\S]{0,400}getActiveFinanceRate\(\)/);
  });
  test("12 saving a new Finance rate only APPENDS an ExchangeRate row — it updates no transaction, statement, balance or saved rate", () => {
    const a = read("app/actions.ts"); const body = a.slice(a.indexOf("export async function setExchangeRate"), a.indexOf("\n}\n", a.indexOf("export async function setExchangeRate")));
    assert.match(body, /prisma\.exchangeRate\.create/); assert.doesNotMatch(body, /\.(update|updateMany|delete|deleteMany|upsert)\(/, "no historical row is rewritten");
  });
});

// ---------------------------------------------------------------- database-backed (local test DB only)
import { prisma } from "../lib/db";
let dbReady = false;
const url = process.env.DATABASE_URL ?? /^DATABASE_URL\s*=\s*"?([^"\n]+)"?/m.exec(fs.existsSync(path.join(__dirname, "..", ".env")) ? read(".env") : "")?.[1] ?? "";
test("10 Transport Payable is ONE figure: Dashboard == Financial Position == General Report == the shared position (CDF, USD and the USD value)", async (t) => {
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) return t.skip("not a local test database");
  try { await prisma.$queryRaw`SELECT 1`; dbReady = true; } catch { return t.skip("database not reachable"); }
  const { getDashboardOverview } = await import("../lib/dashboardOverview"); const { getManagementSummary, getGeneralReportUsd } = await import("../lib/managementSummary"); const { getTransportPayablePosition } = await import("../lib/drivers");
  const [o, s, pos] = [await getDashboardOverview(), await getManagementSummary(), await getTransportPayablePosition()]; const g = await getGeneralReportUsd(s);
  const fp = o.financialPosition.rows.find((r) => r.key === "transport")!;
  assert.equal(Math.round(o.transport.usdEquivalent * 100), Math.round(g.transport * 100)); assert.equal(Math.round(fp.usd * 100), Math.round(g.transport * 100)); assert.equal(Math.round(pos.usd * 100), Math.round(g.transport * 100));
  assert.equal(o.transport.cdf, s.transport.cdf); assert.equal(o.transport.usd, s.transport.usd);
});
test("Branch Stock (real rows): the native currency is exact (SAME_CURRENCY); the other currency is the ESTIMATE at the active Finance rate (≈) — or NOT CONVERTED when no rate exists, never a silent 0", async (t) => {
  if (!dbReady) return t.skip("database not reachable / not a local test database");
  const { getBranchStockRowsForBranches } = await import("../lib/distribution"); const { getActiveFinanceRate } = await import("../lib/rateResolution");
  const ids = (await prisma.branch.findMany({ select: { id: true } })).map((b) => b.id); const rows = [...(await getBranchStockRowsForBranches(ids)).values()].flat().filter((r) => r.stockValue !== 0);
  const fin = await getActiveFinanceRate();
  for (const r of rows) {
    const own = r.costCurrency === "USD" ? "USD" : "CDF", other = own === "USD" ? "CDF" : "USD";
    assert.equal(r.valueBasis?.[own], "SAME_CURRENCY", r.productName); assert.equal(own === "USD" ? r.stockValueUsd : r.stockValueCdf, r.stockValue, "native value exact");
    if (fin) { assert.equal(r.valueBasis?.[other], "FINANCE_FALLBACK", r.productName); const exp = own === "USD" ? r.stockValue * fin : r.stockValue / fin; assert.ok(Math.abs((other === "USD" ? r.stockValueUsd : r.stockValueCdf) - exp) < 1e-6, "value = native ×/÷ the Finance rate"); }
    else assert.equal(r.valueBasis?.[other], "UNAVAILABLE");
  }
});
test("Branch Stock screen: ≈ with the explanatory tooltip on an estimated side, NOT CONVERTED on an unconvertible side (static render)", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const Table = require("../components/inventory/BranchStockTable").default;
  const row = (basis: { CDF: string; USD: string }) => ({ productId: "p", productName: "Cement", unit: "bags", quantity: 10, unitCost: 100, costCurrency: "USD", stockValue: 1_000, stockValueCdf: 2_300_000, stockValueUsd: 1_000, valueBasis: basis, costedQuantity: 10, uncostedQuantity: 0, baseCost: 0, baseCostCurrency: "USD", sellingPrice: null, priceCurrency: null });
  const html = (basis: { CDF: string; USD: string }) => renderToStaticMarkup(createElement(Table as never, { branches: [{ id: "b", name: "Branch B" }], stockByBranch: { b: [row(basis)] }, canViewPricing: false, editableBranchIds: [] } as never));
  const est = html({ CDF: "FINANCE_FALLBACK", USD: "SAME_CURRENCY" }); assert.ok(est.includes("2,300,000 FC") && est.includes("≈") && est.includes("title=\"≈ = estimated"), "estimated side marked ≈ with the tooltip");
  const none = html({ CDF: "UNAVAILABLE", USD: "SAME_CURRENCY" }); assert.ok(none.includes("NOT CONVERTED") && !none.includes("2,300,000 FC"), "unconvertible side says NOT CONVERTED instead of a number");
});
test.after?.(async () => { M._load = origLoad; await prisma.$disconnect(); });
