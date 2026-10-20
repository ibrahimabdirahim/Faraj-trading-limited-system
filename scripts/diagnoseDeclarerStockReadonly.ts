// READ-ONLY production diagnostic for Inventory → Declarer Stock (2026-10-20).
//
//   DIAG_DATABASE_URL="<production connection string>" npx tsx scripts/diagnoseDeclarerStockReadonly.ts
//
// Safety (enforced by the database, not by convention): the session is set to READ ONLY and self-tested with a
// rejected write before anything runs; raw queries additionally run in READ ONLY transactions; the only app code
// called is the existing read loaders (inspected: no write verbs reachable). Nothing printed contains a credential
// (only the database name and whether the host looks like Render). It never touches DATABASE_URL.
// Prefer a read-only database role; this guard is a second line of defence.
//
// It answers, from the target database's OWN records: (1) is the schema/migration set the deployed
// code expects present; (2) what the Declarer Stock card shows in CDF vs USD; (3) the exact purchase /
// Opening Goods / Set New Price records that make a declarer's OTHER-currency value "—"; (4) independent SQL quantity reconciliation.
import fs from "node:fs";
import path from "node:path";
const url = process.env.DIAG_DATABASE_URL;
if (!url) { console.error("Set DIAG_DATABASE_URL (a read-only connection string is best)."); process.exit(2); }
// One pooled connection, so the session-level READ ONLY set below applies to EVERY query the app loaders
// make (lib/db.ts keeps an explicit connection_limit instead of its default of 15).
process.env.DATABASE_URL = /[?&]connection_limit=/.test(url) ? url.replace(/([?&]connection_limit=)\d+/, "$11") : `${url}${url.includes("?") ? "&" : "?"}connection_limit=1`;

(async () => {
  const { prisma } = await import("../lib/db");
  const { getDeclarerStockByDeclarer, getDeclarerStockMap } = await import("../lib/declarers");
  const ro = <T = Record<string, unknown>>(sql: string) => prisma.$transaction(async (tx) => { await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY"); return tx.$queryRawUnsafe<T[]>(sql); });
  const n = (x: unknown) => Number(x ?? 0);
  const usable = (r: unknown) => r != null && Number.isFinite(Number(r)) && Number(r) > 0;
  // Database-enforced read-only for the WHOLE session (loaders included), then PROVE it: a no-op UPDATE through the
  // same client must be rejected (Postgres 25006). If it is not, abort before any app code runs.
  await prisma.$executeRawUnsafe("SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY");
  try { await prisma.$executeRawUnsafe(`update "Setting" set value = value where false`); console.error("ABORT: the session accepted a write — refusing to continue."); process.exit(3); }
  catch (e) { if (!/25006|read-only transaction/i.test(String((e as Error).message))) { console.error("ABORT: read-only self-test failed unexpectedly:", String((e as Error).message).split("\n").filter(Boolean).slice(-1)[0]); process.exit(3); } }
  const host = new URL(url).hostname;
  const db = (await ro<{ db: string }>("select current_database() db"))[0].db;
  console.log(`target: database "${db}" · host ${/render\.com$/.test(host) ? "(Render)" : /^(localhost|127\.)/.test(host) ? "(local)" : "(other)"}`);

  // 1. Migrations the repo expects vs applied
  const repo = fs.readdirSync(path.join(__dirname, "../database/prisma/migrations")).filter((d) => /^\d/.test(d)).sort();
  const applied = new Map((await ro<{ migration_name: string; finished_at: Date | null; rolled_back_at: Date | null }>(`select migration_name, finished_at, rolled_back_at from _prisma_migrations`)).map((r) => [r.migration_name, r]));
  const pending = repo.filter((m) => !applied.get(m)?.finished_at || applied.get(m)?.rolled_back_at);
  console.log(`\n1. MIGRATIONS: repo ${repo.length}, applied ${repo.length - pending.length}, NOT applied: ${pending.length ? pending.join(", ") : "none"}`);
  const col = await ro(`select 1 from information_schema.columns where table_name='DeclarerOpeningStock' and column_name='exchangeRate'`);
  console.log(`   DeclarerOpeningStock.exchangeRate column: ${col.length ? "present" : "MISSING → the Declarer Stock queries fail (Prisma P2022) until migration 20261019120000 is applied"}`);

  // 2. What the card shows
  let groups: Awaited<ReturnType<typeof getDeclarerStockByDeclarer>> = [];
  try { groups = await getDeclarerStockByDeclarer(); } catch (e) { console.log(`\n2. LOADER FAILED: ${(e as Error).message.split("\n").filter(Boolean).slice(-1)[0]}`); }
  console.log(`\n2. DECLARER STOCK CARD (loader output, ${groups.length} declarer(s) with stock):`);
  for (const g of groups) {
    const c = g.valueIn.CDF, u = g.valueIn.USD;
    console.log(`   ${g.declarerName.padEnd(22)} products=${g.rows.length} qty=${g.totalQuantity}  CDF: ${c.complete ? c.total : "— (" + c.unconvertibleRows + " product(s) with no usable rate)"}  USD: ${u.complete ? Number(u.total.toFixed(2)) : "— (" + u.unconvertibleRows + " product(s) with no usable rate)"}`);
  }
  const vC = groups.filter((g) => g.valueIn.CDF.complete).length, vU = groups.filter((g) => g.valueIn.USD.complete).length;
  console.log(`   rows shown: CDF view ${groups.length}, USD view ${groups.length} (always equal) · valued: CDF ${vC}/${groups.length}, USD ${vU}/${groups.length}`);
  if (vU < groups.length || vC < groups.length) console.log("   ⚠ some declarers show \"—\" in one currency: that is a missing-rate valuation, not a missing row.");

  // 3. WHY a value is unavailable — the exact blocking records, using the loader's own pool rules.
  // A product's other-currency value is blank when ANY line feeding its current pool (same currency as the pool) has no
  // usable rate. The pool is: the latest Set New Price restart line (if any) + purchases dated AFTER it; otherwise Opening
  // Goods + every live purchase line. Lines superseded by a Set New Price do not count (as in lib/declarers.ts).
  const { fmtDateInput } = await import("../lib/format");
  const day = (d: Date | null | undefined) => (d ? fmtDateInput(new Date(d)) : "—");
  const rateText = (r: unknown) => (r == null ? "null" : String(r));
  let blockedProducts = 0; const kinds = { purchase: 0, opening: 0, priceChange: 0, noLines: 0 };
  console.log("\n3. WHY \"—\"? Blocking records per declarer/product (a nonzero pool whose other-currency value is unavailable):");
  for (const g of groups) for (const r of g.rows) {
    const other = r.currency === "USD" ? "CDF" : "USD";
    if (r.stockValue === 0 || r.valueAtPurchaseRates[other] != null) continue;
    blockedProducts++;
    const chg = (await ro<{ rate: unknown; currency: string; date: Date; created: Date }>(`select "exchangeRate" rate, currency, date, "createdAt" created from "StockPriceChange" where "declarerId"='${g.declarerId}' and "productId"='${r.productId}' order by date desc, "createdAt" desc limit 1`))[0];
    const blockers: string[] = [];
    if (chg) {
      if (chg.currency === r.currency && !usable(chg.rate)) { kinds.priceChange++; blockers.push(`Set New Price on ${day(chg.date)} (${chg.currency}) rate=${rateText(chg.rate)}`); }
    } else {
      for (const o of await ro<{ rate: unknown; currency: string; q: unknown }>(`select "exchangeRate" rate, currency, quantity q from "DeclarerOpeningStock" where "declarerId"='${g.declarerId}' and "productId"='${r.productId}'`))
        if (o.currency === r.currency && !usable(o.rate)) { kinds.opening++; blockers.push(`Opening Goods line (${o.currency}, qty ${n(o.q)}) rate=${rateText(o.rate)}`); }
    }
    const after = chg ? `and (sp.date > '${new Date(chg.date).toISOString()}' or (sp.date = '${new Date(chg.date).toISOString()}' and sp."createdAt" > '${new Date(chg.created).toISOString()}'))` : "";
    for (const l of await ro<{ id: string; inv: string; d: Date; rate: unknown; q: unknown }>(`select sp.id, sp."invoiceNumber" inv, sp.date d, sp."exchangeRate" rate, l.quantity q from "SupplierPurchaseLine" l join "SupplierPurchase" sp on sp.id=l."purchaseId" where sp."declarerId"='${g.declarerId}' and sp."voidedAt" is null and l."productId"='${r.productId}' and sp.currency='${r.currency}' and l.quantity > 0 ${after}`))
      if (!usable(l.rate)) { kinds.purchase++; blockers.push(`Purchase …${l.id.slice(-6)}${l.inv ? ` inv "${l.inv}"` : ""} ${day(l.d)} qty ${n(l.q)} rate=${rateText(l.rate)}`); }
    if (blockers.length === 0) { kinds.noLines++; blockers.push("no line in the pool currency carries a quantity (pool has no cost history, or only other-currency lines) — not a missing rate; inspect the product's lines"); }
    console.log(`   ${g.declarerName} / ${r.productName} [${r.currency} pool, qty ${r.quantity}] → ${other} unavailable because:\n      - ${blockers.join("\n      - ")}`);
  }
  console.log(`   blocked products: ${blockedProducts} (blocking lines: purchases ${kinds.purchase}, Opening Goods ${kinds.opening}, Set New Price ${kinds.priceChange}; products with no explainable line ${kinds.noLines})`);
  console.log("   Supported fix: enter the REAL historical rate on the purchase (Edit Purchase), on each Opening Goods line (Edit Declarer), never today's rate. Set New Price records need an authorized correction.");
  const usdPurch = await ro<{ declarer: string }>(`select distinct d.name declarer from "SupplierPurchase" sp join "Declarer" d on d.id=sp."declarerId" where sp."voidedAt" is null and sp.currency='USD'`);
  if (usdPurch.length) console.log(`   (info) declarers with USD-currency purchases: ${usdPurch.map((x) => x.declarer).join(", ")} — confirm the unit prices really are USD amounts`);

  // 3b. MIXED-CURRENCY PRODUCTS — the weighted-average pool uses only the MAJORITY currency's lines (lib/declarerStockCost.ts),
  // so a product bought in BOTH CDF and USD has its minority-currency lines left out of the unit cost and of both valuations.
  // Lists every declarer/product with live purchase or Opening Goods lines in both currencies (approximate: ignores Set New Price restarts).
  const mix = new Map<string, { d: string; p: string; cdf: number; usd: number }>();
  for (const r of await ro<{ d: string; p: string; pid: string; c: string; q: unknown }>(`select d.name d, pr.name p, l."productId" pid, sp.currency c, sum(l.quantity) q from "SupplierPurchaseLine" l join "SupplierPurchase" sp on sp.id=l."purchaseId" join "Declarer" d on d.id=sp."declarerId" join "Product" pr on pr.id=l."productId" where sp."voidedAt" is null and l.quantity > 0 group by 1,2,3,4
    union all select d.name, pr.name, o."productId", o.currency, sum(o.quantity) from "DeclarerOpeningStock" o join "Declarer" d on d.id=o."declarerId" join "Product" pr on pr.id=o."productId" where o.quantity > 0 group by 1,2,3,4`)) {
    const k = `${r.d}|${r.pid}`; const e = mix.get(k) ?? { d: r.d, p: r.p, cdf: 0, usd: 0 }; if (r.c === "USD") e.usd += n(r.q); else e.cdf += n(r.q); mix.set(k, e);
  }
  const mixed = [...mix.values()].filter((e) => e.cdf > 0 && e.usd > 0);
  console.log(`\n3b. MIXED-CURRENCY PRODUCTS (lines in both CDF and USD): ${mixed.length}`);
  for (const e of mixed) console.log(`   ${e.d} / ${e.p}: CDF lines qty ${e.cdf}, USD lines qty ${e.usd} → valued from the ${e.cdf >= e.usd ? "CDF" : "USD"} lines only; ${Math.round((100 * Math.min(e.cdf, e.usd)) / (e.cdf + e.usd))}% of the purchased quantity is outside the average`);
  if (mixed.length === 0) console.log("   none — the one-currency pool rule loses nothing for this data.");

  // 4. Independent quantity reconciliation
  const exp = new Map<string, number>(); const add = (k: string, v: number) => exp.set(k, (exp.get(k) ?? 0) + v);
  for (const r of await ro<{ d: string; p: string; s: unknown }>(`select "declarerId" d, "productId" p, sum(quantity) s from "DeclarerOpeningStock" group by 1,2`)) add(`${r.d}|${r.p}`, n(r.s));
  for (const r of await ro<{ d: string; p: string; s: unknown }>(`select sp."declarerId" d, l."productId" p, sum(l.quantity) s from "SupplierPurchaseLine" l join "SupplierPurchase" sp on sp.id=l."purchaseId" where sp."declarerId" is not null and sp."voidedAt" is null and l."productId" is not null group by 1,2`)) add(`${r.d}|${r.p}`, n(r.s));
  for (const r of await ro<{ d: string; p: string; s: unknown }>(`select dd."declarerId" d, l."productId" p, sum(l.quantity) s from "DeclarerDispatchLine" l join "DeclarerDispatch" dd on dd.id=l."dispatchId" where dd.status='approved' group by 1,2`)) add(`${r.d}|${r.p}`, -n(r.s));
  const ids = (await ro<{ id: string }>(`select id from "Declarer"`)).map((d) => d.id); let pools = 0, mism = 0;
  try {
    const map = await getDeclarerStockMap(ids);
    for (const id of ids) { const m = map.get(id) ?? new Map<string, number>(); const keys = new Set([...m.keys(), ...[...exp.keys()].filter((k) => k.startsWith(`${id}|`)).map((k) => k.split("|")[1])]); for (const p of keys) { const e = exp.get(`${id}|${p}`) ?? 0, a = m.get(p) ?? 0; if (!e && !a) continue; pools++; if (Math.abs(e - a) > 1e-6) { mism++; console.log(`   MISMATCH declarer ${id.slice(-6)} product ${p.slice(-6)}: sql ${e} vs app ${a}`); } } }
  } catch (e) { console.log(`   stock map failed: ${(e as Error).message.split("\n").filter(Boolean).slice(-1)[0]}`); }
  console.log(`\n4. QUANTITY RECONCILIATION: ${pools} declarer/product pool(s) compared, ${mism} mismatch(es)`);
  console.log(`   declarers total ${ids.length}; names starting "[test]": ${(await ro<{ n: unknown }>(`select count(*) n from "Declarer" where name like '[test]%'`))[0].n}`);
  await prisma.$disconnect();
})().catch((e) => { console.error("FAILED:", String(e.message).split("\n").filter(Boolean).slice(-2).join(" | ")); process.exit(1); });
