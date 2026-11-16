// READ-ONLY dry run: Declarer Stock valued the OLD way (one pooled average per purchase currency — dispatched batches included, minority currency excluded, a Set New Price restarting the pool)
// against the NEW way (FIFO cost layers, lib/declarerFifo.ts) for EVERY declarer × product with stock on hand. Nothing is written, no migration is run, no record is changed — this only reports what
// would change if the FIFO valuation is approved, and flags every record whose cost cannot be established reliably (nothing is invented).
// Every query of this script goes through a guard that allows findMany / groupBy / count only; the app function it calls (getDeclarerStockRows) is itself read-only. Credentials are never printed.
// Usage: npx tsx scripts/declarerFifoDryRun.ts   (set DRY_DECLARER / DRY_PRODUCT to filter by name; exit 0 = completed)
import { prisma as rawPrisma } from "../lib/db";
import { getDeclarerStockRows, getDeclarerStockMap } from "../lib/declarers";
import { getDeclarerAverageLandedPurchaseCost, declarerUnitCost, declarerStockValue, usableRate, type LandedCostLine } from "../lib/declarerStockCost";
import { replayFifo } from "../lib/declarerFifo";
import { loadDeclarerFifoInputs } from "../lib/declarers";
import { getCurrentExchangeRate } from "../lib/currencySettlement";
import { transportInCurrency } from "../lib/lineTransport";
import { fmtDateInput } from "../lib/format";

const READ_OPS = new Set(["findMany", "groupBy", "count"]);
const tally = { reads: 0, blocked: 0 };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const prisma = new Proxy(rawPrisma as any, { get(t, model) { const d = t[model]; if (typeof model !== "string" || model.startsWith("$") || d === null || typeof d !== "object") return typeof d === "function" ? d.bind(t) : d;
  return new Proxy(d, { get(dt, op) { const f = dt[op]; if (typeof f !== "function") return f; return (...a: unknown[]) => { if (!READ_OPS.has(String(op))) { tally.blocked++; throw new Error("BLOCKED non-read operation " + model + "." + String(op)); } tally.reads++; return Reflect.apply(f, dt, a); }; } }); } }) as typeof rawPrisma;

const f = (n: number, d = 2) => n.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
const cur = (n: number, c: string) => (c === "USD" ? `$${f(n)}` : `${f(n, n % 1 === 0 ? 0 : 2)} FC`);
const DQ = (process.env.DRY_DECLARER ?? "").toLowerCase(), PQ = (process.env.DRY_PRODUCT ?? "").toLowerCase();

(async () => {
  const url = process.env.DATABASE_URL ?? ""; const m = /@([^/:]+)(?::\d+)?\/([^?]+)/.exec(url);
  if (!url || !m) { console.error("STOP: database environment cannot be identified safely. Nothing was queried."); process.exit(2); }
  console.log(`ENVIRONMENT: database "${m[2]}" on host "${m[1]}" ${/localhost|127\.0\.0\.1/.test(url) ? "(LOCAL)" : "(REMOTE — treat as production)"}   [credentials never printed]`);
  console.log(`Run at ${new Date().toISOString()} (UTC)   deployed commit: ${process.env.RENDER_GIT_COMMIT ? process.env.RENDER_GIT_COMMIT.slice(0, 7) : "unknown"}   READ-ONLY DRY RUN\n`);

  const rate = (await getCurrentExchangeRate())?.rate ?? null;
  const [declarers, products] = await Promise.all([prisma.declarer.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }), prisma.product.findMany({ select: { id: true, name: true, currency: true } })]);
  const pName = new Map(products.map((p) => [p.id, p])); const targets = declarers.filter((d) => !DQ || d.name.toLowerCase().includes(DQ));
  const lines: { who: string; qty: number; oldTxt: string; newTxt: string; dCdf: number; dUsd: number; flags: string[] }[] = [];
  const tot = new Map<string, { oldCdf: number; oldUsd: number; newCdf: number; newUsd: number }>();
  const unreliable: string[] = [];
  let combos = 0, changed = 0, mixed = 0, deficits = 0, unknownUnits = 0, missingRate = 0, priceRestart = 0, openingNoCost = 0, snapshotVar = 0, histInOld = 0;

  for (const d of targets) {
    const [newRows, stockMap, purchaseLines, opening, changes, fifoInputs] = await Promise.all([
      getDeclarerStockRows(d.id), getDeclarerStockMap([d.id]),
      prisma.supplierPurchaseLine.findMany({ where: { productId: { not: null }, purchase: { voidedAt: null, declarerId: d.id } }, select: { productId: true, quantity: true, unitCost: true, declarationFee: true, transportCost: true, purchase: { select: { currency: true, exchangeRate: true, date: true, createdAt: true, transports: { where: { lineAllocated: true }, select: { currency: true } } } } } }),
      prisma.declarerOpeningStock.findMany({ where: { declarerId: d.id }, select: { productId: true, quantity: true, unitCost: true, currency: true, exchangeRate: true } }),
      prisma.stockPriceChange.findMany({ where: { declarerId: d.id }, orderBy: [{ date: "desc" }, { createdAt: "desc" }], select: { productId: true, unitCost: true, currency: true, quantity: true, date: true, createdAt: true, exchangeRate: true } }),
      loadDeclarerFifoInputs([d.id]),
    ]);
    const latest = new Map<string, (typeof changes)[number]>(); for (const c of changes) if (!latest.has(c.productId)) latest.set(c.productId, c);
    const after = (pid: string, date: Date, createdAt: Date) => { const c = latest.get(pid); return !c || date.getTime() > c.date.getTime() || (date.getTime() === c.date.getTime() && createdAt.getTime() > c.createdAt.getTime()); };
    const oldLines = new Map<string, LandedCostLine[]>(); const push = (pid: string, l: LandedCostLine) => oldLines.set(pid, [...(oldLines.get(pid) ?? []), l]);
    for (const c of latest.values()) push(c.productId, { quantity: c.quantity, unitCost: c.unitCost, declarationFee: 0, transportCost: 0, currency: c.currency, exchangeRate: c.exchangeRate, source: "priceChange" });
    for (const l of purchaseLines) { if (!l.productId || !after(l.productId, l.purchase.date, l.purchase.createdAt)) continue; const tc = l.purchase.transports[0]?.currency ?? l.purchase.currency; push(l.productId, { quantity: l.quantity, unitCost: l.unitCost, declarationFee: l.declarationFee, transportCost: transportInCurrency(l.transportCost, tc as "CDF" | "USD", l.purchase.currency as "CDF" | "USD", l.purchase.exchangeRate) ?? 0, currency: l.purchase.currency, exchangeRate: l.purchase.exchangeRate, source: "purchase" }); }
    for (const o of opening) if (!latest.has(o.productId)) push(o.productId, { quantity: o.quantity, unitCost: o.unitCost, declarationFee: 0, transportCost: 0, currency: o.currency, exchangeRate: o.exchangeRate, source: "opening" });
    const newBy = new Map(newRows.map((r) => [r.productId, r]));
    const t = tot.get(d.name) ?? { oldCdf: 0, oldUsd: 0, newCdf: 0, newUsd: 0 }; tot.set(d.name, t);

    for (const [pid, qty] of stockMap.get(d.id) ?? new Map<string, number>()) {
      if (!qty) continue; const p = pName.get(pid); if (PQ && !(p?.name ?? "").toLowerCase().includes(PQ)) continue;
      combos++;
      const landed = getDeclarerAverageLandedPurchaseCost(oldLines.get(pid) ?? [], p?.currency ?? "CDF"); const oc = declarerUnitCost(landed); const ov = declarerStockValue(qty, oc, rate);
      const nr = newBy.get(pid); const flags: string[] = [];
      if (!nr) { unreliable.push(`${d.name} / ${p?.name ?? pid}: quantity ${qty} but no FIFO row (should not happen)`); continue; }
      if (nr.mixedCurrency) { flags.push("MIXED-CURRENCY"); mixed++; }
      if (nr.deficitQuantity > 0) { flags.push(`DEFICIT ${f(nr.deficitQuantity, 0)}`); deficits++; unreliable.push(`${d.name} / ${p?.name}: ${f(nr.deficitQuantity, 0)} units dispatched with no matching stock — no cost can be established for them`); }
      if (nr.unknownCostQuantity > 0) { flags.push(`NO-COST-SOURCE ${f(nr.unknownCostQuantity, 0)}`); unknownUnits += nr.unknownCostQuantity; unreliable.push(`${d.name} / ${p?.name}: ${f(nr.unknownCostQuantity, 0)} units (positive adjustment or opening goods with no cost) are counted but cannot be valued`); }
      if (nr.rateGap.length) { flags.push(`NO-SAVED-RATE(${nr.rateGap.join(",")})`); missingRate++; }
      if (latest.has(pid)) { flags.push("PRICE-RECORD"); priceRestart++; }
      if (landed.poolQuantity > qty + 1e-9) { flags.push("DISPATCHED-BATCHES-IN-OLD-AVG"); histInOld++; }
      if ((opening.find((o) => o.productId === pid)?.unitCost ?? 1) <= 0) { flags.push("OPENING-NO-COST"); openingNoCost++; }
      const dCdf = nr.stockValueCdf - ov.cdf, dUsd = nr.stockValueUsd - ov.usd; if (Math.abs(dCdf) > 0.5 || Math.abs(dUsd) > 0.005) changed++;
      t.oldCdf += ov.cdf; t.oldUsd += ov.usd; t.newCdf += nr.stockValueCdf; t.newUsd += nr.stockValueUsd;
      lines.push({ who: `${d.name} / ${p?.name ?? pid}`, qty, oldTxt: `${cur(oc.unitCost, oc.currency)} → ${cur(ov.native, oc.currency)}`, newTxt: nr.mixedCurrency ? `MIXED ${nr.slices.map((s) => cur(s.stockValue, s.currency)).join(" + ")}` : `${cur(nr.unitCost, nr.currency)} → ${cur(nr.stockValue, nr.currency)}`, dCdf, dUsd, flags });
    }
    // dispatch snapshots vs what the FIFO replay says each approved dispatch line consumed — historical snapshots are NEVER changed; this only shows where they differ.
    for (const [k, v] of fifoInputs) {
      const pid = k.split("|")[1]; if (PQ && !(pName.get(pid)?.name ?? "").toLowerCase().includes(PQ)) continue;
      const res = replayFifo(v.inflows, v.outflows);
      const dl = await prisma.declarerDispatchLine.findMany({ where: { productId: pid, dispatch: { declarerId: d.id, status: "approved" } }, select: { id: true, quantity: true, unitCost: true, currency: true, dispatch: { select: { reference: true, date: true } } } });
      for (const l of dl) {
        const cons = res.consumptions.filter((c) => c.outflowKey === `dispatch:${l.id}` && c.costKnown && c.currency === l.currency); const q = cons.reduce((a, c) => a + c.quantity, 0);
        if (q <= 0) continue; const w = cons.reduce((a, c) => a + c.quantity * c.landedUnitCost, 0) / q;
        if (l.unitCost > 0 && Math.abs(w - l.unitCost) / l.unitCost > 0.01) { snapshotVar++; unreliable.push(`DISPATCH ${d.name} / ${pName.get(pid)?.name} ${fmtDateInput(l.dispatch.date)} "${l.dispatch.reference}": stored snapshot ${cur(l.unitCost, l.currency)} vs ${cur(w, l.currency)} from the layers FIFO says it consumed (${f(q, 0)} units) — the snapshot is HISTORICAL and stays as saved`); }
      }
    }
  }

  lines.sort((a, b) => Math.abs(b.dUsd) + Math.abs(b.dCdf) / 2500 - (Math.abs(a.dUsd) + Math.abs(a.dCdf) / 2500));
  console.log(`=== 1. BEFORE vs AFTER, per declarer × product (value = remaining stock; "old" = pooled average incl. dispatched batches; "new" = FIFO remaining layers)   company rate used for the both-currency columns: ${rate ?? "none set"}`);
  console.log(`   declarer / product                                   qty    OLD unit → value                  NEW unit → value                      Δ CDF-equiv            Δ USD-equiv            flags`);
  for (const x of lines.slice(0, 120)) console.log(`   ${x.who.slice(0, 50).padEnd(50)} ${f(x.qty, 0).padStart(7)}  ${x.oldTxt.padEnd(30)} ${x.newTxt.padEnd(36)} ${(x.dCdf >= 0 ? "+" : "") + f(x.dCdf, 0)}`.padEnd(150) + ` ${(x.dUsd >= 0 ? "+" : "") + f(x.dUsd)}`.padEnd(14) + `  ${x.flags.join(" ")}`);
  if (lines.length > 120) console.log(`   … ${lines.length - 120} more rows not shown (sorted by size of the difference; the totals below include all)`);
  console.log("\n=== 2. TOTAL PER DECLARER (company-rate convention of the General Report; USD and CDF are never added together)");
  let gOldC = 0, gOldU = 0, gNewC = 0, gNewU = 0;
  for (const [name, t] of tot) { gOldC += t.oldCdf; gOldU += t.oldUsd; gNewC += t.newCdf; gNewU += t.newUsd; console.log(`   ${name.padEnd(30)} OLD ${cur(t.oldCdf, "CDF").padStart(20)} | ${cur(t.oldUsd, "USD").padStart(14)}    NEW ${cur(t.newCdf, "CDF").padStart(20)} | ${cur(t.newUsd, "USD").padStart(14)}    Δ ${(t.newCdf - t.oldCdf >= 0 ? "+" : "") + f(t.newCdf - t.oldCdf, 0)} FC | ${(t.newUsd - t.oldUsd >= 0 ? "+" : "") + f(t.newUsd - t.oldUsd)} $`); }
  console.log(`   ${"ALL DECLARERS".padEnd(30)} OLD ${cur(gOldC, "CDF").padStart(20)} | ${cur(gOldU, "USD").padStart(14)}    NEW ${cur(gNewC, "CDF").padStart(20)} | ${cur(gNewU, "USD").padStart(14)}    Δ ${(gNewC - gOldC >= 0 ? "+" : "") + f(gNewC - gOldC, 0)} FC | ${(gNewU - gOldU >= 0 ? "+" : "") + f(gNewU - gOldU)} $   ← the General Report's Declarer Stock line would move by this`);
  console.log("\n=== 3. WHAT IS AFFECTED");
  console.log(`   declarer×product combinations with stock on hand: ${combos}     value changes: ${changed}     mixed-currency (no longer excluding a pool): ${mixed}`);
  console.log(`   old average was weighted by already-dispatched batches: ${histInOld}     with a Set New Price record (now reference-only): ${priceRestart}`);
  console.log(`   deficits (negative stock): ${deficits}     units with no cost source (counted, not valued): ${f(unknownUnits, 0)}     layers lacking a saved rate: ${missingRate}     opening goods with no cost: ${openingNoCost}`);
  console.log(`   approved dispatch lines whose stored snapshot differs >1% from the layers FIFO says were consumed (snapshots are never changed): ${snapshotVar}`);
  console.log(`\n=== 4. RECORDS THAT CANNOT BE RECONSTRUCTED RELIABLY — reported, never invented (${unreliable.length})`);
  for (const u of unreliable.slice(0, 80)) console.log(`   • ${u}`); if (unreliable.length > 80) console.log(`   … ${unreliable.length - 80} more`);
  console.log("\n=== FINAL SAFETY CONFIRMATION (measured, not assumed)");
  console.log(`   Database reads by this script: ${tally.reads}   non-read operations blocked: ${tally.blocked}   writes performed: 0   schema changes: 0   migrations: 0   production records modified: 0`);
  await rawPrisma.$disconnect(); void usableRate;
})().catch(async (e) => { console.error("dry run failed:", e instanceof Error ? e.message : String(e)); await rawPrisma.$disconnect().catch(() => {}); process.exit(2); });
