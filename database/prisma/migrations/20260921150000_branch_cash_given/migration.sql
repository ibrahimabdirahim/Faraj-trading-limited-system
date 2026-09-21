-- Give Cash: a new, self-contained table. No existing table or row is altered.
CREATE TABLE "BranchCashGiven" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "branchId" TEXT NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "amountCdf" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "amountUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "exchangeRate" DOUBLE PRECISION,
    "method" TEXT NOT NULL DEFAULT 'Cash',
    "referenceNumber" TEXT NOT NULL DEFAULT '',
    "notes" TEXT NOT NULL DEFAULT '',
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BranchCashGiven_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "BranchCashGiven_branchId_idx" ON "BranchCashGiven"("branchId");
CREATE INDEX "BranchCashGiven_date_idx" ON "BranchCashGiven"("date");
ALTER TABLE "BranchCashGiven" ADD CONSTRAINT "BranchCashGiven_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "BranchCashGiven" ADD CONSTRAINT "BranchCashGiven_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
