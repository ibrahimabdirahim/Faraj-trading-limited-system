// Inventory downloads (Declarer Stock "View All" and Central Stock) — PURE builders: no database, no rate, no "server-only", no clock.
// Every figure here is read from the SAME canonical rows the on-screen tables render (getDeclarerStockByDeclarer / getWarehouseStockRowsForWarehouses)
// through the SAME per-row valuation rules (declarerRowValueIn below is also what the Declarer modal renders; centralLandedValue / centralTotal are what the
// Central table renders) — nothing is recalculated with a different formula, so an export can only differ from the screen if the screen's own rule changes.
// The caller (the permission-checked server actions in app/actions.ts) supplies the rows and the formatted "generated at" text.
import { fmt, money, unitMoney } from "./format";
import { declarerValuationIn, valuationCell } from "./declarerStockCost";
import { centralLandedValue, centralTotal, centralUnitPrice } from "./centralStockDisplay";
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


// One Declarer Stock row's value in the SELECTED currency — the rule the "View All" modal has always applied (moved here so the modal and the export share ONE copy):
// exact when the row's pool is in that currency; a zero pool is 0 in any currency; a nonzero pool in the other currency through the RECORDED PURCHASE RATES of its own
// lines (valueAtPurchaseRates); with none recorded, the same amount at the current company rate, marked as such (owner decision 2026-10-20); otherwise unavailable (null).
export type DeclarerRowValue = { value: number | null; basis: "exact" | "converted" | "company-rate" | "missing" };
type RowValueInput = { currency: string; stockValue: number; valueAtPurchaseRates: Record<CurrencyCode, number | null>; valueAtCompanyRate?: Record<CurrencyCode, number | null>; slices?: RowValueInput[] };
const BASIS_RANK = { exact: 0, converted: 1, "company-rate": 2, missing: 3 } as const;
export function declarerRowValueIn(r: RowValueInput, currency: CurrencyCode): DeclarerRowValue {
  // FIFO (2026-11-16): a row whose remaining layers are in two currencies is the SUM of its currency slices — none excluded; the weakest basis wins ("missing" if any slice cannot be expressed).
  if (r.slices && r.slices.length > 0) {
    let total = 0; let basis: DeclarerRowValue["basis"] = "exact";
    for (const s of r.slices) { const v = declarerRowValueIn({ ...s, slices: undefined }, currency); if (BASIS_RANK[v.basis] > BASIS_RANK[basis]) basis = v.basis; if (v.value == null) return { value: null, basis: "missing" }; total += v.value; }
    return { value: total + 0, basis };
  }
  const pool: CurrencyCode = r.currency === "USD" ? "USD" : "CDF";
  if (pool === currency) return { value: r.stockValue, basis: "exact" };
  if (r.stockValue === 0) return { value: 0, basis: "exact" };
  const v = r.valueAtPurchaseRates[currency];
  if (v == null) {
    const e = r.valueAtCompanyRate?.[currency];
    if (e != null && Number.isFinite(e)) return { value: e, basis: "company-rate" };
    return { value: null, basis: "missing" };
  }
  return { value: v, basis: "converted" };
}

// FIFO (2026-11-16): how a Declarer Stock row's Unit Cost is described — ONE shared wording for the table, the detail view and the downloads.
// One remaining layer (or several at the same cost) = that cost, plain. Several layers = a weighted EQUIVALENT of only the remaining layers, marked "≈" with the layer count. Layers in both currencies =
// "Mixed" listing each currency's own weighted cost — never one number pretending to cover unlike amounts.
export type UnitCostLabelRow = { unitCost: number; currency: string; mixedCurrency?: boolean; unknownCostQuantity?: number; layers?: { remaining: number; valueRemaining: number; currency: string; costKnown: boolean; unitCost?: number; declarationFee?: number; transportCost?: number }[] };
// The PURCHASE unit price (the supplier's price per unit exactly as recorded on the purchase — NO declaration fee, NO transport) of the units still on hand, kept apart from the LANDED unit cost above:
// one layer / equal prices → that price plain, in its own currency; different prices (2026-11-17, owner request: never ONE invented price where batches differ) → the RANGE of the batch prices still on hand, "low – high",
// with the exact batch-by-batch prices in the product detail / layer table; two currencies → each currency listed on its own. Never converted, never averaged.
export function declarerPurchasePriceLabel(r: UnitCostLabelRow): string {
  const known = (r.layers ?? []).filter((l) => l.remaining > 0 && l.costKnown && l.unitCost != null);
  if (known.length === 0) return "—";
  const by = new Map<string, { lo: number; hi: number }>();
  for (const l of known) { const p = l.unitCost as number; const g = by.get(l.currency) ?? { lo: p, hi: p }; g.lo = Math.min(g.lo, p); g.hi = Math.max(g.hi, p); by.set(l.currency, g); }
  const parts = [...by.entries()].map(([c, g]) => { const cur = c as "CDF" | "USD"; return Math.round(g.lo * 1e6) === Math.round(g.hi * 1e6) ? unitMoney(g.lo, cur) : `${unitMoney(g.lo, cur)} – ${unitMoney(g.hi, cur)}`; });
  return parts.join(" + ");
}
// The per-unit DECLARATION FEE or TRANSPORT of the units still on hand, kept apart from the Purchase Unit Price: same rule as the purchase price (one value plain, different batches a range, each currency on its own). "—" when none.
export function declarerLayerExtraLabel(r: UnitCostLabelRow, field: "declarationFee" | "transportCost"): string {
  const known = (r.layers ?? []).filter((l) => l.remaining > 0 && l.costKnown);
  const by = new Map<string, { lo: number; hi: number }>();
  for (const l of known) { const v = l[field] ?? 0; const g = by.get(l.currency) ?? { lo: v, hi: v }; g.lo = Math.min(g.lo, v); g.hi = Math.max(g.hi, v); by.set(l.currency, g); }
  const parts = [...by.entries()].filter(([, g]) => g.hi > 0).map(([c, g]) => { const cur = c as "CDF" | "USD"; return Math.round(g.lo * 1e6) === Math.round(g.hi * 1e6) ? unitMoney(g.lo, cur) : `${unitMoney(g.lo, cur)} – ${unitMoney(g.hi, cur)}`; });
  return parts.length ? parts.join(" + ") : "—";
}
export function declarerUnitCostLabel(r: UnitCostLabelRow): { text: string; note: string | null; purchase: string } {
  const purchase = declarerPurchasePriceLabel(r);
  const known = (r.layers ?? []).filter((l) => l.remaining > 0 && l.costKnown);
  const unk = r.unknownCostQuantity ?? 0;
  const unkNote = unk > 0 ? `${fmt(unk)} unit${unk === 1 ? "" : "s"} with no cost source (counted, not valued)` : null;
  if (r.mixedCurrency) {
    const by = new Map<string, { q: number; v: number }>();
    for (const l of known) { const g = by.get(l.currency) ?? { q: 0, v: 0 }; g.q += l.remaining; g.v += l.valueRemaining; by.set(l.currency, g); }
    const parts = [...by.entries()].map(([c, g]) => unitMoney(g.v / g.q, c as "CDF" | "USD"));
    return { text: `Mixed — ${parts.join(" + ")}`, note: [`${known.length} cost layers in ${by.size} currencies (FIFO)`, unkNote].filter(Boolean).join(" · "), purchase };
  }
  const text = unitMoney(r.unitCost, r.currency as "CDF" | "USD");
  const costs = new Set(known.map((l) => Math.round((l.valueRemaining / l.remaining) * 1e6)));
  if (known.length > 1 && costs.size > 1) return { text: `≈ ${text}`, note: [`${known.length} cost layers (FIFO)`, unkNote].filter(Boolean).join(" · "), purchase };
  return { text, note: unkNote, purchase };
}
// The remaining layers, one per line, for a hover title / a cell note.
export function declarerLayersTooltip(layers: { date: string; supplierName: string; invoiceNumber: string; kind: string; originalQuantity: number; remaining: number; unitCost?: number; landedUnitCost: number; currency: string; exchangeRate: number | null; costKnown: boolean }[]): string {
  return layers.filter((l) => l.remaining > 0).map((l) => `${l.date} ${l.kind === "purchase" ? `${l.supplierName}${l.invoiceNumber ? ` #${l.invoiceNumber}` : ""}` : l.kind === "opening" ? "Opening goods" : "Adjustment"}: ${fmt(l.remaining)} of ${fmt(l.originalQuantity)} left @ ${l.costKnown ? `${l.unitCost != null ? `purchase ${unitMoney(l.unitCost, l.currency as "CDF" | "USD")} · ` : ""}landed ${unitMoney(l.landedUnitCost, l.currency as "CDF" | "USD")}` : "no cost source"}${l.exchangeRate ? ` (saved rate ${fmt(l.exchangeRate, 2)})` : ""}`).join("\n");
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
      declarerPurchasePriceLabel(r),
      (() => { const l = declarerUnitCostLabel(r); return l.note && /cost layers/.test(l.note) ? `${l.text} — ${l.note}` : l.text; })(),
      v.value == null ? "—" : money(v.value, currency),
      r.deficit ? "Deficit" : r.status,
    ];
  });
  body.push([`TOTAL — ${group.declarerName}`, "", fmt(totalQuantity), "", "", "", totalCell.text, ""]);

  const companyRateRows = rows.filter((r) => declarerRowValueIn(r, currency).basis === "company-rate").length;
  const missingRows = rows.filter((r) => declarerRowValueIn(r, currency).basis === "missing").length;
  const notes = [
    ...(companyRateRows > 0 ? [`${companyRateRows} product${companyRateRows === 1 ? "" : "s"} estimated (no recorded purchase rate)`] : []),
    ...(missingRows > 0 ? [`${missingRows} product${missingRows === 1 ? "" : "s"} cannot be expressed in ${currency} (shown as —)`] : []),
    ...(rows.reduce((a, r) => a + (r.unknownCostQuantity ?? 0), 0) > 0 ? [`${fmt(rows.reduce((a, r) => a + (r.unknownCostQuantity ?? 0), 0))} units have no cost source — counted in Quantity, NOT in Stock Value`] : []),
    ...(rows.reduce((a, r) => a + (r.deficitQuantity ?? 0), 0) > 0 ? [`${fmt(rows.reduce((a, r) => a + (r.deficitQuantity ?? 0), 0))} units are in DEFICIT (dispatched with no matching stock) — valued at 0, quantity shown negative`] : []),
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
    columns: ["Product", "Category", "Quantity", "Unit", "Purchase Unit Price", "Landed Unit Cost", valueHeader, "Status"],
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

  const priceFor = (r: CentralExportRow) => { const u = centralUnitPrice(r, currency); return u == null ? "—" : unitMoney(u, currency); };
  const unpriced = rows.filter((r) => r.available !== 0 && centralUnitPrice(r, currency) == null).length;
  const body: (string | number)[][] = rows.map((r) => {
    const value = centralLandedValue(r, currency);
    return [
      r.productName, r.category ?? "—", fmt(r.available), r.unit,
      // Price per Product in the SELECTED currency only (centralUnitPrice: never the catalogue base cost, never a mixed-currency figure; "—" when it cannot be expressed from saved rates).
      priceFor(r),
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
    ...(unpriced > 0 ? [`${unpriced} product${unpriced === 1 ? "" : "s"} with no price in ${currency} (no recorded cost or no saved exchange rate) — shown as —`] : []),
  ];
  return {
    filename: `central-stock${single && rows[0] ? `-${safeFile(rows[0].productName)}` : ""}-${currency.toLowerCase()}${filtered ? "-filtered" : ""}`,
    title: "Central Stock",
    subtitle: facts.join(" · "),
    csvHeaderLines: csvLines("Central Stock", facts),
    columns: ["Product", "Category", "Quantity", "Unit", `Price per Product (${currency})`, `Stock Value (${currency})`, "Status"],
    rows: body, productCount: rows.length, totalQuantity, totalValue: total, currency, scope: single ? "product" : filtered ? "filtered" : "all",
  };
}
