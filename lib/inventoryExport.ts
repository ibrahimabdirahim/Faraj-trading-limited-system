// Inventory downloads (Declarer Stock "View All" and Central Stock) — PURE builders: no database, no rate, no "server-only", no clock.
// Every figure here is read from the SAME canonical rows the on-screen tables render (getDeclarerStockByDeclarer / getWarehouseStockRowsForWarehouses)
// through the SAME per-row valuation rules (declarerRowValueIn below is also what the Declarer modal renders; centralLandedValue / centralTotal are what the
// Central table renders) — nothing is recalculated with a different formula, so an export can only differ from the screen if the screen's own rule changes.
// The caller (the permission-checked server actions in app/actions.ts) supplies the rows and the formatted "generated at" text.
import { fmt, money, unitMoney } from "./format";
import { declarerValuationIn, valuationCell } from "./declarerStockCost";
import { centralLandedValue, centralTotal } from "./centralStockDisplay";
import type { DeclarerStockGroup } from "./declarers";
import type { CurrencyCode } from "./currencyOptions";

export type InventoryExportSheet = {
  filename: string;
  title: string;
  // Shown under the title in PDF/Excel and as leading lines in the CSV: location, currency, generated-at, products, quantity, total value.
  subtitle: string;
  csvHeaderLines: string[];
  columns: string[];
  // The LAST row is the totals row (boldLastRow).
  rows: (string | number)[][];
  productCount: number;
  totalQuantity: number;
  // null when the total cannot be expressed in the currency (some product has no usable rate) — the cell then shows "—", never a partial figure.
  totalValue: number | null;
  currency: CurrencyCode;
  scope: "all" | "filtered" | "product";
};

type DeclarerRow = DeclarerStockGroup["rows"][number];

// One Declarer Stock row's value in the SELECTED currency — the rule the "View All" modal has always applied (moved here so the modal and the export share ONE copy):
// exact when the row's pool is in that currency; a zero pool is 0 in any currency; a nonzero pool in the other currency through the RECORDED PURCHASE RATES of its own
// lines (valueAtPurchaseRates); with none recorded, the same amount at the current company rate, marked as such (owner decision 2026-10-20); otherwise unavailable (null).
export type DeclarerRowValue = { value: number | null; basis: "exact" | "converted" | "company-rate" | "missing" };
export function declarerRowValueIn(r: Pick<DeclarerRow, "currency" | "stockValue" | "valueAtPurchaseRates" | "valueAtCompanyRate">, currency: CurrencyCode): DeclarerRowValue {
  const pool: CurrencyCode = r.currency === "USD" ? "USD" : "CDF";
  if (pool === currency) return { value: r.stockValue, basis: "exact" };
  if (r.stockValue === 0) return { value: 0, basis: "exact" };
  const v = r.valueAtPurchaseRates[currency];
  if (v == null) {
    const e = r.valueAtCompanyRate[currency];
    if (e != null && Number.isFinite(e)) return { value: e, basis: "company-rate" };
    return { value: null, basis: "missing" };
  }
  return { value: v, basis: "converted" };
}

const safeFile = (s: string) => s.replace(/[^a-z0-9]+/gi, "-").replace(/^-+|-+$/g, "").toLowerCase() || "inventory";
const csvLines = (title: string, parts: string[]) => [title, ...parts];

export function buildDeclarerStockExport(opts: {
  group: DeclarerStockGroup; currency: CurrencyCode; generatedAt: string;
  // Optional product-name/category filter (the modal has none today; supported so a future search box exports the same way Central does).
  search?: string;
  // ONE product of this declarer (the row's own Download button) — wins over `search`.
  productId?: string;
}): InventoryExportSheet {
  const { group, currency, generatedAt } = opts;
  const single = typeof opts.productId === "string" && opts.productId.length > 0;
  const q = single ? "" : (opts.search ?? "").trim().toLowerCase();
  const filtered = q.length > 0;
  const rows = single ? group.rows.filter((r) => r.productId === opts.productId)
    : filtered ? group.rows.filter((r) => r.productName.toLowerCase().includes(q) || (r.category ?? "").toLowerCase().includes(q)) : group.rows;
  // The total: the whole declarer's authoritative valuation for the full export (identical to the modal footer); for a filtered subset, the SAME canonical function over just those rows.
  const valuation = filtered || single ? declarerValuationIn(rows, currency) : group.valueIn[currency];
  const totalCell = valuationCell(valuation, money);
  const totalValue = valuation.complete ? valuation.total + 0 : null;
  const totalQuantity = rows.reduce((a, r) => a + r.quantity, 0);
  const valueHeader = `Stock Value (${currency})`;

  const body: (string | number)[][] = rows.map((r) => {
    const v = declarerRowValueIn(r, currency);
    return [
      r.productName, r.category ?? "—", fmt(r.quantity), r.unit,
      unitMoney(r.unitCost, r.currency as "CDF" | "USD"),
      v.value == null ? "—" : money(v.value, currency),
      r.deficit ? "Deficit" : r.status,
    ];
  });
  body.push([`TOTAL — ${group.declarerName}`, "", fmt(totalQuantity), "", "", totalCell.text, ""]);

  const companyRateRows = rows.filter((r) => declarerRowValueIn(r, currency).basis === "company-rate").length;
  const missingRows = rows.filter((r) => declarerRowValueIn(r, currency).basis === "missing").length;
  const notes = [
    ...(companyRateRows > 0 ? [`${companyRateRows} product${companyRateRows === 1 ? "" : "s"} valued at the current company rate (no recorded purchase rate)`] : []),
    ...(missingRows > 0 ? [`${missingRows} product${missingRows === 1 ? "" : "s"} cannot be expressed in ${currency} (shown as —)`] : []),
  ];
  const facts = [
    `Declarer: ${group.declarerName}`, `Currency: ${currency}`, `Generated: ${generatedAt}`,
    `Products: ${rows.length}`, `Total quantity: ${fmt(totalQuantity)}`, `Total stock value: ${totalCell.text}`,
    ...(single && rows[0] ? [`Product: ${rows[0].productName}`] : []),
    ...(filtered ? [`Filtered by: "${opts.search!.trim()}"`] : []), ...notes,
  ];
  return {
    filename: `declarer-stock-${safeFile(group.declarerName)}${single && rows[0] ? `-${safeFile(rows[0].productName)}` : ""}-${currency.toLowerCase()}${filtered ? "-filtered" : ""}`,
    title: `Declarer Stock — ${group.declarerName}`,
    subtitle: facts.join(" · "),
    csvHeaderLines: csvLines(`Declarer Stock — ${group.declarerName}`, facts),
    columns: ["Product", "Category", "Quantity", "Unit", "Unit Cost", valueHeader, "Status"],
    rows: body, productCount: rows.length, totalQuantity, totalValue, currency, scope: single ? "product" : filtered ? "filtered" : "all",
  };
}

// The Central Stock table's own row shape (lib/distribution.ts WarehouseStockRow) — only the fields the export reads — plus the product's category/status.
export type CentralExportRow = {
  productId: string; productName: string; unit: string; available: number; unitCost: number; costCurrency: string; costed: boolean;
  stockValueCdf: number; stockValueUsd: number; rateGapCdf: boolean; rateGapUsd: boolean;
  category: string | null; status: string;
};

// The Central Stock table's own search predicate (product name, case-insensitive substring) — shared so the screen and the export filter identically.
export function filterCentralRows<T extends { productName: string }>(rows: T[], search: string | undefined | null): T[] {
  const q = (search ?? "").trim().toLowerCase();
  return q ? rows.filter((r) => r.productName.toLowerCase().includes(q)) : rows;
}

export function buildCentralStockExport(opts: { rows: CentralExportRow[]; currency: CurrencyCode; generatedAt: string; search?: string; productId?: string }): InventoryExportSheet {
  const { currency, generatedAt } = opts;
  const single = typeof opts.productId === "string" && opts.productId.length > 0;
  const search = single ? "" : (opts.search ?? "").trim();
  const filtered = search.length > 0;
  const rows = single ? opts.rows.filter((r) => r.productId === opts.productId) : filterCentralRows(opts.rows, search);
  // Same total the table shows: the Landed Stock Value column summed in the chosen currency over the products that CAN be expressed in it.
  const { total, unvalued } = centralTotal(rows, currency);
  const totalQuantity = rows.reduce((a, r) => a + r.available, 0);

  const body: (string | number)[][] = rows.map((r) => {
    const value = centralLandedValue(r, currency);
    return [
      r.productName, r.category ?? "—", fmt(r.available), r.unit,
      // A product that never had a costed inflow only carries the catalogue base-cost fallback — that is not a landed cost, so it is not presented as one.
      r.costed ? unitMoney(r.unitCost, r.costCurrency as "CDF" | "USD") : "—",
      value == null ? "—" : money(value, currency),
      r.status,
    ];
  });
  body.push(["TOTAL — Central Stock", "", fmt(totalQuantity), "", "", money(total, currency), ""]);

  const facts = [
    "Location: Central Stock", `Currency: ${currency}`, `Generated: ${generatedAt}`,
    `Products: ${rows.length}`, `Total quantity: ${fmt(totalQuantity)}`, `Total stock value: ${money(total, currency)}`,
    ...(single && rows[0] ? [`Product: ${rows[0].productName}`] : []),
    ...(filtered ? [`Filtered by: "${search}"`] : []),
    ...(unvalued > 0 ? [`${unvalued} product${unvalued === 1 ? "" : "s"} not valued in ${currency} (no recorded historical exchange rate) — shown as — and not counted`] : []),
  ];
  return {
    filename: `central-stock${single && rows[0] ? `-${safeFile(rows[0].productName)}` : ""}-${currency.toLowerCase()}${filtered ? "-filtered" : ""}`,
    title: "Central Stock",
    subtitle: facts.join(" · "),
    csvHeaderLines: csvLines("Central Stock", facts),
    columns: ["Product", "Category", "Quantity", "Unit", "Landed Unit Cost", `Stock Value (${currency})`, "Status"],
    rows: body, productCount: rows.length, totalQuantity, totalValue: total, currency, scope: single ? "product" : filtered ? "filtered" : "all",
  };
}
