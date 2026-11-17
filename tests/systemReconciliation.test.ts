// 2026-11-17 — SYSTEM-WIDE single-source-of-truth guard. The same business metric must read the same in the Dashboard, the main module, the detail / statement / export views, the Reports and the
// General Report summary (lib/systemReconciliation.ts builds the matrix; scripts/systemReconciliationAudit.ts prints it for any database). FINDING this file pins: the Central Stock value used TWO rules —
// Inventory, its downloads and the Dashboard excluded (and named) a product whose value in a currency has no recorded historical rate, while the Central Stock Report and the General Report summed it at a
// today's-rate figure (local data: $109.45 vs $135.12). One rule now (lib/centralStockDisplay.ts centralTotal) feeds all of them.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { buildReconciliationMatrix, reconNumber } from "../lib/systemReconciliation";
import { getReportTable } from "../lib/reports";
import { getManagementSummary } from "../lib/managementSummary";
import { getCentralBranch, getWarehouseStockRowsForWarehouses } from "../lib/distribution";
import { centralTotal, centralFallback } from "../lib/centralStockDisplay";
import { getActiveFinanceRate } from "../lib/rateResolution";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const tag = `[test] sysrec ${Date.now()}`; const D = (s: string) => new Date(`${s}T00:00:00.000Z`);
let ready = false, skip = "database not reachable"; let central: { id: string } | null = null; let branchId = "";
const ids = { suppliers: [] as string[], declarers: [] as string[], products: [] as string[], dispatches: [] as string[] };

before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch { return; }
  if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) { skip = "not a local test database"; return; }
  central = await getCentralBranch(); const b = await prisma.branch.findFirst({ where: { type: { not: "warehouse" } } }); if (!central || !b) { skip = "no Central/regular branch"; return; }
  branchId = b.id; ready = true;
});
after(async () => {
  if (ready) {
    await prisma.transportPayment.deleteMany({ where: { transport: { transporterName: tag } } }); await prisma.transport.deleteMany({ where: { transporterName: tag } });
    await prisma.supplierPayment.deleteMany({ where: { supplierId: { in: ids.suppliers } } }); await prisma.stockReceipt.deleteMany({ where: { productId: { in: ids.products } } });
    await prisma.declarerDispatch.deleteMany({ where: { OR: [{ id: { in: ids.dispatches } }, { declarerId: { in: ids.declarers } }] } });
    await prisma.supplierPurchaseLine.deleteMany({ where: { productId: { in: ids.products } } }); await prisma.supplierPurchase.deleteMany({ where: { supplierId: { in: ids.suppliers } } });
    await prisma.product.deleteMany({ where: { id: { in: ids.products } } }); await prisma.declarer.deleteMany({ where: { id: { in: ids.declarers } } }); await prisma.supplier.deleteMany({ where: { id: { in: ids.suppliers } } });
  }
  await prisma.$disconnect();
});
const matrixFailures = async () => (await buildReconciliationMatrix()).filter((r) => !r.ok).map((r) => `${r.metric} ${r.cur}: dashboard ${r.dashboard} | module ${r.module} | detail ${r.detail} | report ${r.report} | summary ${r.summary}`);

describe("every metric reads the same everywhere it is shown", () => {
  test("1 the live matrix (Supplier / Branch / Customer / Declarer outstanding incl. every individual statement, Cash, Transport, Central / Declarer / Branch stock value and quantity, Total Stock Value) agrees in USD and CDF", async (t) => {
    if (!ready) return t.skip(skip);
    assert.deepEqual(await matrixFailures(), []);
  });

  test("2 a Central product whose cost has NO recorded exchange rate: Inventory, its download, the Central Stock Report, the General Report and the Dashboard all value it at the active Finance rate (flagged) — or, with no Finance rate, leave it out and count it — and keep its CDF value", async (t) => {
    if (!ready) return t.skip(skip);
    const sup = await prisma.supplier.create({ data: { name: `${tag} supplier` } }); ids.suppliers.push(sup.id);
    const dec = await prisma.declarer.create({ data: { name: `${tag} declarer` } }); ids.declarers.push(dec.id);
    const valued = await prisma.product.create({ data: { name: `${tag} valued`, baseCost: 1, currency: "CDF", unit: "pcs", status: "Active" } });
    const gap = await prisma.product.create({ data: { name: `${tag} gap`, baseCost: 1, currency: "CDF", unit: "pcs", status: "Active" } }); ids.products.push(valued.id, gap.id);
    const direct = (p: { id: string; name: string }, rate: number | null) => prisma.supplierPurchase.create({ data: { supplierId: sup.id, date: D("2026-11-01"), currency: "CDF", exchangeRate: rate, totalAmount: 100 * 50, notes: tag, lines: { create: [{ productId: p.id, productName: p.name, quantity: 100, unitCost: 50, lineTotal: 5_000 }] } } as never });
    await direct(valued, 2500);     // recorded rate → valued in USD: 100 × 50 / 2,500 = $2
    await direct(gap, null);        // no recorded rate → NOT valued in USD (CDF value 5,000 still counted)
    // a few other modules' records so the matrix is exercised on more than the baseline data
    await prisma.supplierPurchase.create({ data: { supplierId: sup.id, date: D("2026-11-02"), currency: "USD", exchangeRate: 2400, totalAmount: 60, notes: tag } as never });
    const dApproved = await prisma.declarerDispatch.create({ data: { declarerId: dec.id, date: D("2026-11-03"), status: "approved", locked: true, exchangeRate: 2000, notes: tag } as never }); ids.dispatches.push(dApproved.id);
    const tr = await prisma.transport.create({ data: { transporterName: tag, amount: 40_000, currency: "CDF", date: D("2026-11-03"), dispatchId: dApproved.id } });
    await prisma.transportPayment.create({ data: { transportId: tr.id, amount: 10_000, currency: "CDF", date: D("2026-11-04"), method: "Cash", status: "approved" } });
    await prisma.stockReceipt.create({ data: { branchId, productId: valued.id, quantity: 3, date: D("2026-11-05"), supplier: tag, note: tag } } as never);

    const rows = ((await getWarehouseStockRowsForWarehouses([central!.id])).get(central!.id) ?? []); const g = rows.find((r) => r.productId === gap.id)!, v = rows.find((r) => r.productId === valued.id)!;
    assert.equal(g.rateGapUsd, true, "the fixture really has a rate gap in USD"); assert.equal(v.rateGapUsd, false); assert.equal(g.available, 100);
    assert.deepEqual(await matrixFailures(), [], "all sources agree with the gap product present");
    // 2026-11-17 owner rule: no saved rate → the active Finance → Exchange Rate (flagged "Finance rate (fallback)"); with NO Finance rate either the USD value is unavailable and counted. Either way every surface agrees.
    const fb = await getActiveFinanceRate();
    const rep = await getReportTable("central-stock", {}); const gapRow = rep.rows.find((r) => r[0] === gap.name)!, valRow = rep.rows.find((r) => r[0] === valued.name)!;
    assert.equal(gapRow[2], 5_000, "CDF value still counted"); assert.equal(typeof valRow[1], "number");
    if (fb) { assert.ok(Math.abs(Number(gapRow[1]) - 5_000 / fb) < 1e-6, "valued at the active Finance rate"); assert.equal(centralFallback(g, "USD"), true); assert.match(rep.subtitle ?? "", /\d+ products? valued in USD at the active Finance exchange rate \(fallback/); }
    else { assert.equal(gapRow[1], "—", "USD value not available"); assert.match(rep.subtitle ?? "", /\d+ products? not valued in USD \(no recorded exchange rate\)/); }
    assert.equal(rep.totals![1], centralTotal(rows, "USD").total); assert.equal(rep.totals![2], centralTotal(rows, "CDF").total);
    // the General Report summary uses the same totals and flags what was valued at the Finance rate / reports the CDF it could not express in USD
    const s = await getManagementSummary(); assert.equal(s.centralStock.usd, centralTotal(rows, "USD").total); assert.equal(s.centralStock.cdf, centralTotal(rows, "CDF").total);
    if (fb) assert.ok(s.centralStockFallback.productsUsd >= 1, "the Finance-rate fallback products are counted, not hidden"); else assert.ok(s.centralStockNotValued.cdfNative >= 5_000 && s.centralStockNotValued.productsUsd >= 1, "the native CDF left out of USD is named, not dropped");
    assert.equal(reconNumber("($1,234.56)"), -1234.56); assert.equal(reconNumber("—"), null);
  });

  test("3 Declarer / Branch / Customer / Supplier / Cash / Transport rows stay equal after the fixture records (partial transport payment, USD purchase, branch receipt, declarer dispatch)", async (t) => {
    if (!ready) return t.skip(skip);
    assert.deepEqual(await matrixFailures(), []);
  });

  test("4 the General Report's stock rows and every position figure ignore the report PERIOD (current position, never period-scoped); the same summary is read for a past range", async (t) => {
    if (!ready) return t.skip(skip);
    const live = await getManagementSummary(); const past = await getManagementSummary(undefined, { from: D("2026-01-01"), to: D("2026-01-31") });
    assert.deepEqual(past.centralStock, live.centralStock, "Central Stock is the current position"); assert.deepEqual(past.declarerStock, live.declarerStock, "Declarer Stock is the current position");
    assert.deepEqual(past.cash, live.cash, "Cash at hand is the current position"); assert.deepEqual(past.transport, live.transport, "Transport payable is the current position");
  });

  test("5 source guard: every Central Stock value total goes through centralTotal / centralLandedValue — no module sums the loader's stockValueUsd / stockValueCdf directly", () => {
    const code = (p: string) => read(p).split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n");
    for (const f of ["lib/reports.ts", "lib/managementSummary.ts", "lib/dashboardOverview.ts", "lib/systemReconciliation.ts"]) assert.match(code(f), /centralTotal\(/, `${f} uses the shared Central Stock rule`);
    assert.doesNotMatch(code("lib/managementSummary.ts"), /centralStockUsd \+= r\.stockValueUsd|centralStockCdf \+= r\.stockValueCdf/);
    assert.doesNotMatch(code("lib/reports.ts"), /rows_\.reduce\(\(a, r\) => a \+ r\.stockValueUsd, 0\)/);
  });
});
