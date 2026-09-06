-- AlterTable
ALTER TABLE "BranchGoodsDispatch" ADD COLUMN     "warehouseId" TEXT;

-- AlterTable
ALTER TABLE "StockMovement" ADD COLUMN     "dispatchId" TEXT;

-- CreateIndex
CREATE INDEX "BranchGoodsDispatch_warehouseId_idx" ON "BranchGoodsDispatch"("warehouseId");

-- CreateIndex
CREATE INDEX "StockMovement_dispatchId_idx" ON "StockMovement"("dispatchId");

-- AddForeignKey
ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_dispatchId_fkey" FOREIGN KEY ("dispatchId") REFERENCES "BranchGoodsDispatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BranchGoodsDispatch" ADD CONSTRAINT "BranchGoodsDispatch_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "Branch"("id") ON DELETE SET NULL ON UPDATE CASCADE;
