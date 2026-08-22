-- AlterTable
ALTER TABLE "StockMovement" ADD COLUMN     "supplierGoodsSettlementId" TEXT;

-- AlterTable
ALTER TABLE "SupplierGoodsSettlementLine" ADD COLUMN     "quantity" DOUBLE PRECISION,
ADD COLUMN     "unitValue" DOUBLE PRECISION;

-- CreateIndex
CREATE INDEX "StockMovement_supplierGoodsSettlementId_idx" ON "StockMovement"("supplierGoodsSettlementId");

-- AddForeignKey
ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_supplierGoodsSettlementId_fkey" FOREIGN KEY ("supplierGoodsSettlementId") REFERENCES "SupplierGoodsSettlement"("id") ON DELETE SET NULL ON UPDATE CASCADE;
