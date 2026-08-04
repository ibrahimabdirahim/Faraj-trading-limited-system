-- Suppliers module: goods-receipt edit support, itemized/linked/due-dated/attached purchases.
-- Purely additive — every new column is nullable, no backfill needed.

-- AlterTable
ALTER TABLE "GoodsReceipt" ADD COLUMN     "attachment" TEXT;

-- AlterTable
ALTER TABLE "StockMovement" ADD COLUMN     "goodsReceiptId" TEXT;

-- AlterTable
ALTER TABLE "SupplierPurchase" ADD COLUMN     "attachment" TEXT,
ADD COLUMN     "dueDate" TIMESTAMP(3),
ADD COLUMN     "goodsReceiptId" TEXT;

-- CreateTable
CREATE TABLE "SupplierPurchaseLine" (
    "id" TEXT NOT NULL,
    "purchaseId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "quantity" DOUBLE PRECISION NOT NULL,
    "unitCost" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "lineTotal" DOUBLE PRECISION NOT NULL,

    CONSTRAINT "SupplierPurchaseLine_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SupplierPurchaseLine_purchaseId_idx" ON "SupplierPurchaseLine"("purchaseId");

-- CreateIndex
CREATE INDEX "SupplierPurchaseLine_productId_idx" ON "SupplierPurchaseLine"("productId");

-- CreateIndex
CREATE INDEX "StockMovement_goodsReceiptId_idx" ON "StockMovement"("goodsReceiptId");

-- CreateIndex
CREATE INDEX "SupplierPurchase_goodsReceiptId_idx" ON "SupplierPurchase"("goodsReceiptId");

-- CreateIndex
CREATE INDEX "SupplierPurchase_dueDate_idx" ON "SupplierPurchase"("dueDate");

-- AddForeignKey
ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_goodsReceiptId_fkey" FOREIGN KEY ("goodsReceiptId") REFERENCES "GoodsReceipt"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierPurchase" ADD CONSTRAINT "SupplierPurchase_goodsReceiptId_fkey" FOREIGN KEY ("goodsReceiptId") REFERENCES "GoodsReceipt"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierPurchaseLine" ADD CONSTRAINT "SupplierPurchaseLine_purchaseId_fkey" FOREIGN KEY ("purchaseId") REFERENCES "SupplierPurchase"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierPurchaseLine" ADD CONSTRAINT "SupplierPurchaseLine_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;
