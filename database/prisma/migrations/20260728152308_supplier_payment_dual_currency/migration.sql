/*
  Warnings:

  - You are about to drop the column `amount` on the `SupplierPayment` table. All the data
    is preserved by copying it into the new amountCdf/amountUsd columns below (based on the
    old `currency` value) before the old columns are dropped — see the UPDATE statements.
  - You are about to drop the column `currency` on the `SupplierPayment` table.

*/
-- AlterTable: add the new columns first, alongside the old ones, so no data is lost
ALTER TABLE "SupplierPayment" ADD COLUMN     "amountCdf" DOUBLE PRECISION NOT NULL DEFAULT 0,
ADD COLUMN     "amountUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
ADD COLUMN     "branchId" TEXT;

-- Data migration: every existing payment was single-currency — copy its amount into whichever
-- new column matches its old `currency` value.
UPDATE "SupplierPayment" SET "amountCdf" = "amount" WHERE "currency" = 'CDF';
UPDATE "SupplierPayment" SET "amountUsd" = "amount" WHERE "currency" = 'USD';

-- Now safe to drop the old columns.
ALTER TABLE "SupplierPayment" DROP COLUMN "amount",
DROP COLUMN "currency";

-- CreateIndex
CREATE INDEX "SupplierPayment_branchId_idx" ON "SupplierPayment"("branchId");

-- AddForeignKey
ALTER TABLE "SupplierPayment" ADD CONSTRAINT "SupplierPayment_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE SET NULL ON UPDATE CASCADE;
