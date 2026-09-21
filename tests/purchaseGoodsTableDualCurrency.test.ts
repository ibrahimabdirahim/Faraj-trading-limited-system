// Regression tests for the 2026-09-20 "Redesign the Transport form" ticket.
//
// Audit before implementing found: no standalone Transport model/form/payment workflow exists —
// "Transport" is the transportCost/transportCurrency fields added to SupplierPurchase in an
// earlier ticket. After clarifying with the user, this redesign targets Supplier Purchase's own
// existing form (RecordPurchaseForm.tsx), NOT a new entity: Transport stays ONE purchase-level
// amount (not per product line), and Driver Name/Driver No./Advance Taken/Arrival Date are
// skipped entirely since Supplier Purchase has no such concepts.
//
// The one real change: TransactionProductLines (shared by Purchase AND Goods Received) gained two
// OPTIONAL, additive-only props (showConvertedValue/exchangeRate, both default off) so Purchase's
// own goods table can show each line's Value in BOTH currencies via the SAME canonical
// convertOneWay utility every other dual-currency display in this app already uses — never a new
// FX formula. Goods Received (and any other future consumer) is completely unaffected since it
// never passes these props.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const linesSrc = fs.readFileSync(path.join(__dirname, "../components/suppliers/TransactionProductLines.tsx"), "utf8");
const purchaseFormSrc = fs.readFileSync(path.join(__dirname, "../components/suppliers/RecordPurchaseForm.tsx"), "utf8");
const goodsReceivedFormSrc = fs.readFileSync(path.join(__dirname, "../components/suppliers/RecordGoodsReceivedForm.tsx"), "utf8");

describe("TransactionProductLines — showConvertedValue/exchangeRate are additive-only, default off", () => {
  test("both new props default to false/null — an unmodified caller renders exactly as before", () => {
    assert.match(linesSrc, /showConvertedValue = false, exchangeRate = null,/);
  });

  test("reuses the canonical convertOneWay utility — no new FX formula introduced", () => {
    assert.match(linesSrc, /import \{ convertOneWay \} from "@\/lib\/currencySettlementMath"/);
    assert.match(linesSrc, /const convertedOf = \(nativeValue: number\) => \(rateNum \? convertOneWay\(nativeValue, currency, rateNum\) : null\);/);
  });

  // 2026-09-21: Goods Received now passes the LINKED PURCHASE's own stored rate, used only for the
  // "≈" line under its read-only Price. Its columns are still not split into Value FC / Value $ —
  // that needs showConvertedValue, which it still never passes.
  test("Goods Received's own call site never passes showConvertedValue — its Value column is unaffected", () => {
    const callStart = goodsReceivedFormSrc.indexOf("<TransactionProductLines");
    const callEnd = goodsReceivedFormSrc.indexOf("/>", callStart);
    const call = goodsReceivedFormSrc.slice(callStart, callEnd);
    assert.doesNotMatch(call, /showConvertedValue/);
    assert.match(call, /exchangeRate=\{linkedPurchase\?\.exchangeRate \?\? null\}/);
  });

  test("the existing native calculation (calculateLineTotal, transactionLineTotals) is completely untouched — only a converted DISPLAY value was added", () => {
    assert.match(linesSrc, /export function transactionLineTotals\(lines: TransactionLine\[\], declarationMode: LineFieldMode\) \{/);
    assert.match(linesSrc, /supplierTotal \+= calculateLineTotal\(qty, price\);/);
  });
});

describe("Supplier Purchase — goods table now shows Value FC / Value $ per line and in the totals row", () => {
  test("RecordPurchaseForm opts in with showConvertedValue and its own live exchangeRate state", () => {
    const callStart = purchaseFormSrc.indexOf("<TransactionProductLines");
    const callEnd = purchaseFormSrc.indexOf("/>", callStart);
    const call = purchaseFormSrc.slice(callStart, callEnd);
    assert.match(call, /showConvertedValue/);
    assert.match(call, /exchangeRate=\{rateNum \|\| null\}/);
  });

  test("column headers render 'Value FC' and 'Value $' only when converting, never alongside the old single 'Value' column", () => {
    assert.match(linesSrc, /<th className="num" style=\{\{ width: 110 \}\}>Value FC<\/th>/);
    assert.match(linesSrc, /<th className="num" style=\{\{ width: 110 \}\}>Value \$<\/th>/);
    assert.match(linesSrc, /\{showCostValue && !canConvert && <th className="num" style=\{\{ width: 110 \}\}>Value<\/th>\}/);
  });

  test("totals row also splits into CDF/USD totals when converting", () => {
    // totalValue = totals.stockValue + the lines' own transport (2026-09-21); identical to
    // totals.stockValue whenever the Transport column is off or empty.
    assert.match(linesSrc, /const totalValue = valueWithTransport\(totals\.stockValue, transportTotal\);/);
    assert.match(linesSrc, /const cdfTotal = currency === "CDF" \? totalValue : totalConverted;/);
    assert.match(linesSrc, /const usdTotal = currency === "USD" \? totalValue : totalConverted;/);
  });
});

describe("Scope discipline — Driver/Advance/Arrival Date were NOT added to Supplier Purchase (per explicit user decision)", () => {
  test("no driver/advance/arrival-date fields were added to the purchase form or schema", () => {
    assert.doesNotMatch(purchaseFormSrc, /driverId|advanceAmount|arrivalDate/i);
    const schemaSrc = fs.readFileSync(path.join(__dirname, "../database/prisma/schema.prisma"), "utf8");
    const modelStart = schemaSrc.indexOf("model SupplierPurchase {");
    const modelEnd = schemaSrc.indexOf("\n}", modelStart);
    const fieldLinesOnly = schemaSrc.slice(modelStart, modelEnd).split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
    assert.doesNotMatch(fieldLinesOnly, /^\s*(driverId|advanceAmount|arrivalDate)\s/m);
  });

  // 2026-09-20 "Correct Transport Workflow" — Transport was moved OUT of this form entirely (it's
  // now a separate obligation recorded via RecordTransportForm from the Purchases table, never a
  // field inside the purchase itself) — see tests/purchaseAndDispatchTransport.test.ts for the
  // full replacement coverage.
  // 2026-09-21 "transport must be per product/line" reversed the earlier "no per-line transport
  // column" decision. What still holds: transport never enters the supplier/declaration/stock
  // totals this table computes — see tests/transportPerProductLine.test.ts.
  test("the per-line Transport column is opt-in and never part of supplierTotal/declarationTotal/stockValue", () => {
    assert.match(linesSrc, /transportMode = "hidden"/);
    const totalsFn = linesSrc.slice(linesSrc.indexOf("export function transactionLineTotals("), linesSrc.indexOf("\n}\n", linesSrc.indexOf("export function transactionLineTotals(")));
    assert.doesNotMatch(totalsFn, /transport/i);
  });

  test("Notes placeholder matches the requested wording", () => {
    assert.match(purchaseFormSrc, /placeholder="Enter notes \(optional\)…"/);
  });
});
