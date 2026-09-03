-- AlterTable
ALTER TABLE "BranchGoodsDispatch" ADD COLUMN     "exchangeRate" DOUBLE PRECISION;

-- AlterTable
ALTER TABLE "Declaration" ADD COLUMN     "exchangeRate" DOUBLE PRECISION;

-- AlterTable
ALTER TABLE "StockMovement" ADD COLUMN     "currency" TEXT,
ADD COLUMN     "exchangeRate" DOUBLE PRECISION,
ADD COLUMN     "value" DOUBLE PRECISION;

-- AlterTable
ALTER TABLE "SupplierPurchase" ADD COLUMN     "exchangeRate" DOUBLE PRECISION;
