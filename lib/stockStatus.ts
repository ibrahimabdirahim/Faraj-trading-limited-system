// Shared Low Stock / Out of Stock / Normal rule (2026-09-07) — no "server-only" import, so both
// server code (lib/distribution.ts's getProductStockLevels/getProductStockStats) and client
// components (ProductDetailModal's live status row, LowStockCard's list) can import the exact
// same function and can never compute two different answers, mirroring lib/calc.ts and
// lib/currencySettlementMath.ts's own established pattern for shared pure math.
//
// A product with minimumStock <= 0 has no reorder threshold defined at all (the schema's own
// default, and every pre-existing product's implicit value) and is NEVER flagged, regardless of
// how low its actual Central Stock is — a deliberate exception to the literal
// "centralStock <= minimumStock" rule, so a product nobody has ever set a threshold for doesn't
// spuriously appear as needing a reorder. Central Stock at or below zero (with a real threshold
// set) is "Out of Stock" rather than merely "Low Stock" — a more specific label for the same
// underlying condition, never a separate calculation.
export type StockStatus = "Normal" | "Low Stock" | "Out of Stock";

export function computeStockStatus(centralStock: number, minimumStock: number): StockStatus {
  if (minimumStock <= 0) return "Normal";
  if (centralStock <= 0) return "Out of Stock";
  if (centralStock <= minimumStock) return "Low Stock";
  return "Normal";
}
