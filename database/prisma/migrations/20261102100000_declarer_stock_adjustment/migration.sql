-- Declarer Stock Adjustment (2026-11-02). ADDITIVE only: a new table; no existing table, column, row or figure is touched.
CREATE TABLE "DeclarerStockAdjustment" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "declarerId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "quantity" DOUBLE PRECISION NOT NULL,
    "quantityBefore" DOUBLE PRECISION NOT NULL,
    "quantityAfter" DOUBLE PRECISION NOT NULL,
    "reason" TEXT NOT NULL,
    "notes" TEXT NOT NULL DEFAULT '',
    "date" TIMESTAMP(3) NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DeclarerStockAdjustment_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "DeclarerStockAdjustment_declarerId_productId_idx" ON "DeclarerStockAdjustment"("declarerId", "productId");
CREATE INDEX "DeclarerStockAdjustment_date_idx" ON "DeclarerStockAdjustment"("date");

ALTER TABLE "DeclarerStockAdjustment" ADD CONSTRAINT "DeclarerStockAdjustment_declarerId_fkey" FOREIGN KEY ("declarerId") REFERENCES "Declarer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "DeclarerStockAdjustment" ADD CONSTRAINT "DeclarerStockAdjustment_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "DeclarerStockAdjustment" ADD CONSTRAINT "DeclarerStockAdjustment_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
