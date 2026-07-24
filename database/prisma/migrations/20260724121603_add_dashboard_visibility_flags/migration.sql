-- AlterTable
ALTER TABLE "User" ADD COLUMN     "showTotalCashCollected" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "showAvailableCash" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "showSensitiveFinancials" BOOLEAN NOT NULL DEFAULT true;
