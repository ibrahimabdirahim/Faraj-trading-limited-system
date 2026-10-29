-- Driver "Other" payments (2026-10-29): cash paid to a managed Driver that is not linked to a dispatch's Transport obligation.
-- Additive only: one new table; no existing table or row is touched. Pending/approved lifecycle like TransportPayment; the allocation
-- snapshot (appliedToOutstanding / excessOwed) is zero until approval.
CREATE TABLE "DriverPayment" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "driverId" TEXT NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'CDF',
    "date" TIMESTAMP(3) NOT NULL,
    "method" TEXT NOT NULL DEFAULT 'Cash',
    "referenceNumber" TEXT NOT NULL DEFAULT '',
    "notes" TEXT NOT NULL DEFAULT '',
    "version" INTEGER NOT NULL DEFAULT 1,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "locked" BOOLEAN NOT NULL DEFAULT false,
    "approvedAt" TIMESTAMP(3),
    "approvedById" TEXT,
    "appliedToOutstanding" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "excessOwed" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DriverPayment_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "DriverPayment_driverId_idx" ON "DriverPayment"("driverId");
CREATE INDEX "DriverPayment_status_date_idx" ON "DriverPayment"("status", "date");
CREATE INDEX "DriverPayment_date_idx" ON "DriverPayment"("date");

ALTER TABLE "DriverPayment" ADD CONSTRAINT "DriverPayment_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "Driver"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "DriverPayment" ADD CONSTRAINT "DriverPayment_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
