// Layout regression (2026-09-21): the Transport section sits ABOVE the Products section in both
// forms that embed it, and is still the one shared TransportSection (never duplicated).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const read = (f: string) => fs.readFileSync(path.join(__dirname, "../components/suppliers", f), "utf8");
const order = (src: string, markers: string[]) => {
  const idx = markers.map((m) => {
    const i = src.indexOf(m);
    assert.ok(i >= 0, `marker not found: ${m}`);
    return i;
  });
  for (let i = 1; i < idx.length; i++) assert.ok(idx[i - 1] < idx[i], `"${markers[i - 1]}" must come before "${markers[i]}"`);
};

describe("Transport section is above Products", () => {
  test("Record Purchase: header rows -> Transport -> Products -> Amount -> Invoice image/Notes", () => {
    const src = read("RecordPurchaseForm.tsx");
    order(src, ["Purchase date</label>", "Invoice number</label>", "<TransportSection ", "<TransactionProductLines", "AMOUNT (SUPPLIER)", "Invoice image (optional)", ">Notes</label>"]);
    assert.equal(src.split("<TransportSection ").length - 1, 1);
  });

  test("Declarer Dispatch: Driver Details -> Transport -> Dates -> Declarer -> Products -> Reference -> Notes", () => {
    const src = read("DeclarerDispatchForm.tsx");
    order(src, ["DRIVER DETAILS", ">Driver Name</label>", ">Phone No.</label>", "Advance (optional)", "<TransportSection ", ">Dispatch Date</label>", "Arrival Date (optional)", ">Declarer</label>", "Products &amp; quantity", "Reference (optional)", ">Notes</label>"]);
    assert.equal(src.split("<TransportSection ").length - 1, 1);
  });

  test("the same transport state/handler and save payload are still used — position only", () => {
    for (const f of ["RecordPurchaseForm.tsx", "DeclarerDispatchForm.tsx"]) {
      const src = read(f);
      assert.match(src, /draft=\{transportDraft\} onChange=\{setTransportDraft\}/);
      assert.match(src, /transport: canRecordTransport && !\(\w+\?\.transports\?\.length\) && parseNum\(transportDraft\.amount\) > 0/);
    }
  });

  test("Transporter | Transport cost | Currency stay on one row inside the shared section", () => {
    const src = read("TransportSection.tsx");
    const row = src.slice(src.indexOf('<div className="field-row"'));
    order(row, ["Transporter (optional)", "Transport cost", ">Currency</label>"]);
    assert.ok(row.indexOf(">Currency</label>") < row.indexOf("</div>\n          <div style"), "all three live in the same field-row");
  });
});
