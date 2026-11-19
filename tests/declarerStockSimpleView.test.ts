// 2026-11-18 — SIMPLIFIED Declarer Stock product view (owner request): a product shows only Product, Purchase Unit Price, Landed Unit Cost, Stock In, Stock Out and Balance. FIFO layer counts, cost-source notes,
// "reference only" price notes and long explanations are gone from the visible view (kept in the records and under "Cost & movement history"); a product with no recorded price shows "—" + a small ⚠ and still counts
// its quantity. Presentation only: Stock In / Stock Out are derived from the SAME FIFO replay, so Balance = Stock In − Stock Out always.
import { test, describe, after, before } from "node:test";
import Module from "node:module";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { declarerPurchasePriceIn } from "../lib/inventoryExport";
import { declarerValuationIn } from "../lib/declarerStockCost";
import { replayFifo, type FifoInflow, type FifoOutflow } from "../lib/declarerFifo";
import { declarerStockRowFromFifo, getDeclarerStockByDeclarer } from "../lib/declarers";
import { prisma } from "../lib/db";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const M = Module as any; const origLoad = M._load;
M._load = function (request: string, ...rest: unknown[]) {
  if (request === "next/navigation") return { redirect() {}, notFound() {}, useRouter: () => ({ refresh() {}, push() {}, replace() {} }), usePathname: () => "/inventory", useSearchParams: () => new URLSearchParams() };
  if (request === "next/cache") return { revalidatePath() {}, revalidateTag() {}, unstable_cache: (f: unknown) => f };
  if (request === "next/headers") return { cookies: async () => ({ get: () => undefined, set() {}, delete() {}, getAll: () => [] }), headers: async () => ({ get: () => null }) };
  return origLoad.call(this, request, ...rest);
};
let dbOk = false;
before(async () => { try { await prisma.$queryRaw`SELECT 1`; dbOk = true; } catch { dbOk = false; } });
after(async () => { M._load = origLoad; await prisma.$disconnect(); });
// eslint-disable-next-line @typescript-eslint/no-require-imports
const GroupModal = require("../components/inventory/DeclarerStockGroupModal").default;
const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

const D = (s: string) => new Date(`${s}T00:00:00.000Z`);
const inflow = (id: string, date: string, quantity: number, unitCost: number, currency: string, rate: number | null, costKnown = true): FifoInflow => ({ key: id, kind: costKnown ? "purchase" : "adjustment", date: D(date), createdAt: D(date), id, quantity, costKnown, unitCost, declarationFee: 0, transportCost: 0, currency, exchangeRate: rate, refs: {} });
const outflow = (id: string, date: string, quantity: number): FifoOutflow => ({ key: id, kind: "dispatch", date: D(date), createdAt: D(date), id, quantity, refs: {} });
const rowOf = (id: string, name: string, inflows: FifoInflow[], outflows: FifoOutflow[], financeRate: number | null = 2400) => ({ ...declarerStockRowFromFifo(id, { name, unit: "bag", currency: "CDF" }, replayFifo(inflows, outflows), financeRate, null)!, category: "Gen", status: "Active", deficit: false });
const groupOf = (rows: ReturnType<typeof rowOf>[]) => ({ declarerId: "d1", declarerName: "Dee", rows, totalQuantity: rows.reduce((a, r) => a + r.quantity, 0), totalValueByCurrency: new Map(), valueIn: { CDF: declarerValuationIn(rows as never, "CDF"), USD: declarerValuationIn(rows as never, "USD") } });
const catalog = (rows: { productId: string; productName: string }[]) => rows.map((r) => ({ id: r.productId, name: r.productName, categoryId: null, categoryName: "General", baseCost: 1, currency: "CDF", unit: "bag", barcode: null, status: "Active", updatedAt: new Date(), updatedByName: null, openingQuantity: 0, minimumStock: 0, supplierPrice: null, valuationCurrency: "CDF" }));
const render = (g: ReturnType<typeof groupOf>, currency: "CDF" | "USD" = "CDF") => renderToStaticMarkup(createElement(GroupModal as never, { group: g, currency, productCatalog: catalog(g.rows) as never, categories: [], canEdit: true, canSetPrice: true, onClose() {}, tz: "Africa/Lubumbashi" }));
const cell = (html: string, col: string, name: string) => { const tr = html.split("<tr").find((x) => x.includes(name)) ?? ""; const m = tr.match(new RegExp(`data-col="${col}"[^>]*>([\\s\\S]*?)</td>`)); return (m?.[1] ?? "").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim(); };

describe("Stock In / Stock Out / Balance come from the same FIFO replay (Balance = In − Out)", () => {
  test("received 100, dispatched 40 → In 100, Out 40, Balance 60; opening + two purchases + several dispatches; a deficit; a product with no movements is not listed", () => {
    const a = rowOf("a", "A", [inflow("i1", "2026-10-01", 100, 1000, "CDF", 2300)], [outflow("o1", "2026-10-05", 40)]);
    assert.deepEqual([a.stockIn, a.stockOut, a.quantity], [100, 40, 60]);
    const b = rowOf("b", "B", [inflow("i1", "2026-10-01", 30, 5, "USD", 2400), inflow("i2", "2026-10-02", 70, 11_000, "CDF", 2300)], [outflow("o1", "2026-10-03", 20), outflow("o2", "2026-10-04", 45)]);
    assert.deepEqual([b.stockIn, b.stockOut, b.quantity], [100, 65, 35]);
    const deficit = declarerStockRowFromFifo("c", { name: "C", unit: "bag", currency: "CDF" }, replayFifo([inflow("i1", "2026-10-02", 10, 100, "CDF", 2300)], [outflow("o1", "2026-10-01", 15)]), 2400, null)!;
    assert.deepEqual([deficit.stockIn, deficit.stockOut, deficit.quantity], [10, 15, -5], "a flagged deficit still reconciles: 10 − 15 = −5");
    assert.equal(declarerStockRowFromFifo("d", { name: "D", unit: "bag", currency: "CDF" }, replayFifo([], []), 2400, null), null, "nothing received, nothing dispatched → no row (unchanged behaviour)");
    for (const r of [a, b, deficit]) assert.equal(r.stockIn - r.stockOut, r.quantity);
  });
  test("an uncosted adjustment counts in Stock In and in the Balance (the physical quantity is never excluded)", () => {
    const r = rowOf("u", "U", [inflow("i1", "2026-10-01", 20, 100, "CDF", 2300), inflow("adj", "2026-10-02", 15, 0, "CDF", null, false)], [outflow("o1", "2026-10-03", 5)]);
    assert.deepEqual([r.stockIn, r.stockOut, r.quantity, r.unknownCostQuantity], [35, 5, 30, 15]);
  });
});

describe("the simplified table", () => {
  const complete = rowOf("p1", "Rice", [inflow("i1", "2026-10-01", 100, 1000, "CDF", 2300)], [outflow("o1", "2026-10-05", 40)]);
  const multi = rowOf("p2", "Beans", [inflow("i1", "2026-10-01", 10, 800, "CDF", 2300), inflow("i2", "2026-10-02", 10, 1000, "CDF", 2300)], [outflow("o1", "2026-10-03", 4)]);
  const mixed = rowOf("p3", "Maize", [inflow("i1", "2026-10-01", 10, 5, "USD", 2400), inflow("i2", "2026-10-02", 20, 11_000, "CDF", 2300)], []);
  const uncosted = rowOf("p4", "Oil", [inflow("adj", "2026-10-01", 15, 0, "CDF", null, false)], []);
  const noRate = rowOf("p5", "Salt", [inflow("i1", "2026-10-01", 10, 500, "CDF", null)], [outflow("o1", "2026-10-02", 3)], null); // no saved rate AND no Finance rate
  const finRate = rowOf("p6", "Sugar", [inflow("i1", "2026-10-01", 10, 480, "CDF", null)], [], 2400); // no saved rate, Finance rate 2,400 → flagged estimate
  const g = groupOf([complete, multi, mixed, uncosted, noRate, finRate]);
  const ppOf = (cur: "CDF" | "USD", name: string) => declarerPurchasePriceIn(g.rows.find((r) => r.productName === name) as never, cur).text; // the Purchase Unit Price helper (hidden on screen since 2026-11-19, still in the data and the download)

  test("columns are exactly Product / Landed Unit Cost / Balance (+ actions); Purchase Unit Price, Current Reference Price, Stock In, Stock Out, Category, Stock Value and Status are hidden (2026-11-19)", () => {
    const html = render(g, "CDF"); for (const h of ["Product", "Landed Unit Cost (CDF)", "Balance"]) assert.ok(html.includes(h), h);
    for (const gone of ["Purchase Unit Price", "Current Reference Price", "Stock In", "Stock Out", "Category", "Stock Value", "Status"]) assert.ok(!html.includes(gone), `2026-11-19: ${gone} is hidden in the View table`);
    for (const col of ["purchase-unit-price", "reference-price", "stock-in", "stock-out"]) assert.ok(!html.includes(`data-col="${col}"`), col);
    assert.equal(complete.stockIn, 100); assert.equal(complete.stockOut, 40, "the data still carries Stock In / Stock Out"); assert.equal(cell(html, "balance", "Rice"), "60 bag");
    assert.equal(ppOf("CDF", "Rice"), "1,000 FC"); assert.equal(cell(html, "landed-unit-cost", "Rice"), "1,000 FC");
  });
  test("none of the technical text is visible: no layer counts, no cost-source / reference-only / long exchange-rate notes", () => {
    for (const cur of ["CDF", "USD"] as const) {
      const text = render(g, cur).replace(/<[^>]+>/g, " ");
      for (const banned of [/cost layers/i, /\(FIFO\)/, /no cost source/i, /reference only/i, /Price recorded/i, /converted at each batch/i, /not valued \(/i, /units in deficit/i]) assert.doesNotMatch(text, banned, `${cur}: ${banned}`);
    }
  });
  test("multiple layers show a plain price / range; mixed currencies show the selected currency consistently; the original purchase price is never replaced by a reference price", () => {
    assert.equal(ppOf("CDF", "Beans"), "800 FC – 1,000 FC"); assert.match(ppOf("USD", "Beans"), /^\$0\.35 – \$0\.43$/);
    assert.match(ppOf("USD", "Maize"), /\$/); assert.doesNotMatch(ppOf("USD", "Maize"), /FC/); assert.match(ppOf("CDF", "Maize"), /FC/);
  });
  test("a product with no recorded price shows — and a small ⚠ (tooltip), never 0; its quantity still shows; a product with no saved rate shows — in the other currency with the ⚠", () => {
    const html = render(g, "CDF");
    assert.match(ppOf("CDF", "Oil"), /^—/); assert.match(cell(html, "landed-unit-cost", "Oil"), /^—/); assert.doesNotMatch(ppOf("CDF", "Oil"), /\b0\b/);
    assert.equal(uncosted.stockIn, 15); assert.equal(cell(html, "balance", "Oil"), "15 bag");
    assert.match(html, /title="15 bag with no recorded cost"/); assert.match(html, /class="decl-warn"/);
    const usd = render(g, "USD"); assert.match(ppOf("USD", "Salt"), /^—/); assert.match(usd, /No saved exchange rate to show this price in USD/);
    assert.equal(ppOf("USD", "Sugar"), "$0.20*", "with a Finance rate the price is shown, flagged *, never a guess without one");
  });
  test("the footer totals the Balance, and Stock In − Stock Out in the data still equals it", () => {
    const html = render(g, "CDF"); const tf = html.slice(html.indexOf("<tfoot")).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    const sumIn = g.rows.reduce((a, r) => a + r.stockIn, 0), sumOut = g.rows.reduce((a, r) => a + r.stockOut, 0);
    assert.ok(tf.includes(`${g.totalQuantity} units`), tf); assert.equal(sumIn - sumOut, g.totalQuantity, "Stock In − Stock Out = the Balance total (the two columns are hidden, the data is unchanged)");
  });
});

describe("product detail: one compact header and ONE unified Cost & Movement History (2026-11-19)", () => {
  const src = read("components/inventory/DeclarerStockDetailModal.tsx");
  test("the header carries only Product / Declarer / Category / Current Stock / Landed Unit Cost (FIFO) / Stock Value; the four separate history tables and their long explanations are gone; ONE history table with the seven columns and the one concise note", () => {
    assert.match(src, /data-testid="decl-summary"/); for (const l of ["Product", "Declarer", "Category", "Current Stock", "Landed Unit Cost (FIFO,", "Stock Value ("]) assert.ok(src.includes(l), l);
    for (const gone of ["Cost layers — oldest first", "Purchase history —", "Stock adjustment history", "Dispatch history —", "<details", "Layers consumed (FIFO)", "reference only — does not change any batch cost", "no saved exchange rate — cannot be expressed"]) assert.ok(!src.includes(gone), `removed: ${gone}`);
    assert.equal((src.match(/<table/g) ?? []).length, 1, "exactly ONE table in the product view");
    assert.match(src, /Cost &amp; Movement History/); assert.match(src, /<th>Date<\/th><th>Type<\/th><th>Reference \/ Description<\/th><th className="num">Stock In<\/th><th className="num">Stock Out<\/th><th className="num">Unit Cost<\/th><th className="num">Running Balance<\/th>/);
    assert.match(src, /Inventory movements are displayed chronologically\. Approved dispatches consume the oldest available cost layers using FIFO\./);
  });
});

describe("authoritative reconciliation on the real data (read-only)", () => {
  test("for EVERY declarer product row: Stock In − Stock Out = Balance, and the Balance is the quantity the stock loaders already produced", async (t) => {
    if (!dbOk) return t.skip("database not reachable");
    const groups = await getDeclarerStockByDeclarer(); let n = 0;
    for (const g of groups) for (const r of g.rows) { n++; assert.ok(Math.abs(r.stockIn - r.stockOut - r.quantity) < 1e-9, `${g.declarerName} / ${r.productName}: ${r.stockIn} − ${r.stockOut} ≠ ${r.quantity}`); assert.ok(r.stockIn >= 0 && r.stockOut >= 0); }
    assert.ok(n > 0 || groups.length === 0);
    for (const g of groups) assert.ok(Math.abs(g.rows.reduce((a, r) => a + r.quantity, 0) - g.totalQuantity) < 1e-9, "group total unchanged");
  });
});
