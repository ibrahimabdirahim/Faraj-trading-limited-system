-- Branch Expense RECORD (2026-10-01 "Branch Manager screen redesign"): a branch manager's own
-- bookkeeping table. Additive only — a new table, two foreign keys, no existing table or row touched.
-- Nothing financial reads it (see the model's own schema comment).
CREATE TABLE "BranchExpenseRecord" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "branchId" TEXT NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "categoryId" TEXT NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'CDF',
    "notes" TEXT NOT NULL DEFAULT '',
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BranchExpenseRecord_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "BranchExpenseRecord_branchId_date_idx" ON "BranchExpenseRecord"("branchId", "date");
CREATE INDEX "BranchExpenseRecord_categoryId_idx" ON "BranchExpenseRecord"("categoryId");

ALTER TABLE "BranchExpenseRecord" ADD CONSTRAINT "BranchExpenseRecord_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "BranchExpenseRecord" ADD CONSTRAINT "BranchExpenseRecord_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "ExpenseCategory"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "BranchExpenseRecord" ADD CONSTRAINT "BranchExpenseRecord_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
