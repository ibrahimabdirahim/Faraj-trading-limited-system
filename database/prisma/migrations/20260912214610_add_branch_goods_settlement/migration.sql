-- AlterTable
ALTER TABLE "StockMovement" ADD COLUMN     "settlementId" TEXT;

-- CreateTable
CREATE TABLE "BranchGoodsSettlement" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "branchId" TEXT NOT NULL,
    "centralBranchId" TEXT,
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

    CONSTRAINT "BranchGoodsSettlement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BranchGoodsSettlementLine" (
    "id" TEXT NOT NULL,
    "settlementId" TEXT NOT NULL,
    "productId" TEXT,
    "productName" TEXT NOT NULL,
    "quantity" DOUBLE PRECISION NOT NULL,
    "unitCost" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "lineTotal" DOUBLE PRECISION NOT NULL,

    CONSTRAINT "BranchGoodsSettlementLine_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "BranchGoodsSettlement_branchId_idx" ON "BranchGoodsSettlement"("branchId");

-- CreateIndex
CREATE INDEX "BranchGoodsSettlement_centralBranchId_idx" ON "BranchGoodsSettlement"("centralBranchId");

-- CreateIndex
CREATE INDEX "BranchGoodsSettlement_status_idx" ON "BranchGoodsSettlement"("status");

-- CreateIndex
CREATE INDEX "BranchGoodsSettlement_date_idx" ON "BranchGoodsSettlement"("date");

-- CreateIndex
CREATE INDEX "BranchGoodsSettlementLine_settlementId_idx" ON "BranchGoodsSettlementLine"("settlementId");

-- CreateIndex
CREATE INDEX "BranchGoodsSettlementLine_productId_idx" ON "BranchGoodsSettlementLine"("productId");

-- CreateIndex
CREATE INDEX "StockMovement_settlementId_idx" ON "StockMovement"("settlementId");

-- AddForeignKey
ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_settlementId_fkey" FOREIGN KEY ("settlementId") REFERENCES "BranchGoodsSettlement"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BranchGoodsSettlement" ADD CONSTRAINT "BranchGoodsSettlement_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BranchGoodsSettlement" ADD CONSTRAINT "BranchGoodsSettlement_centralBranchId_fkey" FOREIGN KEY ("centralBranchId") REFERENCES "Branch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BranchGoodsSettlement" ADD CONSTRAINT "BranchGoodsSettlement_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BranchGoodsSettlement" ADD CONSTRAINT "BranchGoodsSettlement_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BranchGoodsSettlement" ADD CONSTRAINT "BranchGoodsSettlement_rejectedById_fkey" FOREIGN KEY ("rejectedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BranchGoodsSettlement" ADD CONSTRAINT "BranchGoodsSettlement_cancelledById_fkey" FOREIGN KEY ("cancelledById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BranchGoodsSettlementLine" ADD CONSTRAINT "BranchGoodsSettlementLine_settlementId_fkey" FOREIGN KEY ("settlementId") REFERENCES "BranchGoodsSettlement"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BranchGoodsSettlementLine" ADD CONSTRAINT "BranchGoodsSettlementLine_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE SET NULL ON UPDATE CASCADE;
