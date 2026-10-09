// 2026-10-06 "Record Purchase + Declarer Dispatch: professional lined-table design". A visual
// redesign only — these tests pin (1) the shared design both forms use, (2) that the product
// grid's inputs are square cells with no box of their own, and (3) that every field, action call
// and calculation the forms had is still there, untouched.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const read = (f: string) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const code = (f: string) => read(f).split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*|\/\*)/.test(l)).join("\n");
const purchase = code("components/suppliers/RecordPurchaseForm.tsx");
const dispatch = code("components/suppliers/DeclarerDispatchForm.tsx");
const lines = code("components/suppliers/TransactionProductLines.tsx");
const css = read("app/globals.css");
const txf = css.slice(css.indexOf("/* ---- Transaction form design (2026-10-06)"), css.indexOf("/* ---- Future-date error under a transaction-date field"));
const rule = (selector: string) => { const i = txf.indexOf(selector + "{"); assert.ok(i >= 0, selector); return txf.slice(i, txf.indexOf("}", i) + 1); };

describe("1. one design for both forms", () => {
  test("both bodies carry .txf and are laid out as titled section cards, in the order the document reads", () => {
    for (const f of [purchase, dispatch]) { assert.match(f, /<div className="modal-body txf">/); assert.match(f, /<div className="ws-title"><h3>/); }
    const order = (src: string, markers: string[]) => markers.reduce((prev, m) => { const i = src.indexOf(m, prev); assert.ok(i >= 0, `"${m}" missing or out of order`); return i; }, 0);
    order(purchase, ["Record a supplier purchase and add products", "<h4>Purchase Information</h4>", "<TransactionProductLines", "<h4>Amount &amp; Currency</h4>", "<h4>Additional Information</h4>", 'className="modal-foot"']);
    order(dispatch, ["Dispatch goods to a declarer with transporter details", "<h4>Driver Details</h4>", "<h4>Dispatch Information</h4>", "Products &amp; quantity", "<h4>Reference &amp; Notes</h4>", 'className="modal-foot"']);
    assert.equal((purchase.match(/<section className="txf-section">/g) ?? []).length, (purchase.match(/<\/section>/g) ?? []).length);
    assert.equal((dispatch.match(/<section className="txf-section">/g) ?? []).length, (dispatch.match(/<\/section>/g) ?? []).length);
  });
  test("both product tables use the same lined-grid classes", () => {
    for (const f of [lines, dispatch]) { assert.match(f, /<div className="card table-wrap txf-table-wrap">\s*<table className="txf-table">/); assert.match(f, /<div className="txf-section-head">/); }
  });
  test("ordinary fields: rectangular, ≤ 6px radius, one 42px height (44px on phones), brand focus ring; sections 20px apart", () => {
    assert.match(rule(".txf .field,.txf .cur-input"), /border-radius:6px/);
    assert.match(rule(".txf input.field,.txf select.field"), /min-height:42px/);
    assert.match(rule(".txf .field:focus,.txf .cur-input:focus-within"), /border-color:var\(--brand\)/);
    assert.match(rule(".txf-section"), /border-radius:10px;padding:18px 20px;margin-bottom:20px/);
    assert.match(txf, /@media \(max-width:640px\)\{[\s\S]*\.txf input\.field,\.txf select\.field,\.txf \.cur-input\{min-height:44px\}/);
  });
});

describe("2. the product grid: square, lined cells — the inputs ARE the cells", () => {
  test("cells have thin grid lines, no padding and one row height; inputs inside have no border, no radius, no box of their own", () => {
    assert.match(rule("table.txf-table td"), /padding:0;height:46px;[^}]*border-right:1px solid var\(--border\);border-bottom:1px solid var\(--border\)/);
    const input = txf.slice(txf.indexOf("table.txf-table td .field,table.txf-table td select.field,table.txf-table td .cur-input,table.txf-table td .cur-input input{"));
    assert.match(input.slice(0, input.indexOf("}")), /border:0;border-radius:0;background:transparent;box-shadow:none;width:100%;min-height:46px;height:46px/);
    assert.match(rule("table.txf-table td:focus-within"), /box-shadow:inset 0 0 0 2px var\(--brand\)/, "focus is shown on the cell");
    assert.match(rule("table.txf-table td .cur-input .pre"), /border-radius:0/);
    assert.doesNotMatch(txf.slice(txf.indexOf("/* The product grid. */")).replace(/\.txf-table-wrap\{[^}]*\}/, ""), /border-radius:(?!0)[1-9]\d*px[^}]*\}[^{]*$|999px|border-radius:1[0-9]px/, "no rounded control inside the grid");
  });
  test("a calculated cell is visibly read-only; numbers are right-aligned; the table scrolls inside its own frame", () => {
    assert.match(rule("table.txf-table tbody td:not(:has(input,select,button))"), /background:color-mix\(in srgb,var\(--text\) 3\.5%,var\(--surface\)\)/);
    assert.match(rule("table.txf-table td input.field.num,table.txf-table td .cur-input input"), /text-align:right/);
    assert.match(rule("table.txf-table"), /min-width:860px/);
    assert.match(css, /\.table-wrap\{overflow-x:auto\}/, "…so a narrow screen scrolls the grid, never the page");
  });
});

describe("3. nothing the forms do has changed", () => {
  test("Record Purchase: every field and the same save call", () => {
    for (const s of [">Supplier</label>", ">Declarer</label>", ">Purchase date</label>", ">Invoice number</label>", ">Due date (optional)</label>", ">Link to Goods Received (optional)</label>",
      ">Amount (Supplier)</label>", ">Currency</label>", ">Exchange Rate (FC per $1)</label>", "Converted Value (", ">Invoice image (optional)</label>", ">Notes</label>",
      "Supplier Total", "Declarer Total", "Transport Total", "Inventory Value", "<SupplierSelect", "<TransactionProductLines", 'addLabel="Add Product"', "transactionInventoryValue(", "onFile", "max={todayInZone(tz)}", "<DateFieldError error={error} />"]) assert.ok(purchase.includes(s), s);
    assert.match(purchase, /updateSupplierPurchase\(|createSupplierPurchase\(/);
    assert.match(purchase, /\{saving \? "Saving…" : editing \? "Save changes" : "Record purchase"\}/);
    assert.doesNotMatch(purchase, /value=\{dueDate\}[^>]*max=/);
  });
  test("the Purchase product table: the same columns and the same per-line inputs", () => {
    for (const s of ["<th>Product</th>", "{quantityLabel}", "{priceLabel}", ">Declaration</th>", ">Cost</th>", "Transport / Unit ({tSym})", "Total Transport ({tSym})", ">Value FC</th>", ">Value $</th>",
      "<ProductQuickEntry", "updateLine(i, { quantity: e.target.value })", "updateLine(i, { unitCost: e.target.value })", "updateLine(i, { declarationFee: e.target.value })", "updateLine(i, { transportPerUnit: e.target.value })", "removeLine(i)", "EMPTY_TRANSACTION_LINE"]) assert.ok(lines.includes(s), s);
  });
  test("Declarer Dispatch: every field, the stock check, the info message and the same save call", () => {
    // 2026-10-09 simplification: the Driver Name display and the Advance / Advance currency inputs are gone; the selected Driver / Transporter is the one source of the driver's details.
    for (const s of [">Driver / Transporter</label>", ">Phone No.</label>", ">Dispatch Date</label>", ">Arrival Date (optional)</label>",
      ">Declarer</label>", "Products &amp; quantity", 'htmlFor="dd-currency">Currency</label>', ">Reference (optional)</label>", ">Notes</label>", "View full driver details", "Add driver", "Add Product",
      "Destination is always Central Stock — pure inventory movement, no supplier/declarer debt or payment is created here.", "Insufficient Declarer Stock.", "exceedingLine(l)", "dispatchSummaryTotals(", "lineTransportFromPerUnit(",
      "Total Amount (goods)", "Grand Total", "<DriverForm onCreated={setDriverId}", "<DriverDetailModal", "max={todayInZone(tz)}", "<DateFieldError error={error} />", "disabled={saving || hasExceedingLine}"]) assert.ok(dispatch.includes(s), s);
    // 2026-10-07 currency unification: every money column is headed with the selected currency's symbol — no Value FC / Value $ pair.
    for (const s of ["<th>Product</th>", ">Qty</th>", ">Price ({S})</th>", "Transport / Unit ({S})", "Total Transport ({S})", ">Value ({S})</th>", ">Total ({S})</th>"]) assert.ok(dispatch.includes(s), s);
    assert.match(dispatch, /updateDeclarerDispatch\(|createDeclarerDispatch\(/);
    assert.doesNotMatch(dispatch, /value=\{arrivalDate\}[^>]*max=/, "arrival date stays free");
  });
  test("the design is scoped to the transaction forms: every rule is under .txf, and exactly these forms carry it (2026-10-07: every Branch and Customer form joined Purchase and Declarer)", () => {
    assert.doesNotMatch(txf.replace(/@media[^{]*\{/g, ""), /(^|\})\s*(table|td|th|\.field|\.cur-input|input|select)\s*[{,]/m, "every rule is under .txf / .txf-*");
    const users = fs.readdirSync(path.join(__dirname, "..", "components"), { recursive: true }).map(String).filter((f) => f.endsWith(".tsx") && /txf-table|modal-body txf|bodyClassName="txf"/.test(read(path.join("components", f))));
    assert.deepEqual(users.sort(), ["branch-manager/BranchExpenseForm.tsx", "branchProfit/BranchOpeningBalanceForm.tsx", "branchProfit/ProfitAdjustmentForm.tsx", "branchProfit/ProfitEntryForm.tsx", "branches/AddBranchForm.tsx", "branches/EditBranchForm.tsx", "branches/ValuationForm.tsx", "branches/accounts/BranchGoodsOpeningBalanceForm.tsx", "branches/accounts/RecordBranchDispatchForm.tsx", "branches/accounts/RecordBranchGoodsSettlementForm.tsx", "branches/accounts/RecordBranchPaymentForm.tsx", "branches/accounts/RecordBranchToBranchPaymentForm.tsx", "customers/CustomerForm.tsx", "customers/ReceiveCustomerPaymentForm.tsx", "customers/RecordSaleForm.tsx", "customers/SaleProductLines.tsx", "suppliers/DeclarerDispatchForm.tsx", "suppliers/RecordPurchaseForm.tsx", "suppliers/TransactionProductLines.tsx"]);
  });
});
