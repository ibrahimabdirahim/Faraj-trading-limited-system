// Regression tests for the 2026-09-20 "Branch Goods Settlement's 'Itemize goods returned' product
// picker should use the same click-and-search interaction as Supplier Goods Settlement" fix.
//
// Before this fix, RecordBranchGoodsSettlementForm.tsx used a plain <select> dropdown for its
// "Products & Quantity" rows, while RecordGoodsSettlementForm.tsx (Supplier) and
// RecordBranchDispatchForm.tsx (Branch Goods Dispatch) both used the shared ProductQuickEntry
// search/select component — an inconsistent interaction for the same conceptual action ("pick a
// product for this line"). This fix switches Branch Goods Settlement's rows to the SAME
// ProductQuickEntry component too.
//
// This is a widget-level change only. The underlying business rule is intentionally NOT identical
// between the two forms, because their business meaning differs (see each model's own schema
// comment): Supplier Goods Settlement's "goods taken" lines are purely descriptive (never capped,
// free text allowed, can quick-create a new product) since they don't determine the settlement's
// financial effect on their own; Branch Goods Settlement's "goods returned" lines are a REAL
// inventory movement (Branch Stock -> Central Stock) validated server-side by
// checkBranchGoodsSettlementStock, so they must resolve to a real productId the branch actually
// holds stock of (requireSelection, no quick-create, filtered to real availability) — exactly the
// same constraint the old <select> already enforced, just through a different widget.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const branchFormSrc = fs.readFileSync(path.join(__dirname, "../components/branches/accounts/RecordBranchGoodsSettlementForm.tsx"), "utf8");
const supplierFormSrc = fs.readFileSync(path.join(__dirname, "../components/suppliers/RecordGoodsSettlementForm.tsx"), "utf8");
const dispatchFormSrc = fs.readFileSync(path.join(__dirname, "../components/branches/accounts/RecordBranchDispatchForm.tsx"), "utf8");

describe("Branch Goods Settlement's product picker now uses the same ProductQuickEntry component as Supplier Goods Settlement / Branch Goods Dispatch", () => {
  test("imports and renders ProductQuickEntry — no plain <select> for product rows any more", () => {
    assert.match(branchFormSrc, /import ProductQuickEntry from "@\/components\/shared\/ProductQuickEntry"/);
    assert.match(branchFormSrc, /<ProductQuickEntry/);
    assert.doesNotMatch(branchFormSrc, /<select className="field" value=\{l\.productId\}/);
  });

  test("all three forms (Supplier Settlement, Branch Settlement, Branch Dispatch) render the SAME shared component — one implementation, not three", () => {
    assert.match(supplierFormSrc, /<ProductQuickEntry/);
    assert.match(dispatchFormSrc, /<BranchDispatchProductRows|<ProductQuickEntry/);
    assert.match(branchFormSrc, /<ProductQuickEntry/);
  });

  test("requireSelection is set — a row must resolve to a real productId, never free text (this is a real inventory movement, unlike Supplier's purely descriptive lines)", () => {
    const callStart = branchFormSrc.indexOf("<ProductQuickEntry");
    const callEnd = branchFormSrc.indexOf("/>", callStart);
    const call = branchFormSrc.slice(callStart, callEnd);
    assert.match(call, /requireSelection/);
    assert.match(call, /canCreateProduct=\{false\}/);
  });

  test("the product list fed into the picker is EVERY saved product for this branch (2026-09-21 'load EVERY saved product') — no stock-availability filter left before the picker", () => {
    assert.doesNotMatch(branchFormSrc, /\(rows \?\? \[\]\)\.filter\(\(r\) => r\.available > 0/);
    assert.match(branchFormSrc, /products=\{\(rows \?\? \[\]\)\.map\(\(r\) => \(\{ id: r\.productId, name: r\.productName, unit: r\.unit, barcode: null \}\)\)\}/);
  });

  test("save-time: the stock check is REMOVED (2026-09-27, goods returns aren't limited by calculated stock) — same server action calls remain", () => {
    assert.doesNotMatch(branchFormSrc, /exceedingLine/);
    assert.match(branchFormSrc, /await createBranchGoodsSettlement\(/);
    assert.match(branchFormSrc, /await updateBranchGoodsSettlement\(/);
    // Never introduces a second stock source/validator.
    assert.doesNotMatch(branchFormSrc, /getDeclarerStockOptions|getWarehouseStockRowsForWarehouses/);
  });

  test("the same columns as Supplier Goods Settlement's own 'Goods Taken' table (PRODUCT/DESCRIPTION, QTY, UNIT VALUE, TOTAL) — since 2026-10-07 on the lined transaction-form grid every Branch form uses", () => {
    assert.match(branchFormSrc, /<table className="txf-table txf-table-sm">/);
    assert.match(branchFormSrc, /<th>Product \/ Description<\/th>\s*<th className="num" style=\{\{ width: 110 \}\}>Return Qty<\/th>\s*<th className="num" style=\{\{ width: 170 \}\}>Unit Value \(\{currencyLabel\}\)<\/th>\s*<th className="num" style=\{\{ width: 140 \}\}>Total \(\{currencyLabel\}\)<\/th>/);
    assert.match(supplierFormSrc, /<table className="txf-table txf-table-sm">/, "2026-11-28: the Purchase form's own product table");
    assert.match(supplierFormSrc, /<th>Product<\/th><th className="num" style=\{\{ width: 90 \}\}>Qty<\/th><th className="num" style=\{\{ width: 160 \}\}>Unit Value \(\{lineCurrency\}\)<\/th><th className="num" style=\{\{ width: 110 \}\}>Total<\/th>/, "Product, Qty, Unit Value and Total at the Purchase form's column widths");
  });

  test("same product-search placeholder as Supplier Goods Settlement/Branch Goods Dispatch", () => {
    assert.match(branchFormSrc, /placeholder="e\.g\. Bunga, Cement, Diesel…"/);
    assert.match(supplierFormSrc, /placeholder="e\.g\. Bunga, Cement, Diesel…"/);
  });

  test("Unit Value is an editable input, prefilled from this branch's own real stock cost (2026-09-21 'make Unit Price editable') — no longer disabled", () => {
    assert.match(branchFormSrc, /<input className="num" style=\{\{ textAlign: "right" \}\} placeholder="0" value=\{l\.unitCost\} onChange=\{\(e\) => \{ updateLine\(i, \{ unitCost: e\.target\.value \}\); setError\(null\); \}\} \/>/);
    assert.doesNotMatch(branchFormSrc, /<input className="num" style=\{\{ textAlign: "right" \}\} value=\{opt \? fmt\(unitCost/);
  });

  test("Total shows '—' when zero and the computed amount otherwise, matching the gs-line-total convention used elsewhere", () => {
    assert.match(branchFormSrc, /\{rowTotal > 0 \? fmt\(rowTotal, rowTotal % 1 === 0 \? 0 : 2\) : "—"\}/);
  });

  test("2026-09-27: the 'Available: X unit' hint stays removed AND the insufficient-stock validation error is now removed too — a return isn't limited by calculated stock", () => {
    assert.doesNotMatch(branchFormSrc, /\{opt && \(\s*<div style=\{\{ fontSize: 11, color: "var\(--muted\)"/);
    assert.doesNotMatch(branchFormSrc, /Insufficient Branch Stock/);
  });

  test("Supplier Goods Settlement's own picker keeps its distinct constraint (free-text/quick-create allowed, no requireSelection) — only its auto-fill price was added later (see tests/goodsSettlementLastPurchasePrice.test.ts), the selection rule itself is unchanged", () => {
    const callStart = supplierFormSrc.indexOf("<ProductQuickEntry");
    const callEnd = supplierFormSrc.indexOf("/>", callStart);
    const call = supplierFormSrc.slice(callStart, callEnd);
    assert.doesNotMatch(call, /requireSelection/);
    assert.match(supplierFormSrc, /canCreateProduct=\{canCreateProduct\}/);
  });

  test("Branch Goods Dispatch's own product source/behavior is untouched by this fix", () => {
    assert.match(dispatchFormSrc, /createBranchGoodsDispatch|updateBranchGoodsDispatch/);
  });
});
