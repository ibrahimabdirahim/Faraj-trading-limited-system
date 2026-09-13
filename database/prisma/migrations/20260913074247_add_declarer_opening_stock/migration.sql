-- CreateTable
CREATE TABLE "DeclarerOpeningStock" (
    "id" TEXT NOT NULL,
    "declarerId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "quantity" DOUBLE PRECISION NOT NULL,
    "unitCost" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'CDF',
    "goodsValue" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "date" TIMESTAMP(3) NOT NULL,
    "notes" TEXT NOT NULL DEFAULT '',
    "createdById" TEXT,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DeclarerOpeningStock_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DeclarerOpeningStock_declarerId_idx" ON "DeclarerOpeningStock"("declarerId");

-- CreateIndex
CREATE INDEX "DeclarerOpeningStock_productId_idx" ON "DeclarerOpeningStock"("productId");

-- CreateIndex
CREATE UNIQUE INDEX "DeclarerOpeningStock_declarerId_productId_key" ON "DeclarerOpeningStock"("declarerId", "productId");

-- AddForeignKey
ALTER TABLE "DeclarerOpeningStock" ADD CONSTRAINT "DeclarerOpeningStock_declarerId_fkey" FOREIGN KEY ("declarerId") REFERENCES "Declarer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeclarerOpeningStock" ADD CONSTRAINT "DeclarerOpeningStock_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeclarerOpeningStock" ADD CONSTRAINT "DeclarerOpeningStock_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeclarerOpeningStock" ADD CONSTRAINT "DeclarerOpeningStock_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
