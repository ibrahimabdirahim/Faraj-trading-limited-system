import { convertOneWay } from "./currencySettlementMath";

// Sort keys for the Declarer Dispatch table (/inventory/declarer-dispatch) — pure functions over
// the row's own DATA (never the rendered text, badge or formatted currency), fed to the shared
// useSortableRows hook. Display order only; nothing here reads or writes the database.
export type DeclarerDispatchSortRow = {
  date: string; reference: string; declarerName: string; driverName: string; status: string;
  lines: { productName: string; quantity: number; unitCost: number; currency: string }[];
};

// A single NUMBER to order Goods Value by. A dispatch's lines can be in either currency, and so
// can different dispatches, so USD lines are expressed in FC through the canonical convertOneWay at
// the page's current rate PURELY to make rows comparable — it is never displayed. With no rate
// configured, amounts are compared as recorded.
export function goodsValueSortKey(lines: DeclarerDispatchSortRow["lines"], rate: number | null): number {
  let total = 0;
  for (const l of lines) {
    const value = l.quantity * l.unitCost;
    total += l.currency === "USD" ? (convertOneWay(value, "USD", rate) ?? value) : value;
  }
  return Number.isFinite(total) ? total : 0;
}

const text = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();

// Empty values sort last in both directions and ties keep their existing order — see sortRows.
export function declarerDispatchSorters(rate: number | null) {
  return {
    // "YYYY-MM-DD" business-date strings: lexical order IS chronological order, so this is never
    // round-tripped through Date (no timezone can shift a row across a day).
    date: (r: DeclarerDispatchSortRow) => r.date,
    reference: (r: DeclarerDispatchSortRow) => text(r.reference),
    declarer: (r: DeclarerDispatchSortRow) => text(r.declarerName),
    driver: (r: DeclarerDispatchSortRow) => text(r.driverName),
    // The underlying product names (not the "name ×qty" display string), alphabetised within the
    // dispatch so the key doesn't depend on the order its lines were entered in.
    products: (r: DeclarerDispatchSortRow) => r.lines.map((l) => text(l.productName)).sort().join(", "),
    goodsValue: (r: DeclarerDispatchSortRow) => goodsValueSortKey(r.lines, rate),
    destination: () => "central stock", // every Declarer Dispatch goes to Central Stock
    status: (r: DeclarerDispatchSortRow) => text(r.status),
  };
}
