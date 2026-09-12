-- AlterTable
ALTER TABLE "DeclarerDispatch" ADD COLUMN     "advanceAmount" DOUBLE PRECISION NOT NULL DEFAULT 0,
ADD COLUMN     "advanceCurrency" TEXT NOT NULL DEFAULT 'CDF';
