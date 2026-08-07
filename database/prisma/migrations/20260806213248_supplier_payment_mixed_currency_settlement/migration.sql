-- AlterTable
ALTER TABLE "SupplierPayment" ADD COLUMN     "exchangeRate" DOUBLE PRECISION,
ADD COLUMN     "usdSettlesCdf" BOOLEAN NOT NULL DEFAULT false;
