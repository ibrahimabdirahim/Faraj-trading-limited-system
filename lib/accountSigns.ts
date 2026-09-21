// THE canonical account-movement signs for stored payment rows whose direction depends on a field
// of the row itself (2026-09-21). Every balance fold, statement, report, form preview, detail
// view and table reads the sign from HERE — never a second hard-coded `? -1 : 1`.
//
// These are ACCOUNT-BALANCE signs only. Cash-flow direction is separate and is decided in
// lib/metrics.ts (getAvailableCash / getCashLedger): a Supplier Payment is cash OUT, a Supplier
// Receive Cash is cash IN, a Branch Payment is cash IN — whatever sign they carry here.
//
// No "server-only" import, so "use client" forms and tables can import this directly.

export const SUPPLIER_RECEIVE_CASH = "receive_cash";

export function isSupplierReceiveCash(kind: string | null | undefined): boolean {
  return kind === SUPPLIER_RECEIVE_CASH;
}

// Supplier account (negative = Faraj owes the supplier): Payment = POSITIVE, Receive Cash =
// NEGATIVE — −1,000,000 + Payment 2,000,000 = +1,000,000; −1,000,000 + Receive Cash 2,000,000 =
// −3,000,000. Never clamped.
export function supplierPaymentAccountSign(kind: string | null | undefined): 1 | -1 {
  return isSupplierReceiveCash(kind) ? -1 : 1;
}

// Branch account (negative = the branch owes Faraj): a Branch Payment is POSITIVE. Every new and
// edited payment stores "branch_to_us" (deriveBranchPaymentFlowDirection, currencySettlementMath).
// A stored "us_to_branch" is a per-row historical fact (see BranchPayment.flowDirection's schema
// comment and scripts/fix-branch-payment-flow-direction.ts) and is the only case that is negative.
export function branchPaymentAccountSign(flowDirection: string | null | undefined): 1 | -1 {
  return flowDirection === "us_to_branch" ? -1 : 1;
}
