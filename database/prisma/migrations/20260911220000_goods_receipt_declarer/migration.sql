-- AlterTable
ALTER TABLE "GoodsReceipt" ADD COLUMN     "declarerId" TEXT;

-- CreateIndex
CREATE INDEX "GoodsReceipt_declarerId_idx" ON "GoodsReceipt"("declarerId");

-- AddForeignKey
ALTER TABLE "GoodsReceipt" ADD CONSTRAINT "GoodsReceipt_declarerId_fkey" FOREIGN KEY ("declarerId") REFERENCES "Declarer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

