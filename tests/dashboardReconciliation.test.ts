// 2026-11-17 — Dashboard reconciliation audit. Every Dashboard figure must equal its authoritative ledger / report, currencies must never be silently dropped, and current balances must be
// labelled as current. FINDINGS this file pins:
//  • Transport Payable read "$0.00 / 47,175,100 FC" because a Transport obligation is single-currency: the old "$" figure was only the USD-DENOMINATED obligations, not a USD value of the FC balance
//    (every other row on that panel — Suppliers, Branches, Customers, Declarers — is dual-currency at saved rates). The row now shows the USD value of the whole balance (each CDF obligation at the
//    rate saved on its source), names what could not be converted and what fell back to the active Finance rate, and keeps the native FC figure.
//  • "Total Stock Value $666,469.14" added each stock's NATIVE pools, so "$" held only USD-costed stock. It is now the authoritative inventory valuation in each currency, naming what cannot be valued.
//  • Position panels / KPI cards now say they are CURRENT balances (not period-filtered) with the business-timezone time.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { prisma } from "../lib/db";
import { getDashboardOverview } from "../lib/dashboardOverview";
import { getSuppliersWithBalances, sumBalances } from "../lib/metrics";
import { getTransportPayablePosition } from "../lib/drivers";
import { buildFinancialPositionUsd } from "../lib/financialPosition";
import { getManagementSummary, getGeneralReportUsd } from "../lib/managementSummary";
import { getDeclarerStockByDeclarer } from "../lib/declarers";
import { getCentralBranch, getWarehouseStockRowsForWarehouses, getWarehouseStockMaps, centralStockQuantity, getBranchStockRowsForBranches } from "../lib/distribution";
import { centralTotal } from "../lib/centralStockDisplay";
import { getReportTable } from "../lib/reports";
import { resolveRate, getActiveFinanceRate } from "../lib/rateResolution";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const M = Module as any; const origLoad = M._load;
M._load = function (request: string, ...rest: unknown[]) {
  if (request === "next/navigation") return { redirect() {}, notFound() {}, useRouter: () => ({ refresh() {}, push() {}, replace() {} }), usePathname: () => "/dashboard", useSearchParams: () => new URLSearchParams() };
  if (request === "next/cache") return { revalidatePath() {}, revalidateTag() {}, unstable_cache: (f: unknown) => f };
  if (request === "next/headers") return { cookies: async () => ({ get: () => undefined, set() {}, delete() {}, getAll: () => [] }), headers: async () => ({ get: () => null }) };
  return origLoad.call(this, request, ...rest);
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const FinancialPositionPanel = require("../components/dashboard/FinancialPositionPanel").default;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const InventoryPositionPanel = require("../components/dashboard/InventoryPositionPanel").default;

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const tag = `[test] dash ${Date.now()}`; const D = (s: string) => new Date(`${s}T00:00:00.000Z`);
let ready = false, skip = "database not reachable"; let central: { id: string } | null = null; let branchId = "";
const ids = { suppliers: [] as string[], declarers: [] as string[], products: [] as string[], dispatches: [] as string[] };
const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≠ ${b} (Δ ${a - b})`);

before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch { return; }
  if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) { skip = "not a local test database"; return; }
  central = await getCentralBranch(); const b = await prisma.branch.findFirst({ where: { type: { not: "warehouse" } } }); if (!central || !b) { skip = "no Central/regular branch"; return; }
  branchId = b.id; ready = true;
});
after(async () => {
  M._load = origLoad;
  if (ready) {
    await prisma.transportPayment.deleteMany({ where: { transport: { transporterName: tag } } }); await prisma.transport.deleteMany({ where: { transporterName: tag } });
    await prisma.supplierPayment.deleteMany({ where: { supplierId: { in: ids.suppliers } } }); await prisma.stockReceipt.deleteMany({ where: { productId: { in: ids.products } } }); await prisma.stockMovement.deleteMany({ where: { productId: { in: ids.products } } });
    await prisma.declarerDispatch.deleteMany({ where: { OR: [{ id: { in: ids.dispatches } }, { declarerId: { in: ids.declarers } }] } });
    await prisma.supplierPurchaseLine.deleteMany({ where: { productId: { in: ids.products } } }); await prisma.supplierPurchase.deleteMany({ where: { OR: [{ notes: tag }, { supplierId: { in: ids.suppliers } }] } });
    await prisma.product.deleteMany({ where: { id: { in: ids.products } } }); await prisma.declarer.deleteMany({ where: { id: { in: ids.declarers } } }); await prisma.supplier.deleteMany({ where: { id: { in: ids.suppliers } } });
  }
  await prisma.$disconnect();
});
const supplier = async (n: string) => { const s = await prisma.supplier.create({ data: { name: `${tag} ${n}` } }); ids.suppliers.push(s.id); return s.id; };
const product = async (n: string, opening = 0) => { const p = await prisma.product.create({ data: { name: `${tag} ${n}`, baseCost: 100, currency: "CDF", unit: "pcs", status: "Active", openingQuantity: opening } }); ids.products.push(p.id); return p; };
const purchase = (supplierId: string, o: { currency: string; amount: number; rate: number | null; voided?: boolean; declarerId?: string; line?: { productId: string; name: string; qty: number; cost: number } }) =>
  prisma.supplierPurchase.create({ data: { supplierId, date: D("2026-11-01"), currency: o.currency, exchangeRate: o.rate, totalAmount: o.amount, notes: tag, voidedAt: o.voided ? new Date() : null, voidReason: o.voided ? "test" : "", ...(o.declarerId ? { declarerId: o.declarerId } : {}),
    ...(o.line ? { lines: { create: [{ productId: o.line.productId, productName: o.line.name, quantity: o.line.qty, unitCost: o.line.cost, lineTotal: o.line.qty * o.line.cost }] } } : {}) } as never });
const pay = (supplierId: string, cdf: number, status: string) => prisma.supplierPayment.create({ data: { supplierId, date: D("2026-11-02"), amountCdf: cdf, amountUsd: 0, status, method: "Cash" } as never });

describe("Transport Payable — Dashboard vs the Transport ledger", () => {
  test("1 CDF and USD: native balances, the USD value at SAVED source rates, partial payments reduce the balance, pending payments and pending dispatches are excluded — and the Dashboard equals the Transport report", async (t) => {
    if (!ready) return t.skip(skip);
    const before = await getDashboardOverview();
    const dec = await prisma.declarer.create({ data: { name: `${tag} d` } }); ids.declarers.push(dec.id); const sup = await supplier("tr-supplier");
    const dApproved = await prisma.declarerDispatch.create({ data: { declarerId: dec.id, date: D("2026-11-03"), status: "approved", locked: true, exchangeRate: 2000, notes: tag } as never }); ids.dispatches.push(dApproved.id);
    const dPending = await prisma.declarerDispatch.create({ data: { declarerId: dec.id, date: D("2026-11-03"), status: "pending", notes: tag } as never }); ids.dispatches.push(dPending.id);
    const purch = await purchase(sup, { currency: "CDF", amount: 1, rate: 2500 });
    const t1 = await prisma.transport.create({ data: { transporterName: tag, amount: 200_000, currency: "CDF", date: D("2026-11-03"), dispatchId: dApproved.id } });            // saved rate 2,000 on its source dispatch
    await prisma.transportPayment.create({ data: { transportId: t1.id, amount: 50_000, currency: "CDF", date: D("2026-11-04"), method: "Cash", status: "approved" } });                    // partial payment counts
    await prisma.transportPayment.create({ data: { transportId: t1.id, amount: 20_000, currency: "CDF", date: D("2026-11-04"), method: "Cash", status: "pending" } });                     // pending payment never reduces
    await prisma.transport.create({ data: { transporterName: tag, amount: 100_000, currency: "CDF", date: D("2026-11-03"), purchaseId: purch.id } });                                     // saved rate 2,500 on its source purchase
    const t3 = await prisma.transport.create({ data: { transporterName: tag, amount: 40, currency: "USD", date: D("2026-11-03"), dispatchId: dApproved.id } });                           // a USD obligation, partly paid
    await prisma.transportPayment.create({ data: { transportId: t3.id, amount: 10, currency: "USD", date: D("2026-11-04"), method: "Cash", status: "approved" } });
    await prisma.transport.create({ data: { transporterName: tag, amount: 999_999, currency: "CDF", date: D("2026-11-03"), dispatchId: dPending.id } });                                   // pending dispatch: excluded entirely
    const after = await getDashboardOverview();
    // 2026-11-17 owner decision: Dashboard Transport Payable = the Faraj General Report's Transport = the SUM OF EVERY DRIVER'S FINAL BALANCE (lib/drivers.ts getTransportPayablePosition).
    const pos = await getTransportPayablePosition(); const summary = await getManagementSummary(); const general = await getGeneralReportUsd(summary);
    near(after.transport.usdEquivalent, pos.usd, 1e-9); near(after.transport.usdEquivalent, general.transport, 1e-9);
    near(after.transport.cdf, pos.nativeCdf, 1e-9); near(after.transport.usd, pos.nativeUsd, 1e-9); near(summary.transport.cdf, after.transport.cdf, 1e-9); near(summary.transport.usd, after.transport.usd, 1e-9);
    // the fixture's transporter is not a registered Driver, so these obligations are NOT in the drivers' sum — they are reported beside it as "no driver" (same rule as the General Report), never added silently
    near(after.transport.cdf - before.transport.cdf, 0, 1e-6); near(after.transport.usdEquivalent - before.transport.usdEquivalent, 0, 1e-6);
    near(after.transport.separate.unassigned.CDF - before.transport.separate.unassigned.CDF, 250_000, 1e-3); near(after.transport.separate.unassigned.USD - before.transport.separate.unassigned.USD, 30, 1e-6);
    // what could not be converted is NAMED, never a silent zero: converted + unconverted = the native CDF balance
    near(pos.historical.convertedCdf + pos.historical.unconvertedCdf, pos.historical.outstanding.CDF, 1e-6); near(after.transport.unconvertedCdf, pos.unconvertedCdf, 1e-9); assert.equal(after.transport.missingCount, pos.missingCount);
    assert.deepEqual(after.transport.separate.unassigned, { CDF: pos.separate.unassigned.CDF, USD: pos.separate.unassigned.USD });
  });

  test("2 a CDF balance with no usable rate anywhere is reported as UNCONVERTED (not as $0): the rate rule and the panel", () => {
    assert.equal(resolveRate({ source: null, fallback: null }).rate, null, "no saved rate and no Finance rate → nothing to convert with (the loader lists it as unconverted)");
    assert.equal(resolveRate({ source: 2000, fallback: 2400 }).rate, 2000, "the SAVED source rate always wins over the active Finance rate");
    const empty = { usd: 0, unconvertedCdf: 0, accounts: [] as { name: string; cdf: number }[] };
    const render = (fin: Parameters<typeof buildFinancialPositionUsd>[0]) => renderToStaticMarkup(createElement(FinancialPositionPanel as never, { overview: { financialPosition: buildFinancialPositionUsd(fin) }, canSuppliers: true, canBranches: true, canCustomers: true, canDeclarers: true, asOf: "2026-11-17T22:30:00.000Z", tz: "Africa/Lubumbashi" }));
    const input = (over: Partial<Parameters<typeof buildFinancialPositionUsd>[0]> = {}) => ({ financeRate: 2400, cash: { usd: 1_000, unconvertedCdf: 0, fallbackItems: 0, unconvertedItems: 0 }, suppliers: { ...empty, usd: -500 }, branches: empty, customers: { ...empty, usd: 40 }, declarers: empty, transport: { usd: -19_500.25, unconvertedCdf: -1_200_000, fallbackItems: 2, unconvertedItems: 1 }, ...over });
    const withGap = render(input({ financeRate: null }));
    assert.match(withGap, /\(\$19,500\.25\)/, "Transport USD = the General Report figure, not the USD-pool");
    assert.match(withGap, /NOT CONVERTED \(no saved rate, no Finance rate\)/); assert.match(withGap, /could not be converted to USD and is excluded from the totals/); assert.match(withGap, /No active Finance → Exchange Rate is set/);
    assert.match(withGap, /2 items at the active Finance exchange rate|2 items/);
    const clean = render(input({ transport: { usd: -19_500.25, unconvertedCdf: 0, fallbackItems: 0, unconvertedItems: 0 } })); assert.doesNotMatch(clean, /NOT CONVERTED|could not be converted/);
    // USD only: the title, the three totals, no CDF column
    assert.match(clean, /Financial Position \(USD\)/); assert.match(clean, /Total Assets \(USD\)/); assert.match(clean, /Total Liabilities \(USD\)/); assert.match(clean, /Net Position \(USD\)/); assert.doesNotMatch(clean.replace(/<[^>]+>/g, " "), /\d\s*FC/);
  });
});

describe("Supplier Outstanding — Dashboard vs supplier accounts and the report", () => {
  test("3 purchases are debts in BOTH currencies at their saved rate; partial and full payments; voided purchases and pending payments never count; Dashboard = Σ accounts = Supplier Outstanding report", async (t) => {
    if (!ready) return t.skip(skip);
    const before = await getDashboardOverview(); const repB = (await getReportTable("outstanding-balance", {})).totals!;
    const a = await supplier("A"), b = await supplier("B"), c = await supplier("C");
    await purchase(a, { currency: "CDF", amount: 1_000_000, rate: 2000 });                    // −1,000,000 FC and −$500
    await purchase(a, { currency: "USD", amount: 100, rate: 2000 });                          // −$100 and −200,000 FC
    await pay(a, 300_000, "approved"); await pay(a, 999_999, "pending");                      // only the approved payment counts
    await purchase(a, { currency: "CDF", amount: 5_000_000, rate: 2000, voided: true });       // cancelled/voided invoice: excluded
    await purchase(b, { currency: "CDF", amount: 100_000, rate: null }); await pay(b, 100_000, "approved");   // fully settled → 0
    await purchase(c, { currency: "CDF", amount: 100_000, rate: null }); await pay(c, 40_000, "approved");    // partial → −60,000 FC (no rate: no USD effect, reported not estimated)
    const after = await getDashboardOverview(); const repA = (await getReportTable("outstanding-balance", {})).totals!;
    const dCdf = -1_000_000 - 200_000 + 300_000 + 0 + (-60_000), dUsd = -500 - 100;
    near(after.suppliers.cdf - before.suppliers.cdf, dCdf, 1e-3); near(after.suppliers.usd - before.suppliers.usd, dUsd, 1e-6);
    const accounts = await getSuppliersWithBalances(); const sum = sumBalances(accounts); near(after.suppliers.cdf, sum.cdf, 1e-3); near(after.suppliers.usd, sum.usd, 1e-6);
    const bal = (id: string) => accounts.find((x) => x.id === id)!; assert.deepEqual([bal(b).balanceCdf, bal(b).balanceUsd], [0, 0], "fully paid supplier is 0"); near(bal(c).balanceCdf, -60_000); assert.equal(bal(c).balanceUsd, 0);
    // the report's totals row (USD column first) moved by exactly the same amounts
    near(Number(repA[1]) - Number(repB[1]), dUsd, 1e-6); near(Number(repA[2]) - Number(repB[2]), dCdf, 1e-3); near(after.suppliers.usd, Number(repA[1]), 1e-6); near(after.suppliers.cdf, Number(repA[2]), 1e-3);
    // negative = Faraj owes, shown in parentheses everywhere (reports, panels and — since 2026-11-17 — the KPI cards)
    const kpi = read("components/dashboard/DashboardFilteredSection.tsx"); assert.match(kpi, /overview\.suppliers\.usd < 0 \? `\(\$\$\{fmt\(Math\.abs\(overview\.suppliers\.usd\)\)\}\)`/); assert.doesNotMatch(kpi, /overview\.(suppliers|branches)\.usd < 0 \? "-\$"/);
  });
});

describe("Inventory Position — quantities and valuation", () => {
  test("4 Central (opening + purchases − adjustments + approved declarer transfers), Declarer (pending dispatches excluded) and Branch quantities move by exactly the hand-computed amounts; a declarer→Central transfer is counted once; the ledger and canonical quantity agree", async (t) => {
    if (!ready) return t.skip(skip);
    const before = await getDashboardOverview(); const sup = await supplier("inv"); const dec = await prisma.declarer.create({ data: { name: `${tag} inv-d` } }); ids.declarers.push(dec.id);
    const p1 = await product("central-product", 5), p2 = await product("declarer-product"), p3 = await product("branch-product");
    await purchase(sup, { currency: "CDF", amount: 2_000, rate: null, line: { productId: p1.id, name: p1.name, qty: 20, cost: 100 } });          // direct to Central +20
    await prisma.stockMovement.create({ data: { branchId: central!.id, productId: p1.id, type: "adjustment", quantity: -2, note: tag, date: D("2026-11-05") } });   // −2
    await purchase(sup, { currency: "CDF", amount: 1_000, rate: null, declarerId: dec.id, line: { productId: p2.id, name: p2.name, qty: 10, cost: 100 } });  // declarer +10
    const approved = await prisma.declarerDispatch.create({ data: { declarerId: dec.id, date: D("2026-11-06"), status: "approved", locked: true, notes: tag, lines: { create: [{ productId: p2.id, quantity: 4, unitCost: 100, currency: "CDF", transportCost: 0 }] } } as never }); ids.dispatches.push(approved.id);
    const pending = await prisma.declarerDispatch.create({ data: { declarerId: dec.id, date: D("2026-11-06"), status: "pending", notes: tag, lines: { create: [{ productId: p2.id, quantity: 3, unitCost: 100, currency: "CDF", transportCost: 0 }] } } as never }); ids.dispatches.push(pending.id);
    await prisma.stockReceipt.create({ data: { branchId, productId: p3.id, quantity: 9, date: D("2026-11-07"), supplier: tag, note: tag } } as never);                                 // received straight at a branch
    const after = await getDashboardOverview();
    near(after.centralStock.units - before.centralStock.units, (5 + 20 - 2) + 4, 1e-9);            // central product 23 + the 4 transferred from the declarer
    near(after.declarerStock.units - before.declarerStock.units, 10 - 4, 1e-9);                    // 10 bought − 4 approved (the pending 3 never leaves)
    near((after.centralStock.units - before.centralStock.units) + (after.declarerStock.units - before.declarerStock.units), 23 + 10, 1e-9);   // the transfer moved 4 units, it did not create or duplicate any
    near(after.branchStock.units - before.branchStock.units, 9, 1e-9);
    // Central units = Σ canonical quantity (movements + opening) per product
    const maps = (await getWarehouseStockMaps([central!.id])).get(central!.id)!; const products = await prisma.product.findMany({ select: { id: true, openingQuantity: true } });
    near(after.centralStock.units, products.reduce((a, p) => a + centralStockQuantity(maps, p), 0), 1e-9);
  });

  test("5 Total Stock Value = the authoritative inventory valuation in EACH currency (Central saved-rate value + Declarer FIFO valuation + Branch value), not the sum of native pools; unvalued items are counted, never 0", async (t) => {
    if (!ready) return t.skip(skip);
    const o = await getDashboardOverview(); const centralRows = (await getWarehouseStockRowsForWarehouses([central!.id])).get(central!.id) ?? []; const groups = await getDeclarerStockByDeclarer();
    const branches = await prisma.branch.findMany({ where: { type: { not: "warehouse" } }, select: { id: true } }); const branchRows = await getBranchStockRowsForBranches(branches.map((b) => b.id));
    for (const c of ["USD", "CDF"] as const) {
      const cv = centralTotal(centralRows, c); const dv = groups.filter((g) => g.valueIn[c].complete).reduce((a, g) => a + g.valueIn[c].total, 0); let bv = 0; for (const rs of branchRows.values()) for (const r of rs) bv += c === "USD" ? r.stockValueUsd : r.stockValueCdf;
      const v = o.stockValuation[c];
      near(v.central, cv.total, 1e-6); near(v.declarer, dv, 1e-6); near(v.total, cv.total + dv + bv, 1e-6); near(c === "USD" ? o.totalStockValue.usd : o.totalStockValue.cdf, v.total, 1e-9);
      assert.equal(v.unvaluedCentral, cv.unvalued); assert.equal(v.unvaluedDeclarers, groups.filter((g) => !g.valueIn[c].complete).length);
      // the Declarer part IS the Inventory page's Declarer Stock total (same loader, same complete-only rule)
      near(v.declarer, groups.filter((g) => g.valueIn[c].complete).reduce((a, g) => a + g.valueIn[c].total, 0), 1e-9);
    }
    const html = renderToStaticMarkup(createElement(InventoryPositionPanel as never, { overview: { ...o, stockValuation: { USD: { ...o.stockValuation.USD, unvaluedCentral: 3, unvaluedDeclarers: 1 }, CDF: o.stockValuation.CDF } }, asOf: "2026-11-17T22:30:00.000Z", tz: "Africa/Lubumbashi" }));
    assert.match(html, /3 Central products not valued \(no saved or Finance rate\)/); assert.match(html, /1 declarer not valued/);
  });
});

describe("period and timezone labels", () => {
  test("6 current balances are labelled as current, in the business timezone (Africa/Lubumbashi, UTC+2) — 22:30 UTC on 17 Nov is 18 Nov 12:30 AM CAT — and the date filter does not move them", () => {
    const base = { financialPosition: buildFinancialPositionUsd({ financeRate: 2400, cash: { usd: 0, unconvertedCdf: 0, fallbackItems: 0, unconvertedItems: 0 } }) };
    const fin = renderToStaticMarkup(createElement(FinancialPositionPanel as never, { overview: base, canSuppliers: true, canBranches: true, canCustomers: true, canDeclarers: true, asOf: "2026-11-17T22:30:00.000Z", tz: "Africa/Lubumbashi" }));
    assert.match(fin, /Current balances as of 18 Nov 2026 12:30 AM CAT — not affected by the date filter/);
    const page = read("app/(app)/dashboard/page.tsx"); assert.match(page, /asOf=\{snapshotAt\} tz=\{tz\}/); assert.match(page, /const snapshotAt = new Date\(\)\.toISOString\(\)/);
    const kpi = read("components/dashboard/DashboardFilteredSection.tsx"); for (const cap of ["Current balance — not period-filtered", "Current stock position — valued at saved rates"]) assert.ok(kpi.includes(cap), cap);
    assert.doesNotMatch(read("lib/dashboardOverview.ts"), /range|from:|to:/, "the overview reads no date range: it is the current position");
  });
});

describe("Financial Position (USD) — real database scenarios", () => {
  test("7 a purchase with NO saved rate: the module keeps CDF only (USD 0), the Financial Position values it at the active Finance rate and names the account; partial payment, voided invoice and pending payment behave", async (t) => {
    if (!ready) return t.skip(skip);
    const fb = await getActiveFinanceRate();
    const before = await getDashboardOverview();
    const s = await supplier("fp-norate");
    await purchase(s, { currency: "CDF", amount: 100_000, rate: null }); await pay(s, 40_000, "approved"); await pay(s, 999_999, "pending");   // pending never counts
    await purchase(s, { currency: "CDF", amount: 5_000_000, rate: null, voided: true });                                                  // voided never counts
    const after = await getDashboardOverview();
    near(after.suppliers.cdf - before.suppliers.cdf, -60_000, 1e-3); near(after.suppliers.usd - before.suppliers.usd, 0, 1e-9);            // the module: native only, no invented USD
    const rowB = before.financialPosition.rows.find((r) => r.key === "suppliers")!, rowA = after.financialPosition.rows.find((r) => r.key === "suppliers")!;
    if (fb) {
      near(rowA.usd - rowB.usd, -60_000 / fb, 1e-6); near(rowA.fallbackUsd - rowB.fallbackUsd, -60_000 / fb, 1e-6);
      assert.ok(rowA.fallbackAccounts.some((a) => a.name === `${tag} fp-norate` && Math.abs(a.cdf + 60_000) < 1e-6), "the account valued at the Finance rate is named");
    } else {
      near(rowA.usd - rowB.usd, 0, 1e-9); assert.ok(rowA.unconvertedAccounts.some((a) => a.name === `${tag} fp-norate`), "no Finance rate: the account is listed as unconverted"); near(rowA.unconvertedCdf - rowB.unconvertedCdf, -60_000, 1e-3);
    }
    // a full settlement clears it everywhere
    await pay(s, 60_000, "approved"); const settled = await getDashboardOverview(); near(settled.suppliers.cdf - before.suppliers.cdf, 0, 1e-3);
    near(settled.financialPosition.rows.find((r) => r.key === "suppliers")!.usd - rowB.usd, 0, 1e-6);
  });
  test("8 Financial Position = the General Report rows + exactly its labelled Finance-rate fallback; Transport and Cash are the General Report's own figures; totals add up", async (t) => {
    if (!ready) return t.skip(skip);
    const o = await getDashboardOverview(); const summary = await getManagementSummary(); const gr = await getGeneralReportUsd(summary); const fp = o.financialPosition;
    const row = (k: string) => fp.rows.find((r) => r.key === k)!;
    near(row("transport").usd, gr.transport, 1e-9); near(row("cash").usd, gr.cash, 1e-9);
    for (const [k, v] of [["suppliers", gr.suppliers], ["branches", gr.branches], ["customers", gr.customers], ["declarers", gr.declarers]] as const) near(row(k).usd, v + row(k).fallbackUsd, 1e-6);
    near(fp.net, fp.rows.reduce((a, r) => a + r.usd, 0), 1e-6); near(fp.net, fp.totalAssets + fp.totalLiabilities, 1e-6); assert.ok(fp.totalAssets >= 0 && fp.totalLiabilities <= 0);
  });
});
