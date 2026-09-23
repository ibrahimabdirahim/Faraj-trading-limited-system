-- AlterTable
ALTER TABLE "BranchExpense" RENAME CONSTRAINT "Expense_pkey" TO "BranchExpense_pkey";

-- RenameForeignKey
ALTER TABLE "BranchExpense" RENAME CONSTRAINT "Expense_reportId_fkey" TO "BranchExpense_reportId_fkey";

-- RenameIndex
ALTER INDEX "Expense_reportId_idx" RENAME TO "BranchExpense_reportId_idx";
