-- CreateTable
CREATE TABLE "BranchToBranchPayment" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "fromBranchId" TEXT NOT NULL,
    "toBranchId" TEXT NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "amountCdf" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "amountUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "exchangeRate" DOUBLE PRECISION NOT NULL,
    "method" TEXT NOT NULL DEFAULT 'Cash',
    "referenceNumber" TEXT NOT NULL DEFAULT '',
    "notes" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "locked" BOOLEAN NOT NULL DEFAULT false,
    "createdById" TEXT,
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BranchToBranchPayment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "BranchToBranchPayment_fromBranchId_idx" ON "BranchToBranchPayment"("fromBranchId");

-- CreateIndex
CREATE INDEX "BranchToBranchPayment_toBranchId_idx" ON "BranchToBranchPayment"("toBranchId");

-- CreateIndex
CREATE INDEX "BranchToBranchPayment_date_idx" ON "BranchToBranchPayment"("date");

-- CreateIndex
CREATE INDEX "BranchToBranchPayment_status_idx" ON "BranchToBranchPayment"("status");

-- AddForeignKey
ALTER TABLE "BranchToBranchPayment" ADD CONSTRAINT "BranchToBranchPayment_fromBranchId_fkey" FOREIGN KEY ("fromBranchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BranchToBranchPayment" ADD CONSTRAINT "BranchToBranchPayment_toBranchId_fkey" FOREIGN KEY ("toBranchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BranchToBranchPayment" ADD CONSTRAINT "BranchToBranchPayment_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BranchToBranchPayment" ADD CONSTRAINT "BranchToBranchPayment_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
