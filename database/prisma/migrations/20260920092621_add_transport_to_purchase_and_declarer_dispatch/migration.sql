-- AlterTable
ALTER TABLE "DeclarerDispatch" ADD COLUMN     "transportCost" DOUBLE PRECISION NOT NULL DEFAULT 0,
ADD COLUMN     "transportCurrency" TEXT NOT NULL DEFAULT 'CDF';

-- AlterTable
ALTER TABLE "SupplierPurchase" ADD COLUMN     "transportCost" DOUBLE PRECISION,
ADD COLUMN     "transportCurrency" TEXT;
