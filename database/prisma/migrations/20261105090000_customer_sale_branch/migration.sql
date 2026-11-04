-- Customer Sales branch assignment (2026-11-05). Purely additive: ONE nullable column, its foreign key and an index. No default, no backfill, no data change —
-- every existing CustomerSale keeps branchId = NULL (a company-wide sale). Deleting a branch never deletes sales (ON DELETE SET NULL).
ALTER TABLE "CustomerSale" ADD COLUMN "branchId" TEXT;
CREATE INDEX "CustomerSale_branchId_idx" ON "CustomerSale"("branchId");
ALTER TABLE "CustomerSale" ADD CONSTRAINT "CustomerSale_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE SET NULL ON UPDATE CASCADE;
