import { convertOneWay } from "./currencySettlementMath";
import { declarerDispatchTotals } from "./declarerDispatchTotals";

// Sort keys for the Declarer Dispatch table (/inventory/declarer-dispatch) — pure functions over
// the row's own DATA (never the rendered text, badge or formatted currency), fed to the shared
// useSortableRows hook. Display order only; nothing here reads or writes the database.
export type DeclarerDispatchSortRow = {
  date: string; reference: string; declarerName: string; driverName: string; status: string;
  lines: { productName: string; quantity: number; unitCost: number; currency: string; transportCost?: number | null }[];
  // Transport / Total columns (2026-10-07): the dispatch's line-allocated Transport payable and the
  // rate captured at approval, both optional so older callers/fixtures without transport still sort.
  transports?: { currency: string; lineAllocated?: boolean }[];
  exchangeRate?: number | null;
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

// Transport and Total ordered the same way: the ONE saved-dispatch read model (declarerDispatchTotals,
// the same figures the cells display) expressed in FC through convertOneWay at the page's rate for
// comparability only. A dispatch whose total can't be expressed (no rate) compares by its goods.
const inFc = (amount: number, currency: string, rate: number | null) => (currency === "USD" ? (convertOneWay(amount, "USD", rate) ?? amount) : amount);
export function transportSortKey(r: DeclarerDispatchSortRow, rate: number | null): number {
  const t = declarerDispatchTotals({ lines: r.lines, transportCurrency: r.transports?.find((x) => x.lineAllocated)?.currency ?? r.transports?.[0]?.currency ?? null, exchangeRate: r.exchangeRate ?? null }, rate).transport;
  return t ? inFc(t.amount, t.currency, rate) : 0;
}
export function totalSortKey(r: DeclarerDispatchSortRow, rate: number | null): number {
  const t = declarerDispatchTotals({ lines: r.lines, transportCurrency: r.transports?.find((x) => x.lineAllocated)?.currency ?? r.transports?.[0]?.currency ?? null, exchangeRate: r.exchangeRate ?? null }, rate);
  const total = (t.total ?? t.goods).reduce((a, e) => a + inFc(e.amount, e.currency, rate), 0);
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
    transport: (r: DeclarerDispatchSortRow) => transportSortKey(r, rate),
    total: (r: DeclarerDispatchSortRow) => totalSortKey(r, rate),
    destination: () => "central stock", // every Declarer Dispatch goes to Central Stock
    status: (r: DeclarerDispatchSortRow) => text(r.status),
  };
}
