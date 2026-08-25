-- CreateTable
CREATE TABLE "SavedStatement" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "entityName" TEXT NOT NULL,
    "periodLabel" TEXT NOT NULL,
    "currencyLabel" TEXT NOT NULL,
    "filters" TEXT NOT NULL,
    "snapshot" TEXT NOT NULL,
    "generatedById" TEXT,
    "generatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deletedAt" TIMESTAMP(3),
    "deletedById" TEXT,
    "deletionReason" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "SavedStatement_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SavedStatement_kind_generatedAt_idx" ON "SavedStatement"("kind", "generatedAt");

-- CreateIndex
CREATE INDEX "SavedStatement_generatedById_idx" ON "SavedStatement"("generatedById");

-- AddForeignKey
ALTER TABLE "SavedStatement" ADD CONSTRAINT "SavedStatement_generatedById_fkey" FOREIGN KEY ("generatedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SavedStatement" ADD CONSTRAINT "SavedStatement_deletedById_fkey" FOREIGN KEY ("deletedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
