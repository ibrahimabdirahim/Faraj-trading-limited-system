-- AlterTable
ALTER TABLE "BranchPayment" ADD COLUMN     "exchangeRate" DOUBLE PRECISION,
ADD COLUMN     "settlementDirection" TEXT NOT NULL DEFAULT 'none';
