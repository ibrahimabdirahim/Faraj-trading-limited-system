import { branchPaymentAccountSign } from "./accountSigns";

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

// THE canonical Branch Payment direction rule (2026-09-21 "fix Branch & Customer outstanding
// balance direction"). The business rule, stated in OUTSTANDING terms (the amount the branch still
// owes), is:
//   new outstanding = previous outstanding + goods dispatched − payments
// A branch's balance is stored SIGNED — NEGATIVE = the branch owes (see foldBranchGoodsBalance,
// lib/metrics.ts) — so "a payment reduces what is owed" means the payment is ADDED to the signed
// balance, moving it toward zero: −12,000,000 + 3,000,000 = −9,000,000, i.e. 12,000,000 owed
// becomes 9,000,000 owed. A payment larger than the debt simply crosses zero into a credit —
// never clamped, same as every other fold in this app.
//
// History, because this has flipped before and must not flip again by misreading a sign: the
// 2026-09-20 rule ("a Branch Payment always SUBTRACTS") was the same business intent — payments
// reduce the outstanding amount — but it was applied to the SIGNED balance, where subtracting makes
// a negative balance MORE negative, i.e. every payment INCREASED the debt (12,000,000 owed became
// 15,000,000). The rule is about the amount owed, never about the raw sign.
//
// Cash flow is unaffected: getAvailableCash/getBranchPaymentsTotal/getCashLedger treat every Branch
// Payment as a cash inflow and never read flowDirection.
//
// flowDirection stays a stored, per-payment FIXED FACT (see BranchPayment.flowDirection's own
// schema comment for why a payment's sign must never be re-derived from a running balance at
// fold/render time) and foldBranchGoodsBalance still honours whatever each row stores — a short
// era of rows carries a genuine, staff-chosen "us_to_branch" (see
// scripts/fix-branch-payment-flow-direction.ts's own Era B). This function only sets the constant
// for NEW and EDITED payments. Rows written mechanically as "us_to_branch" under the 2026-09-20
// rule are corrected by that same script (dry run by default, never auto-applied).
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
  const sign = branchPaymentAccountSign(flowDirection);
  return { afterCdf: beforeCdf + sign * applied.cdf, afterUsd: beforeUsd + sign * applied.usd, flowDirection };
}

// THE canonical "what will this Give Cash do" calculation (2026-09-21) — the mirror image of
// computeBranchPaymentEffect, shared by the Give Cash form's preview and (through the identical
// "both" conversion + subtraction) foldBranchGoodsBalance's own cashGiven term, so the preview and
// the saved balance can never disagree. Faraj hands cash TO the branch, so the branch owes MORE:
// the effect is SUBTRACTED from the signed balance (negative = owes) — −10,000,000 − 2,000,000 =
// −12,000,000, i.e. 10,000,000 owed becomes 12,000,000 owed. Never clamped, no sign branching.
export function computeBranchCashGivenEffect(
  beforeCdf: number, beforeUsd: number, amountCdf: number, amountUsd: number, exchangeRate: number | null,
): { afterCdf: number; afterUsd: number } {
  const applied = applyCurrencySettlementDirection(amountCdf, amountUsd, "both", exchangeRate);
  return { afterCdf: beforeCdf - applied.cdf, afterUsd: beforeUsd - applied.usd };
}

// A Goods Settlement's real native amounts. A row recorded before amountCdf/amountUsd existed
// carries 0 in both and only totalValue/currency — it falls back to those, exactly as the balance
// folds do (settleGoodsSettlements / foldBranchGoodsBalance, lib/metrics.ts), so a statement or a
// transaction history can never drop a historical settlement the balance itself counts.
export function goodsSettlementNativeAmounts(s: { amountCdf: number; amountUsd: number; currency?: string | null; totalValue?: number | null }): { amountCdf: number; amountUsd: number } {
  if (s.amountCdf !== 0 || s.amountUsd !== 0) return { amountCdf: s.amountCdf, amountUsd: s.amountUsd };
  return { amountCdf: s.currency === "CDF" ? (s.totalValue ?? 0) : 0, amountUsd: s.currency === "USD" ? (s.totalValue ?? 0) : 0 };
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
