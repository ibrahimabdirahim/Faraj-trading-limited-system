-- Migration-safety marker for the account-balance convention change (see schema.prisma).
-- ADDITIVE ONLY: adds one column with a default. It does NOT change any amount: every existing
-- row becomes 'legacy', which is exactly how the application already reads it, so every balance is
-- identical before and after this migration. Rows are converted later, one by one, only by
-- scripts/migrate-account-balance-convention.ts --apply (reviewed dry run + verified backup).
ALTER TABLE "BranchGoodsOpeningBalance" ADD COLUMN "convention" TEXT NOT NULL DEFAULT 'legacy';
ALTER TABLE "CustomerOpeningBalance" ADD COLUMN "convention" TEXT NOT NULL DEFAULT 'legacy';
