// 2026-11-19 — Current Reference Price in the Declarer Stock downloads (Excel / CSV / PDF share ONE sheet; Print renders that same sheet).
// The export cell must equal the View All screen cell (same helper: declarerReferencePriceIn), shown SEPARATELY from Purchase Unit Price and Landed Unit Cost, with Stock In / Stock Out / Balance, and must never invent a price.
// DB-free: synthetic rows in the exact DeclarerStockGroup row shape. The real /api/export files are checked in tests/inventoryDownloads.test.ts ("Current Reference Price in real files").
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const M = Module as any; const origLoad = M._load;
M._load = function (request: string, ...rest: unknown[]) {
  if (request === "next/navigation") return { redirect() {}, notFound() {}, useRouter: () => ({ refresh() {}, push() {}, replace() {} }), usePathname: () => "/inventory", useSearchParams: () => new URLSearchParams() };
  if (request === "next/cache") return { revalidatePath() {}, revalidateTag() {}, unstable_cache: (f: unknown) => f };
  if (request === "next/headers") return { cookies: async () => ({ get: () => undefined, set() {}, delete() {}, getAll: () => [] }), headers: async () => ({ get: () => null }) };
  return origLoad.call(this, request, ...rest);
};
/* eslint-disable @typescript-eslint/no-require-imports */
const { buildDeclarerStockExport, declarerReferencePriceIn } = require("../lib/inventoryExport") as typeof import("../lib/inventoryExport");
const { sheetPrintHtml, pdfColumnAlign } = require("../lib/clientExport") as typeof import("../lib/clientExport");
const GroupModal = require("../components/inventory/DeclarerStockGroupModal").default;
/* eslint-enable @typescript-eslint/no-require-imports */
type Cur = "CDF" | "USD";

const layer = (currency: Cur, unitCost: number, rate: number | null, fallback: number | null, remaining = 10) => ({ key: `${currency}${unitCost}`, remaining, quantity: remaining, costKnown: true, currency, exchangeRate: rate, fallbackRate: fallback, unitCost, declarationFee: 0, transportCost: 0, landedUnitCost: unitCost, valueRemaining: remaining * unitCost });
const mkRow = (name: string, over: Record<string, unknown>) => ({
  productId: `id-${name}`, productName: name, unit: "u", category: "Cat", status: "Active", deficit: false, quantity: 10, stockIn: 25, stockOut: 15, unitCost: 2_000, currency: "CDF", unitCostSource: "fifo-remaining-layers", stockValue: 20_000,
  supplierPrice: 2_000, declarationFee: 0, transportCost: 0, landedCost: 2_000, landedCurrency: "CDF", stockValueCdf: 20_000, stockValueUsd: 0, valueAtPurchaseRates: { CDF: 20_000, USD: null }, rateGap: [], valueAtCompanyRate: { CDF: 20_000, USD: null },
  slices: [], mixedCurrency: false, nativeByCurrency: { CDF: 20_000, USD: 0 }, unknownCostQuantity: 0, deficitQuantity: 0, layers: [layer("CDF", 2_000, null, null)], priceSet: null, ...over,
});
const set = (unitCost: number, currency: Cur, exchangeRate: number | null, fallbackRate: number | null) => ({ unitCost, currency, date: "2026-11-19", quantity: 10, exchangeRate, fallbackRate });
const rows = [
  mkRow("unset", {}),
  mkRow("cdf-set", { priceSet: set(2_500, "CDF", null, 2_300) }),
  mkRow("usd-set", { currency: "USD", unitCost: 20, layers: [layer("USD", 20, 2_000, 2_300)], valueAtPurchaseRates: { CDF: 400_000, USD: 200 }, priceSet: set(25, "USD", 2_000, 2_300) }),
  mkRow("mixed", { mixedCurrency: true, layers: [layer("CDF", 2_000, null, null, 5), layer("USD", 1, 2_000, 2_300, 5)], priceSet: set(3_000, "CDF", null, 2_300) }),
  mkRow("saved-rate", { priceSet: set(25, "USD", 2_000, 2_300) }),
  mkRow("finance-fallback", { priceSet: set(25, "USD", null, 2_300) }),
  mkRow("no-rate", { priceSet: set(25, "USD", null, null) }),
];
const group = { declarerId: "d", declarerName: "Dee", rows, totalQuantity: 70, totalValueByCurrency: new Map(), valueIn: { CDF: { total: 0, complete: true }, USD: { total: 0, complete: true } } } as never;
const REF = (cur: Cur) => `Current Reference Price (${cur})`;
const cellFromScreen = (html: string, name: string) => { const r = html.split("<tr").find((x) => x.includes(`>${name}`)) ?? ""; return (/data-col="reference-price"[^>]*>([\s\S]*?)<\/td>/.exec(r)?.[1] ?? "").replace(/<[^>]+>/g, "").trim(); };

describe("Declarer Stock export — Current Reference Price", () => {
  for (const cur of ["CDF", "USD"] as Cur[]) {
    test(`${cur}: columns are Product / Category / Stock In / Stock Out / Balance / Unit / Purchase / Landed / Current Reference Price / Stock Value / Status — and every export cell equals the shared helper (the View table no longer shows this column, 2026-11-19)`, () => {
      const sheet = buildDeclarerStockExport({ group, currency: cur, generatedAt: "now" });
      assert.deepEqual(sheet.columns, ["Product", "Category", "Stock In", "Stock Out", "Balance", "Unit", `Purchase Unit Price (${cur})`, `Landed Unit Cost (${cur})`, REF(cur), `Stock Value (${cur})`, "Status"]);
      const html = renderToStaticMarkup(createElement(GroupModal as never, { group, currency: cur, productCatalog: [], categories: [], canEdit: false, canSetPrice: false, onClose() {}, tz: "UTC" }));
      for (const r of rows) {
        const line = sheet.rows.find((x) => x[0] === r.productName)!;
        assert.doesNotMatch(html, /Current Reference Price/, "hidden on screen, 2026-11-19"); assert.equal(cellFromScreen(html, r.productName), "", "no reference-price cell on the screen");
        assert.equal(line[8], declarerReferencePriceIn(r as never, cur).text, "and == the shared helper");
        assert.deepEqual([line[2], line[3], line[4]], ["25", "15", "10"], "Stock In / Stock Out / Balance");
      }
    });
  }
  test("scenarios (CDF view): unset → landed cost; CDF set → exact; saved rate → converted unflagged; Finance fallback → flagged *; no rate → — (never 0, never invented)", () => {
    const by = Object.fromEntries(buildDeclarerStockExport({ group, currency: "CDF", generatedAt: "now" }).rows.map((r) => [String(r[0]), r]));
    assert.equal(by["unset"][8], "2,000 FC", "no Set New Price record: the existing fallback (the landed unit cost)");
    assert.equal(by["cdf-set"][8], "2,500 FC"); assert.equal(by["mixed"][8], "3,000 FC", "mixed-currency product: the price record's own currency");
    assert.equal(by["saved-rate"][8], "50,000 FC", "$25 × the rate saved on the price record (2,000), not today's 2,300"); assert.equal(by["finance-fallback"][8], "57,500 FC*", "$25 × active Finance 2,300, marked *");
    assert.equal(by["no-rate"][8], "—"); assert.notEqual(by["no-rate"][8], "0 FC");
  });
  test("scenarios (USD view): USD set → exact; a CDF price converts at its saved rate else the Finance rate (*), else —", () => {
    const by = Object.fromEntries(buildDeclarerStockExport({ group, currency: "USD", generatedAt: "now" }).rows.map((r) => [String(r[0]), r]));
    assert.equal(by["usd-set"][8], "$25"); assert.equal(by["saved-rate"][8], "$25");
    assert.match(String(by["cdf-set"][8]), /^\$1\.09\*$/, "2,500 FC at the Finance 2,300, flagged"); assert.equal(by["no-rate"][8], "$25", "a USD price needs no rate in the USD view");
  });
  test("the header facts say what the column is and count the * / — / not-set cases", () => {
    const s = buildDeclarerStockExport({ group, currency: "CDF", generatedAt: "now" }).subtitle;
    assert.match(s, /Current Reference Price = the latest Set New Price/); assert.match(s, /product with no Set New Price record/);
    assert.match(s, /marked \* converted at the active Finance exchange rate/); assert.match(s, /cannot be converted to CDF .* shown as —/);
  });
  test("Print and PDF carry the same sheet: the Reference column is in the print table and right-aligned like the other amounts; Central's 7-column alignment is unchanged", () => {
    const sheet = buildDeclarerStockExport({ group, currency: "CDF", generatedAt: "now" });
    const html = sheetPrintHtml(sheet); assert.ok(html.includes(`>${REF("CDF")}</th>`)); assert.ok(html.includes(">57,500 FC*</td>") || html.includes(">57,500 FC*<"));
    const al = pdfColumnAlign(sheet.columns); assert.equal(al.length, sheet.columns.length); assert.equal(al[8], "right"); assert.equal(al[5], "left");
    assert.deepEqual(pdfColumnAlign(["Product", "Category", "Quantity", "Unit", "Price per Product (CDF)", "Stock Value (CDF)", "Status"]), ["left", "left", "right", "left", "right", "right", "left"]);
  });
  test("historical costs are untouched by the reference column: Purchase Unit Price and Landed Unit Cost cells are the same with and without a price record", () => {
    const withSet = buildDeclarerStockExport({ group: { ...(group as object), rows: [rows[1]] } as never, currency: "CDF", generatedAt: "now" }).rows[0];
    const without = buildDeclarerStockExport({ group: { ...(group as object), rows: [{ ...rows[1], priceSet: null }] } as never, currency: "CDF", generatedAt: "now" }).rows[0];
    assert.deepEqual([withSet[6], withSet[7], withSet[9]], [without[6], without[7], without[9]]); assert.notEqual(withSet[8], without[8]);
  });
});
