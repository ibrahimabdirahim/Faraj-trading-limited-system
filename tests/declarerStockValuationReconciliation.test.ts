// 2026-11-17 — Declarer Stock: Inventory, Management Reports (General Report), the Declarer Stock Report and the downloads are ONE valuation.
// BACKGROUND (the "$944.34" report): Inventory showed $2,103,706.84 while Management Reports showed $2,102,762.50. Reconciliation found NO calculation difference: every screen reads
// getDeclarerStockByDeclarer → group.valueIn[currency]. The $944.34 was exactly ONE declarer's stock (three FIFO layers: 20 × $2 + (40 × $5 + 60 × 20,000 FC @ 2,400) + 100 × ($2 + $0.0434782608696 fee)
// = $944.3478) that existed in the shared local database when only ONE of the two screens was read — two screens, two moments, one extra declarer. This file reproduces that EXACT stock position
// and proves (1) all screens agree at any single instant, (2) the difference between two instants is exactly the declarers that appeared in between, (3) hand-computed values for layers, partial and
// full consumption, pending dispatches, opening stock, adjustments, mixed currencies, fees and transport.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { prisma } from "../lib/db";
import { getDeclarerStockByDeclarer } from "../lib/declarers";
import { getManagementSummary, getGeneralReportUsd } from "../lib/managementSummary";
import { getReportTable } from "../lib/reports";
import { buildDeclarerStockExport, declarerRowValueIn } from "../lib/inventoryExport";
import { convertOneWay } from "../lib/currencySettlementMath";
import { money } from "../lib/format";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const M = Module as any; const origLoad = M._load;
M._load = function (request: string, ...rest: unknown[]) {
  if (request === "next/navigation") return { redirect() {}, notFound() {}, useRouter: () => ({ refresh() {}, push() {}, replace() {} }), usePathname: () => "/inventory", useSearchParams: () => new URLSearchParams() };
  if (request === "next/cache") return { revalidatePath() {}, revalidateTag() {}, unstable_cache: (f: unknown) => f };
  if (request === "next/headers") return { cookies: async () => ({ get: () => undefined, set() {}, delete() {}, getAll: () => [] }), headers: async () => ({ get: () => null }) };
  return origLoad.call(this, request, ...rest);
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const DeclarerStockTable = require("../components/inventory/DeclarerStockTable").default;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const ManagementDashboard = require("../components/reports/ManagementDashboard").default;

const tag = `[test] recon ${Date.now()}`; const D = (s: string) => new Date(`${s}T00:00:00.000Z`);
let ready = false, skip = "database not reachable"; let supplierId = ""; const decl: string[] = [], prod: string[] = [], dispatches: string[] = [];
const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≠ ${b} (Δ ${a - b})`);

before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch { return; }
  if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) { skip = "not a local test database"; return; }
  supplierId = (await prisma.supplier.create({ data: { name: `${tag} supplier` } })).id; ready = true;
});
after(async () => {
  M._load = origLoad;
  if (ready) {
    await prisma.declarerStockAdjustment.deleteMany({ where: { declarerId: { in: decl } } }); await prisma.declarerOpeningStock.deleteMany({ where: { declarerId: { in: decl } } });
    await prisma.declarerDispatch.deleteMany({ where: { OR: [{ id: { in: dispatches } }, { declarerId: { in: decl } }] } });
    await prisma.supplierPurchaseLine.deleteMany({ where: { productId: { in: prod } } }); await prisma.supplierPurchase.deleteMany({ where: { notes: tag } });
    await prisma.product.deleteMany({ where: { id: { in: prod } } }); await prisma.declarer.deleteMany({ where: { id: { in: decl } } }); await prisma.supplier.deleteMany({ where: { id: supplierId } });
  }
  await prisma.$disconnect();
});

const declarer = async (n: string) => { const d = await prisma.declarer.create({ data: { name: `${tag} ${n}` } }); decl.push(d.id); return d.id; };
const product = async (n: string) => { const p = await prisma.product.create({ data: { name: `${tag} ${n}`, baseCost: 777, currency: "CDF", unit: "pcs", status: "Active" } }); prod.push(p.id); return p; };
const buy = (declarerId: string, p: { id: string; name: string }, date: string, qty: number, unitCost: number, currency: "CDF" | "USD", rate: number | null, o: { fee?: number; transport?: number } = {}) =>
  prisma.supplierPurchase.create({ data: { supplierId, declarerId, date: D(date), currency, exchangeRate: rate, totalAmount: qty * unitCost, notes: tag, lines: { create: [{ productId: p.id, productName: p.name, quantity: qty, unitCost, declarationFee: o.fee ?? 0, transportCost: o.transport ?? 0, lineTotal: qty * unitCost }] } } as never });
const dispatch = async (declarerId: string, productId: string, date: string, qty: number, unitCost: number, currency: string, status: "approved" | "pending" = "approved") => {
  const d = await prisma.declarerDispatch.create({ data: { declarerId, date: D(date), status, locked: status === "approved", notes: tag, lines: { create: [{ productId, quantity: qty, unitCost, currency, transportCost: 0 }] } } as never }); dispatches.push(d.id);
};

type Snap = { inv: { USD: number; CDF: number }; mgmt: { USD: number; CDF: number }; general: number; report: { USD: number; CDF: number }; exp: { USD: number; CDF: number }; scratch: { USD: number; CDF: number }; groups: Awaited<ReturnType<typeof getDeclarerStockByDeclarer>> };
const snapshot = async (): Promise<Snap> => {
  const groups = await getDeclarerStockByDeclarer(); const summary = await getManagementSummary(); const general = await getGeneralReportUsd(summary); const rep = await getReportTable("declarer-stock", {});
  const inv = (c: "USD" | "CDF") => groups.filter((g) => g.valueIn[c].complete).reduce((a, g) => a + g.valueIn[c].total, 0);
  const exp = (c: "USD" | "CDF") => groups.filter((g) => g.valueIn[c].complete).reduce((a, g) => a + (buildDeclarerStockExport({ group: g, currency: c, generatedAt: "t" }).totalValue ?? 0), 0);
  // from-scratch: every remaining unit at its landed cost, the other currency at the layer's OWN saved rate
  const scratch = (c: "USD" | "CDF") => { let t = 0; for (const g of groups) for (const r of g.rows) for (const l of r.layers) { if (!(l.remaining > 0) || !l.costKnown) continue; const nat = l.remaining * l.landedUnitCost; const from = l.currency === "USD" ? "USD" : "CDF"; t += from === c ? nat : (nat === 0 ? 0 : (convertOneWay(nat, from, l.exchangeRate ?? null) ?? 0)); } return t; };
  return { inv: { USD: inv("USD"), CDF: inv("CDF") }, mgmt: { USD: summary.declarerStock.usd, CDF: summary.declarerStock.cdf }, general: general.declarerStock, report: { USD: Number(rep.totals?.[1]), CDF: Number(rep.totals?.[2]) }, exp: { USD: exp("USD"), CDF: exp("CDF") }, scratch: { USD: scratch("USD"), CDF: scratch("CDF") }, groups };
};
const assertOneValuation = (s: Snap, label: string) => { for (const c of ["USD", "CDF"] as const) { const eps = c === "USD" ? 1e-6 : 1e-4; near(s.mgmt[c], s.inv[c], eps); near(s.report[c], s.inv[c], eps); near(s.exp[c], s.inv[c], eps); near(s.scratch[c], s.inv[c], eps); } near(s.general, s.inv.USD, 1e-6); void label; };

describe("the $944.34 reconciliation — one valuation, two moments", () => {
  test("1 every source (Inventory, Management Reports, General Report, Declarer Stock Report, downloads, from-scratch FIFO) returns the SAME figure for the same stock position, in USD and CDF", async (t) => {
    if (!ready) return t.skip(skip);
    assertOneValuation(await snapshot(), "baseline");
  });

  test("2 REPRODUCTION: the owner's exact stock position (20 × $2 | 40 × $5 + 60 × 20,000 FC | 100 × ($2 + $0.0434782608696 fee)) adds exactly $944.3478 / 2,246,000 FC — the screenshot difference — and all sources still agree", async (t) => {
    if (!ready) return t.skip(skip);
    const before = await snapshot();
    const r = await declarer("jose-like");
    const a = await product("LEDGER-A"), b = await product("DECL-MIX"), c = await product("PRICE-D2U");
    await buy(r, a, "2026-01-07", 50, 2, "USD", 2400); await dispatch(r, a.id, "2026-01-10", 30, 2, "USD");                       // 20 left × $2
    await buy(r, b, "2026-02-01", 40, 5, "USD", 2400); await buy(r, b, "2026-02-02", 60, 20_000, "CDF", 2400);                  // $200 + 60 × 20,000 FC / 2,400 = $500
    await buy(r, c, "2026-02-03", 100, 2, "USD", 2300, { fee: 0.0434782608696 });                                                  // $204.34782608696 (USD → 470,000 FC)
    const after = await snapshot(); assertOneValuation(after, "after");
    const expectUsd = 20 * 2 + (200 + 500) + 100 * (2 + 0.0434782608696);               // 944.34782608696
    const expectCdf = 20 * 2 * 2400 + (200 * 2400 + 60 * 20_000) + 100 * (2 + 0.0434782608696) * 2300; // 96,000 + 1,680,000 + 470,000
    near(after.inv.USD - before.inv.USD, expectUsd, 1e-6); near(after.inv.CDF - before.inv.CDF, expectCdf, 1e-3);
    assert.equal(Math.round(expectUsd * 100) / 100, 944.35, "the visible gap between a screen read before and one read after this declarer appeared");
    for (const k of ["mgmt", "report", "exp", "scratch"] as const) near(after[k].USD - before[k].USD, expectUsd, 1e-6);
    // the two "screens" at different moments differ by exactly this declarer — never because they calculate differently
    near(after.general - before.general, expectUsd, 1e-6);
    // hand-computed per product
    const g = after.groups.find((x) => x.declarerId === r)!; const row = (id: string) => g.rows.find((x) => x.productId === id)!;
    near(declarerRowValueIn(row(a.id), "USD").value!, 40); near(declarerRowValueIn(row(b.id), "USD").value!, 700); near(declarerRowValueIn(row(c.id), "USD").value!, 204.34782608696);
    near(declarerRowValueIn(row(a.id), "CDF").value!, 96_000); near(declarerRowValueIn(row(b.id), "CDF").value!, 1_680_000); near(declarerRowValueIn(row(c.id), "CDF").value!, 470_000, 1e-3);
    near(g.valueIn.USD.total, expectUsd); near(g.valueIn.USD.total, g.rows.reduce((x, y) => x + (declarerRowValueIn(y, "USD").value ?? 0), 0));
  });

  test("3 layers, partial and full consumption, pending dispatch, opening stock, adjustments, fees and transport — hand-computed, in USD and CDF, across two declarers", async (t) => {
    if (!ready) return t.skip(skip);
    const before = await snapshot(); const s = await declarer("S"); const q = await declarer("Q");
    const p1 = await product("MULTI"), p2 = await product("GONE"), p3 = await product("PENDING"), p4 = await product("OPEN"), p5 = await product("ADJ"), p6 = await product("OPEN-UNCOSTED");
    await buy(s, p1, "2026-03-01", 100, 1_000, "CDF", 2300, { fee: 10, transport: 500 });          // landed 1,000 + 10 + 5 = 1,015
    await buy(s, p1, "2026-03-02", 100, 1_200, "CDF", 2300);                                          // landed 1,200
    await dispatch(s, p1.id, "2026-03-03", 130, 1_015, "CDF");                                        // 100 from layer 1 + 30 from layer 2 → 70 × 1,200 left
    await buy(s, p2, "2026-03-04", 10, 500, "CDF", 2300); await dispatch(s, p2.id, "2026-03-05", 10, 500, "CDF");   // fully consumed → no row
    await buy(q, p3, "2026-03-06", 40, 1, "USD", 2400); await dispatch(q, p3.id, "2026-03-07", 15, 1, "USD", "pending");   // pending: still 40
    await prisma.declarerOpeningStock.create({ data: { declarerId: q, productId: p4.id, quantity: 10, unitCost: 700, currency: "CDF", exchangeRate: 2300, date: D("2026-02-01"), goodsValue: 7_000 } });
    await prisma.declarerOpeningStock.create({ data: { declarerId: q, productId: p6.id, quantity: 5, unitCost: 0, currency: "CDF", date: D("2026-02-01") } });   // uncosted: counted, not valued
    await buy(q, p5, "2026-03-08", 20, 100, "CDF", 2300);
    await prisma.declarerStockAdjustment.create({ data: { declarerId: q, productId: p5.id, quantity: -2, quantityBefore: 20, quantityAfter: 18, reason: "test", date: D("2026-03-09") } });   // −2 off the oldest layer
    await prisma.declarerStockAdjustment.create({ data: { declarerId: q, productId: p5.id, quantity: 4, quantityBefore: 18, quantityAfter: 22, reason: "test", date: D("2026-03-10") } });  // +4: costed at the last purchase (100 FC)
    const after = await snapshot(); assertOneValuation(after, "after");
    const gs = after.groups.find((x) => x.declarerId === s)!, gq = after.groups.find((x) => x.declarerId === q)!; const row = (g: typeof gs, id: string) => g.rows.find((x) => x.productId === id);
    near(row(gs, p1.id)!.quantity, 70); near(declarerRowValueIn(row(gs, p1.id)!, "CDF").value!, 70 * 1_200); near(declarerRowValueIn(row(gs, p1.id)!, "USD").value!, (70 * 1_200) / 2300, 1e-9);
    assert.equal(row(gs, p2.id), undefined, "a fully consumed layer leaves no stock row");
    near(row(gq, p3.id)!.quantity, 40, 0); near(declarerRowValueIn(row(gq, p3.id)!, "USD").value!, 40); near(declarerRowValueIn(row(gq, p3.id)!, "CDF").value!, 96_000);   // pending dispatch not counted
    const open = row(gq, p4.id)!; near(open.quantity, 10, 0); assert.equal(open.unknownCostQuantity, 0); near(declarerRowValueIn(open, "CDF").value!, 7_000); near(declarerRowValueIn(open, "USD").value!, 7_000 / 2300, 1e-9);
    const unc = row(gq, p6.id)!; near(unc.quantity, 5, 0); assert.equal(unc.unknownCostQuantity, 5, "uncosted opening units are counted and named, never valued"); near(declarerRowValueIn(unc, "CDF").value!, 0); near(declarerRowValueIn(unc, "USD").value!, 0);
    const adj = row(gq, p5.id)!; near(adj.quantity, 22, 0); assert.equal(adj.unknownCostQuantity, 0); near(declarerRowValueIn(adj, "CDF").value!, 22 * 100); near(declarerRowValueIn(adj, "USD").value!, 2_200 / 2300, 1e-9);
    // declarer totals add up to the grand total; product totals add up to the declarer totals
    for (const c of ["USD", "CDF"] as const) { const sumDecl = after.groups.filter((g) => g.valueIn[c].complete).reduce((a, g) => a + g.valueIn[c].total, 0); near(sumDecl, after.inv[c], 1e-6); for (const g of [gs, gq]) near(g.rows.reduce((a, r) => a + (declarerRowValueIn(r, c).value ?? 0), 0), g.valueIn[c].total, 1e-6); }
    const dUsd = 70 * 1_200 / 2300 + 40 + 7_000 / 2300 + 2_200 / 2300, dCdf = 84_000 + 96_000 + 7_000 + 2_200;
    near(after.inv.USD - before.inv.USD, dUsd, 1e-6); near(after.inv.CDF - before.inv.CDF, dCdf, 1e-4);
  });

  test("4 the SCREENS themselves: the rendered Inventory 'Declarer Stock' total and the rendered Management Reports 'Declarer Stock' row show the same USD figure for the same stock position; both state the live 'as of' time", async (t) => {
    if (!ready) return t.skip(skip);
    const snap = await snapshot(); const summary = await getManagementSummary(); const general = await getGeneralReportUsd(summary); const at = new Date("2026-11-17T08:00:00.000Z");
    const inv = renderToStaticMarkup(createElement(DeclarerStockTable as never, { groups: snap.groups, productCatalog: [], categories: [], canEdit: false, tz: "Africa/Lubumbashi", defaultCurrency: "USD", asOf: at.toISOString() }));
    const mgmt = renderToStaticMarkup(createElement(ManagementDashboard as never, { usd: general, canSuppliers: true, canBranches: true, canCustomers: true, canDeclarers: true, canExpense: true, generatedAt: at, tz: "Africa/Lubumbashi", periodFrom: "", periodTo: "", cashFlowInitialFrom: "", cashFlowInitialTo: "", cashFlowInitialRows: [], cashFlowOpeningEffective: true, cashFlowCurrentLabel: "" }));
    const text = (h: string) => h.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    const invTotal = /Total \(USD\)[^$]*(\$[\d,]+\.\d{2})/.exec(text(inv))?.[1]; const mgmtRow = /Declarer Stock\s*(?:LIVE\s*)?(\(?\$[\d,]+\.\d{2}\)?)/i.exec(text(mgmt))?.[1];
    assert.ok(invTotal && mgmtRow, `both totals rendered (${invTotal} / ${mgmtRow})`); assert.equal(invTotal, money(snap.inv.USD, "USD")); assert.equal(mgmtRow, money(general.declarerStock, "USD"));
    assert.equal(invTotal, mgmtRow, "the Inventory total and the Management Reports row are the same figure");
    assert.match(inv, /live position as of/);
    assert.doesNotMatch(mgmt, /position as of/, "the General Report card renders no date of its own (2026-10-01 rule) — the Management Reports page header carries the time");
    const page = (await import("node:fs")).readFileSync(new URL("../app/(app)/reports/page.tsx", import.meta.url), "utf8");
    assert.match(page, /data-testid="live-position-stamp"[^>]*>\{formatLocalDate\(generatedAt, tz\)\} \{formatLocalTime\(generatedAt, tz, \{ withZone: true \}\)\}/);
  });
});
