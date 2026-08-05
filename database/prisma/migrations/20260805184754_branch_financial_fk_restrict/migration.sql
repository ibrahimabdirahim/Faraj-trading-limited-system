-- DropForeignKey
ALTER TABLE "DailyReport" DROP CONSTRAINT "DailyReport_branchId_fkey";

-- DropForeignKey
ALTER TABLE "MonthlyBranchProfit" DROP CONSTRAINT "MonthlyBranchProfit_branchId_fkey";

-- DropForeignKey
ALTER TABLE "StockMovement" DROP CONSTRAINT "StockMovement_branchId_fkey";

-- DropForeignKey
ALTER TABLE "StockReceipt" DROP CONSTRAINT "StockReceipt_branchId_fkey";

-- AddForeignKey
ALTER TABLE "DailyReport" ADD CONSTRAINT "DailyReport_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockReceipt" ADD CONSTRAINT "StockReceipt_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MonthlyBranchProfit" ADD CONSTRAINT "MonthlyBranchProfit_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
