// Shared cross-currency payment-settlement math — no "server-only" import, so both server code
// (lib/metrics.ts's balance calculations) and client components (payment forms' live previews)
// can import the exact same function and can never compute two different answers.
//
// Four settlement directions:
// - "none": amountCdf/amountUsd each settle their own currency's balance directly, unconverted —
//   the original, pre-2026-08-28 behavior, still exactly how every historical payment created
//   before the settlement feature existed behaves.
// - "usd_to_cdf" / "cdf_to_usd": the whole payment (both legs) settles exactly ONE currency,
//   never both — a legacy cross-currency SETTLEMENT (2026-08-28 feature; SupplierPayment's own
//   usdSettlesCdf/cdfSettlesUsd booleans, Branch Payment's single settlementDirection string).
// - "both" (2026-09-06): the current, only-user-facing payment model — both amountCdf and
//   amountUsd are genuinely REAL portions of the SAME one payment (not two representations of
//   each other), and EACH ALSO converts into the other currency via the shared rate, so the two
//   currencies' effects are independently summed: usd = amountUsd + amountCdf/rate, cdf =
//   amountCdf + amountUsd*rate. This is a superset that degrades correctly to a single-currency
//   dual effect the moment either amount is 0 (its own cross-conversion contributes 0), so ONE
//   formula handles "USD only" / "CDF only" / "USD + CDF" uniformly — no separate code path per
//   mode. Every NEW Branch/Supplier Payment uses this direction; existing historical payments
//   keep whatever direction they were actually created with, untouched.
export type SettlementDirection = "none" | "usd_to_cdf" | "cdf_to_usd" | "both";

// `rate` is always CDF per 1 USD (the app-wide convention — see ExchangeRate/CurrencyConversion).
export function applyCurrencySettlementDirection(
  amountCdf: number, amountUsd: number, direction: SettlementDirection, rate: number | null,
): { cdf: number; usd: number } {
  if (direction === "usd_to_cdf") return { cdf: amountCdf + amountUsd * (rate ?? 0), usd: 0 };
  if (direction === "cdf_to_usd") return { cdf: 0, usd: amountUsd + (rate && rate > 0 ? amountCdf / rate : 0) };
  if (direction === "both") {
    const hasRate = !!rate && rate > 0;
    return {
      cdf: amountCdf + (hasRate ? amountUsd * rate : 0),
      usd: amountUsd + (hasRate ? amountCdf / rate : 0),
    };
  }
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
