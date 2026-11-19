// THE typed REPORTING conversion (2026-11-19 "System-wide Finance exchange-rate fallback"). PURE and client-safe: no database, no server-only — screens, exports, scripts and tests all share it.
// (lib/rateResolution.ts re-exports everything here and adds the database read of the active Finance rate.)
import { convertOneWay } from "./currencySettlementMath";

// A usable rate: a finite number greater than zero. Anything else (0, negative, NaN, Infinity, "", null, text) is "no rate".
export function validRate(n: unknown): number | null {
  if (n === null || n === undefined || n === "") return null;
  const x = typeof n === "number" ? n : Number(n);
  return Number.isFinite(x) && x > 0 ? x : null;
}

// ONE pure function every valuation / exposure / export uses to express an amount in the other currency. A reporting conversion only — it never touches an account balance, a saved rate, a FIFO layer or a record.
//   1. SAVED_RATE        — the amount's OWN saved historical rate (valid: finite, > 0) → historical conversion, no marker
//   2. FINANCE_FALLBACK  — no valid saved rate → the active Finance → Exchange Rate → ESTIMATED conversion, marked "≈"
//   3. UNAVAILABLE       — neither → NOT CONVERTED: value null (never 0, never invented); callers exclude it from converted totals and warn
//   SAME_CURRENCY        — no conversion needed: the original amount, exact, never passed through any rate (so nothing can be converted twice)
// Rate definition: CDF per 1 USD. The original amount and currency are always returned alongside, for traceability.
export type RateBasis = "SAVED_RATE" | "FINANCE_FALLBACK" | "UNAVAILABLE" | "SAME_CURRENCY";
export type ReportingConversion = {
  originalAmount: number; originalCurrency: "CDF" | "USD"; targetCurrency: "CDF" | "USD";
  value: number | null; basis: RateBasis; rate: number | null;
  estimated: boolean;      // FINANCE_FALLBACK → show "≈"
  notConverted: boolean;   // UNAVAILABLE → show "NOT CONVERTED", exclude from converted totals
};
export const ESTIMATE_MARK = "≈";
export const NOT_CONVERTED_LABEL = "NOT CONVERTED";
export const FALLBACK_NOTE = "≈ = estimated: the active Finance exchange rate was used because no saved historical rate exists for this amount.";
export const NOT_CONVERTED_NOTE = "NOT CONVERTED = neither a saved rate nor an active Finance rate exists; the amount stays in its original currency and is excluded from converted totals.";
export const RATE_BASIS_LABEL: Record<RateBasis, string> = { SAVED_RATE: "Saved transaction rate", FINANCE_FALLBACK: "Active Finance rate (estimated ≈)", UNAVAILABLE: NOT_CONVERTED_LABEL, SAME_CURRENCY: "Same currency" };

export function convertForReporting(amount: number, from: "CDF" | "USD", to: "CDF" | "USD", savedRate: unknown, financeRate: unknown): ReportingConversion {
  const base = { originalAmount: amount, originalCurrency: from, targetCurrency: to };
  if (from === to) return { ...base, value: amount + 0, basis: "SAME_CURRENCY", rate: null, estimated: false, notConverted: false };
  if (amount === 0 || !Number.isFinite(amount)) return { ...base, value: Number.isFinite(amount) ? 0 : null, basis: Number.isFinite(amount) ? "SAVED_RATE" : "UNAVAILABLE", rate: null, estimated: false, notConverted: !Number.isFinite(amount) };
  const saved = validRate(savedRate);
  if (saved) return { ...base, value: convertOneWay(amount, from, saved), basis: "SAVED_RATE", rate: saved, estimated: false, notConverted: false };
  const fin = validRate(financeRate);
  if (fin) return { ...base, value: convertOneWay(amount, from, fin), basis: "FINANCE_FALLBACK", rate: fin, estimated: true, notConverted: false };
  return { ...base, value: null, basis: "UNAVAILABLE", rate: null, estimated: false, notConverted: true };
}
// Sum a set of conversions for a management total: converted amounts add up, NOT CONVERTED ones are EXCLUDED and counted, estimated ones are counted so the total can carry "≈".
export function sumConversions(items: ReportingConversion[]): { total: number; estimatedCount: number; notConvertedCount: number; notConverted: { amount: number; currency: "CDF" | "USD" }[] } {
  let total = 0, estimatedCount = 0; const notConverted: { amount: number; currency: "CDF" | "USD" }[] = [];
  for (const c of items) { if (c.value == null) { notConverted.push({ amount: c.originalAmount, currency: c.originalCurrency }); continue; } total += c.value; if (c.estimated) estimatedCount++; }
  return { total: total + 0, estimatedCount, notConvertedCount: notConverted.length, notConverted };
}
