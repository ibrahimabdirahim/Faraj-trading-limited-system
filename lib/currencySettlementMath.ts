// Shared cross-currency payment-settlement math — no "server-only" import, so both server code
// (lib/metrics.ts's balance calculations) and client components (payment forms' live previews)
// can import the exact same function and can never compute two different answers.
//
// A single payment settles exactly ONE currency's balance, never both at once — this is what
// makes double counting structurally impossible: the original amount and its converted amount
// are two representations of the same transaction, and only one ever reaches the balance fold.
// Mirrors SupplierPayment's proven usdSettlesCdf/exchangeRate pattern, generalized to a 3-state
// direction so Branch Payment can also settle CDF -> USD (Supplier Payment only ever needed
// USD -> CDF).
export type SettlementDirection = "none" | "usd_to_cdf" | "cdf_to_usd";

// `rate` is always CDF per 1 USD (the app-wide convention — see ExchangeRate/CurrencyConversion).
export function applyCurrencySettlementDirection(
  amountCdf: number, amountUsd: number, direction: SettlementDirection, rate: number | null,
): { cdf: number; usd: number } {
  if (direction === "usd_to_cdf") return { cdf: amountCdf + amountUsd * (rate ?? 0), usd: 0 };
  if (direction === "cdf_to_usd") return { cdf: 0, usd: amountUsd + (rate && rate > 0 ? amountCdf / rate : 0) };
  return { cdf: amountCdf, usd: amountUsd };
}

// One-way "what is this single-currency amount worth in the other currency" — for record types
// that hold ONE currency amount (Stock Adjustment, Branch Goods Dispatch, Supplier Purchase,
// Declaration), unlike Branch/Supplier Payment's own cross-currency SETTLEMENT scenario above
// (a payment reconciling an existing balance). This is purely informational/display — it never
// feeds a balance fold — so it calls the exact same conversion arithmetic
// (applyCurrencySettlementDirection) instead of a second formula, treating the single amount as
// one side of a would-be settlement and reading back the other side.
export function convertOneWay(amount: number, currency: "CDF" | "USD", rate: number | null): number | null {
  if (!rate || rate <= 0 || !Number.isFinite(amount) || amount === 0) return null;
  return currency === "CDF"
    ? applyCurrencySettlementDirection(amount, 0, "cdf_to_usd", rate).usd
    : applyCurrencySettlementDirection(0, amount, "usd_to_cdf", rate).cdf;
}
