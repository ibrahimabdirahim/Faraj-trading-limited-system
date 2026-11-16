// 2026-11-17 — Central Stock movement ledger redesign: eight columns (Date | Movement / Source | Received | Dispatched | Balance | Value | Reference / Details | Recorded By).
// PRESENTATION ONLY: received / dispatched / balance are the ledger's own deterministic figures; the old Type, Branch, Qty and Notes are folded into the two descriptive columns
// (and stay on the row's hover text). These tests prove the displayed cells equal the underlying records, pending records stay out of the balance, and nothing was removed from the data.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getCentralBranch, getProductTransactionHistoryPage, getWarehouseStockMaps, centralStockQuantity, type ProductTransactionRow } from "../lib/distribution";
import { ledgerMovement, ledgerDetails, ledgerQuantities, ledgerRowTitle } from "../lib/centralLedgerDisplay";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const D = (s: string) => new Date(`${s}T00:00:00.000Z`);
const row = (o: Partial<ProductTransactionRow>): ProductTransactionRow => ({ id: "x", date: D("2026-10-09"), label: "Goods Received", branchName: "Central Stock", quantity: 0, value: null, currency: null, exchangeRate: null, reference: "—", notes: "", recordedByName: "Soulemane A.", ...o });

describe("pure presentation rules (the spec's examples)", () => {
  test("Movement / Source: the movement and its party, from the real source record — and 'Set New Price — Price Updated'", () => {
    assert.equal(ledgerMovement(row({ source: "Supplier Settlement — ami", balance: 25 })), "Supplier Settlement — ami");
    assert.equal(ledgerMovement(row({ source: "Branch Return — Luilu 1", balance: 30 })), "Branch Return — Luilu 1");
    assert.equal(ledgerMovement(row({ source: "Declarer Transfer — prince", balance: 25 })), "Declarer Transfer — prince");
    assert.equal(ledgerMovement(row({ source: "Customer Sale — Available Cash", balance: 15 })), "Customer Sale — Available Cash");
    assert.equal(ledgerMovement(row({ source: "Opening Stock — Opening Quantity", balance: 5 })), "Opening Stock — Opening Quantity");
    assert.equal(ledgerMovement(row({ priceChange: { previousUnitCost: 1, unitCost: 2, currency: "CDF", quantity: 9, pool: "central" } })), "Set New Price — Price Updated");
    // not part of the Central balance: keeps its own wording and names its branch; nothing inferred
    assert.equal(ledgerMovement(row({ label: "Goods Dispatched — Luilu 1 (submitted — not counted)" })), "Goods Dispatched — Luilu 1 (submitted — not counted)");
    assert.equal(ledgerMovement(row({ label: "Goods Received (movement)", branchName: "Luilu 1" })), "Goods Received (movement) — Luilu 1");
  });

  test("Reference / Details: reference + supporting text, without repeating what Movement / Source already says; '—' when nothing is left", () => {
    assert.equal(ledgerDetails(row({ source: "Supplier Settlement — ami", reference: "GS-4252 · ami" })), "GS-4252");
    assert.equal(ledgerDetails(row({ source: "Branch Return — Luilu 1", reference: "BGS-6251 · Luilu 1 → Central Stock" })), "BGS-6251 · Luilu 1 → Central Stock");
    assert.equal(ledgerDetails(row({ source: "Declarer Transfer — prince", reference: "DD-8320 · prince" })), "DD-8320");
    assert.equal(ledgerDetails(row({ source: "Goods Dispatched — Luilu 1", reference: "Central Stock → Luilu 1", notes: "urgent" })), "urgent", "the destination is already in the movement");
    assert.equal(ledgerDetails(row({ source: "Supplier Purchase — azim", reference: "azim" })), "—");
    assert.equal(ledgerDetails(row({ source: "Stock Adjustment — recount", reference: "—", notes: "recount" })), "—", "the adjustment text is not repeated");
    assert.equal(ledgerDetails(row({ source: "Customer Sale — Available Cash", reference: "Sale 6183 · Available Cash", notes: "" })), "Sale 6183");
    const price = row({ priceChange: { previousUnitCost: 2500, unitCost: 1800, currency: "CDF", quantity: 200, pool: "declarer" }, branchName: "Declarer — prince", reference: "2,500 FC → 1,800 FC · 200 on hand", notes: "reprice" });
    assert.equal(ledgerDetails(price), "2,500 FC → 1,800 FC · 200 on hand · Declarer — prince · reprice");
  });

  test("Received / Dispatched / Balance: a counted row shows the ledger's own figures; dashes where not applicable; a pending row shows its quantity greyed and is NOT counted; a price event moved nothing", () => {
    assert.deepEqual(ledgerQuantities(row({ received: 10, dispatched: null, balance: 25, quantity: 10 })), { received: 10, dispatched: null, counted: true, moved: true });
    assert.deepEqual(ledgerQuantities(row({ received: null, dispatched: 5, balance: 15, quantity: -5 })), { received: null, dispatched: 5, counted: true, moved: true });
    assert.deepEqual(ledgerQuantities(row({ quantity: -9 })), { received: null, dispatched: 9, counted: false, moved: true });
    assert.deepEqual(ledgerQuantities(row({ priceChange: { previousUnitCost: 1, unitCost: 2, currency: "CDF", quantity: 9, pool: "central" } })), { received: null, dispatched: null, counted: false, moved: false });
  });

  test("nothing is lost: the old Type, Branch, Qty, Reference and Notes stay reachable (row hover) and on the data row", () => {
    const t = ledgerRowTitle(row({ label: "Goods Dispatched", branchName: "Central Stock", quantity: -4, reference: "Central Stock → Luilu 1", notes: "urgent", balance: 118 }));
    for (const part of ["Type: Goods Dispatched", "Branch: Central Stock", "Quantity: -4", "Reference: Central Stock → Luilu 1", "Notes: urgent"]) assert.ok(t.includes(part), part);
    assert.match(ledgerRowTitle(row({ quantity: -9 })), /Not counted in the Central Stock balance/);
  });
});

describe("the modal markup", () => {
  test("exactly the eight columns, in order; no Type / Branch / Qty / Notes / Stock Source column; sticky header inside its own scroll area", () => {
    const m = read("components/products/ProductDetailModal.tsx");
    const head = m.slice(m.indexOf('<thead><tr>{h("Date", "date")}'), m.indexOf("</thead>", m.indexOf('<thead><tr>{h("Date", "date")}')));
    const labels = [...head.matchAll(/h\("([^"]+)"/g)].map((x) => x[1]);
    assert.deepEqual(labels, ["Date", "Movement / Source", "Received", "Dispatched", "Balance", "Value", "Reference / Details", "Recorded By"]);
    for (const gone of ["Type", "Branch", "Qty", "Notes", "Stock Source", "Quantity Received", "Dispatched Quantity", "Balance Remaining"]) assert.ok(!labels.includes(gone), gone);
    assert.match(read("app/globals.css"), /\.ledger-wrap thead th\{position:sticky;top:0/);
  });
});

describe("the ledger against the underlying records (real database)", () => {
  let ok = false, skip = "database not reachable"; let central: { id: string } | null = null; let supplierId = "", declarerId = "", customerId = "", branchId = "", branchName = "";
  const tag = `[test] lrd ${Date.now()}`;
  before(async () => {
    try { await prisma.$queryRaw`SELECT 1`; } catch { return; }
    if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) { skip = "not a local test database"; return; }
    central = await getCentralBranch(); const b = await prisma.branch.findFirst({ where: { type: { not: "warehouse" } } }); if (!central || !b) { skip = "no Central/regular branch"; return; }
    branchId = b.id; branchName = b.name; supplierId = (await prisma.supplier.create({ data: { name: `${tag} supplier` } })).id; declarerId = (await prisma.declarer.create({ data: { name: `${tag} declarer` } })).id; customerId = (await prisma.customer.create({ data: { name: `${tag} customer` } })).id; ok = true;
  });
  after(async () => {
    if (ok) {
      const ids = (await prisma.product.findMany({ where: { name: { startsWith: tag } }, select: { id: true } })).map((p) => p.id);
      await prisma.customerSale.deleteMany({ where: { customerId } }); await prisma.branchGoodsSettlement.deleteMany({ where: { notes: tag } }); await prisma.declarerDispatch.deleteMany({ where: { notes: tag } });
      await prisma.stockMovement.deleteMany({ where: { productId: { in: ids } } }); await prisma.branchGoodsDispatch.deleteMany({ where: { notes: tag } });
      await prisma.supplierPurchaseLine.deleteMany({ where: { productId: { in: ids } } }); await prisma.supplierPurchase.deleteMany({ where: { notes: tag } });
      await prisma.product.deleteMany({ where: { id: { in: ids } } }); await prisma.declarer.deleteMany({ where: { id: declarerId } }); await prisma.supplier.deleteMany({ where: { id: supplierId } }); await prisma.customer.deleteMany({ where: { id: customerId } });
    }
    await prisma.$disconnect();
  });

  test("every movement type is identifiable; received / dispatched / balance equal the records; a pending dispatch is shown but never counted; the latest balance is the current Central quantity", async (t) => {
    if (!ok) return t.skip(skip);
    const p = await prisma.product.create({ data: { name: `${tag} L`, currency: "CDF", baseCost: 100, unit: "bags", status: "Active", openingQuantity: 5 } });
    await prisma.supplierPurchase.create({ data: { supplierId, date: D("2026-11-01"), currency: "CDF", exchangeRate: 2300, totalAmount: 5000, notes: tag, lines: { create: [{ productId: p.id, productName: p.name, quantity: 50, unitCost: 100, lineTotal: 5000 }] } } as never });
    await prisma.declarerDispatch.create({ data: { declarerId, date: D("2026-11-02"), status: "approved", locked: true, notes: tag, lines: { create: [{ productId: p.id, quantity: 20, unitCost: 100, currency: "CDF", transportCost: 0 }] } } as never });
    const disp = (status: string, q: number, date: string) => prisma.branchGoodsDispatch.create({ data: { branchId, warehouseId: central!.id, date: D(date), currency: "CDF", totalValue: 0, status, notes: tag } }).then((d) => prisma.stockMovement.create({ data: { branchId: central!.id, productId: p.id, type: "dispatch", quantity: -q, fromName: "Central Stock", toName: branchName, note: tag, date: D(date), dispatchId: d.id } }));
    await disp("approved", 15, "2026-11-03"); await disp("submitted", 9, "2026-11-04");
    await prisma.branchGoodsSettlement.create({ data: { branchId, centralBranchId: central!.id, date: D("2026-11-05"), currency: "CDF", totalValue: 300, status: "approved", goodsAccounted: true, notes: tag, lines: { create: [{ productId: p.id, productName: p.name, quantity: 3, unitCost: 100, lineTotal: 300 }] } } as never });
    await prisma.stockMovement.create({ data: { branchId: central!.id, productId: p.id, type: "adjustment", quantity: -2, note: "recount", date: D("2026-11-06") } });
    await prisma.customerSale.create({ data: { customerId, date: D("2026-11-07"), currency: "CDF", amountCdf: 0, stockAccounted: true, lines: { create: [{ productId: p.id, productName: p.name, quantity: 4, lineTotal: 0 }] } } as never });

    const items = (await getProductTransactionHistoryPage(p.id, 0, 50)).items;
    const view = items.map((r) => ({ move: ledgerMovement(r), q: ledgerQuantities(r), bal: r.balance, det: ledgerDetails(r), title: ledgerRowTitle(r), raw: r }));
    const find = (re: RegExp) => view.find((v) => re.test(v.move))!;
    // identifiable movement types
    assert.equal(find(/^Opening Stock/).move, "Opening Stock — Opening Quantity");
    assert.equal(find(/^Supplier Purchase/).move, `Supplier Purchase — ${tag} supplier`);
    assert.equal(find(/^Declarer Transfer/).move, `Declarer Transfer — ${tag} declarer`);
    assert.equal(view.find((v) => v.move === `Goods Dispatched — ${branchName}`)!.q.dispatched, 15);
    assert.equal(find(/^Branch Return/).move, `Branch Return — ${branchName}`);
    assert.equal(find(/^Stock Adjustment/).move, "Stock Adjustment — recount");
    assert.equal(find(/^Customer Sale/).move, `Customer Sale — ${tag} customer`);
    // received / dispatched / balance are exactly the ledger's, in order: 5, +50, +20, −15, +3, −2, −4
    const counted = view.filter((v) => v.bal != null).reverse();
    assert.deepEqual(counted.map((v) => [v.q.received, v.q.dispatched, v.bal]), [[5, null, 5], [50, null, 55], [20, null, 75], [null, 15, 60], [3, null, 63], [null, 2, 61], [null, 4, 57]]);
    for (const v of counted) { assert.equal(v.q.received, v.raw.received ?? null); assert.equal(v.q.dispatched, v.raw.dispatched ?? null); assert.ok(v.q.counted); }
    // references and recorded-by preserved; no duplicate party text
    assert.match(find(/^Declarer Transfer/).det, /^DD-\d+$/); assert.match(find(/^Branch Return/).det, /^BGS-\d+ · .* → Central Stock · \[test\] lrd /, "reference, route, then the record's own note"); assert.equal(find(/^Supplier Purchase/).det, "—");
    assert.ok(find(/^Customer Sale/).raw.recordedByName == null, "no actor was recorded for this fixture; nothing is invented");
    // the pending dispatch: shown, greyed (not counted), no balance, labelled
    const pending = view.find((v) => v.raw.quantity === -9)!; assert.equal(pending.move, `Goods Dispatched — ${branchName} (submitted — not counted)`); assert.ok(pending.bal == null); assert.equal(pending.q.counted, false); assert.equal(pending.q.dispatched, 9);
    assert.match(pending.title, /Not counted in the Central Stock balance/);
    // latest balance == current Central quantity (the pending 9 is not in it)
    const current = centralStockQuantity((await getWarehouseStockMaps([central!.id])).get(central!.id)!, p);
    assert.equal(counted[counted.length - 1].bal, current); assert.equal(current, 57);
    // nothing deleted: every record is still a row
    assert.equal(items.filter((r) => r.id !== "opening").length >= 7, true);
  });
});
