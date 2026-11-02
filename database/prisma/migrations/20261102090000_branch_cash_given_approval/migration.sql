-- Branch "Give Cash" approval lifecycle (2026-11-02). ADDITIVE and backward-compatible:
--   * every existing row keeps its current effect — the column defaults make it approved + locked (it was already immediately effective);
--   * only new records are created "pending" (by createBranchCashGiven) and count once approved.
ALTER TABLE "BranchCashGiven"
  ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "status" TEXT NOT NULL DEFAULT 'approved',
  ADD COLUMN "locked" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "approvedById" TEXT,
  ADD COLUMN "approvedAt" TIMESTAMP(3);

-- Existing rows were effective when created: record that as their approval time (audit metadata only; no amount, balance or cash figure changes).
UPDATE "BranchCashGiven" SET "approvedAt" = "createdAt" WHERE "approvedAt" IS NULL;

CREATE INDEX "BranchCashGiven_status_idx" ON "BranchCashGiven"("status");
