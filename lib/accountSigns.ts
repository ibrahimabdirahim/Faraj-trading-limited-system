// THE canonical account-movement signs (2026-09-21 — authoritative). Every balance fold, statement
// builder, report, form preview, detail view, pop-up ledger and the reconciliation read the sign
// from HERE — never a second hard-coded `+`/`−` for an account movement.
//
//   CUSTOMER and BRANCH — POSITIVE = the entity OWES Faraj, NEGATIVE = Faraj owes the entity:
//     Customer:  Sale +                 Customer Payment −
//     Branch:    Goods Dispatched +     Give Cash +     Expense +     Branch Payment −     Goods Settlement −
//     e.g. 0 + 274,800 dispatched − 100,000 paid = +174,800 still owed by the branch.
//
//   SUPPLIER — unchanged, its own convention — NEGATIVE = Faraj owes the supplier:
//     Purchase −     Payment +     Receive Cash −     Goods Settlement +
//
// These are ACCOUNT-BALANCE signs only. Cash-flow direction is a separate concept decided in
// lib/metrics.ts (getAvailableCash / getCashLedger) and never reads this file: a Branch Payment is
// account − but cash IN; Give Cash is account + but cash OUT; a Supplier Receive Cash is account −
// but cash IN.
//
// No "server-only" import, so "use client" forms, tables and standalone scripts can import this.

// ---------------------------------------------------------------- Supplier (unchanged)
export const SUPPLIER_RECEIVE_CASH = "receive_cash";

export function isSupplierReceiveCash(kind: string | null | undefined): boolean {
  return kind === SUPPLIER_RECEIVE_CASH;
}

// Purchase = NEGATIVE (Faraj owes the supplier more); Goods Settlement = POSITIVE.
export function supplierPurchaseAccountSign(): 1 | -1 {
  return -1;
}
export function supplierGoodsSettlementAccountSign(): 1 | -1 {
  return 1;
}

// Supplier account (negative = Faraj owes the supplier): Payment = POSITIVE, Receive Cash =
// NEGATIVE — −1,000,000 + Payment 2,000,000 = +1,000,000; −1,000,000 + Receive Cash 2,000,000 =
// −3,000,000. Never clamped.
export function supplierPaymentAccountSign(kind: string | null | undefined): 1 | -1 {
  return isSupplierReceiveCash(kind) ? -1 : 1;
}

// ---------------------------------------------------------------- Customer
export function customerSaleAccountSign(): 1 | -1 {
  return 1;
}
export function customerPaymentAccountSign(): 1 | -1 {
  return -1;
}

// ---------------------------------------------------------------- Branch
export function branchGoodsDispatchAccountSign(): 1 | -1 {
  return 1;
}
export function branchGiveCashAccountSign(): 1 | -1 {
  return 1;
}
// Expense recorded against a branch (2026-09-27, CompanyExpense.affectsBranchBalance) — Faraj paid
// it on the branch's behalf, so the branch owes Faraj MORE: POSITIVE, the same direction as Give
// Cash. e.g. 1,000,000 owed + 250,000 expense = 1,250,000. Never clamped.
export function branchExpenseAccountSign(): 1 | -1 {
  return 1;
}
export function branchGoodsSettlementAccountSign(): 1 | -1 {
  return -1;
}
// Branch-to-Branch Payment (2026-09-23) — ONE transaction, two sides: the FROM branch has handed
// value over, so what it owes goes DOWN (−, like a payment); the TO branch has received it, so
// what it owes goes UP (+, like goods dispatched). 11,000,000 − 2,850,000 = 8,150,000 from;
// −2,500,000 + 2,850,000 = 350,000 to. Never clamped.
export function branchTransferOutAccountSign(): 1 | -1 {
  return -1;
}
export function branchTransferInAccountSign(): 1 | -1 {
  return 1;
}
// A Branch Payment REDUCES what the branch owes: NEGATIVE. Every new and edited payment stores
// "branch_to_us" (deriveBranchPaymentFlowDirection, currencySettlementMath). A stored
// "us_to_branch" is a per-row historical fact (see BranchPayment.flowDirection's schema comment and
// scripts/fix-branch-payment-flow-direction.ts) and is the only case that INCREASES what is owed.
export function branchPaymentAccountSign(flowDirection: string | null | undefined): 1 | -1 {
  return flowDirection === "us_to_branch" ? 1 : -1;
}

// ---------------------------------------------------------------- Stored opening balances
// CustomerOpeningBalance / BranchGoodsOpeningBalance ROWS were always written with
// "negative = the entity owes Faraj" (the Branch form's "owes" toggle wrote −amount; the Customer
// form documented a typed "−" for a customer who owes). Those rows are never rewritten. This is
// the ONE place that translates a stored opening amount into the account convention above, and an
// account-convention amount back into what is stored — it is its own inverse (±1), applied inside
// the canonical folds and the two opening-balance save actions, never at display time.
export function storedOpeningBalanceSign(): 1 | -1 {
  return -1;
}

// MIGRATION-SAFETY (2026-09-22): each opening-balance row says which convention ITS amounts are
// stored in (the `convention` column — see schema.prisma). A "business" row is already the
// business value (+X = owes Faraj) and is used AS-IS; only a "legacy" row (or a caller that has
// no marker at all) goes through the legacy translation above. Every new or re-saved row is
// written "business"; scripts/migrate-account-balance-convention.ts converts reviewed legacy rows
// value-and-marker in ONE update, so a row can never be translated twice. TEMPORARY: when no
// legacy row remains, this function, storedOpeningBalanceSign and the column are all removed and
// the folds use the database opening directly.
export const OPENING_CONVENTION_BUSINESS = "business";
export const OPENING_CONVENTION_LEGACY = "legacy";
export function openingBalanceSign(convention: string | null | undefined): 1 | -1 {
  return convention === OPENING_CONVENTION_BUSINESS ? 1 : storedOpeningBalanceSign();
}
