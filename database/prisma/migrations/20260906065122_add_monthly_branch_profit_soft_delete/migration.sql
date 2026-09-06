-- AlterTable
ALTER TABLE "MonthlyBranchProfit" ADD COLUMN     "deletedAt" TIMESTAMP(3),
ADD COLUMN     "deletedById" TEXT;

-- CreateIndex
CREATE INDEX "MonthlyBranchProfit_deletedAt_idx" ON "MonthlyBranchProfit"("deletedAt");

-- AddForeignKey
ALTER TABLE "MonthlyBranchProfit" ADD CONSTRAINT "MonthlyBranchProfit_deletedById_fkey" FOREIGN KEY ("deletedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
