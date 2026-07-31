-- AlterTable
ALTER TABLE "AuditLog" ADD COLUMN     "newValues" TEXT,
ADD COLUMN     "previousValues" TEXT;

-- AlterTable
ALTER TABLE "CurrencyConversion" ADD COLUMN     "updatedAt" TIMESTAMP(3),
ADD COLUMN     "updatedById" TEXT;

-- AddForeignKey
ALTER TABLE "CurrencyConversion" ADD CONSTRAINT "CurrencyConversion_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
