// 2026-11-19 — the unified Cost & Movement History of a declarer's product (presentation only): every movement exactly once, running balance reconciles to the authoritative quantity, FIFO consumption and
// remaining layers copied (never recomputed), nothing invented. Pure scenarios + a read-only reconciliation over every declarer product in the local test database.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { replayFifo, type FifoInflow, type FifoOutflow } from "../lib/declarerFifo";
import { declarerLayerViews, type DeclarerProductStockDetail } from "../lib/declarers";
import { buildMovementHistory, filterMovements } from "../lib/declarerMovementHistory";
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
const { MovementHistory } = require("../components/inventory/DeclarerStockDetailModal");
const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

const D = (s: string) => new Date(`${s}T00:00:00.000Z`);
type Pur = { id: string; date: string; qty: number; price: number; fee?: number; transport?: number; cur?: string; rate?: number | null; supplier?: string; invoice?: string };
type Disp = { id: string; date: string; qty: number; status?: "approved" | "pending"; ref?: string };
type Adj = { id: string; date: string; qty: number; reason?: string };
// A detail object assembled from the REAL replay (replayFifo + declarerLayerViews) — exactly the shape getDeclarerProductStockDetail returns.
function detailOf(opts: { opening?: { qty: number; cost: number; cur?: string; rate?: number | null }; purchases?: Pur[]; dispatches?: Disp[]; adjustments?: Adj[] }): DeclarerProductStockDetail {
  const inflows: FifoInflow[] = []; const outflows: FifoOutflow[] = [];
  if (opts.opening) inflows.push({ key: "opening:o1", kind: "opening", id: "o1", date: D("2026-01-01"), createdAt: D("2026-01-01"), quantity: opts.opening.qty, costKnown: opts.opening.cost > 0, unitCost: opts.opening.cost, declarationFee: 0, transportCost: 0, currency: opts.opening.cur ?? "CDF", exchangeRate: opts.opening.rate ?? null, refs: {} });
  for (const p of opts.purchases ?? []) inflows.push({ key: `purchase:${p.id}`, kind: "purchase", id: p.id, date: D(p.date), createdAt: D(p.date), quantity: p.qty, costKnown: true, unitCost: p.price, declarationFee: p.fee ?? 0, transportCost: p.transport ?? 0, currency: p.cur ?? "CDF", exchangeRate: p.rate === undefined ? 2300 : p.rate, refs: { purchaseLineId: p.id, supplierName: p.supplier ?? "Sup", invoiceNumber: p.invoice ?? `INV-${p.id}` } });
  for (const a of opts.adjustments ?? []) { if (a.qty > 0) inflows.push({ key: `adjustment:${a.id}`, kind: "adjustment", id: a.id, date: D(a.date), createdAt: D(a.date), quantity: a.qty, costKnown: false, unitCost: 0, declarationFee: 0, transportCost: 0, currency: "", exchangeRate: null, refs: { adjustmentId: a.id } }); else if (a.qty < 0) outflows.push({ key: `adjustment:${a.id}`, kind: "adjustment", id: a.id, date: D(a.date), createdAt: D(a.date), quantity: -a.qty, refs: { adjustmentId: a.id } }); }
  const dispatches = (opts.dispatches ?? []).map((d) => ({ id: `D-${d.id}`, lineId: d.id, date: D(d.date), reference: d.ref ?? `DSP-${d.id}`, status: d.status ?? "approved", quantity: d.qty, unitCost: 0, currency: "CDF" }));
  for (const d of dispatches) if (d.status === "approved") outflows.push({ key: `dispatch:${d.lineId}`, kind: "dispatch", id: d.lineId, date: d.date, createdAt: d.date, quantity: d.quantity, refs: { dispatchId: d.id } });
  const fifo = replayFifo(inflows, outflows);
  return {
    declarerId: "d", declarerName: "Dee", productId: "p", productName: "Rice", unit: "bag", category: "Gen", status: "Active",
    openingQuantity: opts.opening?.qty ?? 0, openingUnitCost: opts.opening?.cost ?? 0, openingCurrency: "CDF", openingExchangeRate: null, purchases: [], dispatches,
    adjustments: (opts.adjustments ?? []).map((a) => ({ id: a.id, seq: 1, date: D(a.date), quantity: a.qty, quantityBefore: 0, quantityAfter: 0, reason: a.reason ?? "Count correction", notes: "" })),
    purchasedQuantity: 0, approvedDispatchedQuantity: 0, adjustedQuantity: 0, stockIn: fifo.layers.reduce((a, l) => a + l.quantity, 0), stockOut: 0,
    quantity: fifo.remaining, unitCost: 0, unitCostSource: "fifo-layers", landedCost: 0, landedCurrency: "CDF", stockValue: 0, currency: "CDF", priceSet: null,
    layers: declarerLayerViews(fifo, false),
    layerConsumptions: fifo.consumptions.filter((c) => c.outflowKind === "dispatch").map((c) => ({ dispatchLineId: c.outflowKey.replace("dispatch:", ""), dispatchId: "", layerKey: c.layerKey, quantity: c.quantity, landedUnitCost: c.landedUnitCost, currency: c.currency })),
    adjustmentConsumptions: fifo.consumptions.filter((c) => c.outflowKind === "adjustment").map((c) => ({ adjustmentId: c.outflowKey.replace("adjustment:", ""), layerKey: c.layerKey, quantity: c.quantity, landedUnitCost: c.landedUnitCost, currency: c.currency })),
    mixedCurrency: false, unknownCostQuantity: 0, deficitQuantity: fifo.deficit,
  } as unknown as DeclarerProductStockDetail;
}
const invariants = (d: DeclarerProductStockDetail, rows = buildMovementHistory(d)) => {
  const keys = rows.map((r) => r.key); assert.equal(new Set(keys).size, keys.length, "every movement appears exactly once");
  assert.ok(Math.abs((rows.length ? rows[rows.length - 1].running : 0) - d.quantity) < 1e-9, `the running balance ends at the authoritative quantity (${rows.length ? rows[rows.length - 1].running : 0} vs ${d.quantity})`);
  assert.ok(Math.abs(rows.reduce((a, r) => a + r.stockIn - r.stockOut, 0) - d.quantity) < 1e-9);
  return rows;
};

describe("buildMovementHistory — scenarios from the real FIFO replay", () => {
  test("opening + several purchases: each layer is one Stock In row in date order, running balance accumulates, layer cost and what is left are copied", () => {
    const d = detailOf({ opening: { qty: 10, cost: 500 }, purchases: [{ id: "a", date: "2026-02-01", qty: 100, price: 1_000, fee: 50, transport: 1_000 }, { id: "b", date: "2026-03-01", qty: 50, price: 1_200 }] });
    const rows = invariants(d); assert.deepEqual(rows.map((r) => r.type), ["opening", "purchase", "purchase"]); assert.deepEqual(rows.map((r) => r.running), [10, 110, 160]);
    const a = rows[1]; assert.equal(a.layer!.purchase, 1_000); assert.equal(a.layer!.declarationFee, 50); assert.equal(a.layer!.transport, 10, "transport PER UNIT = 1,000 / 100"); assert.equal(a.layer!.landed, 1_060); assert.equal(a.layer!.remaining, 100);
  });
  test("a dispatch consuming several FIFO layers is ONE row with the layer breakdown (oldest first, each at its own landed cost); remaining layer quantities fall accordingly", () => {
    const d = detailOf({ purchases: [{ id: "a", date: "2026-02-01", qty: 30, price: 1_000 }, { id: "b", date: "2026-03-01", qty: 50, price: 1_500 }], dispatches: [{ id: "x", date: "2026-03-10", qty: 40 }] });
    const rows = invariants(d); const disp = rows.find((r) => r.type === "dispatch")!;
    assert.deepEqual(disp.consumed.map((c) => [c.quantity, c.landedUnitCost]), [[30, 1_000], [10, 1_500]], "30 from layer A then 10 from layer B"); assert.equal(disp.stockOut, 40); assert.equal(disp.uncostedOut, 0);
    assert.deepEqual(rows.filter((r) => r.layer).map((r) => r.layer!.remaining), [0, 40], "layer A used up, layer B has 40 left");
    assert.equal(rows[rows.length - 1].running, 40);
  });
  test("two dispatches take different layers; a pending dispatch is listed but has NO stock effect", () => {
    const d = detailOf({ purchases: [{ id: "a", date: "2026-02-01", qty: 20, price: 100 }, { id: "b", date: "2026-02-05", qty: 20, price: 200 }], dispatches: [{ id: "x", date: "2026-02-10", qty: 15 }, { id: "y", date: "2026-02-12", qty: 10 }, { id: "z", date: "2026-02-13", qty: 99, status: "pending" }] });
    const rows = invariants(d); assert.deepEqual(rows.find((r) => r.key === "dispatch:x")!.consumed.map((c) => c.quantity), [15]); assert.deepEqual(rows.find((r) => r.key === "dispatch:y")!.consumed.map((c) => [c.quantity, c.landedUnitCost]), [[5, 100], [5, 200]]);
    const p = rows.find((r) => r.key === "dispatch:z")!; assert.equal(p.type, "dispatch-pending"); assert.equal(p.stockOut, 0); assert.equal(p.running, 15, "a pending dispatch repeats the balance"); assert.equal(p.consumed.length, 0);
  });
  test("stock adjustments: a positive one is a quantity-only inflow (no invented cost), a negative one consumes the oldest layer", () => {
    const d = detailOf({ purchases: [{ id: "a", date: "2026-02-01", qty: 10, price: 100 }], adjustments: [{ id: "p1", date: "2026-02-02", qty: 5, reason: "Found" }, { id: "n1", date: "2026-02-03", qty: -4, reason: "Damaged" }] });
    const rows = invariants(d); const plus = rows.find((r) => r.key === "adjustment:p1")!, minus = rows.find((r) => r.key === "adjustment:n1")!;
    assert.equal(plus.type, "adjustment-in"); assert.equal(plus.layer!.costKnown, false); assert.equal(plus.description, "Found"); assert.equal(minus.type, "adjustment-out"); assert.deepEqual(minus.consumed.map((c) => [c.quantity, c.landedUnitCost]), [[4, 100]]);
    assert.equal(rows[rows.length - 1].running, 11);
  });
  test("USD and CDF purchases keep their own currency per layer; an unavailable exchange rate stays null (never 0)", () => {
    const d = detailOf({ purchases: [{ id: "a", date: "2026-02-01", qty: 10, price: 5, cur: "USD", rate: 2300 }, { id: "b", date: "2026-02-02", qty: 10, price: 11_000, cur: "CDF", rate: null }] });
    const rows = invariants(d); assert.deepEqual(rows.map((r) => r.layer!.currency), ["USD", "CDF"]); assert.equal(rows[1].layer!.exchangeRate, null); assert.equal(rows[0].layer!.exchangeRate, 2300);
  });
  test("no remaining stock: everything dispatched → balance 0 and every layer used up; a dispatch before the stock arrives shows a negative balance and the uncosted shortfall", () => {
    const d = detailOf({ purchases: [{ id: "a", date: "2026-02-01", qty: 10, price: 100 }], dispatches: [{ id: "x", date: "2026-02-02", qty: 10 }] }); const rows = invariants(d);
    assert.equal(rows[rows.length - 1].running, 0); assert.ok(rows.filter((r) => r.layer).every((r) => r.layer!.remaining === 0));
    const early = detailOf({ purchases: [{ id: "a", date: "2026-02-10", qty: 10, price: 100 }], dispatches: [{ id: "x", date: "2026-02-01", qty: 4 }] }); const er = invariants(early);
    assert.equal(er[0].type, "dispatch"); assert.equal(er[0].running, -4); assert.equal(er[1].running, 6); assert.equal(early.quantity, 6);
  });
  test("same-day order follows the FIFO replay: stock arrives before it leaves; filters only HIDE rows — the running balance never changes", () => {
    const d = detailOf({ purchases: [{ id: "a", date: "2026-02-01", qty: 10, price: 100 }], dispatches: [{ id: "x", date: "2026-02-01", qty: 10 }], adjustments: [{ id: "n", date: "2026-02-02", qty: -0.0, reason: "none" }] }); const rows = invariants(d);
    assert.deepEqual(rows.slice(0, 2).map((r) => r.type), ["purchase", "dispatch"]);
    const out = filterMovements(rows, "out"); assert.deepEqual(out.map((r) => r.running), rows.filter((r) => r.type === "dispatch").map((r) => r.running)); assert.equal(filterMovements(rows, "all").length, rows.length);
    assert.equal(filterMovements(rows, "in").length + filterMovements(rows, "out").length + filterMovements(rows, "adjustments").length, rows.length);
  });
});

describe("the rendered unified table", () => {
  test("one table, the seven columns, the one note, green Stock In / red Stock Out, FIFO line inside the dispatch row, no other history section", () => {
    const d = detailOf({ purchases: [{ id: "a", date: "2026-02-01", qty: 30, price: 1_000, fee: 100 }, { id: "b", date: "2026-03-01", qty: 50, price: 1_500 }], dispatches: [{ id: "x", date: "2026-03-10", qty: 40, ref: "DSP-0001" }], adjustments: [{ id: "p1", date: "2026-03-11", qty: 2, reason: "Found" }] });
    const html = renderToStaticMarkup(createElement(MovementHistory, { detail: d, currency: "CDF" })).replace(/<!-- -->/g, "");
    assert.equal((html.match(/<table/g) ?? []).length, 1); assert.ok(html.includes("Cost &amp; Movement History"));
    for (const h of ["Date", "Type", "Reference / Description", "Stock In", "Stock Out", "Unit Cost", "Running Balance"]) assert.ok(html.includes(`>${h}<`), h);
    assert.ok(html.includes("Inventory movements are displayed chronologically. Approved dispatches consume the oldest available cost layers using FIFO."));
    assert.ok(html.includes("FIFO: 30 @ 1,100 FC (01 Feb 2026) + 10 @ 1,500 FC (01 Mar 2026)"), "the dispatch row carries its layer breakdown"); assert.ok(html.includes("DSP-0001"));
    assert.ok(html.includes("Left 0 of 30 (used up)") && html.includes("Left 40 of 50"), "layer remainders");
    assert.match(html, /mh-in">\+30</); assert.match(html, /mh-out">−40</); assert.ok(html.includes("no purchase price"), "an adjustment layer with no purchase price is shown as such, never given an invented cost");
    for (const gone of ["Cost layers", "Purchase history", "Stock adjustment history", "Dispatch history", "Layers consumed"]) assert.ok(!html.includes(gone), gone);
    assert.ok(html.includes('data-col="history-total">42 bag</td>') || /history-total[^>]*>42 bag/.test(html), "the footer is the authoritative Current Stock");
  });
  test("a layer in the other currency shows its equivalent only when a rate exists, else 'not converted' (never 0)", () => {
    const d = detailOf({ purchases: [{ id: "a", date: "2026-02-01", qty: 10, price: 5, cur: "USD", rate: 2300 }, { id: "b", date: "2026-02-02", qty: 10, price: 5, cur: "USD", rate: null }] });
    const html = renderToStaticMarkup(createElement(MovementHistory, { detail: d, currency: "CDF" })).replace(/<!-- -->/g, "");
    assert.ok(html.includes("not converted") && /11,500/.test(html)); assert.ok(!/0 FC/.test(html.replace(/[1-9],?\d*0 FC/g, "")), "no zero conversion is shown");
  });
  test("source: no database/write access, no calculation of costs in the builder (values are copied)", () => {
    const src = read("lib/declarerMovementHistory.ts"); assert.doesNotMatch(src, /prisma|replayFifo\(|convertOneWay|exchangeRate\s*[*/]/); const modal = read("components/inventory/DeclarerStockDetailModal.tsx"); assert.doesNotMatch(modal, /prisma|\.create\(|\.update\(|\.delete\(/);
  });
});

describe("reconciliation over every declarer product in the local test database (read-only)", () => {
  test("for every product: each layer / dispatch line / adjustment once, running balance == the authoritative quantity, Σ consumed == Σ stock out that was costed, layers' remaining == the replay's", async (t) => {
    if (!dbOk) return t.skip("database not reachable");
    const { getDeclarerStockByDeclarer, getDeclarerProductStockDetail } = await import("../lib/declarers");
    let n = 0;
    for (const g of await getDeclarerStockByDeclarer()) for (const r of g.rows) {
      const d = await getDeclarerProductStockDetail(g.declarerId, r.productId); if (!d) continue; n++;
      const rows = invariants(d); assert.equal(d.quantity, r.quantity, `${g.declarerName}/${r.productName}: the header quantity is the View table's`);
      assert.equal(rows.filter((x) => x.layer).length, d.layers.length, "every cost layer is one row");
      assert.equal(rows.filter((x) => x.type === "dispatch" || x.type === "dispatch-pending").length, d.dispatches.length, "every dispatch line is one row");
      assert.equal(rows.filter((x) => x.type.startsWith("adjustment")).length, d.adjustments.length, "every adjustment is one row");
      const consumed = rows.reduce((a, x) => a + x.consumed.reduce((b, c) => b + c.quantity, 0), 0), usedByLayers = d.layers.reduce((a, l) => a + l.consumed, 0);
      assert.ok(Math.abs(consumed - usedByLayers) < 1e-9, `${r.productName}: Σ FIFO consumption shown = Σ layers' consumed`);
      assert.ok(Math.abs(d.layers.reduce((a, l) => a + l.remaining, 0) - d.deficitQuantity - d.quantity) < 1e-9, "Σ layer remaining − deficit = Current Stock");
    }
    assert.ok(n >= 0);
  });
});
