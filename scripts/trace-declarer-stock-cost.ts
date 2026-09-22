// READ-ONLY trace of ONE declarer + product's Declarer Stock unit cost. Only SELECTs.
// Shows the Product master row, every purchase / opening-stock line that feeds the landed-cost
// average, every dispatch that reduced the quantity, and re-derives the figures the Declarer Stock
// screen shows — so the origin of a unit cost can be read off the actual rows.
//
// Usage:  npx tsx scripts/trace-declarer-stock-cost.ts "<declarer name>" "<product name>"
import { prisma } from "../lib/db";
import { getDeclarerStockRows } from "../lib/declarers";
import { fmtDateInput } from "../lib/format";

async function main() {
  const [declarerName, productName] = process.argv.slice(2);
  if (!declarerName || !productName) { console.log('usage: npx tsx scripts/trace-declarer-stock-cost.ts "<declarer name>" "<product name>"'); return; }
  const declarers = await prisma.declarer.findMany({ where: { name: { contains: declarerName, mode: "insensitive" } }, select: { id: true, name: true } });
  const products = await prisma.product.findMany({ where: { name: { contains: productName, mode: "insensitive" } }, include: { category: { select: { name: true } } } });
  console.log(`Database: ${(process.env.DATABASE_URL ?? "").replace(/:\/\/[^@]*@/, "://***@")}`);
  console.log(`declarers matching "${declarerName}": ${declarers.map((d) => `${d.name} [${d.id}]`).join(", ") || "none"}`);
  for (const p of products) {
    console.log(`\nPRODUCT MASTER  ${p.name} [${p.id}]  baseCost=${p.baseCost} ${p.currency}  unit=${p.unit}  category=${p.category?.name ?? "—"}  status=${p.status}  openingQuantity=${p.openingQuantity}  created=${p.createdAt?.toISOString() ?? "—"}  updated=${p.updatedAt?.toISOString() ?? "—"}`);
    for (const d of declarers) {
      const [lines, opening, dispatched] = await Promise.all([
        prisma.supplierPurchaseLine.findMany({ where: { productId: p.id, purchase: { declarerId: d.id } }, include: { purchase: { select: { id: true, date: true, currency: true, exchangeRate: true, voidedAt: true, invoiceNumber: true, supplier: { select: { name: true } } } } }, orderBy: { purchase: { date: "asc" } } }),
        prisma.declarerOpeningStock.findMany({ where: { declarerId: d.id, productId: p.id } }),
        prisma.declarerDispatchLine.findMany({ where: { productId: p.id, dispatch: { declarerId: d.id } }, include: { dispatch: { select: { id: true, date: true, status: true } } }, orderBy: { dispatch: { date: "asc" } } }),
      ]);
      console.log(`\n  DECLARER ${d.name} — purchase lines feeding the landed-cost average:`);
      const pools = new Map<string, { qty: number; cost: number; fee: number }>();
      for (const l of lines) {
        const counted = !l.purchase.voidedAt && l.quantity > 0;
        console.log(`    ${fmtDateInput(l.purchase.date)} purchase ${l.purchase.id} (${l.purchase.supplier.name}${l.purchase.invoiceNumber ? ` · ${l.purchase.invoiceNumber}` : ""}) line ${l.id}: qty ${l.quantity} × unitCost ${l.unitCost} + declarationFee ${l.declarationFee} = landed ${l.unitCost + l.declarationFee} ${l.purchase.currency}  rate=${l.purchase.exchangeRate ?? "—"}${counted ? "" : "  ** NOT counted (voided or zero quantity) **"}`);
        if (!counted) continue;
        const pool = pools.get(l.purchase.currency) ?? { qty: 0, cost: 0, fee: 0 };
        pool.qty += l.quantity; pool.cost += l.quantity * l.unitCost; pool.fee += l.quantity * l.declarationFee; pools.set(l.purchase.currency, pool);
      }
      for (const o of opening) {
        console.log(`    opening stock ${o.id}: qty ${o.quantity} × unitCost ${o.unitCost} ${o.currency}`);
        if (o.quantity <= 0) continue;
        const pool = pools.get(o.currency) ?? { qty: 0, cost: 0, fee: 0 };
        pool.qty += o.quantity; pool.cost += o.quantity * o.unitCost; pools.set(o.currency, pool);
      }
      console.log("  pools (one per purchase currency; the one with the MOST quantity supplies the displayed Unit Cost):");
      for (const [cur, pool] of pools) console.log(`    ${cur}: qty ${pool.qty}  avg supplier price ${pool.cost / pool.qty}  avg declaration fee ${pool.fee / pool.qty}  => avg LANDED ${(pool.cost + pool.fee) / pool.qty}`);
      console.log("  dispatches (reduce the quantity only; approved ones count):");
      for (const x of dispatched) console.log(`    ${fmtDateInput(x.dispatch.date)} dispatch ${x.dispatch.id} [${x.dispatch.status}] qty ${x.quantity} @ snapshot unitCost ${x.unitCost} ${x.currency}`);
      const row = (await getDeclarerStockRows(d.id)).find((r) => r.productId === p.id);
      console.log(row
        ? `  WHAT THE APP SHOWS: quantity ${row.quantity} | Declarer Unit Cost = Avg Landed Purchase Cost ${row.unitCost} ${row.currency} (= supplier ${row.supplierPrice} + fee ${row.declarationFee}; source ${row.unitCostSource}) | stockValue(native) ${row.stockValue} | stockValueCdf ${row.stockValueCdf} (÷ qty = ${row.quantity ? row.stockValueCdf / row.quantity : 0}) | stockValueUsd ${row.stockValueUsd}\n  vs Product baseCost ${p.baseCost} ${p.currency} — a separate value, NOT the unit cost (base − unit = ${p.baseCost - row.unitCost})`
        : "  (this declarer holds no stock of this product)");
    }
  }
}

if (require.main === module) {
  main().finally(() => prisma.$disconnect());
}
