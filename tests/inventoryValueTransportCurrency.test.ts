// 2026-09-25 "Fix Product Inventory Value, Declarer Dispatch Transport Calculation, and Currency
// Consistency Across Forms".
//
// T1 Inventory Value = Available Quantity × Inventory Unit Cost (Central Stock Price, the ONE
//    quantity-weighted moving average in lib/stockCosting.ts) — never Supplier Price × quantity,
//    never Base Cost × quantity.
// T2 The Products page reads the SAME valuation rows as the Warehouse Stock report (one loader,
//    getWarehouseStockRowsForWarehouses) — real-DB parity, no second formula.
// T3 Declarer Dispatch transport: the form enters a PER-UNIT figure; the stored line amount is
//    quantity × per unit, derived by lineTransportFromPerUnit/resolveLineTransportAmount on the
//    server — a client-supplied total is never trusted.
// T4 Validation: negative per-unit rejected; zero quantity → zero transport.
// T5 Currency consistency: the dispatch form's selected currency labels every monetary field of
//    its section; no silent rate conversion into the grand total; dual-currency forms untouched.
// T6 Historical data unchanged: no schema change, stored line amounts still read back the same,
//    edit round-trip (amount ÷ qty → × qty) is lossless.
// T7 Report parity: Products page, Inventory page and the Warehouse Stock table all derive from
//    the same loader call.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { computeMovingAverageCosts, type StockCostEvent } from "../lib/stockCosting";
import { calculateCentralStockPrice } from "../lib/centralStockPrice";
import { getCentralBranch, getWarehouseStockRowsForWarehouses, getLatestPurchasePriceByProduct } from "../lib/distribution";
import { lineTransportFromPerUnit, lineTransportPerUnit, resolveLineTransportAmount, validateLineTransport, lineTransportTotal } from "../lib/lineTransport";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const code = (p: string) => read(p).split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*)/.test(l)).join("\n");

let dbAvailable = false;
let dbSkipReason = "database not reachable";
before(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbAvailable = true;
  } catch (err) {
    dbSkipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`;
    return;
  }
  const databaseUrl = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(databaseUrl) && /test/i.test(databaseUrl))) {
    dbAvailable = false;
    dbSkipReason = "DATABASE_URL doesn't look like a local test database";
  }
});
after(async () => { await prisma.$disconnect(); });

const cost = (n: number): { native: number; cdf: number; usd: number } => ({ native: n, cdf: n, usd: 0 });

describe("T1 — Inventory Value = Available Quantity × Inventory Unit Cost (moving average)", () => {
  test("100 @ 10 then 100 @ 15 → unit cost 12.5 → 200 units are worth 2,500 (not 200 × 15 = 3,000 supplier price, not 200 × 10)", () => {
    const events: StockCostEvent[] = [
      { productId: "p", at: 1, order: 1, quantity: 100, cost: cost(10) },
      { productId: "p", at: 2, order: 2, quantity: 100, cost: cost(15) },
    ];
    const avg = computeMovingAverageCosts(events).get("p")!;
    assert.equal(avg.quantity, 200);
    assert.equal(avg.unitCost.native, 12.5);
    assert.equal(avg.quantity * avg.unitCost.native, 2500);
    // Same number from the canonical formula helper — one definition, two entry points.
    assert.equal(calculateCentralStockPrice({ availableQuantity: 100, availableStockValue: 1000, newQuantity: 100, newStockValue: 1500 }), 12.5);
    assert.notEqual(avg.quantity * avg.unitCost.native, 200 * 15, "never Supplier Price (last purchase) × quantity");
  });

  test("an outflow keeps the unit cost and only reduces the valued quantity", () => {
    const events: StockCostEvent[] = [
      { productId: "p", at: 1, order: 1, quantity: 100, cost: cost(10) },
      { productId: "p", at: 2, order: 2, quantity: 100, cost: cost(15) },
      { productId: "p", at: 3, order: 3, quantity: -30 },
    ];
    const avg = computeMovingAverageCosts(events).get("p")!;
    assert.equal(avg.unitCost.native, 12.5);
    assert.equal(avg.quantity, 170);
    assert.equal(avg.quantity * avg.unitCost.native, 2125);
  });
});

describe("T2 / T7 — Products page valuation IS the Warehouse Stock report's valuation (real DB, read-only)", () => {
  test("every Central Stock row satisfies stockValue = available × unitCost, and Supplier Price is a separate lookup", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const central = await getCentralBranch();
    if (!central) return t.skip("no Central Branch configured in the local test DB");
    const rows = (await getWarehouseStockRowsForWarehouses([central.id])).get(central.id) ?? [];
    // Read-only audit against whatever the catalogue currently holds (never an isolated fixture —
    // the point is to sanity-check the real Central Stock data end-to-end). On a freshly-seeded
    // database with zero products/purchases there is nothing to audit yet; skip rather than fail or
    // fabricate rows, matching the "no Central Branch configured" skip just above.
    if (rows.length === 0) return t.skip("no products/purchases in the local test DB yet — nothing to audit");
    for (const r of rows) {
      assert.ok(Math.abs(r.stockValue - r.available * r.unitCost) < 1e-6, `${r.productName}: stockValue must equal available × unitCost`);
    }
    const latest = await getLatestPurchasePriceByProduct();
    for (const [productId, sp] of latest) {
      const r = rows.find((x) => x.productId === productId);
      if (!r || r.available === 0) continue;
      // Inventory Value is never forced to equal Supplier Price × quantity — the two are independent
      // definitions (they may coincide for a product with exactly one purchase, which is fine).
      assert.equal(typeof sp.unitCost, "number");
      assert.ok(Number.isFinite(r.stockValue));
    }
  });

  test("source: Products page + Inventory page derive Supplier Price / Inventory Unit Cost / Available Qty / Inventory Value from the canonical loaders, never from baseCost × qty or supplierPrice × qty", () => {
    const products = code("app/(app)/products/page.tsx");
    const inventory = code("app/(app)/inventory/page.tsx");
    for (const src of [products, inventory]) {
      assert.match(src, /getWarehouseStockRowsForWarehouses\(/);
      assert.match(src, /getLatestPurchasePriceByProduct\(\)/);
      assert.match(src, /valuation: v \? \{ unitCost: v\.unitCost, currency: v\.costCurrency as "CDF" \| "USD", available: v\.available, inventoryValue: v\.stockValue, goodsUnitCost: v\.goodsUnitCost, goodsValue: v\.goodsValue, dispatchTransportValue: v\.dispatchTransportValue, costed: v\.costed \} : null/); // costed (2026-10-08): Edit Product's Set New Price seed
      assert.match(src, /supplierPrice: sp \? \{ unitCost: sp\.unitCost, currency: sp\.currency as "CDF" \| "USD" \} : null/);
      assert.doesNotMatch(src, /baseCost \* |\* p\.baseCost|sp\.unitCost \* |\* sp\.unitCost/, "no local valuation arithmetic");
    }
    const table = code("components/products/ProductsTable.tsx");
    assert.match(table, /\{h\("Supplier Price", "supplierPrice"\)\}\{h\("Inventory Unit Cost", "inventoryUnitCost"\)\}\{h\("Available Qty", "available"\)\}\{h\("Inventory Value", "inventoryValue"\)\}/);
    assert.match(table, /money\(p\.valuation\.inventoryValue, p\.valuation\.currency\)/);
    assert.match(table, /unitMoney\(p\.supplierPrice\.unitCost, p\.supplierPrice\.currency\)/);
    assert.doesNotMatch(table, /available \* |\* unitCost|Math\.abs/, "the table displays, it never re-computes");
    const modal = code("components/products/ProductDetailModal.tsx");
    for (const label of ["Supplier Price", "Inventory Unit Cost", "Available Quantity", "Inventory Value"]) assert.match(modal, new RegExp(label));
    assert.match(code("components/inventory/WarehouseStockTable.tsx"), /supplierPrice=\{viewing\.supplierPrice\} valuation=\{viewing\.valuation\}/, "the Inventory page's reused modal gets the same figures");
  });
});

describe("T3 / T4 — Declarer Dispatch transport = quantity × per-unit, derived on the server", () => {
  test("lineTransportFromPerUnit: 100 × 2 = 200, 1 × 2 = 2, 0 × 2 = 0, 12.5 × 2 = 25, 3 × 0.333 rounds to 2 dp", () => {
    assert.equal(lineTransportFromPerUnit(100, 2), 200);
    assert.equal(lineTransportFromPerUnit(1, 2), 2);
    assert.equal(lineTransportFromPerUnit(0, 2), 0);
    assert.equal(lineTransportFromPerUnit(12.5, 2), 25);
    assert.equal(lineTransportFromPerUnit(3, 0.333), 1);
    assert.equal(lineTransportFromPerUnit(NaN, 2), 0);
  });

  test("resolveLineTransportAmount: a per-unit figure wins over any client total; legacy line amounts pass through unchanged", () => {
    assert.equal(resolveLineTransportAmount({ quantity: 100, transportPerUnit: 2, transportCost: 999_999 }), 200, "client total ignored");
    assert.equal(resolveLineTransportAmount({ quantity: 100, transportPerUnit: 0 }), 0);
    assert.equal(resolveLineTransportAmount({ quantity: 100, transportCost: 1400 }), 1400, "historical/purchase lines: stored line amount");
    assert.equal(resolveLineTransportAmount({ quantity: 100 }), 0);
    assert.equal(resolveLineTransportAmount({ quantity: 100, transportCost: null, transportPerUnit: null }), 0);
    // The obligation total is the sum of the derived line amounts — same lineTransportTotal as before.
    const lines = [{ quantity: 100, transportPerUnit: 2 }, { quantity: 50, transportPerUnit: 3 }].map((l) => ({ transportCost: resolveLineTransportAmount(l) }));
    assert.equal(lineTransportTotal(lines), 350);
  });

  test("validation: negative per-unit and negative line amounts are rejected; zero/blank accepted", () => {
    const META = { transporterName: "", currency: "CDF" as const };
    assert.equal(validateLineTransport([{ transportPerUnit: -1 }], META), "Transport per unit can't be negative.");
    assert.equal(validateLineTransport([{ transportCost: -1 }], META), "Transport can't be negative.");
    assert.equal(validateLineTransport([{ transportPerUnit: 0 }, { transportPerUnit: 2.5 }, {}], META), null);
  });

  test("source: the action derives transportCost with resolveLineTransportAmount; the form sends transportPerUnit only and shows a derived Total Transport column", () => {
    const actions = code("app/actions.ts");
    assert.match(actions, /export type DeclarerDispatchLineInput = \{ productId: string; quantity: number; unitCost: number; currency: string; transportCost\?: number; transportPerUnit\?: number \};/);
    assert.match(actions, /transportCost: resolveLineTransportAmount\(l\)/);
    assert.doesNotMatch(actions, /transportCost: l\.transportCost \|\| 0 \}/, "the old passthrough of a client total is gone from the dispatch resolver");
    const form = code("components/suppliers/DeclarerDispatchForm.tsx");
    assert.match(form, /import \{ lineTransportFromPerUnit, lineTransportPerUnit \} from "@\/lib\/lineTransport";/);
    assert.match(form, /const transport = lineTransportFromPerUnit\(qty, transportPerUnit\);/, "the preview uses the SAME helper the server saves with");
    assert.match(form, /transportPerUnit: canRecordTransport \? parseNum\(l\.transportPerUnit\) : undefined/);
    assert.doesNotMatch(form, /transportCost: canRecordTransport/, "no client-computed total in the payload");
    assert.match(form, /Transport \/ Unit \(\{S\}\)/);
    assert.match(form, /Total Transport \(\{S\}\)/);
    assert.doesNotMatch(form, /Math\.abs\(/);
  });
});

describe("T5 — currency consistency", () => {
  test("Declarer Dispatch: one selected currency labels transport per unit, total transport and the grand total; foreign-currency goods are expressed at the company rate through the one canonical helper, never silently relabelled", () => {
    const form = code("components/suppliers/DeclarerDispatchForm.tsx");
    assert.match(form, /<select id="dd-currency"/, "the currency selector exists in the products section");
    assert.match(form, /<span className="pre">\{sym\(tCur\)\}<\/span>/, "the per-unit input carries the selected currency's symbol");
    // 2026-09-26: totals in the selected currency via dispatchSummaryTotals (lib/dispatchSummary.ts) —
    // the company rate through convertOneWay, the SAME rule the Value FC / Value $ columns and Central
    // Stock's cross-currency dispatch cost already use; the footer totals read the same helper.
    assert.match(form, /const summary = dispatchSummaryTotals\(summaryLines, tCur, rate\);/);
    // 2026-10-07: the footer no longer carries a CDF/USD pair — every column is in the selected currency (dispatchLineInCurrency).
    assert.match(form, /summary\.goods != null \? money\(summary\.goods, tCur\) : "—"/); assert.match(form, /dispatchLineInCurrency\(/);
    assert.match(form, /summary\.grandTotal != null \? money\(summary\.grandTotal, tCur\) : "—"/);
    assert.match(form, /No company exchange rate is set, so goods valued in/, "an impossible total is explained, never a misleading amount");
    for (const label of ["Currency", "Total Amount \\(goods\\)", "Total Transport", "Grand Total"]) assert.match(form, new RegExp(`<span className="rl"[^>]*>${label}</span>`));
    // 2026-10-09: the trip advance is no longer entered on this form at all, so it can never be mistaken for the transaction currency.
    assert.doesNotMatch(form, /Advance currency|advanceCurrency/, "no advance input on the dispatch form");
    // New dispatch: the transaction currency follows the goods' landed-cost currency, not a hard "CDF".
    assert.match(form, /const txCurrency: "CDF" \| "USD" = currencyTouched \|\| !rows \|\| rows\.length === 0 \? transportDraft\.currency : \(rows\[0\]\.currency === "USD" \? "USD" : "CDF"\);/);
    assert.match(form, /currency: txCurrency \} : undefined/, "the saved Transport record is in the SAME currency the form displayed");
    assert.match(form, /const tCur = txCurrency;/);
  });

  test("single-currency forms key every symbol off the selected currency; intentionally dual-currency forms keep both FC and $ inputs", () => {
    for (const f of ["components/suppliers/RecordPurchaseForm.tsx", "components/inventory/StockAdjustmentForm.tsx", "components/suppliers/RecordTransportForm.tsx"]) {
      assert.match(code(f), /currency === "USD" \? "\$" : "FC"/, f);
    }
    const sale = code("components/customers/RecordSaleForm.tsx");
    assert.match(sale, /FC/); assert.match(sale, /\$/);
    assert.match(code("components/suppliers/TransactionProductLines.tsx"), /Transport \/ Unit \(\{tSym\}\)/, "the purchase table's transport column is per unit, with a derived Total Transport beside it");
  });
});

describe("T6 — historical data untouched", () => {
  test("no schema change: DeclarerDispatchLine.transportCost stays the stored LINE amount; no transportPerUnit column", () => {
    const schema = read("database/prisma/schema.prisma");
    assert.doesNotMatch(schema, /transportPerUnit/);
    assert.match(schema, /transportCost/);
    // This ticket itself added no migration. A later, unrelated ticket (2026-09-26,
    // "driver_opening_balance") did add one — for a genuinely new capability, additive-only, with
    // its own dedicated tests (tests/driverOpeningBalance.test.ts) — so it is named here rather
    // than tripping this pin.
    const migrations = fs.existsSync(path.join(__dirname, "../database/prisma/migrations")) ? fs.readdirSync(path.join(__dirname, "../database/prisma/migrations")).filter((d) => /2026092[5-9]/.test(d)) : [];
    assert.deepEqual(migrations.filter((d) => !d.includes("driver_opening_balance") && !d.includes("goods_accounted") && !d.includes("company_expense_branch_balance") && !d.includes("supplier_settlement_branch_optional")), [], "no OTHER migration was added by this ticket (the later Goods Settlement redesigns' additive goodsAccounted columns (branch + supplier), the Expense Settlement columns (company_expense_branch_balance), and the Supplier Goods Settlement branch removal (supplier_settlement_branch_optional) are named, not tripped)");
  });

  test("edit round-trip: a stored line amount reloads as amount ÷ quantity and re-saves as the same amount", () => {
    for (const [amount, qty] of [[200, 100], [1400, 7], [1000, 3], [25, 12.5], [0, 10], [1000, 300], [999.99, 7]] as [number, number][]) {
      assert.equal(lineTransportFromPerUnit(qty, lineTransportPerUnit(amount, qty)), amount, `${amount} ÷ ${qty} × ${qty}`);
    }
    assert.match(code("components/suppliers/DeclarerDispatchForm.tsx"), /const perUnitOf = \(transportCost: number \| undefined, quantity: number\) => \(transportCost && quantity > 0 \? String\(lineTransportPerUnit\(transportCost, quantity\)\) : ""\);/);
  });

  test("detail modal and print page show Transport / Unit and Transport (line total) only when a line carries transport — legacy dispatches render exactly as before", () => {
    for (const f of ["components/suppliers/DeclarerDispatchDetailModal.tsx", "app/print/declarer-dispatch/[id]/page.tsx"]) {
      const src = code(f);
      assert.match(src, /hasTransport && /, f);
      assert.match(src, /Transport \/ Unit/, f);
      assert.match(src, /Unit Cost/, f);
    }
    assert.match(code("lib/declarers.ts"), /transportCost: l\.transportCost \}\)\),\n\s+transportCurrency: d\.transports\.find\(\(t\) => t\.lineAllocated\)\?\.currency \?\? d\.transports\[0\]\?\.currency \?\? null,/);
  });
});
