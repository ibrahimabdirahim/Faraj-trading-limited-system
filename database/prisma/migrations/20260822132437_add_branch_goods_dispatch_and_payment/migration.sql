-- CreateTable
CREATE TABLE "BranchGoodsOpeningBalance" (
    "id" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "amountCdf" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "amountUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "effectiveDate" TIMESTAMP(3) NOT NULL,
    "notes" TEXT NOT NULL DEFAULT '',
    "createdById" TEXT,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BranchGoodsOpeningBalance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BranchGoodsDispatch" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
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

    CONSTRAINT "BranchGoodsDispatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BranchGoodsDispatchLine" (
    "id" TEXT NOT NULL,
    "dispatchId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "quantity" DOUBLE PRECISION NOT NULL,
    "unitValue" DOUBLE PRECISION NOT NULL,
    "lineTotal" DOUBLE PRECISION NOT NULL,

    CONSTRAINT "BranchGoodsDispatchLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BranchPayment" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "branchId" TEXT NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "amountCdf" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "amountUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "method" TEXT NOT NULL DEFAULT 'Cash',
    "referenceNumber" TEXT NOT NULL DEFAULT '',
    "notes" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "locked" BOOLEAN NOT NULL DEFAULT false,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),

    CONSTRAINT "BranchPayment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "BranchGoodsOpeningBalance_branchId_key" ON "BranchGoodsOpeningBalance"("branchId");

-- CreateIndex
CREATE INDEX "BranchGoodsDispatch_branchId_idx" ON "BranchGoodsDispatch"("branchId");

-- CreateIndex
CREATE INDEX "BranchGoodsDispatch_status_idx" ON "BranchGoodsDispatch"("status");

-- CreateIndex
CREATE INDEX "BranchGoodsDispatch_date_idx" ON "BranchGoodsDispatch"("date");

-- CreateIndex
CREATE INDEX "BranchGoodsDispatchLine_dispatchId_idx" ON "BranchGoodsDispatchLine"("dispatchId");

-- CreateIndex
CREATE INDEX "BranchGoodsDispatchLine_productId_idx" ON "BranchGoodsDispatchLine"("productId");

-- CreateIndex
CREATE INDEX "BranchPayment_branchId_idx" ON "BranchPayment"("branchId");

-- CreateIndex
CREATE INDEX "BranchPayment_status_idx" ON "BranchPayment"("status");

-- CreateIndex
CREATE INDEX "BranchPayment_date_idx" ON "BranchPayment"("date");

-- AddForeignKey
ALTER TABLE "BranchGoodsOpeningBalance" ADD CONSTRAINT "BranchGoodsOpeningBalance_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BranchGoodsOpeningBalance" ADD CONSTRAINT "BranchGoodsOpeningBalance_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BranchGoodsOpeningBalance" ADD CONSTRAINT "BranchGoodsOpeningBalance_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BranchGoodsDispatch" ADD CONSTRAINT "BranchGoodsDispatch_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BranchGoodsDispatch" ADD CONSTRAINT "BranchGoodsDispatch_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BranchGoodsDispatch" ADD CONSTRAINT "BranchGoodsDispatch_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BranchGoodsDispatch" ADD CONSTRAINT "BranchGoodsDispatch_rejectedById_fkey" FOREIGN KEY ("rejectedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BranchGoodsDispatch" ADD CONSTRAINT "BranchGoodsDispatch_cancelledById_fkey" FOREIGN KEY ("cancelledById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BranchGoodsDispatchLine" ADD CONSTRAINT "BranchGoodsDispatchLine_dispatchId_fkey" FOREIGN KEY ("dispatchId") REFERENCES "BranchGoodsDispatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BranchGoodsDispatchLine" ADD CONSTRAINT "BranchGoodsDispatchLine_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BranchPayment" ADD CONSTRAINT "BranchPayment_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BranchPayment" ADD CONSTRAINT "BranchPayment_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BranchPayment" ADD CONSTRAINT "BranchPayment_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
