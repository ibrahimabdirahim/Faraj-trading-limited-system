-- Independent Branch Manager expense categories (2026-10-02). Additive and reversible in intent:
--   1. a new BranchExpenseCategory table (one list per branch, unique normalized name per branch)
--   2. BranchExpenseRecord gains branchCategoryId (nullable FK) and a categoryName snapshot;
--      its legacy categoryId (company-wide ExpenseCategory) becomes nullable and is otherwise
--      untouched — no historical row loses its original company category reference
--   3. backfill: every existing record's categoryName is copied from the category it pointed at,
--      one branch category is created per (branch, normalized name) seen in those records, and
--      each record is linked to it. Duplicate historical names (case / spacing variants) collapse
--      into one branch category; no record is modified beyond these two new columns.
-- Nothing is dropped, truncated or deleted; the company-wide ExpenseCategory table is not touched.

CREATE TABLE "BranchExpenseCategory" (
    "id" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameKey" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'Active',
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BranchExpenseCategory_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "BranchExpenseCategory_branchId_nameKey_key" ON "BranchExpenseCategory"("branchId", "nameKey");
CREATE INDEX "BranchExpenseCategory_branchId_status_idx" ON "BranchExpenseCategory"("branchId", "status");

ALTER TABLE "BranchExpenseCategory" ADD CONSTRAINT "BranchExpenseCategory_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "BranchExpenseCategory" ADD CONSTRAINT "BranchExpenseCategory_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "BranchExpenseRecord" ALTER COLUMN "categoryId" DROP NOT NULL;
ALTER TABLE "BranchExpenseRecord" ADD COLUMN "branchCategoryId" TEXT;
ALTER TABLE "BranchExpenseRecord" ADD COLUMN "categoryName" TEXT NOT NULL DEFAULT '';

CREATE INDEX "BranchExpenseRecord_branchCategoryId_idx" ON "BranchExpenseRecord"("branchCategoryId");
ALTER TABLE "BranchExpenseRecord" ADD CONSTRAINT "BranchExpenseRecord_branchCategoryId_fkey" FOREIGN KEY ("branchCategoryId") REFERENCES "BranchExpenseCategory"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Backfill (idempotent): snapshot the name, create one branch category per (branch, normalized name), link.
UPDATE "BranchExpenseRecord" r
SET "categoryName" = c."name"
FROM "ExpenseCategory" c
WHERE r."categoryId" = c."id" AND r."categoryName" = '';

INSERT INTO "BranchExpenseCategory" ("id", "branchId", "name", "nameKey", "status", "createdById", "createdAt", "updatedAt")
SELECT
    'bxc_' || md5(r."branchId" || ':' || lower(regexp_replace(trim(r."categoryName"), '\s+', ' ', 'g'))),
    r."branchId",
    min(trim(r."categoryName")),
    lower(regexp_replace(trim(r."categoryName"), '\s+', ' ', 'g')),
    'Active',
    NULL,
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
FROM "BranchExpenseRecord" r
WHERE r."categoryName" <> '' AND r."branchCategoryId" IS NULL
GROUP BY r."branchId", lower(regexp_replace(trim(r."categoryName"), '\s+', ' ', 'g'))
ON CONFLICT ("branchId", "nameKey") DO NOTHING;

UPDATE "BranchExpenseRecord" r
SET "branchCategoryId" = c."id"
FROM "BranchExpenseCategory" c
WHERE r."branchCategoryId" IS NULL
  AND r."categoryName" <> ''
  AND c."branchId" = r."branchId"
  AND c."nameKey" = lower(regexp_replace(trim(r."categoryName"), '\s+', ' ', 'g'));
