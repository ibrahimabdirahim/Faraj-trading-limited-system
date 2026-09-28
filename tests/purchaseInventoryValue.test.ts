// 2026-09-26 "Fix Purchase Form: Inventory Value Must Include Transport Cost".
//
// Root cause: the Record Purchase form's summary computed Inventory Value = Supplier Amount +
// Declarer Total, dropping transport, while the products table's own Value column already showed
// goods + declaration + transport. Fix: ONE canonical helper, transactionInventoryValue
// (TransactionProductLines.tsx), read by both the table footer and the form summary:
//
//   Inventory Value = Goods Value + Declaration Cost + Transport Cost
//
// The three account totals stay separate (Supplier · Declarer · Transporter); nothing here
// touches how a Supplier/Declarer balance or a Transport obligation is computed or stored.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { transactionInventoryValue, transactionLineTotals, transactionTransportTotal, type TransactionLine } from "../components/suppliers/TransactionProductLines";
import { lineTransportTotal, resolveLineTransportAmount } from "../lib/lineTransport";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const code = (p: string) => read(p).split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*)/.test(l)).join("\n");
const line = (productName: string, quantity: number, unitCost: number, declarationFee = 0, transportPerUnit = 0): TransactionLine =>
  ({ productId: null, productName, quantity: String(quantity), unitCost: String(unitCost), declarationFee: declarationFee ? String(declarationFee) : "", transportPerUnit: transportPerUnit ? String(transportPerUnit) : "" });

describe("the ticket's regression example: 190,000 goods + 10,000 declaration + 10,000 transport = 210,000 FC", () => {
  test("one line, same currency", () => {
    const lines = [line("Rice", 100, 1900, 100, 100)];
    const iv = transactionInventoryValue(lines, "editable", "editable", "CDF", "CDF", null);
    assert.deepEqual([iv.goods, iv.declaration, iv.transport, iv.transportInPurchaseCurrency, iv.inventoryValue], [190_000, 10_000, 10_000, 10_000, 210_000]);
  });

  test("the OLD formula (goods + declaration only) is exactly what was wrong — 200,000 — and is no longer what the form shows", () => {
    const lines = [line("Rice", 100, 1900, 100, 100)];
    const totals = transactionLineTotals(lines, "editable");
    assert.equal(totals.stockValue, 200_000, "goods + declaration alone");
    assert.equal(transactionInventoryValue(lines, "editable", "editable", "CDF", "CDF", null).inventoryValue, 210_000);
    const form = code("components/suppliers/RecordPurchaseForm.tsx");
    assert.doesNotMatch(form, /const inventoryValue = amountNum \+ declarerTotal;/, "the transport-less formula is gone");
    assert.match(form, /const iv = transactionInventoryValue\(lines, hasDeclarer \? "editable" : "hidden", canRecordTransport \? "editable" : "hidden", transportDraft\.currency, currency as "CDF" \| "USD", rateNum \|\| null\);/);
    assert.match(form, /money\(iv\.inventoryValue, currency as "CDF" \| "USD"\)/);
  });
});

describe("multiple lines, different quantities and unit costs", () => {
  test("every component is summed across lines; transport is quantity × per unit per line (the same canonical rule the server stores with)", () => {
    const lines = [line("Rice", 100, 1900, 100, 100), line("Sugar", 40, 2500, 50, 25), line("Salt", 12.5, 800, 0, 2)];
    const iv = transactionInventoryValue(lines, "editable", "editable", "CDF", "CDF", null);
    assert.equal(iv.goods, 190_000 + 100_000 + 10_000);
    assert.equal(iv.declaration, 10_000 + 2_000 + 0);
    assert.equal(iv.transport, 10_000 + 1_000 + 25);
    assert.equal(iv.inventoryValue, 300_000 + 12_000 + 11_025);
    // The transport figure is the exact sum the server would store per line and sync as the obligation.
    const stored = lines.map((l) => ({ transportCost: resolveLineTransportAmount({ quantity: Number(l.quantity), transportPerUnit: Number(l.transportPerUnit) }) }));
    assert.equal(lineTransportTotal(stored), iv.transport);
    assert.equal(transactionTransportTotal(lines), iv.transport);
  });

  test("an unstarted line (no product name or zero quantity) contributes nothing to any component", () => {
    const lines = [line("Rice", 100, 1900, 100, 100), line("", 50, 999, 999, 999), line("Blank qty", 0, 999, 999, 999)];
    const iv = transactionInventoryValue(lines, "editable", "editable", "CDF", "CDF", null);
    assert.deepEqual([iv.goods, iv.declaration, iv.transport, iv.inventoryValue], [190_000, 10_000, 10_000, 210_000]);
  });
});

describe("zero transport / zero declaration / hidden columns", () => {
  test("zero transport: Inventory Value = goods + declaration; zero declaration: goods + transport; both zero: goods alone", () => {
    assert.equal(transactionInventoryValue([line("Rice", 100, 1900, 100, 0)], "editable", "editable", "CDF", "CDF", null).inventoryValue, 200_000);
    assert.equal(transactionInventoryValue([line("Rice", 100, 1900, 0, 100)], "editable", "editable", "CDF", "CDF", null).inventoryValue, 200_000);
    assert.equal(transactionInventoryValue([line("Rice", 100, 1900)], "editable", "editable", "CDF", "CDF", null).inventoryValue, 190_000);
  });

  test("a hidden Declaration column (no declarer) or a hidden Transport column (no permission) contributes 0 even if the line carries a value", () => {
    const lines = [line("Rice", 100, 1900, 100, 100)];
    assert.deepEqual(transactionInventoryValue(lines, "hidden", "editable", "CDF", "CDF", null).inventoryValue, 200_000, "no declarer → declaration never counted");
    assert.deepEqual(transactionInventoryValue(lines, "editable", "hidden", "CDF", "CDF", null).inventoryValue, 200_000, "transport column hidden → not counted");
    assert.deepEqual(transactionInventoryValue(lines, "hidden", "hidden", "CDF", "CDF", null).inventoryValue, 190_000);
  });
});

describe("the three account totals stay separate — transport is never in the Supplier or Declarer figure, and nothing is counted twice", () => {
  test("Supplier Total = goods only; Declarer Total = declaration only; Transport Total = transport only", () => {
    const lines = [line("Rice", 100, 1900, 100, 100)];
    const totals = transactionLineTotals(lines, "editable");
    const iv = transactionInventoryValue(lines, "editable", "editable", "CDF", "CDF", null);
    assert.deepEqual([totals.supplierTotal, totals.declarationTotal], [190_000, 10_000], "the existing account formulas are unchanged");
    assert.deepEqual([iv.goods, iv.declaration, iv.transport], [totals.supplierTotal, totals.declarationTotal, 10_000]);
    assert.equal(iv.inventoryValue, iv.goods + iv.declaration + iv.transport, "the inventory figure is exactly the sum of the three, once each");
    // transactionLineTotals itself still never reads transport — the ONLY place transport is added
    // is transactionInventoryValue, on top of stockValue (goods + declaration), so it can't be in twice.
    const table = code("components/suppliers/TransactionProductLines.tsx");
    const totalsFn = table.slice(table.indexOf("export function transactionLineTotals("), table.indexOf("\n}\n", table.indexOf("export function transactionLineTotals(")));
    assert.doesNotMatch(totalsFn, /transport/i);
    assert.match(table, /inventoryValue: transportInPurchaseCurrency == null \? null : totals\.stockValue \+ transportInPurchaseCurrency,/);
    assert.match(table, /const totalValue = transactionInventoryValue\(lines, declarationMode, showTransport \? "editable" : "hidden", tCurrency, currency, rateNum\)\.inventoryValue;/, "the table footer reads the SAME helper");
  });

  test("server side: the supplier amount and the line totals never include transport; the obligation is a separate Transport row", () => {
    const actions = code("app/actions.ts");
    assert.match(actions, /transportCost: input\.transport \? l\.transportCost \|\| 0 : 0, lineTotal: calculateLineTotal\(l\.quantity, l\.unitCost\)/, "lineTotal = qty × unitCost, transport beside it");
    assert.doesNotMatch(actions, /totalAmount:\s*input\.totalAmount\s*\+/, "the Supplier amount is never inflated");
    assert.match(actions, /syncLineTransport\(tx, \{ purchaseId: created\.id \}, lineTransportTotal\(lines\)/, "transport becomes its own obligation");
    // The pure moving-average formula/engine never read transport directly (lib/declarerStockCost.ts
    // is the cost-AGGREGATION seam, not the formula/engine — it DOES fold transport into landed cost
    // as of 2026-09-28, see tests/purchaseTransportLandedCost.test.ts; this line is the one true
    // "never" boundary: the pure formula/engine files).
    for (const f of ["lib/stockCosting.ts", "lib/centralStockPrice.ts"]) assert.doesNotMatch(read(f), /transportCost|transportPerUnit/, `${f}: the pure formula/engine is untouched by this fix`);
  });
});

describe("currency: transport in another currency is expressed at the purchase's own rate, never fabricated", () => {
  test("USD transport on a CDF purchase converts at the form's rate; with no rate the Inventory Value is null (shown as —), never a wrong number", () => {
    const lines = [line("Rice", 100, 1900, 100, 1)]; // $1/unit transport → $100
    const withRate = transactionInventoryValue(lines, "editable", "editable", "USD", "CDF", 2800);
    assert.deepEqual([withRate.transport, withRate.transportInPurchaseCurrency, withRate.inventoryValue], [100, 280_000, 200_000 + 280_000]);
    const noRate = transactionInventoryValue(lines, "editable", "editable", "USD", "CDF", null);
    assert.deepEqual([noRate.transport, noRate.transportInPurchaseCurrency, noRate.inventoryValue], [100, null, null]);
    assert.match(code("components/suppliers/RecordPurchaseForm.tsx"), /iv\.inventoryValue != null \? money\(iv\.inventoryValue, currency as "CDF" \| "USD"\) : "—"/);
  });
});
