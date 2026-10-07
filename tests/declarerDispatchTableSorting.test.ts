// Regression tests for "Declarer Dispatch — clickable column sorting" (2026-09-21). The table reuses
// the app's canonical useSortableRows hook + SortableHeader component; its sort keys are pure
// functions in lib/declarerDispatchSort.ts, exercised here through the hook's own sortRows.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { sortRows } from "../lib/useSortableRows";
import { declarerDispatchSorters, goodsValueSortKey, type DeclarerDispatchSortRow } from "../lib/declarerDispatchSort";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const line = (productName: string, quantity: number, unitCost: number, currency = "CDF") => ({ productName, quantity, unitCost, currency });
type Row = DeclarerDispatchSortRow & { id: string };
const ROWS: Row[] = [
  { id: "a", date: "2026-09-10", reference: "REF-20", declarerName: "Erico", driverName: "jesco", status: "pending", lines: [line("froma", 1, 60_075)] },
  { id: "b", date: "2026-09-09", reference: "", declarerName: "amani", driverName: "", status: "approved", lines: [line("africa", 50, 7_608)] }, // 380,400
  { id: "c", date: "2026-09-11", reference: "REF-3", declarerName: "Zawadi", driverName: "Abdul", status: "pending", lines: [line("jimbo", 2, 16_300)] }, // 32,600
  { id: "d", date: "2026-10-01", reference: "ref-100", declarerName: "Bahati", driverName: "Moses", status: "approved", lines: [line("zebra", 1, 1), line("africa", 1, 65_199)] }, // 65,200
];
const sorters = declarerDispatchSorters(null);
const ids = (key: keyof typeof sorters, dir: "asc" | "desc") => sortRows(ROWS, sorters[key], dir).map((r) => r.id).join("");

describe("each column sorts by its underlying data, both directions", () => {
  test("Date: chronological, not alphabetical on the displayed text (09 Sep → 10 Sep → 11 Sep → 01 Oct)", () => {
    assert.equal(ids("date", "asc"), "bacd");
    assert.equal(ids("date", "desc"), "dcab");
    // The DISPLAYED strings would sort "01 Oct" first — proving the key is the business date.
    assert.notEqual(["09 Sep 2026", "10 Sep 2026", "11 Sep 2026", "01 Oct 2026"].sort()[0], "09 Sep 2026");
  });

  test("Goods Value: numeric — 32,600 → 60,075 → 65,200 → 380,400, never string order", () => {
    assert.deepEqual(sortRows(ROWS, sorters.goodsValue, "asc").map((r) => goodsValueSortKey(r.lines, null)), [32_600, 60_075, 65_200, 380_400]);
    assert.equal(ids("goodsValue", "asc"), "cadb");
    assert.equal(ids("goodsValue", "desc"), "bdac");
    assert.notEqual(["32,600 FC", "60,075 FC", "65,200 FC", "380,400 FC"].sort().join(), "32,600 FC,60,075 FC,65,200 FC,380,400 FC", "formatted strings would NOT sort this way");
  });

  test("Goods Value across currencies: a USD dispatch is compared through the canonical conversion when a rate exists", () => {
    const usd = [line("x", 1, 100, "USD")], cdf = [line("y", 1, 200_000)];
    assert.ok(goodsValueSortKey(usd, 2_850) > goodsValueSortKey(cdf, 2_850), "$100 (285,000 FC) outranks 200,000 FC");
    assert.equal(goodsValueSortKey(usd, null), 100, "no rate -> compared as recorded, never NaN");
    assert.equal(goodsValueSortKey([], 2_850), 0);
  });

  test("Declarer / Driver / Reference: alphabetical, case-insensitive; an empty value sorts LAST in both directions", () => {
    assert.equal(ids("declarer", "asc"), "bdac"); // amani, Bahati, Erico, Zawadi
    assert.equal(ids("declarer", "desc"), "cadb");
    assert.equal(ids("driver", "asc"), "cadb"); // Abdul, jesco, Moses, then the row with no driver
    assert.equal(ids("driver", "desc"), "dacb");
    assert.equal(ids("reference", "asc"), "cadb", "numeric-aware: REF-3 before REF-20 before ref-100; the empty reference last");
    assert.equal(ids("reference", "desc"), "dacb");
  });

  test("Products: by product NAME, independent of line order, never the 'name ×qty' display string", () => {
    assert.equal(ids("products", "asc"), "bdac"); // africa | africa, zebra | froma | jimbo
    assert.equal(sorters.products({ ...ROWS[3], lines: [...ROWS[3].lines].reverse() }), sorters.products(ROWS[3]));
    assert.doesNotMatch(String(sorters.products(ROWS[1])), /×|50/);
  });

  test("Status: the actual status value; Destination: constant, so the order is left untouched (stable)", () => {
    assert.equal(ids("status", "asc"), "bdac"); // approved (b, d in original order) then pending (a, c)
    assert.equal(ids("status", "desc"), "acbd");
    assert.equal(ids("destination", "asc"), "abcd");
    assert.equal(ids("destination", "desc"), "abcd");
  });

  test("sorting never mutates the rows it is given, and never yields NaN/undefined keys", () => {
    const before = JSON.stringify(ROWS);
    for (const k of Object.keys(sorters) as (keyof typeof sorters)[]) { sortRows(ROWS, sorters[k], "asc"); sortRows(ROWS, sorters[k], "desc"); }
    assert.equal(JSON.stringify(ROWS), before);
    const blank: Row = { id: "z", date: "", reference: "", declarerName: "", driverName: "", status: "", lines: [] };
    for (const k of Object.keys(sorters) as (keyof typeof sorters)[]) {
      const v = sorters[k](blank);
      assert.ok(v !== undefined && !(typeof v === "number" && Number.isNaN(v)), k);
    }
  });
});

describe("wiring: the canonical sorting system is reused, accessibly", () => {
  const table = read("components/suppliers/DeclarerDispatchTable.tsx");
  const header = read("components/shared/SortableHeader.tsx");
  const hook = read("lib/useSortableRows.ts");

  // 2026-10-07 "show declarer dispatch transport on saved dispatches": Transport and Total joined the
  // table as two more sortable numeric columns (ten in all); the actions column is still unsortable.
  test("all ten columns use SortableHeader; the actions column does not; rows render from the sorted list", () => {
    for (const key of ["date", "reference", "declarer", "driver", "products", "goodsValue", "transport", "total", "destination", "status"]) {
      assert.match(table, new RegExp(`<SortableHeader label="[^"]+" sortKey="${key}" activeKey=\\{sortKey\\} dir=\\{sortDir\\} onSort=\\{onSort\\}`), key);
    }
    assert.equal(table.split("<SortableHeader ").length - 1, 10);
    assert.match(table, /<th><\/th>/);
    assert.match(table, /\{sorted\.map\(\(r\) => \{ const t = savedDispatchTotals\(r, currentRate\);/);
    for (const key of ["goodsValue", "transport", "total"]) assert.match(table, new RegExp(`sortKey="${key}"[^>]*className="num"`), `${key}: numeric column stays right-aligned`);
  });

  test("no initial sort (page order unchanged on load); first click ascending, then toggles", () => {
    assert.match(table, /useSortableRows\(rows, sorters\);/, "no initial sort key");
    assert.match(hook, /else \{ setSortKey\(key\); setSortDir\(options\?\.firstClickDir \?\? "asc"\); \}/, "ascending first, system-wide");
    assert.match(hook, /if \(key === sortKey\) setSortDir\(\(d\) => \(d === "asc" \? "desc" : "asc"\)\);/);
    assert.match(hook, /if \(!sortKey\) return rows;/);
  });

  test("keyboard accessible: a real <button> inside the <th>, aria-sort on the active column only, indicator not colour-only", () => {
    assert.match(header, /<th className=\{className\} aria-sort=\{active \? \(dir === "asc" \? "ascending" : "descending"\) : "none"\}/);
    assert.match(header, /<button\s+type="button"\s+className="sort-header-btn"/);
    assert.match(header, /transform: active && dir === "asc" \? "rotate\(180deg\)" : undefined/);
    assert.match(read("app/globals.css"), /\.sort-header-btn:focus-visible\{outline:/);
  });

  test("sorting is display-only: no server action, fetch or router call was added for it", () => {
    const sortLib = read("lib/declarerDispatchSort.ts");
    assert.doesNotMatch(sortLib, /prisma|fetch\(|"use server"|router/);
    assert.doesNotMatch(table, /onSort=\{[^}]*(router|approve|delete|update)/);
  });
});
