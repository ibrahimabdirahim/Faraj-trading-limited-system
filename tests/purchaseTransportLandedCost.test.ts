// 2026-09-28 "Fix Purchase Transport Cost and Declarer Stock Valuation".
//
// ROOT CAUSE: the Record Purchase form's own "Inventory Value" preview was fixed on 2026-09-26 to
// read Goods + Declaration + Transport (see components/suppliers/TransactionProductLines.tsx's own
// "2026-09-26" comment on transactionInventoryValue) — but the two PERSISTED valuation formulas
// that are supposed to mean the same thing were never updated to match:
//   • lib/declarerStockCost.ts's getDeclarerAverageLandedPurchaseCost (Declarer Stock unit cost) —
//     landedCost was supplierPrice + declarationFee only.
//   • lib/distribution.ts's getCentralStockCostEvents purchase-sourced bucket (Central Stock, a
//     direct non-declarer purchase) — cost was the raw unitCost only.
// Worked example from the ticket: 100 units, supplier 1,500 FC/unit, declaration 100 FC/unit,
// transport 100 FC/unit (10,000 FC total, a LINE amount on SupplierPurchaseLine.transportCost, not
// per-unit) → expected landed/unit cost 1,700 FC, stock value 170,000 FC.
//
// FIX: transport is now a THIRD component of landed cost in both places, converted into the
// purchase's own currency via the SAME canonical lib/lineTransport.ts helper the form itself uses
// (transportInCurrency, at the purchase's own stored historical exchange rate — never today's, and
// never fabricated when unconvertible) — one formula, reused, never a second calculation. Transport
// remains its own SEPARATE Transport/TransportPayment obligation (owed to the transporter) and is
// NEVER added to the Supplier's own outstanding balance — only to how the goods themselves are
// valued as inventory.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getDeclarerAverageLandedPurchaseCost, declarerUnitCost, declarerStockValue } from "../lib/declarerStockCost";
import { getDeclarerStockRows, getDeclarerProductStockDetail } from "../lib/declarers";
import { getCentralBranch, getWarehouseStockRowsForWarehouses } from "../lib/distribution";
import { getSupplierBalanceOnly } from "../lib/metrics";
import { transportInCurrency } from "../lib/lineTransport";

let dbAvailable = false;
let dbSkipReason = "database not reachable";
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; dbAvailable = true; } catch (err) { dbSkipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { dbAvailable = false; dbSkipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; }
});
after(async () => { await prisma.$disconnect(); });

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const code = (p: string) => read(p).replace(/^\s*\/\/.*$/gm, "");

async function world() {
  const tag = `[test] ptlc ${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const supplier = await prisma.supplier.create({ data: { name: tag } });
  const declarerIds: string[] = [], productIds: string[] = [], transportIds: string[] = [];
  const declarer = async (n: string) => { const d = await prisma.declarer.create({ data: { name: `${tag} ${n}` } }); declarerIds.push(d.id); return d.id; };
  const product = async (n: string, currency = "CDF") => { const p = await prisma.product.create({ data: { name: `${tag} ${n}`, unit: "Piece", status: "Active", currency } }); productIds.push(p.id); return p.id; };
  // One purchase, one line, an OPTIONAL line-allocated Transport row (its own currency may differ
  // from the purchase's — the real shape a Record Purchase form save produces via syncLineTransport,
  // app/actions.ts/lib/lineTransport.ts), never going through the server action itself since this
  // suite tests the READ side only (mirrors tests/declarerUnitCost.test.ts's own world().buy()).
  const buy = async (opts: {
    declarerId?: string; productId: string; quantity: number; unitCost: number; declarationFee?: number;
    transportCost?: number; transportCurrency?: string; currency?: string; exchangeRate?: number | null; date?: string;
  }) => {
    const currency = opts.currency ?? "CDF";
    const purchase = await prisma.supplierPurchase.create({
      data: {
        supplierId: supplier.id, declarerId: opts.declarerId, date: new Date(opts.date ?? "2026-08-01"),
        totalAmount: opts.quantity * opts.unitCost, currency, exchangeRate: opts.exchangeRate === undefined ? 2_290 : opts.exchangeRate,
        lines: { create: [{ productId: opts.productId, productName: "x", quantity: opts.quantity, unitCost: opts.unitCost, declarationFee: opts.declarationFee ?? 0, transportCost: opts.transportCost ?? 0, lineTotal: opts.quantity * opts.unitCost }] },
      },
    });
    if (opts.transportCost) {
      const t = await prisma.transport.create({ data: { purchaseId: purchase.id, lineAllocated: true, amount: opts.transportCost, currency: opts.transportCurrency ?? currency, date: new Date(opts.date ?? "2026-08-01") } });
      transportIds.push(t.id);
    }
    return purchase.id;
  };
  const cleanup = async () => {
    await prisma.transport.deleteMany({ where: { id: { in: transportIds } } });
    await prisma.supplierPurchase.deleteMany({ where: { supplierId: supplier.id } });
    await prisma.product.deleteMany({ where: { id: { in: productIds } } });
    await prisma.declarer.deleteMany({ where: { id: { in: declarerIds } } });
    await prisma.supplier.delete({ where: { id: supplier.id } });
  };
  return { declarer, product, buy, cleanup, supplierId: supplier.id };
}

describe("the pure formula — getDeclarerAverageLandedPurchaseCost now includes transport", () => {
  test("the ticket's exact example: 100 @ 1,500 + declaration 100/unit + transport 10,000 (line total, i.e. 100/unit) → landed 1,700, value 170,000", () => {
    const landed = getDeclarerAverageLandedPurchaseCost([{ quantity: 100, unitCost: 1_500, declarationFee: 100, transportCost: 10_000, currency: "CDF" }]);
    assert.deepEqual([landed.supplierPrice, landed.declarationFee, landed.transportCost, landed.landedCost], [1_500, 100, 100, 1_700]);
    const cost = declarerUnitCost(landed);
    assert.equal(cost.unitCost, 1_700);
    assert.deepEqual(declarerStockValue(100, cost, null), { native: 170_000, cdf: 170_000, usd: 0 });
  });

  test("transport is a LINE amount, never re-multiplied by quantity: 100 @ transport 10,000 gives per-unit 100, not 1,000,000", () => {
    const landed = getDeclarerAverageLandedPurchaseCost([{ quantity: 100, unitCost: 0, declarationFee: 0, transportCost: 10_000, currency: "CDF" }]);
    assert.equal(landed.transportCost, 100);
  });

  test("quantity-weighted across two purchases with different transport, same as supplierPrice/declarationFee's own averaging", () => {
    // 2,000 @ unit 0, transport 1,000 (0.5/unit) and 1,000 @ unit 0, transport 3,000 (3/unit)
    // → Σtransport 4,000 / Σqty 3,000 = 1.333…
    const landed = getDeclarerAverageLandedPurchaseCost([
      { quantity: 2_000, unitCost: 0, declarationFee: 0, transportCost: 1_000, currency: "CDF" },
      { quantity: 1_000, unitCost: 0, declarationFee: 0, transportCost: 3_000, currency: "CDF" },
    ]);
    assert.equal(landed.transportCost, 4_000 / 3_000);
  });

  test("backward compatible: a line with no transportCost at all behaves exactly as before (undefined treated as 0)", () => {
    const withField = getDeclarerAverageLandedPurchaseCost([{ quantity: 100, unitCost: 1_500, declarationFee: 100, transportCost: 0, currency: "CDF" }]);
    const withoutField = getDeclarerAverageLandedPurchaseCost([{ quantity: 100, unitCost: 1_500, declarationFee: 100, currency: "CDF" }]);
    assert.deepEqual(withField, withoutField);
    assert.equal(withoutField.landedCost, 1_600, "unaffected by the fix when there is no transport");
  });

  test("an opening-stock line (declarationFee 0) also has transport 0 — its unitCost is already a full landed cost", () => {
    const landed = getDeclarerAverageLandedPurchaseCost([{ quantity: 100, unitCost: 1_700, declarationFee: 0, transportCost: 0, currency: "CDF" }]);
    assert.equal(landed.landedCost, 1_700);
  });
});

describe("real database — Declarer Stock includes transport, end to end", () => {
  test("100 units @ 1,500 + 100 declaration + 100 transport (same currency as the purchase) → Declarer Unit Cost 1,700, Stock Value 170,000; the audit trail reconciles", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const w = await world();
    try {
      const declarerId = await w.declarer("D"), productId = await w.product("P");
      await w.buy({ declarerId, productId, quantity: 100, unitCost: 1_500, declarationFee: 100, transportCost: 10_000 });
      const rows = await getDeclarerStockRows(declarerId);
      const row = rows.find((r) => r.productId === productId)!;
      assert.deepEqual([row.supplierPrice, row.declarationFee, row.transportCost, row.landedCost, row.unitCost, row.stockValue], [1_500, 100, 100, 1_700, 1_700, 170_000]);

      const detail = await getDeclarerProductStockDetail(declarerId, productId);
      assert.equal(detail!.landedCost, 1_700, "the audit-trail summary agrees with getDeclarerStockRows — one canonical figure");
      assert.equal(detail!.purchases.length, 1);
      const p = detail!.purchases[0];
      assert.deepEqual([p.unitCost, p.declarationFee, p.transportCost], [1_500, 100, 100], "the line-item breakdown reconciles to the summary: 1,500 + 100 + 100 = 1,700");
      assert.ok(Math.abs(p.unitCost + p.declarationFee + p.transportCost - detail!.landedCost) < 1e-9);
    } finally { await w.cleanup(); }
  });

  test("transport recorded in a DIFFERENT currency than the purchase converts at the purchase's own stored rate, never today's, never fabricated without one", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const w = await world();
    try {
      const declarerId = await w.declarer("D"), productId = await w.product("P");
      // Purchase in CDF @ rate 2,500; transport recorded as $4 total (USD) → 4 × 2,500 = 10,000 CDF
      // → 100 CDF/unit. Expected landed = 1,500 + 0 + 100 = 1,600.
      await w.buy({ declarerId, productId, quantity: 100, unitCost: 1_500, declarationFee: 0, transportCost: 4, transportCurrency: "USD", exchangeRate: 2_500 });
      const row = (await getDeclarerStockRows(declarerId)).find((r) => r.productId === productId)!;
      const expectedTransportPerUnit = (transportInCurrency(4, "USD", "CDF", 2_500) ?? 0) / 100;
      assert.equal(row.transportCost, expectedTransportPerUnit);
      assert.equal(row.landedCost, 1_500 + expectedTransportPerUnit);
      assert.equal(row.stockValue, 100 * (1_500 + expectedTransportPerUnit));
    } finally { await w.cleanup(); }
  });

  test("no exchange rate on the purchase and a currency mismatch: transport contributes 0, never a guessed conversion — landed cost falls back to supplier + declaration only", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const w = await world();
    try {
      const declarerId = await w.declarer("D"), productId = await w.product("P");
      await w.buy({ declarerId, productId, quantity: 50, unitCost: 2_000, declarationFee: 50, transportCost: 4, transportCurrency: "USD", exchangeRate: null });
      const row = (await getDeclarerStockRows(declarerId)).find((r) => r.productId === productId)!;
      assert.equal(row.transportCost, 0, "unconvertible transport never fabricates a value");
      assert.equal(row.landedCost, 2_050, "= supplier 2,000 + declaration 50 + transport 0");
    } finally { await w.cleanup(); }
  });

  test("a historical purchase recorded before transport-per-line existed (transportCost 0 by column default) is completely unaffected", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const w = await world();
    try {
      const declarerId = await w.declarer("D"), productId = await w.product("P");
      await w.buy({ declarerId, productId, quantity: 20, unitCost: 900, declarationFee: 60 }); // no transportCost at all
      const row = (await getDeclarerStockRows(declarerId)).find((r) => r.productId === productId)!;
      assert.deepEqual([row.transportCost, row.landedCost, row.stockValue], [0, 960, 19_200]);
    } finally { await w.cleanup(); }
  });

  test("transport is never added to the Supplier's own outstanding balance — only to how the goods are valued as inventory", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const w = await world();
    try {
      const declarerId = await w.declarer("D"), productId = await w.product("P");
      const before = await getSupplierBalanceOnly(w.supplierId);
      await w.buy({ declarerId, productId, quantity: 100, unitCost: 1_500, declarationFee: 100, transportCost: 10_000 });
      const after = await getSupplierBalanceOnly(w.supplierId);
      // The purchase's totalAmount (100 × 1,500 = 150,000) moves the supplier balance — transport
      // (10,000) never does, even though it DOES move the Declarer Unit Cost by the same test above.
      // A purchase makes Faraj owe the supplier MORE (see lib/accountSigns.ts / foldOpeningBalance's
      // own sign convention: negative = Faraj owes the supplier), so the delta is -150,000, not
      // +150,000 — never -160,000 (which would mean transport leaked into the supplier's own debt).
      assert.ok(Math.abs(after.balanceCdf - before.balanceCdf - -150_000) < 1e-6, "supplier balance moves by totalAmount only, transport excluded");
    } finally { await w.cleanup(); }
  });
});

describe("real database — Central Stock (a direct, non-declarer purchase) also includes transport", () => {
  test("100 units @ 1,500 + transport 10,000 (no declarer, so no declaration fee applies) → Central Stock unit cost 1,600, value 160,000", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const central = await getCentralBranch();
    if (!central) return t.skip("no Central Branch configured");
    const w = await world();
    try {
      const productId = await w.product("P");
      await w.buy({ productId, quantity: 100, unitCost: 1_500, transportCost: 10_000 }); // no declarerId → straight into Central Stock
      const row = ((await getWarehouseStockRowsForWarehouses([central.id])).get(central.id) ?? []).find((r) => r.productId === productId)!;
      assert.ok(row, "expected a Central Stock row");
      assert.equal(row.unitCost, 1_600);
      assert.equal(row.stockValue, 160_000);
    } finally { await w.cleanup(); }
  });

  test("a Central Stock purchase with no transport is unaffected (no regression for the common case)", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const central = await getCentralBranch();
    if (!central) return t.skip("no Central Branch configured");
    const w = await world();
    try {
      const productId = await w.product("P");
      await w.buy({ productId, quantity: 40, unitCost: 2_500 });
      const row = ((await getWarehouseStockRowsForWarehouses([central.id])).get(central.id) ?? []).find((r) => r.productId === productId)!;
      assert.deepEqual([row.unitCost, row.stockValue], [2_500, 100_000]);
    } finally { await w.cleanup(); }
  });
});

describe("source inspection — one canonical formula, reused, never a second calculation", () => {
  test("lib/declarerStockCost.ts: landedCost is literally supplierPrice + declarationFee + transportCost", () => {
    assert.match(code("lib/declarerStockCost.ts"), /landedCost: supplierPrice \+ declarationFee \+ transportCost/);
  });

  test("lib/declarers.ts feeds transport into the LandedCostLine pool via the SAME transportInCurrency helper the form uses — no second conversion formula", () => {
    const src = code("lib/declarers.ts");
    assert.match(src, /import \{ transportInCurrency \} from "\.\/lineTransport";/);
    assert.match(src, /transportInCurrency\(l\.transportCost, transportCurrency as "CDF" \| "USD", l\.purchase\.currency as "CDF" \| "USD", l\.purchase\.exchangeRate\)/);
  });

  test("lib/distribution.ts's direct-purchase Central Stock bucket also folds in transport via the same helper — the declarer-dispatch bucket is untouched (it already inherits transport through the snapshot)", () => {
    const src = code("lib/distribution.ts");
    assert.match(src, /import \{ transportInCurrency \} from "\.\/lineTransport";/);
    assert.match(src, /const unitWithTransport = l\.unitCost \+ transportPerUnit\(l, l\.purchase\.currency, transportCurrency, l\.purchase\.exchangeRate \?\? rate\);/); // 2026-11-17: no saved rate → the active Finance rate (flagged), never dropped
    // The declarer-dispatch bucket enters at the line's own already-landed snapshot (which already
    // carries the PURCHASE's transport — see DeclarerDispatchLine's schema comment), so the
    // purchase transport is never folded in a second time there. What IS added on top, since
    // 2026-10-01, is the DISPATCH's own separate transport leg (DeclarerDispatchLine.transportCost)
    // — a different cost, counted once; see tests/dispatchTransportLandedCost.test.ts.
    assert.match(src, /for \(const l of declarerLines\) \{\n\s+const productCurrency = productById\.get\(l\.productId\)\?\.currency;\n\s+if \(productCurrency\) \{[\s\S]*?costFrom\(unitWithTransport, l\.currency, productCurrency, historical\)/);
    // 2026-10-07: a dispatch DOES carry the rate captured at approval (DeclarerDispatch.exchangeRate); a legacy dispatch without one falls back to the current company rate.
    assert.match(src, /const dispatchRate = l\.dispatch\.exchangeRate \?\? rate;\s*const transportCurrency = l\.dispatch\.transports\[0\]\?\.currency \?\? l\.currency;\s*const dispatchShare = transportPerUnit\(l, l\.currency, transportCurrency, dispatchRate\);/);
  });

  test("transport is never read when computing a Declarer's own fee-based balance (declarerChargesFromInputs) — that stays declaration fees only, a separate ledger from Transport/TransportPayment", () => {
    const src = code("lib/declarers.ts");
    const charges = src.slice(src.indexOf("export function declarerChargesFromInputs"), src.indexOf("export async function getDeclarerCharges"));
    assert.match(charges, /amount: c\.quantity \* layer\.declarationFee/); assert.doesNotMatch(charges, /transport/i);
  });
});
