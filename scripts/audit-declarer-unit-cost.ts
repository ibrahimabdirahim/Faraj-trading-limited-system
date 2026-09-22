// READ-ONLY audit of the Declarer Unit Cost for EVERY product × EVERY declarer. Only SELECTs.
//
//   Declarer Unit Cost = Average Landed Purchase Cost  (lib/declarerStockCost.ts, 2026-09-22)
//
// For each declarer-held product it prints, side by side: the Product Base Cost (a separate
// product-master value), the current Central Stock Price (a separate concept — shown for
// comparison only), the quantity, the Average Landed Purchase Cost, the Declarer Unit Cost NOW
// (= that average), what the unit cost WAS under the superseded "= Product Base Cost" rule, the
// difference Base Cost − Unit Cost, the resulting stock value, the currency and the source.
//
// Usage:  npx tsx scripts/audit-declarer-unit-cost.ts            (against DATABASE_URL)
//         DATABASE_URL="<production url>" npx tsx scripts/audit-declarer-unit-cost.ts
import { prisma } from "../lib/db";
import { getDeclarerStockByDeclarer } from "../lib/declarers";
import { getCentralBranch, getWarehouseStockRowsForWarehouses } from "../lib/distribution";

export type DeclarerCostAuditRow = {
  declarer: string; productId: string; product: string; category: string | null; unit: string; status: string;
  baseCost: number; baseCurrency: string; centralStockPrice: number | null; centralAvailable: number | null;
  quantity: number; landedCost: number; landedCurrency: string; unitCost: number; currency: string; source: string;
  // What the superseded "= Product Base Cost" rule produced (base cost when set, else the landed cost).
  previousUnitCost: number;
  // Base Cost − Declarer Unit Cost, only when both are in the same currency.
  differenceBaseVsUnit: number | null;
  stockValue: number; stockValueCdf: number; stockValueUsd: number;
};

export async function auditDeclarerUnitCosts(): Promise<{ productsAudited: number; rows: DeclarerCostAuditRow[] }> {
  const [groups, products, central] = await Promise.all([
    getDeclarerStockByDeclarer(),
    prisma.product.findMany({ select: { id: true, name: true, unit: true, status: true, baseCost: true, currency: true, category: { select: { name: true } } } }),
    getCentralBranch(),
  ]);
  const productById = new Map(products.map((p) => [p.id, p]));
  const centralRows = central ? (await getWarehouseStockRowsForWarehouses([central.id])).get(central.id) ?? [] : [];
  const centralById = new Map(centralRows.map((r) => [r.productId, r]));
  const rows: DeclarerCostAuditRow[] = [];
  for (const g of groups) for (const r of g.rows) {
    const p = productById.get(r.productId), c = centralById.get(r.productId);
    const baseCost = p?.baseCost ?? 0, baseCurrency = p?.currency ?? "—";
    rows.push({
      declarer: g.declarerName, productId: r.productId, product: r.productName, category: p?.category?.name ?? null, unit: r.unit, status: p?.status ?? "—",
      baseCost, baseCurrency, centralStockPrice: c ? c.unitCost : null, centralAvailable: c ? c.available : null,
      quantity: r.quantity, landedCost: r.landedCost, landedCurrency: r.landedCurrency, unitCost: r.unitCost, currency: r.currency, source: r.unitCostSource,
      previousUnitCost: baseCost > 0 ? baseCost : r.landedCost,
      differenceBaseVsUnit: baseCurrency === r.currency ? baseCost - r.unitCost : null,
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
  const changed = rows.filter((r) => Math.abs(r.previousUnitCost - r.unitCost) > 0.005);
  console.log(`Products in the catalog: ${productsAudited} | products held by at least one declarer: ${held.size} | declarer × product rows: ${rows.length}`);
  console.log(`Rows whose Declarer Unit Cost changes versus the superseded "= Product Base Cost" rule: ${changed.length}\n`);
  console.log("declarer | product | qty | product base cost | central stock price (separate) | AVG LANDED PURCHASE COST | DECLARER UNIT COST (now) | unit cost under old base-cost rule | base − unit | stock value (native) | stock value CDF / USD | source");
  for (const r of rows.sort((a, b) => a.declarer.localeCompare(b.declarer) || a.product.localeCompare(b.product))) {
    console.log(`${r.declarer} | ${r.product} [${r.productId}] | ${n(r.quantity)} ${r.unit} | ${n(r.baseCost)} ${r.baseCurrency} | ${n(r.centralStockPrice)} | ${n(r.landedCost)} ${r.landedCurrency} | ${n(r.unitCost)} ${r.currency} | ${n(r.previousUnitCost)} | ${r.differenceBaseVsUnit == null ? "different currencies" : n(r.differenceBaseVsUnit)} | ${n(r.stockValue)} ${r.currency} | ${n(r.stockValueCdf)} FC / $${n(r.stockValueUsd)} | ${r.source}`);
  }
  const noHistory = rows.filter((r) => r.source === "no-purchase-history");
  console.log(`\nRows with NO purchase/opening-stock history (held only through dispatches — unit cost 0, never a base-cost substitute): ${noHistory.length}`);
  for (const r of noHistory) console.log(`  ${r.declarer} | ${r.product} [${r.productId}] qty ${n(r.quantity)}`);
  console.log(`\nTotal Declarer Stock value now: ${n(rows.reduce((a, r) => a + r.stockValueCdf, 0))} FC / $${n(rows.reduce((a, r) => a + r.stockValueUsd, 0))}`);
  console.log("Nothing was changed.");
}

if (require.main === module) {
  main().finally(() => prisma.$disconnect());
}
