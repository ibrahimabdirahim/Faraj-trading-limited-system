-- CreateTable
CREATE TABLE "DailyReportReceiptLine" (
    "id" TEXT NOT NULL,
    "reportId" TEXT NOT NULL,
    "productId" TEXT,
    "productName" TEXT NOT NULL,
    "quantity" DOUBLE PRECISION NOT NULL,
    "supplier" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DailyReportReceiptLine_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DailyReportReceiptLine_reportId_idx" ON "DailyReportReceiptLine"("reportId");

-- CreateIndex
CREATE INDEX "DailyReportReceiptLine_productId_idx" ON "DailyReportReceiptLine"("productId");

-- AddForeignKey
ALTER TABLE "DailyReportReceiptLine" ADD CONSTRAINT "DailyReportReceiptLine_reportId_fkey" FOREIGN KEY ("reportId") REFERENCES "DailyReport"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DailyReportReceiptLine" ADD CONSTRAINT "DailyReportReceiptLine_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE SET NULL ON UPDATE CASCADE;
