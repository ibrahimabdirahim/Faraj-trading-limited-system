// HOW A SAVED PAYMENT MOVES MONEY (2026-11-30, "editing must not rewrite history") — PURE, client-safe.
// A payment's treatment is a stored fact. An edit keeps it unless the user changes the input that decides it, which for a Supplier / Declarer payment is the selected
// branch: the same branch (or still none) = the stored treatment, whatever it is; a different selection = the rule for a new payment (branch selected = that branch's money).
export function editedBranchTreatment(existing: { branchId: string | null; affectsBranchBalance: boolean }, nextBranchId: string | null | undefined): boolean {
  const next = nextBranchId || null;
  return next === (existing.branchId || null) ? existing.affectsBranchBalance : next !== null;
}
export const BRANCH_MONEY_NOTE = "Paid with that branch’s money: when approved, it reduces the branch’s outstanding balance. Available Cash does not change.";
export const COMPANY_CASH_KEPT_NOTE = "This payment is recorded as paid from company cash; the branch is a reference only. Editing keeps that. Selecting a different branch would make it that branch’s money.";
