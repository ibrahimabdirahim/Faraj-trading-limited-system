-- Code-quality audit: add missing indexes on frequently filtered/sorted columns.
-- Purely additive — no data change, no existing constraint touched.

-- CreateIndex
CREATE INDEX "StockMovement_branchId_idx" ON "StockMovement"("branchId");

-- CreateIndex
CREATE INDEX "StockMovement_productId_idx" ON "StockMovement"("productId");

-- CreateIndex
CREATE INDEX "StockMovement_date_idx" ON "StockMovement"("date");

-- CreateIndex
CREATE INDEX "StockReceipt_date_idx" ON "StockReceipt"("date");

-- CreateIndex
CREATE INDEX "SupplierPurchase_date_idx" ON "SupplierPurchase"("date");
