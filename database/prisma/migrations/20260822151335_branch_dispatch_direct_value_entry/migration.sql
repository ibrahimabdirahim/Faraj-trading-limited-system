/*
  Warnings:

  - You are about to drop the column `unitValue` on the `BranchGoodsDispatchLine` table. All the data in the column will be lost.

*/
-- AlterTable
ALTER TABLE "BranchGoodsDispatchLine" DROP COLUMN "unitValue",
ALTER COLUMN "quantity" DROP NOT NULL;
