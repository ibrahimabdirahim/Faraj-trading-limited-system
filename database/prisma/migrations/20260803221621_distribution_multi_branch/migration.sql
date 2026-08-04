-- Product Distribution: move destinationBranchId (and per-line confirmation) from the
-- Distribution header down to DistributionLine, so one Distribution Reference can carry lines
-- destined for several different branches.

-- 1. Add the new DistributionLine columns as nullable first, so existing rows can be backfilled
-- before destinationBranchId is made NOT NULL.
ALTER TABLE "DistributionLine" ADD COLUMN     "confirmedAt" TIMESTAMP(3),
ADD COLUMN     "confirmedById" TEXT,
ADD COLUMN     "destinationBranchId" TEXT;

-- 2. Backfill every existing line from its parent Distribution's (soon to be dropped) header
-- fields — at time of writing this is exactly 3 rows in dev, 1 of which has a confirmation.
UPDATE "DistributionLine" dl
SET "destinationBranchId" = d."destinationBranchId"
FROM "Distribution" d
WHERE d.id = dl."distributionId";

UPDATE "DistributionLine" dl
SET "confirmedAt" = d."confirmedAt", "confirmedById" = d."confirmedById"
FROM "Distribution" d
WHERE d.id = dl."distributionId" AND dl."quantityConfirmed" IS NOT NULL;

-- 3. Now safe to enforce NOT NULL.
ALTER TABLE "DistributionLine" ALTER COLUMN "destinationBranchId" SET NOT NULL;

-- 4. Drop the old header-level FKs/index/columns from Distribution.
ALTER TABLE "Distribution" DROP CONSTRAINT "Distribution_confirmedById_fkey";
ALTER TABLE "Distribution" DROP CONSTRAINT "Distribution_destinationBranchId_fkey";
DROP INDEX "Distribution_destinationBranchId_idx";
ALTER TABLE "Distribution" DROP COLUMN "confirmedAt",
DROP COLUMN "confirmedById",
DROP COLUMN "destinationBranchId";

-- 5. Index + FKs for the new per-line columns.
CREATE INDEX "DistributionLine_destinationBranchId_idx" ON "DistributionLine"("destinationBranchId");

ALTER TABLE "DistributionLine" ADD CONSTRAINT "DistributionLine_destinationBranchId_fkey" FOREIGN KEY ("destinationBranchId") REFERENCES "Branch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "DistributionLine" ADD CONSTRAINT "DistributionLine_confirmedById_fkey" FOREIGN KEY ("confirmedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
