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

// THE canonical Branch Payment sign-direction rule (2026-09-20 correction — supersedes the
// 2026-09-17 rule this function used to implement, which added unconditionally, and the 2026-09-14
// "FINAL CORRECTION" before that, which subtracted unconditionally — this restores that subtract
// behavior as the deliberate, confirmed-correct final rule). A Branch Payment ALWAYS SUBTRACTS its
// effect from the current outstanding balance — there is NO sign-based branching:
//   newBalance = currentBalance - paymentEffect
// e.g. 15,000,000 - 1,000,000 = 14,000,000 (positive balance shrinks); -15,000,000 - 1,000,000 =
// -16,000,000 (negative balance gets MORE negative — a positive balance means Faraj owes the
// branch, so a Branch Payment increases what's owed on the negative side). Never clamped — this is
// a plain linear subtraction, same as every other balance fold in this app. This is the SAME
// direction getAvailableCash/getBranchPaymentsTotal/getCashLedger already treat a Branch Payment as
// (a cash inflow to Head Office, "never an outflow" — see getBranchPaymentsTotal's own comment) —
// that treatment doesn't read flowDirection at all, so this correction changes zero real cash-flow
// behavior, only the outstanding-balance fold. Existing rows created under an earlier, opposite
// rule are corrected by scripts/fix-branch-payment-flow-direction.ts (run manually, dry-run first —
// never auto-applied) — this function only controls NEW payments going forward.
//
// flowDirection is kept as a stored, per-payment FIXED FACT (same architecture as before — see
// BranchPayment.flowDirection's own schema comment for why a payment's sign must never be
// re-derived live from a running balance at fold/render time, which would make the branch's total
// depend on transaction order) — it's a CONSTANT ("us_to_branch", i.e. "subtract") for every
// payment going forward, since there is no conditional logic at all: every payment applies the
// same way regardless of the balance's sign. foldBranchGoodsBalance itself is untouched — it
// already reads flowDirection generically and applies the matching sign; historical rows keep
// whatever direction they were actually created with, never rewritten.
export type BranchPaymentFlowDirection = "branch_to_us" | "us_to_branch";

export function deriveBranchPaymentFlowDirection(): BranchPaymentFlowDirection {
  return "us_to_branch";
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

// Shared by Branch Payment and Supplier Payment (2026-09-06 "both" redesign — see
// applyCurrencySettlementDirection's own comment above): every new/edited payment on either
// surface uses the same "both" direction, so a rate is always required and the rule is identical
// regardless of which amount is CDF vs USD. Also reused by createLinkedBranchPaymentForReport
// (lib/branchDailyLink.ts) — the Daily Report wizard's own Branch Payment step must validate
// identically to the standalone Branch Payment form, never a second, parallel rule.
export function validateBothCurrencyPaymentAmounts(amount1: number, amount2: number, exchangeRate: number): string | null {
  if (!Number.isFinite(amount1) || !Number.isFinite(amount2)) return "Enter valid amounts.";
  if (amount1 < 0 || amount2 < 0) return "Amounts cannot be negative.";
  if (amount1 <= 0 && amount2 <= 0) return "Enter a USD amount, a CDF amount, or both — at least one must be greater than zero.";
  if (!Number.isFinite(exchangeRate) || exchangeRate <= 0) return "Enter the exchange rate.";
  return null;
}
