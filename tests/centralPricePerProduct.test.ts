// 2026-11-17 S3 + S5 — Central Stock "Price per Product" and single-currency downloads.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { centralUnitPrice, centralTotal, centralLandedValue } from "../lib/centralStockDisplay";
import { buildCentralStockExport, type CentralExportRow } from "../lib/inventoryExport";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const row = (o: Partial<CentralExportRow> & { productName: string }): CentralExportRow => ({
  productId: o.productName, unit: "bags", available: 100, unitCost: 1_000, costCurrency: "CDF", costed: true, stockValueCdf: 100_000, stockValueUsd: 40, rateGapCdf: false, rateGapUsd: false, category: null, status: "Active", ...o,
});
const mixed = [
  row({ productName: "Native CDF" }),                                                         // recorded in CDF, value $40 at saved rates
  row({ productName: "Native USD", unitCost: 2, costCurrency: "USD", stockValueUsd: 200, stockValueCdf: 500_000 }),
  row({ productName: "Gap", unitCost: 3, costCurrency: "USD", stockValueUsd: 300, stockValueCdf: 0, rateGapCdf: true }), // USD cost, no saved rate into CDF
  row({ productName: "No cost", costed: false, unitCost: 777, stockValueCdf: 0, stockValueUsd: 0 }),                       // catalogue base-cost fallback only
  row({ productName: "Empty", available: 0, stockValueCdf: 0, stockValueUsd: 0 }),
];

describe("S3 — Price per Product (pure)", () => {
  test("1 the recorded currency shows the exact recorded landed cost; the other currency is value ÷ quantity from saved rates", () => {
    assert.equal(centralUnitPrice(mixed[0], "CDF"), 1_000); assert.equal(centralUnitPrice(mixed[0], "USD"), 0.4);
    assert.equal(centralUnitPrice(mixed[1], "USD"), 2); assert.equal(centralUnitPrice(mixed[1], "CDF"), 5_000);
  });
  test("2 quantity × price reproduces the Stock Value in the selected currency", () => {
    for (const r of mixed.slice(0, 2)) for (const c of ["CDF", "USD"] as const) assert.ok(Math.abs(r.available * centralUnitPrice(r, c)! - centralLandedValue(r, c)!) < 1e-6);
  });
  test("3 no recorded cost → null (never the base-cost fallback); a missing saved rate → null (never converted at today's rate); nothing on hand in the other currency → null", () => {
    assert.equal(centralUnitPrice(mixed[3], "CDF"), null); assert.equal(centralUnitPrice(mixed[3], "USD"), null);
    assert.equal(centralUnitPrice(mixed[2], "CDF"), null); assert.equal(centralUnitPrice(mixed[2], "USD"), 3);
    assert.equal(centralUnitPrice(mixed[4], "USD"), null); assert.equal(centralUnitPrice(mixed[4], "CDF"), 1_000);
  });
  test("4 the table shows the column through the shared helper, per selected currency, with a dash + reason for an unavailable price; totals still come from centralTotal", () => {
    const t = read("components/inventory/WarehouseStockTable.tsx");
    assert.match(t, /h\(`Price per Product \(\$\{currency\}\)`, "price", "num"\)/); assert.match(t, /centralUnitPrice\(r, currency\)/); assert.match(t, /unitMoney\(price, currency\)/);
    assert.match(t, /centralTotal\(rows, currency\)/); assert.doesNotMatch(t.replace(/\/\/.*$/gm, ""), /baseCost/);
  });
  test("5 adding the column changes no total", () => { assert.equal(centralTotal(mixed, "CDF").total, 100_000 + 500_000); assert.equal(centralTotal(mixed, "USD").total, 40 + 200 + 300); });
});

describe("S5 — Central downloads are single-currency", () => {
  const sheet = (currency: "CDF" | "USD") => buildCentralStockExport({ rows: mixed, currency, generatedAt: "now" });
  test("6 USD sheet: every price and value is USD only — no FC anywhere in the data rows; CDF sheet: no $", () => {
    const usd = sheet("USD"), cdf = sheet("CDF");
    for (const r of usd.rows) for (const cell of [r[4], r[5]]) assert.doesNotMatch(String(cell), /FC/);
    for (const r of cdf.rows) for (const cell of [r[4], r[5]]) assert.doesNotMatch(String(cell), /\$/);
    assert.deepEqual(usd.columns.slice(4, 6), ["Price per Product (USD)", "Stock Value (USD)"]); assert.deepEqual(cdf.columns.slice(4, 6), ["Price per Product (CDF)", "Stock Value (CDF)"]);
    assert.match(usd.subtitle, /Currency: USD/); assert.match(cdf.subtitle, /Currency: CDF/);
  });
  test("7 a USD-cost product is converted with its saved rates for the CDF sheet; an unconvertible one is flagged, not guessed", () => {
    const cdf = sheet("CDF"); const byName = (n: string) => cdf.rows.find((r) => r[0] === n)!;
    assert.equal(byName("Native USD")[4], "5,000 FC"); assert.equal(byName("Gap")[4], "—"); assert.equal(byName("Gap")[5], "—"); assert.equal(byName("No cost")[4], "—");
    assert.match(cdf.subtitle, /not valued in CDF/); assert.match(cdf.subtitle, /with no price in CDF/);
  });
  test("8 totals reconcile with the screen (same centralTotal) in both currencies, and per-product downloads use the same builder", () => {
    for (const c of ["CDF", "USD"] as const) assert.equal(sheet(c).totalValue, centralTotal(mixed, c).total);
    const one = buildCentralStockExport({ rows: mixed, currency: "USD", generatedAt: "now", productId: "Native USD" });
    assert.equal(one.rows[0][4], "$2"); assert.equal(one.scope, "product"); assert.equal(one.totalValue, 200);
  });
  test("9 the builder never prints the native cost currency directly", () => {
    const src = read("lib/inventoryExport.ts"); const fn = src.slice(src.indexOf("export function buildCentralStockExport"));
    assert.doesNotMatch(fn.slice(0, fn.indexOf("\n}\n")), /unitMoney\(r\.unitCost/);
  });
});

describe("opening-quantity products (2026-11-17)", () => {
  test("a recorded valuation cost (catalogue opening cost the engine actually used) is shown; an unset/zero cost is '—', never 0 and never assumed — in both currencies", () => {
    const opening = row({ productName: "Opening 777", available: 3, unitCost: 777, costCurrency: "CDF", costed: true, stockValueCdf: 2_331, stockValueUsd: 0.93, rateGapUsd: false });
    assert.equal(centralUnitPrice(opening, "CDF"), 777); assert.ok(Math.abs(centralUnitPrice(opening, "USD")! - 0.31) < 1e-9);
    const unset = row({ productName: "Opening 0", available: 3, unitCost: 0, costCurrency: "CDF", costed: true, stockValueCdf: 0, stockValueUsd: 0 });
    assert.equal(centralUnitPrice(unset, "CDF"), null); assert.equal(centralUnitPrice(unset, "USD"), null);
    const sheet = buildCentralStockExport({ rows: [unset], currency: "CDF", generatedAt: "now" }); assert.equal(sheet.rows[0][4], "—", "downloads agree with the screen");
  });
});
