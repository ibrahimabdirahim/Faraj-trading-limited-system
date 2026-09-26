-- Expense Settlement (2026-09-27): an approved expense recorded against a branch now increases that
-- branch's outstanding balance. Additive only — every existing row keeps affectsBranchBalance = false
-- (no branch balance effect, exactly as before) and a null exchangeRate. No data is rewritten.
ALTER TABLE "CompanyExpense" ADD COLUMN "exchangeRate" DOUBLE PRECISION;
ALTER TABLE "CompanyExpense" ADD COLUMN "affectsBranchBalance" BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX "CompanyExpense_branchId_status_affectsBranchBalance_idx" ON "CompanyExpense"("branchId", "status", "affectsBranchBalance");
