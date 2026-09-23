-- "Fix Branch Expense reporting-only workflow" (2026-09-23): a stable display reference
-- (branchExpenseNumber(seq) -> "BE-0001") for traceability between a Branch Expense and its
-- Daily Report. Additive only — existing rows (none in production at the time) are numbered in
-- insertion order by the sequence default.
ALTER TABLE "BranchExpense" ADD COLUMN "seq" SERIAL NOT NULL;
