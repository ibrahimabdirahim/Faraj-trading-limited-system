// READ-ONLY diagnostic: does every screen that shows "Declarer Stock" value report the SAME figure, and if not, exactly which declarer / product / FIFO layer explains the difference?
// Compares, at ONE instant and for CDF and USD separately:
//   1. Inventory → Declarer Stock total   (DeclarerStockTable: complete declarers only, group.valueIn[currency].total)
//   2. Management Reports / General Report (getManagementSummary().declarerStock and getGeneralReportUsd().declarerStock)
//   3. Declarer Stock Report               (getReportTable("declarer-stock") totals row)
//   4. Declarer Stock downloads            (buildDeclarerStockExport per declarer, summed)
//   5. a from-scratch recomputation from the FIFO layers (each layer's remaining units × landed cost, other currency at the layer's OWN saved rate)
// then prints the per-declarer / per-product / per-layer breakdown with purchase price, fee, transport, landed cost, currency, saved rate and converted value.
// Reads only (findMany / count through the app's own loaders); nothing is written. Credentials are never printed.
import Module from "node:module";
// The report/summary loaders touch next/cache & next/headers; outside Next they are stubbed (same as the test harness).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const M = Module as any; const origLoad = M._load;
M._load = function (request: string, ...rest: unknown[]) {
  if (request === "next/headers") return { cookies: async () => ({ get: () => undefined, set() {}, delete() {}, getAll: () => [] }), headers: async () => ({ get: () => null }) };
  if (request === "next/cache") return { revalidatePath() {}, revalidateTag() {}, unstable_cache: (f: unknown) => f };
  if (request === "next/navigation") return { redirect() {}, notFound() {} };
  return origLoad.call(this, request, ...rest);
};
/* eslint-disable @typescript-eslint/no-require-imports */
const { prisma } = require("../lib/db") as typeof import("../lib/db");
const { getDeclarerStockByDeclarer } = require("../lib/declarers") as typeof import("../lib/declarers");
const { getManagementSummary, getGeneralReportUsd } = require("../lib/managementSummary") as typeof import("../lib/managementSummary");
const { getReportTable } = require("../lib/reports") as typeof import("../lib/reports");
const { buildDeclarerStockExport, declarerRowValueIn } = require("../lib/inventoryExport") as typeof import("../lib/inventoryExport");
const { convertOneWay } = require("../lib/currencySettlementMath") as typeof import("../lib/currencySettlementMath");
/* eslint-enable @typescript-eslint/no-require-imports */

type Cur = "CDF" | "USD";
const n = (x: number, d = 4) => (Math.round(x * 10 ** d) / 10 ** d).toLocaleString("en-US", { maximumFractionDigits: d });
const close = (a: number, b: number) => Math.abs(a - b) <= Math.max(1e-6, Math.abs(b) * 1e-12);

async function main() {
  const stamp = new Date();
  console.log(`DECLARER STOCK VALUATION DIAGNOSTIC (read-only) — stock position as of ${stamp.toISOString()} (live, current position; no period filter applies to Declarer Stock)\n`);
  const groups = await getDeclarerStockByDeclarer();
  const summary = await getManagementSummary();
  const general = await getGeneralReportUsd(summary);
  const report = await getReportTable("declarer-stock", {});
  const problems: string[] = [];

  const inventory = (c: Cur) => groups.filter((g) => g.valueIn[c].complete).reduce((a, g) => a + g.valueIn[c].total, 0);
  const excluded = (c: Cur) => groups.filter((g) => !g.valueIn[c].complete).map((g) => g.declarerName);
  const reportTotal = { USD: Number(report.totals?.[1] ?? NaN), CDF: Number(report.totals?.[2] ?? NaN) };
  const exportTotal = (c: Cur) => groups.filter((g) => g.valueIn[c].complete).reduce((a, g) => a + buildDeclarerStockExport({ group: g, currency: c, generatedAt: "diag" }).totalValue, 0);
  // From-scratch recomputation: every remaining unit of every layer at its landed cost; other currency at the layer's OWN saved rate (never today's)
  const scratch = (c: Cur) => {
    let total = 0; const missing: string[] = [];
    for (const g of groups) for (const r of g.rows) for (const l of r.layers) {
      if (!(l.remaining > 0) || !l.costKnown) continue;
      const native = l.remaining * l.landedUnitCost; const from: Cur = l.currency === "USD" ? "USD" : "CDF";
      if (from === c) { total += native; continue; }
      const conv = native === 0 ? 0 : convertOneWay(native, from, l.exchangeRate ?? null);
      if (conv == null) missing.push(`${g.declarerName} / ${r.productName} / ${l.date}`); else total += conv;
    }
    return { total, missing };
  };

  console.log("1) TOTALS BY SOURCE");
  for (const c of ["USD", "CDF"] as Cur[]) {
    const rows: [string, number][] = [
      ["Inventory → Declarer Stock (table total)", inventory(c)],
      ["Management Reports / General Report (getManagementSummary)", c === "USD" ? summary.declarerStock.usd : summary.declarerStock.cdf],
      ...(c === "USD" ? [["General Report row (getGeneralReportUsd)", general.declarerStock] as [string, number]] : []),
      ["Declarer Stock Report (totals row)", reportTotal[c]],
      ["Declarer Stock downloads (Σ per-declarer exports)", exportTotal(c)],
      ["From-scratch FIFO recomputation", scratch(c).total],
    ];
    console.log(`  ${c}:`); for (const [name, v] of rows) console.log(`    ${name.padEnd(62)} ${n(v)}`);
    const ref = rows[0][1]; for (const [name, v] of rows) if (!close(v, ref)) problems.push(`${c}: "${name}" = ${n(v)} differs from Inventory ${n(ref)} by ${n(v - ref)}`);
    const ex = excluded(c); console.log(`    declarers excluded from the ${c} total (no saved rate for part of their stock): ${ex.length ? ex.join(", ") : "none"}`);
    const sc = scratch(c); if (sc.missing.length) console.log(`    layers with no usable saved rate into ${c}: ${sc.missing.join("; ")}`);
  }

  console.log("\n2) PER DECLARER (USD value | CDF value) — Σ products must equal the declarer value");
  for (const g of groups) {
    for (const c of ["USD", "CDF"] as Cur[]) {
      const sumRows = g.rows.reduce((a, r) => a + (declarerRowValueIn(r, c).value ?? 0), 0);
      if (g.valueIn[c].complete && !close(sumRows, g.valueIn[c].total)) problems.push(`${g.declarerName} ${c}: Σ product values ${n(sumRows)} ≠ declarer value ${n(g.valueIn[c].total)}`);
    }
    console.log(`  ${g.declarerName}: USD ${g.valueIn.USD.complete ? n(g.valueIn.USD.total, 4) : "incomplete"} | CDF ${g.valueIn.CDF.complete ? n(g.valueIn.CDF.total, 2) : "incomplete"} | ${g.rows.length} product(s), ${n(g.totalQuantity, 2)} units`);
  }

  console.log("\n3) PER PRODUCT / FIFO LAYER (remaining units only)");
  console.log("  declarer | product | layer date | supplier | remaining/original | purchase price | + fee | + transport | landed | cur | saved rate | layer value (own cur) | layer value USD");
  for (const g of groups) for (const r of g.rows) for (const l of r.layers) {
    if (!(l.remaining > 0)) continue; const native = l.remaining * l.landedUnitCost; const from: Cur = l.currency === "USD" ? "USD" : "CDF";
    const usd = !l.costKnown ? "uncosted" : from === "USD" ? n(native, 4) : (convertOneWay(native, "CDF", l.exchangeRate ?? null) == null ? "no saved rate" : n(convertOneWay(native, "CDF", l.exchangeRate ?? null) as number, 4));
    console.log(`  ${g.declarerName} | ${r.productName} | ${l.date} | ${l.supplierName || l.kind} | ${n(l.remaining, 2)}/${n(l.originalQuantity, 2)} | ${n(l.unitCost, 4)} | ${n(l.declarationFee, 4)} | ${n(l.transportCost, 4)} | ${n(l.landedUnitCost, 4)} | ${l.currency} | ${l.exchangeRate ?? "—"} | ${l.costKnown ? n(native, 4) : "uncosted"} | ${usd}`);
  }

  console.log("\n4) DASHBOARD 'Inventory Position' CONVENTION (not a valuation): native per-currency totals, never converted — intentionally different from the figures above.");
  const stockGroups = groups.length; const uncosted = groups.reduce((a, g) => a + g.rows.reduce((b, r) => b + r.unknownCostQuantity, 0), 0);
  console.log(`   declarers with stock: ${stockGroups}; units counted but not valued (no cost source): ${n(uncosted, 2)}`);

  console.log("\nRESULT");
  if (problems.length === 0) console.log("  ALL SOURCES AGREE at this instant (CDF and USD) — no difference to explain in the current data.");
  else { console.log("  DIFFERENCES FOUND:"); for (const p of problems) console.log("   - " + p); }
  console.log(`  Declarers in the database: ${await prisma.declarer.count()}; declarers with stock on hand: ${groups.length}. Nothing was written.`);
  process.exitCode = problems.length ? 1 : 0;
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exitCode = 2; }).finally(() => prisma.$disconnect());
