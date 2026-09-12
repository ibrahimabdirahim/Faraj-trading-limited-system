-- AlterTable
ALTER TABLE "DeclarerPayment" ADD COLUMN     "purchaseId" TEXT;

-- CreateTable
CREATE TABLE "DeclarerOpeningBalance" (
    "id" TEXT NOT NULL,
    "declarerId" TEXT NOT NULL,
    "amountCdf" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "amountUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "effectiveDate" TIMESTAMP(3) NOT NULL,
    "notes" TEXT NOT NULL DEFAULT '',
    "createdById" TEXT,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DeclarerOpeningBalance_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DeclarerOpeningBalance_declarerId_key" ON "DeclarerOpeningBalance"("declarerId");

-- CreateIndex
CREATE INDEX "DeclarerPayment_purchaseId_idx" ON "DeclarerPayment"("purchaseId");

-- AddForeignKey
ALTER TABLE "DeclarerOpeningBalance" ADD CONSTRAINT "DeclarerOpeningBalance_declarerId_fkey" FOREIGN KEY ("declarerId") REFERENCES "Declarer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeclarerOpeningBalance" ADD CONSTRAINT "DeclarerOpeningBalance_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeclarerOpeningBalance" ADD CONSTRAINT "DeclarerOpeningBalance_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeclarerPayment" ADD CONSTRAINT "DeclarerPayment_purchaseId_fkey" FOREIGN KEY ("purchaseId") REFERENCES "SupplierPurchase"("id") ON DELETE SET NULL ON UPDATE CASCADE;

