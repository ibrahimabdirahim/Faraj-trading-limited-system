-- CreateTable
CREATE TABLE "MonthlyBranchProfit" (
    "id" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "month" INTEGER NOT NULL,
    "year" INTEGER NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "currency" TEXT NOT NULL,
    "notes" TEXT NOT NULL DEFAULT '',
    "attachment" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedById" TEXT,
    "updatedAt" TIMESTAMP(3),

    CONSTRAINT "MonthlyBranchProfit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MonthlyBranchProfit_year_month_idx" ON "MonthlyBranchProfit"("year", "month");

-- CreateIndex
CREATE UNIQUE INDEX "MonthlyBranchProfit_branchId_month_year_key" ON "MonthlyBranchProfit"("branchId", "month", "year");

-- AddForeignKey
ALTER TABLE "MonthlyBranchProfit" ADD CONSTRAINT "MonthlyBranchProfit_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MonthlyBranchProfit" ADD CONSTRAINT "MonthlyBranchProfit_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MonthlyBranchProfit" ADD CONSTRAINT "MonthlyBranchProfit_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
