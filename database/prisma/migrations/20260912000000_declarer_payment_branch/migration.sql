-- AlterTable
ALTER TABLE "DeclarerPayment" ADD COLUMN     "branchId" TEXT;

-- CreateIndex
CREATE INDEX "DeclarerPayment_branchId_idx" ON "DeclarerPayment"("branchId");

-- AddForeignKey
ALTER TABLE "DeclarerPayment" ADD CONSTRAINT "DeclarerPayment_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

