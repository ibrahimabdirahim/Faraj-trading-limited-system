// RECORD PURCHASE — switching the purchase currency re-expresses EVERY currency-denominated figure of the in-progress draft (2026-11-17).
// PURE: no database, no React. The rate is FC (CDF) per 1 USD; CDF → USD divides, USD → CDF multiplies (convertOneWay — the one conversion every form uses).
//
// WHY THIS EXISTS: the form re-expressed the typed Amount and each line's Unit Cost when the currency changed, but NOT the per-unit Declaration Fee. The "Declarer Total" at the bottom
// (Σ quantity × declaration fee, shown in the purchase currency) therefore kept the same NUMBER and only changed its currency label — "$1,000" became "1,000 FC". The declaration fee is stored
// per unit in the purchase's own currency (SupplierPurchaseLine.declarationFee), so it must move with the currency exactly like the unit cost. Transport has its OWN currency selector (its own
// obligation) and is expressed into the purchase currency by transactionInventoryValue at the purchase's rate, so it is deliberately not touched here.
//
// Only the live draft is ever changed: a saved purchase keeps its stored currency, rate and amounts forever. With no usable rate nothing is converted (there is no safe figure to convert by) —
// the caller keeps the typed values, as before. A blank / zero / non-numeric field is left exactly as typed.
import { convertOneWay } from "./currencySettlementMath";

export type DraftCurrency = "CDF" | "USD";
const parseDraftNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;

// One typed amount, re-expressed. Returns the original text when it is empty / zero / not convertible.
export function reexpressDraftAmount(value: string, from: DraftCurrency, rate: number | null): string {
  const n = parseDraftNum(value);
  if (n <= 0) return value;
  const converted = convertOneWay(n, from, rate);
  // 12 significant digits: removes binary-float noise (0.043478260869565216 → 0.0434782608696) with a fixed rule for every field, yet is exact enough that converting back returns the typed value.
  if (converted == null) return value; const r12 = Number(converted.toPrecision(12)); return Math.abs(r12) >= 1e-6 ? String(r12) : r12.toFixed(12); // never exponent notation — the form parses plain digits
}

export type PurchaseDraftAmounts = { amount: string; lines: { unitCost: string; declarationFee: string }[] };
export function reexpressPurchaseDraft<L extends { unitCost: string; declarationFee: string }>(draft: { amount: string; lines: L[] }, from: DraftCurrency, to: DraftCurrency, rate: number | null): { amount: string; lines: L[]; converted: boolean } {
  if (from === to || !(rate != null && rate > 0)) return { amount: draft.amount, lines: draft.lines, converted: false };
  const conv = (v: string) => reexpressDraftAmount(v, from, rate);
  return { amount: conv(draft.amount), lines: draft.lines.map((l) => ({ ...l, unitCost: conv(l.unitCost), declarationFee: conv(l.declarationFee) })), converted: true };
}
