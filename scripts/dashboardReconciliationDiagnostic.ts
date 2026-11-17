// READ-ONLY Dashboard reconciliation: every Dashboard figure against its authoritative source, with an INDEPENDENT recomputation from the raw tables wherever one is feasible.
// Writes nothing (only findMany/count/aggregate through the app's own loaders and Prisma reads). Credentials are never printed. Works on any database it is pointed at.
//   Transport Payable  — Dashboard vs Transport Payable ledger/report vs raw-table recomputation (+ the USD equivalent the General Report / Transport report use)
//   Supplier Outstanding — Dashboard vs supplier accounts vs Supplier Outstanding report vs a second balance path vs raw recomputation for "plain" suppliers
//   Inventory quantities — Central (ledger per product), Declarer (raw purchases/openings/adjustments/dispatches), Branch (per-branch loader)
//   Total Stock Value  — the Dashboard's native-pool total vs the Inventory valuation in USD and in CDF
import Module from "node:module";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const M = Module as any; const origLoad = M._load;
M._load = function (request: string, ...rest: unknown[]) {
  if (request === "server-only") return {};
  if (request === "react") { const r = origLoad.call(this, request, ...rest); return { ...r, cache: (f: unknown) => f }; }
  if (request === "next/headers") return { cookies: async () => ({ get: () => undefined, set() {}, delete() {}, getAll: () => [] }), headers: async () => ({ get: () => null }) };
  if (request === "next/cache") return { revalidatePath() {}, revalidateTag() {}, unstable_cache: (f: unknown) => f };
  if (request === "next/navigation") return { redirect() {}, notFound() {} };
  return origLoad.call(this, request, ...rest);
};
/* eslint-disable @typescript-eslint/no-require-imports */
const { prisma } = require("../lib/db") as typeof import("../lib/db");
const dash = require("../lib/dashboardOverview") as typeof import("../lib/dashboardOverview");
const metrics = require("../lib/metrics") as typeof import("../lib/metrics");
const transport = require("../lib/transport") as typeof import("../lib/transport");
const drivers = require("../lib/drivers") as typeof import("../lib/drivers");
const decl = require("../lib/declarers") as typeof import("../lib/declarers");
const dist = require("../lib/distribution") as typeof import("../lib/distribution");
const mgmt = require("../lib/managementSummary") as typeof import("../lib/managementSummary");
const reports = require("../lib/reports") as typeof import("../lib/reports");
const { declarerRowValueIn } = require("../lib/inventoryExport") as typeof import("../lib/inventoryExport");
const { applyCurrencySettlementDirection } = require("../lib/currencySettlementMath") as typeof import("../lib/currencySettlementMath");
const { supplierPaymentAccountSign } = require("../lib/accountSigns") as typeof import("../lib/accountSigns");
/* eslint-enable @typescript-eslint/no-require-imports */

const f = (x: number, d = 2) => (Math.round(x * 10 ** d) / 10 ** d).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
const rows: { metric: string; dashboard: string; source: string; diff: string; ok: boolean; note?: string }[] = [];
const rec = (metric: string, dashboard: number, source: number, d = 2, note?: string) => { const diff = dashboard - source; rows.push({ metric, dashboard: f(dashboard, d), source: f(source, d), diff: f(diff, d), ok: Math.abs(diff) < 10 ** -(d - 0) / 2 + 1e-9, note }); };

async function main() {
  console.log(`DASHBOARD RECONCILIATION DIAGNOSTIC (read-only) — ${new Date().toISOString()} — Dashboard figures are CURRENT-POSITION snapshots, not period totals\n`);
  const overview = await dash.getDashboardOverview();

  // ------------------------------------------------------------------ 1. TRANSPORT
  console.log("1) TRANSPORT PAYABLE — the Dashboard follows the Faraj General Report's rule (sum of every driver's final balance, company perspective)");
  const pos = await drivers.getTransportPayablePosition(); const summaryT = await mgmt.getManagementSummary(); const generalT = await mgmt.getGeneralReportUsd(summaryT);
  rec("Transport Payable USD value (dashboard vs General Report row)", overview.transport.usdEquivalent, generalT.transport, 2);
  rec("Transport Payable USD value (dashboard vs shared position)", overview.transport.usdEquivalent, pos.usd, 2);
  rec("Transport Payable native CDF (dashboard vs summary)", overview.transport.cdf, summaryT.transport.cdf, 2); rec("Transport Payable native USD (dashboard vs summary)", overview.transport.usd, summaryT.transport.usd, 2);
  const h = pos.historical;
  console.log(`   drivers with a balance: ${pos.driversWithBalance}; native CDF ${f(-pos.nativeCdf, 0)} owed, native USD ${f(-pos.nativeUsd)} owed; valued in USD: ${f(h.usdEquivalent)} owed; CDF converted ${f(h.convertedCdf, 0)}, UNCONVERTED ${f(h.unconvertedCdf, 0)}; Finance-rate fallback items ${h.fallback.length}; no rate at all ${h.missing.length}`);
  for (const m of h.missing.slice(0, 10)) console.log(`      NO RATE: ${m.kind} ${m.ref} ${f(m.cdf, 0)} FC — ${m.reason}`);
  for (const m of h.fallback.slice(0, 10)) console.log(`      FINANCE-RATE FALLBACK: ${m.kind} ${m.ref} ${f(m.cdf, 0)} FC → ${f(m.usd)} USD — ${m.why}`);
  console.log(`   NOT in the driver sum (reported separately, never added silently): obligations with no driver CDF ${f(h.separate.unassigned.CDF, 0)} / USD ${f(h.separate.unassigned.USD)}; company opening balance CDF ${f(h.separate.companyOpening.CDF, 0)} / USD ${f(h.separate.companyOpening.USD)}`);
  const trRepOut = await transport.getTransportReportOutstanding();
  console.log(`   (for reference, the Transport REPORT's wider basis — every approved-source obligation + company opening: CDF ${f(trRepOut.CDF, 0)} / USD ${f(trRepOut.USD)} owed — intentionally a different measure)`);

  // ------------------------------------------------------------------ 2. SUPPLIERS
  console.log("\n2) SUPPLIER OUTSTANDING (negative = Faraj owes the supplier; each purchase with a saved rate is a debt expressed in BOTH currencies)");
  const supplierBalances = await metrics.getSuppliersWithBalances(); const sb = metrics.sumBalances(supplierBalances);
  rec("Supplier Outstanding CDF (dashboard vs Σ supplier accounts)", overview.suppliers.cdf, sb.cdf, 2); rec("Supplier Outstanding USD (dashboard vs Σ supplier accounts)", overview.suppliers.usd, sb.usd, 2);
  const asOf = await metrics.getSupplierBalancesAsOf(new Date(Date.now() + 86_400_000)); const sa = metrics.sumBalances(asOf);
  rec("Supplier Outstanding CDF (dashboard vs second path: balance as of tomorrow)", overview.suppliers.cdf, sa.cdf, 2); rec("Supplier Outstanding USD (dashboard vs second path)", overview.suppliers.usd, sa.usd, 2);
  const rpt = await reports.getReportTable("outstanding-balance", {}); const tot = rpt.totals;
  if (tot) { rec("Supplier Outstanding USD (dashboard vs Supplier Outstanding report totals row)", overview.suppliers.usd, Number(tot[1]), 2); rec("Supplier Outstanding CDF (dashboard vs Supplier Outstanding report totals row)", overview.suppliers.cdf, Number(tot[2]), 2); }
  if (tot) console.log(`   Supplier Outstanding report totals row: ${JSON.stringify(tot)} (columns: ${rpt.columns.join(" | ")})`);
  // raw recomputation for PLAIN suppliers (same-currency purchases, no cross-currency settlement flags, no goods settlements)
  const sups = await prisma.supplier.findMany({ select: { id: true, name: true, purchases: { where: { voidedAt: null }, select: { totalAmount: true, currency: true, exchangeRate: true, date: true } }, payments: { select: { amountCdf: true, amountUsd: true, usdSettlesCdf: true, cdfSettlesUsd: true, status: true, kind: true, date: true } }, goodsSettlements: { select: { status: true } }, openingBalance: true } });
  let plain = 0, complex = 0, plainBad = 0; const plainDash = { cdf: 0, usd: 0 }, plainRaw = { cdf: 0, usd: 0 }; const complexNames: string[] = [];
  const liveEnd = new Date(Date.now() + 86_400_000);
  for (const s of sups) {
    const isPlain = s.payments.every((p) => !p.usdSettlesCdf && !p.cdfSettlesUsd) && s.goodsSettlements.length === 0;
    const acc = supplierBalances.find((x) => x.id === s.id)!;
    if (!isPlain) { complex++; complexNames.push(s.name); continue; }
    plain++; const ob = s.openingBalance && s.openingBalance.effectiveDate <= liveEnd ? s.openingBalance : null; const since = (d: Date) => !ob || d >= ob.effectiveDate;
    let cdf = ob?.amountCdf ?? 0, usd = ob?.amountUsd ?? 0;
    for (const p of s.purchases.filter((x) => since(x.date))) { const a = applyCurrencySettlementDirection(p.currency === "CDF" ? p.totalAmount : 0, p.currency === "USD" ? p.totalAmount : 0, "both", p.exchangeRate ?? null); cdf -= a.cdf; usd -= a.usd; }   // a purchase carries its saved rate: it is a debt in BOTH currencies
    for (const p of s.payments.filter((x) => x.status === "approved" && since(x.date))) { const sign = supplierPaymentAccountSign(p.kind === "receive_cash" ? "receive_cash" : "payment"); cdf += sign * p.amountCdf; usd += sign * p.amountUsd; }
    plainDash.cdf += acc.balanceCdf; plainDash.usd += acc.balanceUsd; plainRaw.cdf += cdf; plainRaw.usd += usd;
    if (Math.abs(cdf - acc.balanceCdf) > 0.5 || Math.abs(usd - acc.balanceUsd) > 0.005) { plainBad++; console.log(`      MISMATCH ${s.name}: account ${f(acc.balanceCdf, 0)} FC / ${f(acc.balanceUsd)} USD vs raw ${f(cdf, 0)} FC / ${f(usd)} USD`); }
  }
  rec("Supplier Outstanding CDF — plain suppliers: account fold vs raw tables", plainDash.cdf, plainRaw.cdf, 2); rec("Supplier Outstanding USD — plain suppliers: account fold vs raw tables", plainDash.usd, plainRaw.usd, 2);
  console.log(`   suppliers: ${sups.length} (plain, independently recomputed: ${plain}, mismatches ${plainBad}; with cross-currency payments or goods settlements — verified through the canonical fold and the second path: ${complex}${complexNames.length ? ` [${complexNames.slice(0, 8).join(", ")}]` : ""})`);
  const voided = await prisma.supplierPurchase.count({ where: { voidedAt: { not: null } } }); const unapproved = await prisma.supplierPayment.count({ where: { status: { not: "approved" } } });
  console.log(`   excluded from balances by rule: ${voided} voided purchase(s), ${unapproved} non-approved payment(s)`);
  const unconv = supplierBalances.reduce((a, s) => ({ cdf: a.cdf + s.unconvertedCdf, usd: a.usd + s.unconvertedUsd }), { cdf: 0, usd: 0 });
  console.log(`   rows lacking a saved exchange rate (reported, never estimated): unconverted ${f(unconv.cdf, 0)} FC / ${f(unconv.usd)} USD`);

  // ------------------------------------------------------------------ 3. INVENTORY QUANTITIES
  console.log("\n3) INVENTORY QUANTITIES");
  const central = await dist.getCentralBranch();
  const centralRows = central ? ((await dist.getWarehouseStockRowsForWarehouses([central.id])).get(central.id) ?? []) : [];
  const products = await prisma.product.findMany({ select: { id: true, name: true, openingQuantity: true } }); const maps = central ? (await dist.getWarehouseStockMaps([central.id])).get(central.id)! : new Map<string, number>();
  rec("Central Stock units (dashboard vs Σ canonical quantity per product: movements + opening)", overview.centralStock.units, products.reduce((a, p) => a + dist.centralStockQuantity(maps, p), 0), 4);
  let ledgerSum = 0, ledgerBad = 0; const checkLedger = products.length <= 400;
  if (checkLedger) for (const p of products) { const items = (await dist.getProductTransactionHistoryPage(p.id, 0, 5000)).items.filter((r) => r.balance != null); const last = items.length ? (items[0].balance as number) : 0; ledgerSum += last; if (Math.abs(last - dist.centralStockQuantity(maps, p)) > 1e-9) ledgerBad++; }
  if (checkLedger) { rec("Central Stock units (dashboard vs Σ latest balance of each product's movement ledger)", overview.centralStock.units, ledgerSum, 4); console.log(`   products whose ledger balance ≠ canonical quantity: ${ledgerBad} of ${products.length}`); } else console.log(`   (ledger-per-product check skipped: ${products.length} products)`);
  console.log(`   Central products with negative stock: ${centralRows.filter((r) => r.available < 0).map((r) => `${r.productName} ${r.available}`).join("; ") || "none"}`);
  // Declarer — raw recomputation of every declarer × product net quantity
  const dec = await decl.getAllDeclarerStockRows(); const groups = await decl.getDeclarerStockByDeclarer();
  rec("Declarer Stock units (dashboard vs Σ per-declarer groups)", overview.declarerStock.units, groups.reduce((a, g) => a + g.totalQuantity, 0), 4);
  const pl = await prisma.supplierPurchaseLine.findMany({ where: { productId: { not: null }, purchase: { voidedAt: null, declarerId: { not: null } } }, select: { productId: true, quantity: true, purchase: { select: { declarerId: true } } } });
  const op = await prisma.declarerOpeningStock.findMany({ select: { declarerId: true, productId: true, quantity: true } }); const ad = await prisma.declarerStockAdjustment.findMany({ select: { declarerId: true, productId: true, quantity: true } });
  const dl = await prisma.declarerDispatchLine.findMany({ where: { dispatch: { status: "approved" } }, select: { productId: true, quantity: true, dispatch: { select: { declarerId: true } } } });
  const net = new Map<string, number>(); const add = (d: string | null | undefined, p: string | null, q: number) => { if (!d || !p) return; net.set(`${d}|${p}`, (net.get(`${d}|${p}`) ?? 0) + q); };
  for (const l of pl) add(l.purchase.declarerId, l.productId, l.quantity); for (const o of op) add(o.declarerId, o.productId, o.quantity); for (const a of ad) add(a.declarerId, a.productId, a.quantity); for (const l of dl) add(l.dispatch.declarerId, l.productId, -l.quantity);
  const rawUnits = [...net.values()].filter((v) => Math.abs(v) > 1e-9).reduce((a, v) => a + v, 0);
  rec("Declarer Stock units (dashboard vs raw tables: purchases + opening + adjustments − approved dispatches)", overview.declarerStock.units, rawUnits, 4);
  let declBad = 0; for (const g of groups) for (const r of g.rows) { const raw = net.get(`${g.declarerId}|${r.productId}`) ?? 0; if (Math.abs(raw - r.quantity) > 1e-9) { declBad++; console.log(`      MISMATCH ${g.declarerName} / ${r.productName}: engine ${r.quantity} vs raw ${raw}`); } }
  console.log(`   declarer×product rows whose engine quantity ≠ raw recomputation: ${declBad}; pending (not approved) dispatch lines excluded: ${await prisma.declarerDispatchLine.count({ where: { dispatch: { status: { not: "approved" } } } })}`);
  void dec;
  // Branch — per-branch loader vs the batched figure; negatives flagged
  const branches = await metrics.getBranchesWithGoodsBalances(); const ids = branches.map((b) => b.id); let perBranch = 0; const negBranch: string[] = [];
  for (const id of ids) { const r = ((await dist.getBranchStockRowsForBranches([id])).get(id) ?? []); for (const x of r) { perBranch += x.quantity; if (x.quantity < 0) negBranch.push(`${x.productName} @${branches.find((b) => b.id === id)?.name} ${x.quantity}`); } }
  rec("Branch Stock units (dashboard vs Σ each branch loaded separately)", overview.branchStock.units, perBranch, 4);
  console.log(`   branch×product rows with negative quantity: ${negBranch.slice(0, 8).join("; ") || "none"}${negBranch.length > 8 ? ` … +${negBranch.length - 8}` : ""}`);

  // ------------------------------------------------------------------ 4. TOTAL STOCK VALUE
  console.log("\n4) TOTAL STOCK VALUE — the Dashboard adds each stock's NATIVE-currency value in two pools (never converted)");
  const nativeUsd = overview.totalStockValue.usd, nativeCdf = overview.totalStockValue.cdf;
  const cNat = { USD: 0, CDF: 0 }, bNat = { USD: 0, CDF: 0 }; for (const r of centralRows) cNat[r.costCurrency === "USD" ? "USD" : "CDF"] += r.stockValue;
  const branchRowsAll = ids.length ? await dist.getBranchStockRowsForBranches(ids) : new Map(); for (const rs of branchRowsAll.values()) for (const r of rs) bNat[r.costCurrency === "USD" ? "USD" : "CDF"] += r.stockValue;
  rec("Native USD pool of the three stocks (dashboard category figures vs Central USD-cost + Declarer USD layers + Branch USD-cost)", overview.centralStock.usd + overview.declarerStock.usd + overview.branchStock.usd, cNat.USD + (dec.totalValueByCurrency.get("USD") ?? 0) + bNat.USD, 2);
  rec("Native CDF pool of the three stocks (dashboard category figures vs Central CDF-cost + Declarer CDF layers + Branch CDF-cost)", overview.centralStock.cdf + overview.declarerStock.cdf + overview.branchStock.cdf, cNat.CDF + (dec.totalValueByCurrency.get("CDF") ?? 0) + bNat.CDF, 0);
  // authoritative VALUATION (everything expressed in one currency at saved rates)
  const centralVal = (c: "USD" | "CDF") => { let t = 0, unvalued = 0; for (const r of centralRows) { const gap = c === "USD" ? r.rateGapUsd : r.rateGapCdf; if (gap && r.available !== 0) { unvalued++; continue; } t += c === "USD" ? r.stockValueUsd : r.stockValueCdf; } return { t, unvalued }; };
  const declVal = (c: "USD" | "CDF") => ({ t: groups.filter((g) => g.valueIn[c].complete).reduce((a, g) => a + g.valueIn[c].total, 0), unvalued: groups.filter((g) => !g.valueIn[c].complete).length });
  const branchVal = (c: "USD" | "CDF") => { let t = 0; for (const rs of branchRowsAll.values()) for (const r of rs) t += c === "USD" ? r.stockValueUsd : r.stockValueCdf; return t; };
  for (const c of ["USD", "CDF"] as const) {
    const cv = centralVal(c), dv = declVal(c), bv = branchVal(c); const total = cv.t + dv.t + bv;
    console.log(`   Inventory valuation in ${c}: Central ${f(cv.t)} (${cv.unvalued} product(s) not valued: no saved rate) + Declarer ${f(dv.t)} (${dv.unvalued} declarer(s) not valued) + Branch ${f(bv)} (branch carrying cost: other currency at the CURRENT company rate — existing convention, an estimate) = ${f(total)} ${c}`);
    console.log(`      (for reference) the OLD native-pool total for ${c}: ${f(c === "USD" ? nativeUsd : nativeCdf)} — it added each stock's own-currency value without converting`);
    rec(`Total Stock Value ${c} (dashboard vs Inventory valuation: Central + Declarer + Branch)`, c === "USD" ? overview.totalStockValue.usd : overview.totalStockValue.cdf, total, 2, `${cv.unvalued} Central product(s) and ${dv.unvalued} declarer(s) not valued`);
  }
  const uncosted = centralRows.filter((r) => !r.costed && r.available !== 0).length; console.log(`   Central products on hand with no recorded cost: ${uncosted}; declarer units with no cost source: ${groups.reduce((a, g) => a + g.rows.reduce((b, r) => b + r.unknownCostQuantity, 0), 0)}; Declarer value uses ${groups.reduce((a, g) => a + g.rows.filter((r) => declarerRowValueIn(r, "USD").basis === "company-rate").length, 0)} company-rate-estimated row(s) in USD`);

  console.log("\nRECONCILIATION TABLE");
  console.log("  Metric | Dashboard | Authoritative source | Difference | Result");
  for (const r of rows) console.log(`  ${r.metric} | ${r.dashboard} | ${r.source} | ${r.diff} | ${r.ok ? "MATCH" : "DIFFERENCE"}`);
  const bad = rows.filter((r) => !r.ok); console.log(`\nSUMMARY: ${rows.length - bad.length}/${rows.length} comparisons match${bad.length ? `; DIFFERENCES: ${bad.map((b) => b.metric).join(" || ")}` : ""}. Nothing was written.`);
  process.exitCode = bad.length ? 1 : 0;
}
main().catch((e) => { console.error(e instanceof Error ? e.stack : e); process.exitCode = 2; }).finally(() => prisma.$disconnect());
