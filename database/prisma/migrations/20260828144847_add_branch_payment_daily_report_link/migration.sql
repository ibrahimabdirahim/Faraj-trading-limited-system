-- AlterTable
ALTER TABLE "BranchPayment" ADD COLUMN     "dailyReportId" TEXT;

-- CreateIndex
CREATE INDEX "BranchPayment_dailyReportId_idx" ON "BranchPayment"("dailyReportId");

-- AddForeignKey
ALTER TABLE "BranchPayment" ADD CONSTRAINT "BranchPayment_dailyReportId_fkey" FOREIGN KEY ("dailyReportId") REFERENCES "DailyReport"("id") ON DELETE SET NULL ON UPDATE CASCADE;
