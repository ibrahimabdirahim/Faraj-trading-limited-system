-- DropForeignKey
ALTER TABLE "BranchGoodsDispatchLine" DROP CONSTRAINT "BranchGoodsDispatchLine_productId_fkey";

-- DropForeignKey
ALTER TABLE "SupplierGoodsSettlementLine" DROP CONSTRAINT "SupplierGoodsSettlementLine_productId_fkey";

-- DropForeignKey
ALTER TABLE "SupplierPurchaseLine" DROP CONSTRAINT "SupplierPurchaseLine_productId_fkey";

-- AlterTable (nullable first — existing rows still have a real productId to backfill from)
ALTER TABLE "BranchGoodsDispatchLine" ADD COLUMN     "productName" TEXT,
ALTER COLUMN "productId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "SupplierGoodsSettlementLine" ADD COLUMN     "productName" TEXT,
ALTER COLUMN "productId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "SupplierPurchaseLine" ADD COLUMN     "productName" TEXT,
ALTER COLUMN "productId" DROP NOT NULL;

-- Data migration: every existing row still has a real Product — copy its name in directly so
-- old rows display identically under the new "productName is always present" convention,
-- without requiring a join back to Product.
UPDATE "BranchGoodsDispatchLine" l SET "productName" = p."name" FROM "Product" p WHERE l."productId" = p."id";
UPDATE "SupplierGoodsSettlementLine" l SET "productName" = p."name" FROM "Product" p WHERE l."productId" = p."id";
UPDATE "SupplierPurchaseLine" l SET "productName" = p."name" FROM "Product" p WHERE l."productId" = p."id";

-- Now safe to enforce NOT NULL — every row (old, backfilled above, and any new ones going
-- forward via the application layer) always has a productName.
ALTER TABLE "BranchGoodsDispatchLine" ALTER COLUMN "productName" SET NOT NULL;
ALTER TABLE "SupplierGoodsSettlementLine" ALTER COLUMN "productName" SET NOT NULL;
ALTER TABLE "SupplierPurchaseLine" ALTER COLUMN "productName" SET NOT NULL;

-- AddForeignKey
ALTER TABLE "SupplierGoodsSettlementLine" ADD CONSTRAINT "SupplierGoodsSettlementLine_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BranchGoodsDispatchLine" ADD CONSTRAINT "BranchGoodsDispatchLine_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierPurchaseLine" ADD CONSTRAINT "SupplierPurchaseLine_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE SET NULL ON UPDATE CASCADE;
