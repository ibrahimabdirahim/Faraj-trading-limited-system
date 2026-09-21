// READ-ONLY audit of the Declarer Unit Cost for EVERY product × EVERY declarer. Only SELECTs.
//
//   Declarer Unit Cost = the product's Base Cost  (lib/declarerStockCost.ts)
//
// For each declarer-held product it prints the Product master values, the current Central Stock
// Price (a separate concept — shown for comparison only), the quantity, the REAL average landed
// purchase cost (what the screen used to label "Unit Cost"), the Declarer Unit Cost now, the
// difference between the two, and the resulting stock value. Products whose Base Cost is not set
// (≤ 0) are listed separately — they fall back to the landed cost.
//
// Usage:  npx tsx scripts/audit-declarer-unit-cost.ts
import { prisma } from "../lib/db";
import { getDeclarerStockByDeclarer } from "../lib/declarers";
import { getCentralBranch, getWarehouseStockRowsForWarehouses } from "../lib/distribution";

export type DeclarerCostAuditRow = {
  declarer: string; productId: string; product: string; category: string | null; unit: string; status: string;
  baseCost: number; baseCurrency: string; openingQuantity: number; centralStockPrice: number | null; centralAvailable: number | null;
  quantity: number; landedCost: number; landedCurrency: string; unitCost: number; currency: string; source: string;
  differenceVsLanded: number | null; stockValue: number; stockValueCdf: number; stockValueUsd: number;
};

export async function auditDeclarerUnitCosts(): Promise<{ productsAudited: number; rows: DeclarerCostAuditRow[] }> {
  const [groups, products, central] = await Promise.all([
    getDeclarerStockByDeclarer(),
    prisma.product.findMany({ select: { id: true, name: true, unit: true, status: true, baseCost: true, currency: true, openingQuantity: true, category: { select: { name: true } } } }),
    getCentralBranch(),
  ]);
  const productById = new Map(products.map((p) => [p.id, p]));
  const centralRows = central ? (await getWarehouseStockRowsForWarehouses([central.id])).get(central.id) ?? [] : [];
  const centralById = new Map(centralRows.map((r) => [r.productId, r]));
  const rows: DeclarerCostAuditRow[] = [];
  for (const g of groups) for (const r of g.rows) {
    const p = productById.get(r.productId), c = centralById.get(r.productId);
    rows.push({
      declarer: g.declarerName, productId: r.productId, product: r.productName, category: p?.category?.name ?? null, unit: r.unit, status: p?.status ?? "—",
      baseCost: p?.baseCost ?? 0, baseCurrency: p?.currency ?? "—", openingQuantity: p?.openingQuantity ?? 0,
      centralStockPrice: c ? c.unitCost : null, centralAvailable: c ? c.available : null,
      quantity: r.quantity, landedCost: r.landedCost, landedCurrency: r.landedCurrency, unitCost: r.unitCost, currency: r.currency, source: r.unitCostSource,
      // Only comparable when both figures are in the same currency.
      differenceVsLanded: r.landedCurrency === r.currency ? r.unitCost - r.landedCost : null,
      stockValue: r.stockValue, stockValueCdf: r.stockValueCdf, stockValueUsd: r.stockValueUsd,
    });
  }
  return { productsAudited: products.length, rows };
}

async function main() {
  console.log(`READ-ONLY Declarer Unit Cost audit — database: ${(process.env.DATABASE_URL ?? "").replace(/:\/\/[^@]*@/, "://***@")}\n`);
  const { productsAudited, rows } = await auditDeclarerUnitCosts();
  const n = (x: number | null) => (x == null ? "—" : x.toLocaleString(undefined, { maximumFractionDigits: 4 }));
  const held = new Set(rows.map((r) => r.productId));
  const differing = rows.filter((r) => r.differenceVsLanded == null || Math.abs(r.differenceVsLanded) > 0.005);
  console.log(`Products in the catalog: ${productsAudited} | products held by at least one declarer: ${held.size} | declarer × product rows: ${rows.length}`);
  console.log(`Rows where the Product Base Cost differs from the average landed purchase cost (what the screen used to call "Unit Cost"): ${differing.length}\n`);
  console.log("declarer | product | base cost | central stock price (separate concept) | qty | avg LANDED cost (old 'Unit Cost') | DECLARER UNIT COST now | difference | stock value now (CDF / USD) | source");
  for (const r of rows.sort((a, b) => a.declarer.localeCompare(b.declarer) || a.product.localeCompare(b.product))) {
    console.log(`${r.declarer} | ${r.product} [${r.productId}] | ${n(r.baseCost)} ${r.baseCurrency} | ${n(r.centralStockPrice)} | ${n(r.quantity)} ${r.unit} | ${n(r.landedCost)} ${r.landedCurrency} | ${n(r.unitCost)} ${r.currency} | ${r.differenceVsLanded == null ? "different currencies" : n(r.differenceVsLanded)} | ${n(r.stockValueCdf)} FC / $${n(r.stockValueUsd)} | ${r.source}`);
  }
  const fallback = rows.filter((r) => r.source !== "product-base-cost");
  console.log(`\nProducts with NO Base Cost set (≤ 0) — valued at their landed cost instead; set a Base Cost on the product form to change that: ${fallback.length}`);
  for (const r of fallback) console.log(`  ${r.declarer} | ${r.product} [${r.productId}] baseCost=${r.baseCost} -> uses landed ${n(r.landedCost)} ${r.landedCurrency}`);
  console.log(`\nTotal Declarer Stock value now: ${n(rows.reduce((a, r) => a + r.stockValueCdf, 0))} FC / $${n(rows.reduce((a, r) => a + r.stockValueUsd, 0))}`);
  console.log("Nothing was changed.");
}

if (require.main === module) {
  main().finally(() => prisma.$disconnect());
}
