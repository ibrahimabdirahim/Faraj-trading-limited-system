-- DropForeignKey
ALTER TABLE "Declaration" DROP CONSTRAINT "Declaration_createdById_fkey";

-- DropForeignKey
ALTER TABLE "Declaration" DROP CONSTRAINT "Declaration_deletedById_fkey";

-- DropForeignKey
ALTER TABLE "Declaration" DROP CONSTRAINT "Declaration_supplierId_fkey";

-- DropForeignKey
ALTER TABLE "Declaration" DROP CONSTRAINT "Declaration_updatedById_fkey";

-- DropForeignKey
ALTER TABLE "DeclarationPayment" DROP CONSTRAINT "DeclarationPayment_approvedById_fkey";

-- DropForeignKey
ALTER TABLE "DeclarationPayment" DROP CONSTRAINT "DeclarationPayment_createdById_fkey";

-- DropForeignKey
ALTER TABLE "DeclarationPayment" DROP CONSTRAINT "DeclarationPayment_declarationId_fkey";

-- DropForeignKey
ALTER TABLE "GoodsReceipt" DROP CONSTRAINT "GoodsReceipt_declarationId_fkey";

-- DropForeignKey
ALTER TABLE "StockReceipt" DROP CONSTRAINT "StockReceipt_declarationId_fkey";

-- DropIndex
DROP INDEX "GoodsReceipt_declarationId_idx";

-- DropIndex
DROP INDEX "StockReceipt_declarationId_idx";

-- AlterTable
ALTER TABLE "GoodsReceipt" DROP COLUMN "declarationId";

-- AlterTable
ALTER TABLE "StockReceipt" DROP COLUMN "declarationId";

-- DropTable
DROP TABLE "Declaration";

-- DropTable
DROP TABLE "DeclarationPayment";

