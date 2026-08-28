-- CreateTable
CREATE TABLE "ExchangeRate" (
    "id" TEXT NOT NULL,
    "rate" DOUBLE PRECISION NOT NULL,
    "effectiveAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "notes" TEXT NOT NULL DEFAULT '',
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExchangeRate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CurrencySettlement" (
    "id" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "branchId" TEXT NOT NULL,
    "sourceType" TEXT NOT NULL,
    "dailyReportId" TEXT,
    "sourceBranchPaymentId" TEXT,
    "originalAmount" DOUBLE PRECISION NOT NULL,
    "originalCurrency" TEXT NOT NULL,
    "convertedAmount" DOUBLE PRECISION NOT NULL,
    "convertedCurrency" TEXT NOT NULL,
    "exchangeRateId" TEXT,
    "rateUsed" DOUBLE PRECISION NOT NULL,
    "resultingBranchPaymentId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "notes" TEXT NOT NULL DEFAULT '',
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "rejectedById" TEXT,
    "rejectedAt" TIMESTAMP(3),
    "rejectionReason" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "CurrencySettlement_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ExchangeRate_effectiveAt_idx" ON "ExchangeRate"("effectiveAt");

-- CreateIndex
CREATE UNIQUE INDEX "CurrencySettlement_resultingBranchPaymentId_key" ON "CurrencySettlement"("resultingBranchPaymentId");

-- CreateIndex
CREATE INDEX "CurrencySettlement_branchId_idx" ON "CurrencySettlement"("branchId");

-- CreateIndex
CREATE INDEX "CurrencySettlement_dailyReportId_idx" ON "CurrencySettlement"("dailyReportId");

-- CreateIndex
CREATE INDEX "CurrencySettlement_sourceBranchPaymentId_idx" ON "CurrencySettlement"("sourceBranchPaymentId");

-- CreateIndex
CREATE INDEX "CurrencySettlement_status_idx" ON "CurrencySettlement"("status");

-- AddForeignKey
ALTER TABLE "ExchangeRate" ADD CONSTRAINT "ExchangeRate_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CurrencySettlement" ADD CONSTRAINT "CurrencySettlement_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CurrencySettlement" ADD CONSTRAINT "CurrencySettlement_dailyReportId_fkey" FOREIGN KEY ("dailyReportId") REFERENCES "DailyReport"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CurrencySettlement" ADD CONSTRAINT "CurrencySettlement_sourceBranchPaymentId_fkey" FOREIGN KEY ("sourceBranchPaymentId") REFERENCES "BranchPayment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CurrencySettlement" ADD CONSTRAINT "CurrencySettlement_exchangeRateId_fkey" FOREIGN KEY ("exchangeRateId") REFERENCES "ExchangeRate"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CurrencySettlement" ADD CONSTRAINT "CurrencySettlement_resultingBranchPaymentId_fkey" FOREIGN KEY ("resultingBranchPaymentId") REFERENCES "BranchPayment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CurrencySettlement" ADD CONSTRAINT "CurrencySettlement_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CurrencySettlement" ADD CONSTRAINT "CurrencySettlement_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CurrencySettlement" ADD CONSTRAINT "CurrencySettlement_rejectedById_fkey" FOREIGN KEY ("rejectedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
