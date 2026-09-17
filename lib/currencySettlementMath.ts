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

// THE canonical Branch Payment sign-direction rule (2026-09-17 correction — supersedes the
// 2026-09-14 "FINAL CORRECTION" this same function used to implement, which had it backwards). A
// Branch Payment is a branch remitting cash it collected TO Head Office — a real inflow that must
// REDUCE what the branch owes, unconditionally, regardless of the balance's own sign:
//   balanceAfter = outstanding + amount
// (An outstanding of -10,000 with a 5,000 payment becomes -5,000, not -15,000; a positive
// outstanding of 10,000 becomes 15,000 — either way, the payment moves the balance in the
// branch's favor.) This is the SAME direction getAvailableCash/getBranchPaymentsTotal/
// getCashLedger already treat a Branch Payment as (a debt-reducing cash inflow to Head Office,
// "never an outflow" — see getBranchPaymentsTotal's own comment) — the 2026-09-14 rule had this
// file's own Branch Goods Outstanding Balance formula disagreeing with that, deepening debt
// instead of reducing it. Existing rows created under the wrong 2026-09-14 rule are corrected by
// scripts/fix-branch-payment-flow-direction.ts (run manually, dry-run first — never auto-applied)
// — this function only controls NEW payments going forward.
//
// flowDirection is kept as a stored, per-payment FIXED FACT (same architecture as before — see
// BranchPayment.flowDirection's own schema comment for why a payment's sign must never be
// re-derived live from a running balance at fold/render time, which would make the branch's total
// depend on transaction order) — it's a CONSTANT ("branch_to_us", i.e. "add") for every payment
// going forward, since there is no longer any conditional logic at all: every payment applies the
// same way regardless of the balance's sign. foldBranchGoodsBalance itself is untouched — it
// already reads flowDirection generically and applies the matching sign.
export type BranchPaymentFlowDirection = "branch_to_us" | "us_to_branch";

export function deriveBranchPaymentFlowDirection(): BranchPaymentFlowDirection {
  return "branch_to_us";
}

// THE canonical "what will this payment do" calculation — the ONE function the Create/Edit form's
// live preview, createBranchPayment/updateBranchPayment's own persisted flowDirection, and (via
// deriveBranchPaymentFlowDirection sharing the same sign rule) the Payment Detail view's before/
// after all trace back to, so none of them can ever disagree. No "server-only" import (like
// applyCurrencySettlementDirection above), so a "use client" form can import this directly instead
// of re-implementing the sign logic against a value fetched from the server.
export function computeBranchPaymentEffect(
  beforeCdf: number, beforeUsd: number, amountCdf: number, amountUsd: number, exchangeRate: number | null,
): { afterCdf: number; afterUsd: number; flowDirection: BranchPaymentFlowDirection } {
  const flowDirection = deriveBranchPaymentFlowDirection();
  const applied = applyCurrencySettlementDirection(amountCdf, amountUsd, "both", exchangeRate);
  const sign = flowDirection === "us_to_branch" ? -1 : 1;
  return { afterCdf: beforeCdf + sign * applied.cdf, afterUsd: beforeUsd + sign * applied.usd, flowDirection };
}

// One-way "what is this single-currency amount worth in the other currency" — for record types
// that hold ONE currency amount (Stock Adjustment, Branch Goods Dispatch, Supplier Purchase),
// unlike Branch/Supplier Payment's own cross-currency SETTLEMENT scenario above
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
