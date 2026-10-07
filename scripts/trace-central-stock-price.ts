// READ-ONLY trace of ONE product's Central Stock Price. Only SELECTs.
//
// Replays, in the exact order the screens use, every inflow into Central Stock for the product
// and prints the four canonical inputs of each step —
//
//   Available Quantity, Available Stock Value, New Quantity, New Stock Value
//   Central Stock Price = (Available Stock Value + New Stock Value) / (Available Quantity + New Quantity)
//
// — then compares the final result with the price the Inventory page / reports display. Same
// loader (getCentralStockCostEvents) and same engine (lib/stockCosting.ts → lib/centralStockPrice.ts)
// as the screens, so this is the displayed number's own audit trail, not a second calculation.
//
// Usage:  npx tsx scripts/trace-central-stock-price.ts "<product name>"
//         DATABASE_URL="<production url>" npx tsx scripts/trace-central-stock-price.ts "AFRICA"
import { prisma } from "../lib/db";
import { getCentralBranch, getCentralStockCostEvents, getWarehouseStockRowsForWarehouses } from "../lib/distribution";
import { traceMovingAverageCost, type StockUnitCost } from "../lib/stockCosting";
import { getCurrentExchangeRate } from "../lib/currencySettlement";
import { fmtDateInput } from "../lib/format";

const n = (x: number) => x.toLocaleString(undefined, { maximumFractionDigits: 6 });
const when = (at: number) => (Number.isFinite(at) ? fmtDateInput(new Date(at)) : "(opening)");

async function main() {
  const [productName] = process.argv.slice(2);
  if (!productName) { console.log('usage: npx tsx scripts/trace-central-stock-price.ts "<product name>"'); return; }
  console.log(`READ-ONLY Central Stock Price trace — database: ${(process.env.DATABASE_URL ?? "").replace(/:\/\/[^@]*@/, "://***@")}`);
  const central = await getCentralBranch();
  if (!central) { console.log("no Central Branch configured"); return; }
  const [products, currentRate] = await Promise.all([
    prisma.product.findMany({ where: { name: { contains: productName, mode: "insensitive" } }, select: { id: true, name: true, unit: true, baseCost: true, currency: true, openingQuantity: true } }),
    getCurrentExchangeRate(),
  ]);
  if (products.length === 0) { console.log(`no product matching "${productName}"`); return; }
  const rate = currentRate?.rate ?? null;
  const [events, displayed] = await Promise.all([
    getCentralStockCostEvents(central.id, products, rate),
    getWarehouseStockRowsForWarehouses([central.id]).then((m) => m.get(central.id) ?? []),
  ]);
  for (const p of products) {
    // Native = the product's own currency (CDF or USD); cdf/usd companions exist on every step.
    const pick = (c: StockUnitCost) => c.native;
    console.log(`\nPRODUCT ${p.name} [${p.id}]  currency=${p.currency}  unit=${p.unit}  Product Base Cost=${n(p.baseCost)} (a separate value — NOT an input below unless a row has no cost of its own)  openingQuantity=${n(p.openingQuantity)}`);
    const { steps, outflows, final } = traceMovingAverageCost(events, p.id);
    if (steps.length === 0) console.log("  no costed inflow into Central Stock at all — the screen shows the documented fallback (Product Base Cost) for a product with no stock history");
    steps.forEach((s, i) => {
      const total = s.availableStockValue.native + s.newStockValue.native, qty = s.availableQuantity + s.newQuantity;
      console.log(`  #${i + 1} ${when(s.at)}  ${s.source}`);
      // Set New Price (2026-10-07): a deliberate valuation event — the price is SET, not averaged.
      if (s.source === "set new price") {
        console.log(`     Available Quantity    = ${n(s.availableQuantity)}   (carried at the new price from here)`);
        console.log(`     Central Stock Price   = SET TO ${n(pick(s.price))} ${p.currency}   (was ${n(s.availableQuantity ? pick(s.availableStockValue) / s.availableQuantity : 0)})`);
        return;
      }
      console.log(`     Available Quantity    = ${n(s.availableQuantity)}`);
      console.log(`     Available Stock Value = ${n(pick(s.availableStockValue))} ${p.currency}   (= ${n(s.availableQuantity)} × ${n(s.availableQuantity ? pick(s.availableStockValue) / s.availableQuantity : 0)})`);
      console.log(`     New Quantity          = ${n(s.newQuantity)}`);
      console.log(`     New Stock Value       = ${n(pick(s.newStockValue))} ${p.currency}   (= ${n(s.newQuantity)} × ${n(pick(s.newUnitCost))})`);
      console.log(`     Central Stock Price   = (${n(pick(s.availableStockValue))} + ${n(pick(s.newStockValue))}) / (${n(s.availableQuantity)} + ${n(s.newQuantity)}) = ${n(total)} / ${n(qty)} = ${n(pick(s.price))} ${p.currency}`);
    });
    if (outflows.length > 0) {
      console.log(`  stock OUT (quantity only — never re-prices): ${outflows.sort((a, b) => a.at - b.at).map((o) => `${when(o.at)} ${o.source ?? "out"} ${n(o.quantity)}`).join("; ")}`);
    }
    const row = displayed.find((r) => r.productId === p.id);
    const traced = final?.unitCost.native;
    console.log(`  FINAL (engine): quantity ${final ? n(final.quantity) : "—"} | Central Stock Price ${traced == null ? "—" : n(traced)} ${p.currency}`);
    console.log(`  DISPLAYED (Inventory / Central Stock Report / dashboard): available ${row ? n(row.available) : "—"} | unit cost ${row ? n(row.unitCost) : "—"} ${row?.costCurrency ?? ""} | stock value ${row ? n(row.stockValue) : "—"}`);
    if (row && traced != null) console.log(`  ${Math.abs(row.unitCost - traced) < 1e-9 ? "MATCH — the displayed price is exactly the formula's result" : "MISMATCH — the displayed price is NOT the formula's result; investigate"}`);
    else if (row && steps.length === 0) console.log(`  ${row.unitCost === p.baseCost ? "MATCH — displayed = documented base-cost fallback (no stock history)" : "MISMATCH — no costed history yet the displayed price is not the base-cost fallback"}`);
  }
  console.log("\nNothing was changed.");
}

if (require.main === module) {
  main().finally(() => prisma.$disconnect());
}
