-- AlterTable
ALTER TABLE "BranchGoodsDispatch" ADD COLUMN     "receivedAt" TIMESTAMP(3),
ADD COLUMN     "receivedById" TEXT;

-- AddForeignKey
ALTER TABLE "BranchGoodsDispatch" ADD CONSTRAINT "BranchGoodsDispatch_receivedById_fkey" FOREIGN KEY ("receivedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
