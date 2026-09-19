-- CreateIndex
CREATE INDEX "BranchPayment_branchId_status_idx" ON "BranchPayment"("branchId", "status");

-- CreateIndex
CREATE INDEX "StockReceipt_branchId_date_idx" ON "StockReceipt"("branchId", "date");

-- CreateIndex
CREATE INDEX "SupplierPayment_branchId_date_status_idx" ON "SupplierPayment"("branchId", "date", "status");
