-- AlterTable
ALTER TABLE "DeclarerDispatch" DROP COLUMN "transportCost",
DROP COLUMN "transportCurrency";

-- AlterTable
ALTER TABLE "SupplierPurchase" DROP COLUMN "transportCost",
DROP COLUMN "transportCurrency";

-- CreateTable
CREATE TABLE "Transport" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "purchaseId" TEXT,
    "dispatchId" TEXT,
    "transporterName" TEXT NOT NULL DEFAULT '',
    "amount" DOUBLE PRECISION NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'CDF',
    "date" TIMESTAMP(3) NOT NULL,
    "reference" TEXT NOT NULL DEFAULT '',
    "notes" TEXT NOT NULL DEFAULT '',
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Transport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TransportPayment" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "transportId" TEXT NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'CDF',
    "date" TIMESTAMP(3) NOT NULL,
    "method" TEXT NOT NULL DEFAULT 'Cash',
    "referenceNumber" TEXT NOT NULL DEFAULT '',
    "notes" TEXT NOT NULL DEFAULT '',
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TransportPayment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Transport_purchaseId_idx" ON "Transport"("purchaseId");

-- CreateIndex
CREATE INDEX "Transport_dispatchId_idx" ON "Transport"("dispatchId");

-- CreateIndex
CREATE INDEX "Transport_date_idx" ON "Transport"("date");

-- CreateIndex
CREATE INDEX "TransportPayment_transportId_idx" ON "TransportPayment"("transportId");

-- CreateIndex
CREATE INDEX "TransportPayment_date_idx" ON "TransportPayment"("date");

-- AddForeignKey
ALTER TABLE "Transport" ADD CONSTRAINT "Transport_purchaseId_fkey" FOREIGN KEY ("purchaseId") REFERENCES "SupplierPurchase"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Transport" ADD CONSTRAINT "Transport_dispatchId_fkey" FOREIGN KEY ("dispatchId") REFERENCES "DeclarerDispatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Transport" ADD CONSTRAINT "Transport_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransportPayment" ADD CONSTRAINT "TransportPayment_transportId_fkey" FOREIGN KEY ("transportId") REFERENCES "Transport"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransportPayment" ADD CONSTRAINT "TransportPayment_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

