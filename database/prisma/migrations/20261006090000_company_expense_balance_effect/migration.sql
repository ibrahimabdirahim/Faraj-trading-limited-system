-- 2026-10-06 "Expense statement workflow": the direction an expense moves ITS CATEGORY's balance
-- in the Expenses Report / Expense Category Balances — 'increase' (default) or 'decrease'.
-- Additive only: every existing row becomes 'increase', which is exactly how every expense has
-- always been counted, so no historical balance, report or statement changes.
ALTER TABLE "CompanyExpense" ADD COLUMN "balanceEffect" TEXT NOT NULL DEFAULT 'increase';
