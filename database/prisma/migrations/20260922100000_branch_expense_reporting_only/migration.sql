-- "Branch Expenses must be reporting-only" (2026-09-22).
-- Renames the Daily Report's expense-line table from the generic "Expense" to "BranchExpense" —
-- distinguishing it from "CompanyExpense" (General Expenses, still a real accounting expense) —
-- and adds a controlled reporting category. Safe to run against real data: at the time this
-- migration was written, zero BranchExpense/Expense rows existed in production, but the RENAME
-- preserves any rows that do exist (nothing is dropped or recreated), and the new column has a
-- default so existing rows never end up NULL.
ALTER TABLE "Expense" RENAME TO "BranchExpense";
ALTER TABLE "BranchExpense" ADD COLUMN "category" TEXT NOT NULL DEFAULT 'Other';
