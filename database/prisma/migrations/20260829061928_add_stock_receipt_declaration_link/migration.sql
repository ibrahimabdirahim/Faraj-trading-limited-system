-- AlterTable
ALTER TABLE "StockReceipt" ADD COLUMN     "declarationId" TEXT;

-- CreateIndex
CREATE INDEX "StockReceipt_declarationId_idx" ON "StockReceipt"("declarationId");

-- AddForeignKey
ALTER TABLE "StockReceipt" ADD CONSTRAINT "StockReceipt_declarationId_fkey" FOREIGN KEY ("declarationId") REFERENCES "Declaration"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Data backfill: every existing StockReceipt line inherits its parent GoodsReceipt's own
-- (whole-receipt) declarationId, so a receipt saved before per-line declarations existed
-- continues to show up correctly under that declaration's "Linked Products" — no re-entry
-- required, and rows whose GoodsReceipt never had a declaration are untouched (declarationId
-- stays NULL, i.e. "No Declaration", exactly as before).
UPDATE "StockReceipt" sr
SET "declarationId" = gr."declarationId"
FROM "GoodsReceipt" gr
WHERE sr."goodsReceiptId" = gr."id" AND gr."declarationId" IS NOT NULL;
