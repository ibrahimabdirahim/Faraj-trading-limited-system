/*
  Warnings:

  - You are about to drop the column `supplierGoodsSettlementId` on the `StockMovement` table. All the data in the column will be lost.
  - You are about to drop the column `quantity` on the `SupplierGoodsSettlementLine` table. All the data in the column will be lost.
  - You are about to drop the column `unitValue` on the `SupplierGoodsSettlementLine` table. All the data in the column will be lost.

*/
-- DropForeignKey
ALTER TABLE "StockMovement" DROP CONSTRAINT "StockMovement_supplierGoodsSettlementId_fkey";

-- DropIndex
DROP INDEX "StockMovement_supplierGoodsSettlementId_idx";

-- AlterTable
ALTER TABLE "StockMovement" DROP COLUMN "supplierGoodsSettlementId";

-- AlterTable
ALTER TABLE "SupplierGoodsSettlementLine" DROP COLUMN "quantity",
DROP COLUMN "unitValue";
