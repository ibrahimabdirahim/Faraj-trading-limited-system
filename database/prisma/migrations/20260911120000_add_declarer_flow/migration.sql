-- AlterTable
ALTER TABLE "SupplierPurchase" ADD COLUMN     "declarerId" TEXT;

-- AlterTable
ALTER TABLE "SupplierPurchaseLine" ADD COLUMN     "declarationFee" DOUBLE PRECISION NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "Declarer" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "company" TEXT NOT NULL DEFAULT '',
    "contactPerson" TEXT NOT NULL DEFAULT '',
    "phone" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'Active',
    "notes" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Declarer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeclarerPayment" (
    "id" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "seq" SERIAL NOT NULL,
    "declarerId" TEXT NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "amountUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "amountCdf" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "usdSettlesCdf" BOOLEAN NOT NULL DEFAULT false,
    "cdfSettlesUsd" BOOLEAN NOT NULL DEFAULT false,
    "exchangeRate" DOUBLE PRECISION,
    "method" TEXT NOT NULL DEFAULT 'Cash',
    "referenceNumber" TEXT NOT NULL DEFAULT '',
    "notes" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "locked" BOOLEAN NOT NULL DEFAULT false,
    "approvedAt" TIMESTAMP(3),
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DeclarerPayment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeclarerDispatch" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "declarerId" TEXT NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "reference" TEXT NOT NULL DEFAULT '',
    "notes" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "locked" BOOLEAN NOT NULL DEFAULT false,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approvedAt" TIMESTAMP(3),
    "approvedById" TEXT,

    CONSTRAINT "DeclarerDispatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeclarerDispatchLine" (
    "id" TEXT NOT NULL,
    "dispatchId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "quantity" DOUBLE PRECISION NOT NULL,
    "unitCost" DOUBLE PRECISION NOT NULL DEFAULT 0,

    CONSTRAINT "DeclarerDispatchLine_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DeclarerPayment_declarerId_idx" ON "DeclarerPayment"("declarerId");

-- CreateIndex
CREATE INDEX "DeclarerPayment_status_date_idx" ON "DeclarerPayment"("status", "date");

-- CreateIndex
CREATE INDEX "DeclarerDispatch_declarerId_idx" ON "DeclarerDispatch"("declarerId");

-- CreateIndex
CREATE INDEX "DeclarerDispatch_status_idx" ON "DeclarerDispatch"("status");

-- CreateIndex
CREATE INDEX "DeclarerDispatch_date_idx" ON "DeclarerDispatch"("date");

-- CreateIndex
CREATE INDEX "DeclarerDispatchLine_dispatchId_idx" ON "DeclarerDispatchLine"("dispatchId");

-- CreateIndex
CREATE INDEX "DeclarerDispatchLine_productId_idx" ON "DeclarerDispatchLine"("productId");

-- CreateIndex
CREATE INDEX "SupplierPurchase_declarerId_idx" ON "SupplierPurchase"("declarerId");

-- AddForeignKey
ALTER TABLE "SupplierPurchase" ADD CONSTRAINT "SupplierPurchase_declarerId_fkey" FOREIGN KEY ("declarerId") REFERENCES "Declarer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeclarerPayment" ADD CONSTRAINT "DeclarerPayment_declarerId_fkey" FOREIGN KEY ("declarerId") REFERENCES "Declarer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeclarerPayment" ADD CONSTRAINT "DeclarerPayment_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeclarerDispatch" ADD CONSTRAINT "DeclarerDispatch_declarerId_fkey" FOREIGN KEY ("declarerId") REFERENCES "Declarer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeclarerDispatch" ADD CONSTRAINT "DeclarerDispatch_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeclarerDispatch" ADD CONSTRAINT "DeclarerDispatch_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeclarerDispatchLine" ADD CONSTRAINT "DeclarerDispatchLine_dispatchId_fkey" FOREIGN KEY ("dispatchId") REFERENCES "DeclarerDispatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeclarerDispatchLine" ADD CONSTRAINT "DeclarerDispatchLine_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

