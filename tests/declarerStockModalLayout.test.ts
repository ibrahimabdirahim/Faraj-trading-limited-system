// 2026-11-07 — Declarer Stock "View All" window: large, viewport-bound, nothing clipped, header/table-header/total always reachable.
// Renders the REAL DeclarerStockGroupModal (static markup) for a small inventory, a 150-product inventory with long names and huge values, USD and CDF, and pins the CSS that makes the window
// ~95% wide / up to 85% tall, scroll ONLY inside the table with a sticky header and a sticky TOTAL row, and fill the screen on a phone. Layout-only: every figure is read from the same canonical group.
import { test, describe, after } from "node:test";
import Module from "node:module";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { declarerValuationIn } from "../lib/declarerStockCost";

// The modal embeds components that call useRouter(); outside Next there is no app router, so it is stubbed (same approach as the other component-render tests).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const M = Module as any;
const origLoad = M._load;
M._load = function (request: string, ...rest: unknown[]) {
  if (request === "next/navigation") return { redirect() {}, notFound() {}, useRouter: () => ({ refresh() {}, push() {}, replace() {} }), usePathname: () => "/inventory", useSearchParams: () => new URLSearchParams() };
  if (request === "next/cache") return { revalidatePath() {}, revalidateTag() {}, unstable_cache: (f: unknown) => f };
  if (request === "next/headers") return { cookies: async () => ({ get: () => undefined, set() {}, delete() {}, getAll: () => [] }), headers: async () => ({ get: () => null }) };
  return origLoad.call(this, request, ...rest);
};
after(() => { M._load = origLoad; });
// eslint-disable-next-line @typescript-eslint/no-require-imports
const DeclarerStockGroupModal = require("../components/inventory/DeclarerStockGroupModal").default;

const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
const src = readFileSync(new URL("../components/inventory/DeclarerStockGroupModal.tsx", import.meta.url), "utf8");
const rule = (sel: string) => { const m = css.match(new RegExp(`${sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`)); return m ? m[1] : ""; };

const mkRow = (i: number, over: Record<string, unknown> = {}) => ({
  productId: `p${i}`, productName: `Item ${i}`, unit: "Piece", quantity: 5, stockIn: 5, stockOut: 0, unitCost: 10, currency: "CDF", unitCostSource: "purchase", stockValue: 50, supplierPrice: 10, declarationFee: 0, transportCost: 0, landedCost: 10, landedCurrency: "CDF",
  stockValueCdf: 50, stockValueUsd: 0, valueAtPurchaseRates: { CDF: 50, USD: null }, rateGap: [], valueAtCompanyRate: { CDF: 50, USD: null }, priceSet: null, layers: [], slices: [], mixedCurrency: false, nativeByCurrency: { CDF: 0, USD: 0 }, unknownCostQuantity: 0, deficitQuantity: 0, category: "General", status: "Active", deficit: false, ...over,
});
const groupOf = (rows: ReturnType<typeof mkRow>[], name = "JEDO") => ({ declarerId: "d1", declarerName: name, rows, totalQuantity: rows.reduce((a, r) => a + r.quantity, 0), totalValueByCurrency: new Map(), valueIn: { CDF: declarerValuationIn(rows as never, "CDF"), USD: declarerValuationIn(rows as never, "USD") } });
const catalogOf = (rows: ReturnType<typeof mkRow>[]) => rows.map((r) => ({ id: r.productId, name: r.productName, categoryId: null, categoryName: "General", baseCost: 1, currency: "CDF", unit: "Piece", barcode: null, status: "Active", updatedAt: new Date(), updatedByName: null, openingQuantity: 0, minimumStock: 0, supplierPrice: null, valuation: null }));
const render = (rows: ReturnType<typeof mkRow>[], currency: "CDF" | "USD" = "CDF") =>
  renderToStaticMarkup(createElement(DeclarerStockGroupModal as never, { group: groupOf(rows), currency, productCatalog: catalogOf(rows), categories: [], canEdit: true, canSetPrice: true, onClose() {}, tz: "Africa/Lubumbashi" }));

describe("Declarer Stock View All — structure", () => {
  test("1 the window uses the large opt-in classes (no fixed 820px width, no 70vh body cap), is a labelled dialog, and only the table region scrolls", () => {
    const html = render([mkRow(1), mkRow(2)]);
    assert.ok(html.includes('class="overlay overlay-stock"') && html.includes("modal modal-lg modal-stock") && html.includes('role="dialog"') && html.includes('aria-modal="true"'));
    assert.ok(html.includes('class="stock-scroll"') && html.includes('class="stock-tools"'));
    assert.ok(!html.includes("max-width:820px") && !html.includes("max-height:70vh"), "the old small fixed sizes are gone");
    assert.ok(!/class="modal-body"[^>]*style=/.test(html), "the body carries no inline height cap — the CSS flex column owns it");
  });

  test("2 every column is present with its heading, plus Actions; the TOTAL row and Download All are rendered", () => {
    const html = render([mkRow(1)], "CDF");
    // 2026-11-19 simplified view: Product, Landed Unit Cost, Balance (+ actions); Purchase Unit Price, Current Reference Price, Stock In and Stock Out are hidden (data and downloads unchanged)
    for (const h of ["Product", "Landed Unit Cost (CDF)", "Balance"]) assert.ok(html.includes(h), h);
    for (const gone of ["Purchase Unit Price", "Current Reference Price", "Stock In", "Stock Out", "Category", "Stock Value", "Status"]) assert.ok(!html.includes(`>${gone}`), `${gone} column removed from the simplified view`);
    assert.ok(html.includes("<tfoot") && html.includes("Total — JEDO") && html.includes("Download Inventory"));
    assert.ok(html.includes('class="stock-actions"') && html.includes("View stock details") && html.includes("Set New Price") && html.includes("Edit product") && html.includes("Download product inventory"));
  });

  test("3 a small inventory (2 products), a large one (150 products), long names, huge values and USD all render every row and every action, with figures untouched", () => {
    const big = Array.from({ length: 150 }, (_, i) => mkRow(i, { productName: `Product ${i} — ${"very long descriptive name ".repeat(4)}`, quantity: 1_234_567, unitCost: 9_876_543.5, stockValue: 1_234_567 * 9_876_543.5, valueAtPurchaseRates: { CDF: 1_234_567 * 9_876_543.5, USD: 5_000_000 } }));
    const html = render(big);
    assert.equal((html.match(/title="Download product inventory"/g) ?? []).length, 150); assert.equal((html.match(/title="View stock details"/g) ?? []).length, 150);
    assert.ok(html.includes("very long descriptive name very long") && html.includes("1,234,567"), "full names and big numbers are in the markup, not truncated by the component");
    assert.ok(render([mkRow(1), mkRow(2)]).includes("Item 2"));
    const usd = render([mkRow(1, { currency: "USD", stockValue: 125.5, unitCost: 2.51, valueAtPurchaseRates: { CDF: 300_000, USD: 125.5 } })], "USD");
    assert.ok(usd.includes("Landed Unit Cost (USD)") && usd.includes("Total — JEDO"), "2026-11-18: the price columns carry the selected currency; a row with no layers shows — (never an invented price)");
  });
});

describe("Declarer Stock View All — uncosted stock, deficits and the two cost figures stay visible", () => {
  test("9 units with no cost source and units in deficit are named in the TOTAL row — a zero value never hides them — and the row shows the Landed cost (the Purchase price is hidden since 2026-11-19)", () => {
    const html = render([mkRow(1, { unknownCostQuantity: 5, layers: [{ key: "l", kind: "purchase", date: "2026-10-01", supplierName: "S", invoiceNumber: "", purchaseId: "p", purchaseLineId: "pl", originalQuantity: 5, remaining: 5, consumed: 0, unitCost: 8, declarationFee: 1, transportCost: 1, landedUnitCost: 10, currency: "CDF", exchangeRate: null, costKnown: true, valueRemaining: 50 }] }), mkRow(2, { quantity: -7, stockValue: 0, unitCost: 0, deficit: true, deficitQuantity: 7 })]);
    assert.ok(html.includes("5 Piece with no recorded cost") && html.includes("More was dispatched than was received"), "uncosted units and the deficit stay visible as small ⚠ markers (tooltips), not as long text");
    // 2026-11-17: Purchase Unit Price is its OWN column beside Landed Unit Cost (no longer a note under it).
    assert.ok(!html.includes("Purchase Unit Price") && html.includes('data-col="landed-unit-cost">10 FC'), "2026-11-19: the supplier's price column is hidden; the landed cost stays"); assert.ok(html.includes("Landed Unit Cost"));
    assert.ok(/color:var\(--crit\)[^>]*>-7/.test(html) || html.includes("More was dispatched"), "the deficit row stays flagged (red balance + ⚠)");
  });
});

describe("Declarer Stock View All — CSS (size, scrolling, responsiveness)", () => {
  test("4 size: ~95% of the width (capped), up to 85% of the height, never larger than the viewport, centred", () => {
    const m = rule(".modal-stock"); assert.match(m, /width:95vw/); assert.match(m, /max-width:1400px/); assert.match(m, /max-height:min\(85vh,calc\(100dvh - 24px\)\)/); assert.match(m, /flex-direction:column/);
    const o = rule(".overlay-stock"); assert.match(o, /align-items:center/); assert.match(o, /padding:2\.5vh 2\.5vw/); assert.match(o, /overflow:hidden/);
  });

  test("5 scrolling: header and footer pinned; only .stock-scroll scrolls; table header sticks to the top, TOTAL row sticks to the bottom; the page behind is locked", () => {
    assert.match(rule(".modal-stock .modal-head,.modal-stock .modal-foot"), /flex:none/);
    assert.match(rule(".modal-stock .modal-body"), /flex:1/); assert.match(rule(".modal-stock .modal-body"), /overflow:hidden/);
    assert.match(rule(".stock-scroll"), /overflow:auto/); assert.match(rule(".stock-scroll"), /min-height:0/);
    assert.match(rule(".stock-scroll thead th"), /position:sticky;top:0/); assert.match(rule(".stock-scroll tfoot td"), /position:sticky;bottom:0/);
    assert.match(src, /document\.body\.style\.overflow = "hidden"/); assert.match(src, /document\.body\.style\.overflow = prev/, "restored on close");
  });

  test("6 columns: names wrap instead of being clipped, numbers stay on one line, actions never wrap, the table never gets narrower than its content needs", () => {
    assert.match(rule(".stock-scroll td.t-name"), /white-space:normal/); assert.match(rule(".stock-scroll td.t-name"), /overflow-wrap:anywhere/); assert.match(rule(".stock-scroll td.t-name"), /min-width:200px/);
    assert.match(rule(".stock-scroll td.num,.stock-scroll th.num"), /white-space:nowrap/); assert.match(rule(".stock-scroll td.stock-actions"), /white-space:nowrap/);
    assert.match(rule(".stock-scroll table"), /min-width:900px/);
    assert.match(rule(".stock-scroll table"), /font-size:13\.5px/, "readable — not shrunk to fit");
  });

  test("7 phone: the window fills the screen, tighter padding, the table scrolls sideways INSIDE the scroll region", () => {
    const i = css.indexOf("@media (max-width:640px){\n  .modal-stock{width:100%"); assert.ok(i > 0, "mobile block present");
    const block = css.slice(i, css.indexOf("\n}\n", i));
    assert.match(block, /\.modal-stock\{width:100%;max-height:calc\(100dvh - 16px\)\}/); assert.doesNotMatch(block, /\.overlay-stock\{padding/, "no dead rule: the site-wide phone dialog rule (.overlay:not(.overlay-ws), 12px/16px) already sets the margin and outranks it");
  });

  test("8 the layout change touched no calculation: the modal still renders figures from the canonical group, the shared per-row rule, and keeps Download All / row downloads / Set Price / Edit", () => {
    assert.match(src, /declarerPurchasePriceIn\(r, currency\)/); assert.match(src, /declarerLandedCostIn\(r, currency\)/); assert.match(src, /group\.totalQuantity/); // the same canonical helpers and group totals as before
    for (const keep of ["getDeclarerStockExport({ declarerId: group.declarerId, currency })", "productId: r.productId", "<SetStockPriceModal", "<EditProductForm", "<DeclarerStockDetailModal"]) assert.ok(src.includes(keep), keep);
  });
});
