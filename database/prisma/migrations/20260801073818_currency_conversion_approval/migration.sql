-- AlterTable
-- "status" is added with a temporary DEFAULT 'approved' so every conversion that already
-- exists today — which already counted toward Available Cash under the old, ungated
-- behavior — is backfilled as already-approved rather than suddenly being excluded from
-- Available Cash the moment this ships. The default is then switched to 'pending' so every
-- conversion created from here on starts unapproved, per the new approval workflow.
ALTER TABLE "CurrencyConversion" ADD COLUMN     "approvedAt" TIMESTAMP(3),
ADD COLUMN     "approvedById" TEXT,
ADD COLUMN     "locked" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "status" TEXT NOT NULL DEFAULT 'approved';

ALTER TABLE "CurrencyConversion" ALTER COLUMN "status" SET DEFAULT 'pending';

-- Fully backfill the already-approved rows as locked + approvedAt = their own createdAt (the
-- best available stand-in for "when it was confirmed" — approvedById stays null since there's
-- no record of who that would have been under the old, un-gated behavior).
UPDATE "CurrencyConversion" SET "locked" = true, "approvedAt" = "createdAt" WHERE "status" = 'approved';

-- CreateIndex
CREATE INDEX "CurrencyConversion_status_deletedAt_idx" ON "CurrencyConversion"("status", "deletedAt");

-- AddForeignKey
ALTER TABLE "CurrencyConversion" ADD CONSTRAINT "CurrencyConversion_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
