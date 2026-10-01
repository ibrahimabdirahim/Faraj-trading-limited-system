import { branchPaymentAccountSign, branchGiveCashAccountSign, branchGoodsSettlementAccountSign, branchGoodsDispatchAccountSign, branchTransferOutAccountSign, branchTransferInAccountSign, customerSaleAccountSign, customerPaymentAccountSign, branchExpenseAccountSign } from "./accountSigns";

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

// What applyCurrencySettlementDirection could NOT carry across (2026-10-01 "General Report
// accounting accuracy"): the CDF amount of a row that has no counterpart in its USD effect, and
// the USD amount that has no counterpart in its CDF effect. Reported — never estimated — so a
// USD-only figure can say exactly how much CDF it leaves out and why, instead of silently
// printing a smaller number. Same direction rules, same "no rate = no conversion", no new formula:
//   none        — each currency stays its own: the CDF amount is absent from USD and vice versa.
//   both        — with a rate everything crosses (nothing left out); without one, nothing does.
//   usd_to_cdf  — the whole effect lands in CDF (usd = 0): all of it is absent from USD.
//   cdf_to_usd  — the whole effect lands in USD: nothing CDF-side; a rate-less row drops its CDF
//                 amount entirely (it is in neither figure), so that amount is reported too.
export function unconvertedAfterSettlement(
  amountCdf: number, amountUsd: number, direction: SettlementDirection, rate: number | null,
): { cdfNotInUsd: number; usdNotInCdf: number } {
  const hasRate = !!rate && rate > 0;
  if (direction === "usd_to_cdf") return { cdfNotInUsd: amountCdf + amountUsd * (rate ?? 0), usdNotInCdf: 0 };
  if (direction === "cdf_to_usd") return { cdfNotInUsd: hasRate ? 0 : amountCdf, usdNotInCdf: 0 };
  if (direction === "both") return hasRate ? { cdfNotInUsd: 0, usdNotInCdf: 0 } : { cdfNotInUsd: amountCdf, usdNotInCdf: amountUsd };
  return { cdfNotInUsd: amountCdf, usdNotInCdf: amountUsd };
}

// Signed (account-convention) sum of the above over a fold's rows — `sign` is the same account
// sign the fold applies to that row's converted effect, so the result is exactly the part of
// balanceCdf (resp. balanceUsd) that has no representation in balanceUsd (resp. balanceCdf).
export function sumUnconverted(rows: { amountCdf: number; amountUsd: number; direction: SettlementDirection; rate: number | null; sign: 1 | -1 }[]): { cdf: number; usd: number } {
  let cdf = 0, usd = 0;
  for (const r of rows) {
    const u = unconvertedAfterSettlement(r.amountCdf, r.amountUsd, r.direction, r.rate);
    cdf += r.sign * u.cdfNotInUsd; usd += r.sign * u.usdNotInCdf;
  }
  return { cdf, usd };
}

// The stored on-disk settlement direction of a Supplier/Declarer/Customer payment row — both
// booleans = "both" (every payment since 2026-09-06), one = a legacy single-direction settlement,
// neither = a plain unconverted payment. ONE mapping for every fold and every row builder.
export function paymentSettlementDirection(p: { usdSettlesCdf: boolean; cdfSettlesUsd: boolean }): SettlementDirection {
  return p.usdSettlesCdf && p.cdfSettlesUsd ? "both" : p.usdSettlesCdf ? "usd_to_cdf" : p.cdfSettlesUsd ? "cdf_to_usd" : "none";
}

// THE canonical Branch Payment direction rule. The business rule, in OUTSTANDING terms (the amount
// the branch still owes), is:
//   new outstanding = previous outstanding + goods dispatched + cash given − payments − settlements
// Since 2026-09-21 (authoritative) the Branch account IS that outstanding figure — POSITIVE = the
// branch owes Faraj (see lib/accountSigns.ts) — so a payment is simply SUBTRACTED:
// +274,800 − 100,000 = +174,800 still owed. A payment larger than the debt crosses zero into a
// negative balance (Faraj owes the branch) — never clamped, same as every other fold in this app.
//
// History, because this has flipped before: until 2026-09-21 the account was stored-signed the
// other way (negative = owes) and a payment was ADDED to it; the 2026-09-20 "always subtract" rule
// applied to THAT representation made every payment increase the debt. The rule was always about
// the amount owed; the account now states it directly.
//
// Cash flow is unaffected: getAvailableCash/getBranchPaymentsTotal/getCashLedger treat every Branch
// Payment as a cash inflow and never read flowDirection.
//
// flowDirection stays a stored, per-payment FIXED FACT (see BranchPayment.flowDirection's own
// schema comment for why a payment's sign must never be re-derived from a running balance at
// fold/render time) and foldBranchGoodsBalance still honours whatever each row stores — a short
// era of rows carries a genuine, staff-chosen "us_to_branch" (see
// scripts/fix-branch-payment-flow-direction.ts's own Era B). This function only sets the constant
// for NEW and EDITED payments. Rows written mechanically as "us_to_branch" are corrected by that
// same script (dry run by default, never auto-applied).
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

// THE canonical "what will this Give Cash do" calculation — shared by the Give Cash form's preview
// and (through the identical "both" conversion + the same branchGiveCashAccountSign)
// foldBranchGoodsBalance's own cashGiven term, so the preview and the saved balance can never
// disagree. Faraj hands cash TO the branch, so the branch owes MORE: +274,800 + 100,000 =
// +374,800. Never clamped, no sign branching.
// Branch Expense (2026-09-27) — an expense Faraj paid on a branch's behalf. ONE amount in ONE
// currency (CompanyExpense.amount/currency — one amount in one currency; it has no cash effect), applied to the
// branch's balance in its own currency PLUS its equivalent in the other at the expense's own
// stored rate — the SAME "both" conversion a Goods Dispatch's single-currency totalValue gets in
// foldBranchGoodsBalance. INCREASES what the branch owes (branchExpenseAccountSign). The form's
// projected balance and getCompanyExpenseBalanceContext (app/actions.ts) both call this, so the
// preview can never disagree with the fold.
export function computeBranchExpenseEffect(
  beforeCdf: number, beforeUsd: number, amount: number, currency: "CDF" | "USD", exchangeRate: number | null,
): { afterCdf: number; afterUsd: number; appliedCdf: number; appliedUsd: number } {
  const applied = applyCurrencySettlementDirection(currency === "CDF" ? amount : 0, currency === "USD" ? amount : 0, "both", exchangeRate);
  const sign = branchExpenseAccountSign();
  return { afterCdf: beforeCdf + sign * applied.cdf, afterUsd: beforeUsd + sign * applied.usd, appliedCdf: applied.cdf, appliedUsd: applied.usd };
}

export function computeBranchCashGivenEffect(
  beforeCdf: number, beforeUsd: number, amountCdf: number, amountUsd: number, exchangeRate: number | null,
): { afterCdf: number; afterUsd: number } {
  const applied = applyCurrencySettlementDirection(amountCdf, amountUsd, "both", exchangeRate);
  const sign = branchGiveCashAccountSign();
  return { afterCdf: beforeCdf + sign * applied.cdf, afterUsd: beforeUsd + sign * applied.usd };
}

// The remaining account effects, each through the same "both" conversion at the record's OWN rate
// and the sign from lib/accountSigns.ts — the forms' "balance after" previews and the server's
// before/after contexts all call these, so none of them re-types a `+`/`−`.
function applyEffect(before: { cdf: number; usd: number }, sign: 1 | -1, applied: { cdf: number; usd: number }): { afterCdf: number; afterUsd: number } {
  return { afterCdf: before.cdf + sign * applied.cdf, afterUsd: before.usd + sign * applied.usd };
}
// Goods Dispatched: +. `applied` is the dispatch's already-converted effect (native + equivalent).
export function computeBranchDispatchEffect(beforeCdf: number, beforeUsd: number, applied: { cdf: number; usd: number }) {
  return applyEffect({ cdf: beforeCdf, usd: beforeUsd }, branchGoodsDispatchAccountSign(), applied);
}
// Branch Goods Settlement: − (it reduces what the branch owes, like a payment).
export function computeBranchGoodsSettlementEffect(beforeCdf: number, beforeUsd: number, amountCdf: number, amountUsd: number, exchangeRate: number | null) {
  return applyEffect({ cdf: beforeCdf, usd: beforeUsd }, branchGoodsSettlementAccountSign(), applyCurrencySettlementDirection(amountCdf, amountUsd, "both", exchangeRate));
}
// Branch-to-Branch Payment (2026-09-23): ONE amount, applied to BOTH branches through the same
// "both" conversion at the transfer's own rate — FROM side −, TO side + (lib/accountSigns.ts).
// THE calculation the form's live preview, the server's before/after context and
// foldBranchGoodsBalance's transfersOut/transfersIn terms all share, so none can disagree.
export function computeBranchToBranchEffect(
  from: { cdf: number; usd: number }, to: { cdf: number; usd: number },
  amountCdf: number, amountUsd: number, exchangeRate: number | null,
): { applied: { cdf: number; usd: number }; fromAfterCdf: number; fromAfterUsd: number; toAfterCdf: number; toAfterUsd: number } {
  const applied = applyCurrencySettlementDirection(amountCdf, amountUsd, "both", exchangeRate);
  const fromAfter = applyEffect(from, branchTransferOutAccountSign(), applied);
  const toAfter = applyEffect(to, branchTransferInAccountSign(), applied);
  return { applied, fromAfterCdf: fromAfter.afterCdf, fromAfterUsd: fromAfter.afterUsd, toAfterCdf: toAfter.afterCdf, toAfterUsd: toAfter.afterUsd };
}
// Customer Sale: +.   Customer Payment: −.
export function computeCustomerSaleEffect(beforeCdf: number, beforeUsd: number, applied: { cdf: number; usd: number }) {
  return applyEffect({ cdf: beforeCdf, usd: beforeUsd }, customerSaleAccountSign(), applied);
}
export function computeCustomerPaymentEffect(beforeCdf: number, beforeUsd: number, applied: { cdf: number; usd: number }) {
  return applyEffect({ cdf: beforeCdf, usd: beforeUsd }, customerPaymentAccountSign(), applied);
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
