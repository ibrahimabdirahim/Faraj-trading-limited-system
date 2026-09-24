-- "Monthly Branch Profit Adjustment / Deduction" (2026-09-24): a new, self-contained table for
-- Head Office management adjustments to recorded monthly branch profit. Additive only — no
-- existing table, column, index or row is altered. No accounting read path uses this table.

-- CreateTable
CREATE TABLE "BranchProfitAdjustment" (
    "id" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "month" INTEGER NOT NULL,
    "year" INTEGER NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "currency" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "reason" TEXT NOT NULL DEFAULT '',
    "batchId" TEXT NOT NULL,
    "submitKey" TEXT NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedById" TEXT,
    "updatedAt" TIMESTAMP(3),
    "deletedAt" TIMESTAMP(3),
    "deletedById" TEXT,

    CONSTRAINT "BranchProfitAdjustment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "BranchProfitAdjustment_submitKey_key" ON "BranchProfitAdjustment"("submitKey");

-- CreateIndex
CREATE INDEX "BranchProfitAdjustment_branchId_year_month_idx" ON "BranchProfitAdjustment"("branchId", "year", "month");

-- CreateIndex
CREATE INDEX "BranchProfitAdjustment_year_month_idx" ON "BranchProfitAdjustment"("year", "month");

-- CreateIndex
CREATE INDEX "BranchProfitAdjustment_batchId_idx" ON "BranchProfitAdjustment"("batchId");

-- CreateIndex
CREATE INDEX "BranchProfitAdjustment_deletedAt_idx" ON "BranchProfitAdjustment"("deletedAt");

-- AddForeignKey
ALTER TABLE "BranchProfitAdjustment" ADD CONSTRAINT "BranchProfitAdjustment_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BranchProfitAdjustment" ADD CONSTRAINT "BranchProfitAdjustment_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BranchProfitAdjustment" ADD CONSTRAINT "BranchProfitAdjustment_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BranchProfitAdjustment" ADD CONSTRAINT "BranchProfitAdjustment_deletedById_fkey" FOREIGN KEY ("deletedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
