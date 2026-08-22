-- AlterTable
ALTER TABLE "StockMovement" ADD COLUMN     "supplierGoodsSettlementId" TEXT;

-- CreateTable
CREATE TABLE "SupplierGoodsSettlement" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "supplierId" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'CDF',
    "totalValue" DOUBLE PRECISION NOT NULL,
    "notes" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'draft',
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "submittedAt" TIMESTAMP(3),
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "rejectedById" TEXT,
    "rejectedAt" TIMESTAMP(3),
    "rejectionReason" TEXT NOT NULL DEFAULT '',
    "cancelledById" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "cancellationReason" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "SupplierGoodsSettlement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupplierGoodsSettlementLine" (
    "id" TEXT NOT NULL,
    "settlementId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "quantity" DOUBLE PRECISION NOT NULL,
    "unitValue" DOUBLE PRECISION NOT NULL,
    "lineTotal" DOUBLE PRECISION NOT NULL,

    CONSTRAINT "SupplierGoodsSettlementLine_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SupplierGoodsSettlement_supplierId_idx" ON "SupplierGoodsSettlement"("supplierId");

-- CreateIndex
CREATE INDEX "SupplierGoodsSettlement_branchId_idx" ON "SupplierGoodsSettlement"("branchId");

-- CreateIndex
CREATE INDEX "SupplierGoodsSettlement_status_idx" ON "SupplierGoodsSettlement"("status");

-- CreateIndex
CREATE INDEX "SupplierGoodsSettlement_date_idx" ON "SupplierGoodsSettlement"("date");

-- CreateIndex
CREATE INDEX "SupplierGoodsSettlementLine_settlementId_idx" ON "SupplierGoodsSettlementLine"("settlementId");

-- CreateIndex
CREATE INDEX "SupplierGoodsSettlementLine_productId_idx" ON "SupplierGoodsSettlementLine"("productId");

-- CreateIndex
CREATE INDEX "StockMovement_supplierGoodsSettlementId_idx" ON "StockMovement"("supplierGoodsSettlementId");

-- AddForeignKey
ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_supplierGoodsSettlementId_fkey" FOREIGN KEY ("supplierGoodsSettlementId") REFERENCES "SupplierGoodsSettlement"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierGoodsSettlement" ADD CONSTRAINT "SupplierGoodsSettlement_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierGoodsSettlement" ADD CONSTRAINT "SupplierGoodsSettlement_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierGoodsSettlement" ADD CONSTRAINT "SupplierGoodsSettlement_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierGoodsSettlement" ADD CONSTRAINT "SupplierGoodsSettlement_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierGoodsSettlement" ADD CONSTRAINT "SupplierGoodsSettlement_rejectedById_fkey" FOREIGN KEY ("rejectedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierGoodsSettlement" ADD CONSTRAINT "SupplierGoodsSettlement_cancelledById_fkey" FOREIGN KEY ("cancelledById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierGoodsSettlementLine" ADD CONSTRAINT "SupplierGoodsSettlementLine_settlementId_fkey" FOREIGN KEY ("settlementId") REFERENCES "SupplierGoodsSettlement"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierGoodsSettlementLine" ADD CONSTRAINT "SupplierGoodsSettlementLine_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;
