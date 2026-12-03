-- Branch-paid Transport / Driver payments and General Expenses, and declarer stock reprice. Additive only: no backfill, every existing row keeps its meaning.
ALTER TABLE "TransportPayment" ADD COLUMN "branchId" TEXT, ADD COLUMN "affectsBranchBalance" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "DriverPayment" ADD COLUMN "branchId" TEXT, ADD COLUMN "affectsBranchBalance" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "CompanyExpense" ADD COLUMN "paidByBranchId" TEXT;
ALTER TABLE "StockPriceChange" ADD COLUMN "appliesToStock" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "TransportPayment" ADD CONSTRAINT "TransportPayment_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "DriverPayment" ADD CONSTRAINT "DriverPayment_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "TransportPayment_branchId_idx" ON "TransportPayment"("branchId");
CREATE INDEX "DriverPayment_branchId_idx" ON "DriverPayment"("branchId");
ALTER TABLE "CompanyExpense" ADD CONSTRAINT "CompanyExpense_paidByBranchId_fkey" FOREIGN KEY ("paidByBranchId") REFERENCES "Branch"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "CompanyExpense_paidByBranchId_idx" ON "CompanyExpense"("paidByBranchId");
