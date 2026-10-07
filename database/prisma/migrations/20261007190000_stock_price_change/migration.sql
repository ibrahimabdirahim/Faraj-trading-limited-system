-- Set New Price (2026-10-07): one additive table of dated inventory price-change events for
-- Central Stock (declarerId NULL) and Declarer Stock (declarerId set). Nothing existing is altered.
CREATE TABLE "StockPriceChange" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "declarerId" TEXT,
    "unitCost" DOUBLE PRECISION NOT NULL,
    "currency" TEXT NOT NULL,
    "exchangeRate" DOUBLE PRECISION,
    "previousUnitCost" DOUBLE PRECISION NOT NULL,
    "quantity" DOUBLE PRECISION NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "notes" TEXT NOT NULL DEFAULT '',
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StockPriceChange_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "StockPriceChange_productId_idx" ON "StockPriceChange"("productId");
CREATE INDEX "StockPriceChange_declarerId_idx" ON "StockPriceChange"("declarerId");
CREATE INDEX "StockPriceChange_date_idx" ON "StockPriceChange"("date");

ALTER TABLE "StockPriceChange" ADD CONSTRAINT "StockPriceChange_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "StockPriceChange" ADD CONSTRAINT "StockPriceChange_declarerId_fkey" FOREIGN KEY ("declarerId") REFERENCES "Declarer"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "StockPriceChange" ADD CONSTRAINT "StockPriceChange_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
