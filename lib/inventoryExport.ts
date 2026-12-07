// Inventory downloads (Declarer Stock "View All" and Central Stock) — PURE builders: no database, no rate, no "server-only", no clock.
// Every figure here is read from the SAME canonical rows the on-screen tables render (getDeclarerStockByDeclarer / getWarehouseStockRowsForWarehouses)
// through the SAME per-row valuation rules (declarerRowValueIn below is also what the Declarer modal renders; centralLandedValue / centralTotal are what the
// Central table renders) — nothing is recalculated with a different formula, so an export can only differ from the screen if the screen's own rule changes.
// The caller (the permission-checked server actions in app/actions.ts) supplies the rows and the formatted "generated at" text.
import { fmt, money, unitMoney } from "./format";
import { declarerValuationIn, valuationCell, usableRate } from "./declarerStockCost";
import { convertForReporting } from "./reportingConversion";
import { centralLandedValue, centralFallback, centralTotal, centralUnitPrice } from "./centralStockDisplay";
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
// ---- UNIT PRICES IN THE SELECTED DISPLAY CURRENCY (2026-11-17) ----
// The View All table, the product detail and the downloads show Purchase Unit Price and Landed Unit Cost in the currency selected on the Declarer Stock card — like Stock Value always has.
// A batch bought in the selected currency is shown exactly as recorded; a batch bought in the OTHER currency is converted at ITS OWN saved exchange rate (the rate saved on its purchase /
// opening line) — never today's company rate, never an invented one: with no usable saved rate the cell says "—" (cannot be converted). The recorded amounts themselves are never changed.
export type CostLayerIn = { remaining: number; costKnown: boolean; currency: string; exchangeRate: number | null; fallbackRate?: number | null; landedRate?: number | null; unitCost?: number; landedUnitCost: number; declarationFee?: number; transportCost?: number; valueRemaining?: number };
export type UnitCostRowIn = { unitCost: number; currency: string; mixedCurrency?: boolean; unknownCostQuantity?: number; layers?: CostLayerIn[] };
// Rate resolution (owner decision 2026-11-17): the layer's SAVED rate always wins; with none, the active Finance → Exchange Rate carried on the layer (fallbackRate) is used and the cell is flagged "*";
// with neither, null ("—", cannot be converted). Never an external or invented rate, never written back.
const layerValueIn = (amount: number, from: string, to: CurrencyCode, rate: number | null, fallback?: number | null): number | null =>
  convertForReporting(amount, from === "USD" ? "USD" : "CDF", to, rate, fallback ?? null).value; // the ONE reporting conversion (lib/rateResolution.ts): saved rate → Finance fallback → null
const viaFinance = (l: CostLayerIn, to: CurrencyCode): boolean => l.currency !== to && usableRate(l.exchangeRate) == null && usableRate(l.fallbackRate ?? null) != null;
const FINANCE_MARK = "*";
// A layer as its LANDED cost converts: at the rate saved with a set price when there is one (the purchase price itself keeps the purchase's rate).
const asLanded = <T extends CostLayerIn>(l: T): T => ({ ...l, exchangeRate: l.landedRate ?? l.exchangeRate });
const sameAmount = (a: number, b: number) => Math.round(a * 1e6) === Math.round(b * 1e6);
export function declarerPurchasePriceIn(r: UnitCostRowIn, currency: CurrencyCode): { text: string; unavailable: boolean } {
  const known = (r.layers ?? []).filter((l) => l.remaining > 0 && l.costKnown && l.unitCost != null);
  if (known.length === 0) return { text: "—", unavailable: false };
  const vals = known.map((l) => layerValueIn(l.unitCost as number, l.currency, currency, l.exchangeRate, l.fallbackRate));
  if (vals.some((v) => v == null)) return { text: "—", unavailable: true };
  const mark = known.some((l) => viaFinance(l, currency)) ? FINANCE_MARK : "";
  const lo = Math.min(...(vals as number[])), hi = Math.max(...(vals as number[]));
  return { text: (sameAmount(lo, hi) ? unitMoney(lo, currency) : `${unitMoney(lo, currency)} – ${unitMoney(hi, currency)}`) + mark, unavailable: false };
}
// The remaining stock's value in the selected currency from its layers: each batch exact in its own currency, another currency's batches at THEIR saved rate; null when any has none.
export function declarerLayersValueIn(r: UnitCostRowIn, currency: CurrencyCode): number | null {
  let total = 0;
  for (const l of (r.layers ?? []).filter((x) => x.remaining > 0 && x.costKnown).map(asLanded)) { const v = layerValueIn(l.valueRemaining ?? l.remaining * l.landedUnitCost, l.currency, currency, l.exchangeRate, l.fallbackRate); if (v == null) return null; total += v; }
  return total + 0;
}
// Declaration fee / transport per unit of the remaining batches, in the selected currency (same rules; "—" when none applies or a batch cannot be converted).
export function declarerExtraIn(r: UnitCostRowIn, field: "declarationFee" | "transportCost", currency: CurrencyCode): string {
  const known = (r.layers ?? []).filter((l) => l.remaining > 0 && l.costKnown);
  const vals = known.map((l) => layerValueIn(l[field] ?? 0, l.currency, currency, l.exchangeRate, l.fallbackRate));
  if (vals.some((v) => v == null)) return "—";
  const nums = vals as number[]; if (nums.length === 0 || Math.max(...nums) <= 0) return "—";
  const lo = Math.min(...nums), hi = Math.max(...nums);
  const mark = known.some((l) => viaFinance(l, currency)) ? FINANCE_MARK : "";
  return (sameAmount(lo, hi) ? unitMoney(lo, currency) : `${unitMoney(lo, currency)} – ${unitMoney(hi, currency)}`) + mark;
}
// ---- CURRENT REFERENCE PRICE (2026-11-19) ----
// What Set New Price sets for a declarer: the latest StockPriceChange (row.priceSet). Since 2026-12-03 it REPRICES the units on hand (lib/declarerFifo.ts) — it stays the "current price" while every unit on hand carries it; the recorded purchase
// facts never change. A price saved before that rule is a reference only (priceSet.applied === false). With no price set, the product's current figure is its landed unit cost — so the dialog, the table and the detail always agree.
export type ReferencePriceRow = UnitCostRowIn & { priceSet?: { unitCost: number; currency: string; exchangeRate?: number | null; fallbackRate?: number | null } | null };
export function declarerReferencePrice(r: Pick<ReferencePriceRow, "unitCost" | "currency" | "priceSet">): { unitCost: number; currency: "CDF" | "USD"; isSet: boolean } {
  const p = r.priceSet;
  if (p && Number.isFinite(p.unitCost) && p.unitCost > 0) return { unitCost: p.unitCost, currency: p.currency === "USD" ? "USD" : "CDF", isSet: true };
  return { unitCost: r.unitCost, currency: r.currency === "USD" ? "USD" : "CDF", isSet: false };
}
// The reference price in the selected display currency: its own currency exactly; the other currency at the rate saved with the price record, else the active Finance rate ("*"), else "—" (never invented).
export function declarerReferencePriceIn(r: ReferencePriceRow, currency: CurrencyCode): { text: string; isSet: boolean; unavailable: boolean } {
  const ref = declarerReferencePrice(r);
  if (ref.isSet) {
    const v = layerValueIn(ref.unitCost, ref.currency, currency, r.priceSet?.exchangeRate ?? null, r.priceSet?.fallbackRate ?? null);
    if (v == null) return { text: "—", isSet: true, unavailable: true };
    const fin = ref.currency !== currency && usableRate(r.priceSet?.exchangeRate ?? null) == null;
    return { text: unitMoney(v, currency) + (fin ? FINANCE_MARK : ""), isSet: true, unavailable: false };
  }
  const lc = declarerLandedCostIn(r, currency);
  return { text: lc.text, isSet: false, unavailable: lc.unavailable };
}
export function declarerLandedCostIn(r: UnitCostRowIn, currency: CurrencyCode): { text: string; note: string | null; unavailable: boolean } {
  const known = (r.layers ?? []).filter((l) => l.remaining > 0 && l.costKnown).map(asLanded);
  const unk = r.unknownCostQuantity ?? 0;
  const unkNote = unk > 0 ? `${fmt(unk)} unit${unk === 1 ? "" : "s"} with no cost source (counted, not valued)` : null;
  // No costed layer: the row's own single figure when it is a real cost; a 0 is an UNKNOWN cost (units with no cost source), never shown as a price (2026-11-18).
  if (known.length === 0) return { text: r.currency === currency && !r.mixedCurrency && r.unitCost > 0 ? unitMoney(r.unitCost, currency) : "—", note: unkNote, unavailable: false };
  const vals = known.map((l) => layerValueIn(l.landedUnitCost, l.currency, currency, l.exchangeRate, l.fallbackRate));
  if (vals.some((v) => v == null)) return { text: "—", note: ["no saved exchange rate on one of the batches and no active Finance rate — cannot be converted", unkNote].filter(Boolean).join(" · "), unavailable: true };
  const qty = known.reduce((a, l) => a + l.remaining, 0);
  const avg = known.reduce((a, l, i) => a + l.remaining * (vals[i] as number), 0) / qty;
  const differ = (vals as number[]).some((v) => !sameAmount(v, vals[0] as number));
  const converted = known.some((l) => l.currency !== currency); const fin = known.some((l) => viaFinance(l, currency));
  const note = [known.length > 1 && differ ? `${known.length} cost layers (FIFO)` : null, converted ? "converted at each batch's saved rate" : null, fin ? `${FINANCE_MARK} a batch with no saved rate is at the active Finance exchange rate (fallback)` : null, unkNote].filter(Boolean).join(" · ") || null;
  return { text: (differ ? `≈ ${unitMoney(avg, currency)}` : unitMoney(vals[0] as number, currency)) + (fin ? FINANCE_MARK : ""), note, unavailable: false };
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
      r.productName, r.category ?? "—", fmt(r.stockIn), fmt(r.stockOut), fmt(r.quantity), r.unit,
      declarerPurchasePriceIn(r, currency).text,
      (() => { const l = declarerLandedCostIn(r, currency); return l.note && /cost layers/.test(l.note) ? `${l.text} — ${l.note.split(" · ").filter((x) => /cost layers/.test(x)).join(" · ")}` : l.text; })(),
      declarerReferencePriceIn(r, currency).text,
      v.value == null ? "—" : money(v.value, currency),
      r.deficit ? "Deficit" : r.status,
    ];
  });
  body.push([`TOTAL — ${group.declarerName}`, "", fmt(rows.reduce((a, r) => a + r.stockIn, 0)), fmt(rows.reduce((a, r) => a + r.stockOut, 0)), fmt(totalQuantity), "", "", "", "", totalCell.text, ""]);

  const companyRateRows = rows.filter((r) => declarerRowValueIn(r, currency).basis === "company-rate").length;
  const missingRows = rows.filter((r) => declarerRowValueIn(r, currency).basis === "missing").length;
  const unitPriceUnavailable = rows.filter((r) => declarerPurchasePriceIn(r, currency).unavailable || declarerLandedCostIn(r, currency).unavailable).length;
  const refUnavailable = rows.filter((r) => declarerReferencePriceIn(r, currency).unavailable).length;
  const refViaFinance = rows.filter((r) => declarerReferencePriceIn(r, currency).text.endsWith("*")).length;
  const refUnset = rows.filter((r) => !declarerReferencePriceIn(r, currency).isSet).length;
  const unitPriceConverted = rows.some((r) => (r.layers ?? []).some((l) => l.remaining > 0 && l.currency !== currency));
  const notes = [
    ...(unitPriceConverted ? [`Purchase Unit Price and Landed Unit Cost are shown in ${currency}; batches bought in the other currency are converted at their own saved exchange rate`] : []),
    ...(unitPriceUnavailable > 0 ? [`${unitPriceUnavailable} product${unitPriceUnavailable === 1 ? "" : "s"} have a batch with no saved exchange rate — unit prices shown as —`] : []),
    "Current Reference Price = the latest Set New Price while it applies to all units on hand, otherwise the Landed Unit Cost. A price saved before 3 December 2026 is a reference only and is not applied to stock value. Purchase Unit Price keeps the recorded purchase figures",
    ...(refUnset > 0 ? [`${refUnset} product${refUnset === 1 ? "" : "s"} with no Set New Price record — Current Reference Price shows the Landed Unit Cost`] : []),
    ...(refViaFinance > 0 ? [`${refViaFinance} Current Reference Price${refViaFinance === 1 ? "" : "s"} marked * converted at the active Finance exchange rate (no saved rate)`] : []),
    ...(refUnavailable > 0 ? [`${refUnavailable} Current Reference Price${refUnavailable === 1 ? "" : "s"} cannot be converted to ${currency} (no saved or Finance rate) — shown as —`] : []),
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
    columns: ["Product", "Category", "Stock In", "Stock Out", "Balance", "Unit", `Purchase Unit Price (${currency})`, `Landed Unit Cost (${currency})`, `Current Reference Price (${currency})`, valueHeader, "Status"],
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
  const { total, unvalued, fallback } = centralTotal(rows, currency);
  const totalQuantity = rows.reduce((a, r) => a + r.available, 0);

  const priceFor = (r: CentralExportRow) => { const u = centralUnitPrice(r, currency); return u == null ? "—" : unitMoney(u, currency); };
  const unpriced = rows.filter((r) => r.available !== 0 && centralUnitPrice(r, currency) == null).length;
  const body: (string | number)[][] = rows.map((r) => {
    const value = centralLandedValue(r, currency);
    return [
      r.productName, r.category ?? "—", fmt(r.available), r.unit,
      // Price per Product in the SELECTED currency only (centralUnitPrice: never the catalogue base cost, never a mixed-currency figure; "—" when it cannot be expressed from saved rates).
      priceFor(r),
      value == null ? "—" : `${money(value, currency)}${centralFallback(r, currency) ? " ≈" : ""}`,
      r.status,
    ];
  });
  body.push(["TOTAL — Central Stock", "", fmt(totalQuantity), "", "", money(total, currency), ""]);

  const facts = [
    "Location: Central Stock", `Currency: ${currency}`, `Generated: ${generatedAt}`,
    `Products: ${rows.length}`, `Total quantity: ${fmt(totalQuantity)}`, `Total stock value: ${money(total, currency)}`,
    ...(single && rows[0] ? [`Product: ${rows[0].productName}`] : []),
    ...(filtered ? [`Filtered by: "${search}"`] : []),
    ...(fallback > 0 ? [`≈ ${fallback} product${fallback === 1 ? "" : "s"} valued at the active Finance exchange rate (Finance rate, fallback — no saved rate for part of the cost)`] : []),
    ...(unvalued > 0 ? [`${unvalued} product${unvalued === 1 ? "" : "s"} not valued in ${currency} (no saved exchange rate and no active Finance rate) — shown as — and not counted`] : []),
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
