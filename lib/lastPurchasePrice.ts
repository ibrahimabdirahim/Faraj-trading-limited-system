// LAST PURCHASE PRICE for stock adjustments (2026-11-28, owner decision) — PURE, client-safe.
// An adjustment carries a quantity, not a price. Where a screen would show no price, it uses the product's most recent VALID purchase line (not voided, unit price > 0)
// dated on or before the adjustment. Read-only derivation: nothing is written, no purchase or cost layer is changed. No such purchase → null (shown as no purchase price;
// never zero, never invented).
export type PurchasePricePoint = { productId: string; declarerId: string | null; date: Date; createdAt: Date; unitCost: number; currency: string; exchangeRate: number | null };

// `preferDeclarerId`: that declarer's own latest purchase when there is one, else the company's latest.
export function lastPurchasePrice<T extends PurchasePricePoint>(points: readonly T[], productId: string, onOrBefore: Date, preferDeclarerId?: string): T | null {
  const newer = (a: T, b: T) => a.date.getTime() - b.date.getTime() || a.createdAt.getTime() - b.createdAt.getTime();
  const valid = points.filter((p) => p.productId === productId && p.unitCost > 0 && p.date.getTime() <= onOrBefore.getTime());
  const own = preferDeclarerId ? valid.filter((p) => p.declarerId === preferDeclarerId) : [];
  const pool = own.length ? own : valid;
  return pool.reduce<T | null>((best, p) => (!best || newer(p, best) > 0 ? p : best), null);
}
