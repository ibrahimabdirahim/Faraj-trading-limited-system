// READ-ONLY production diagnostic for Inventory → Declarer Stock (2026-10-20).
//
//   DIAG_DATABASE_URL="<production connection string>" npx tsx scripts/diagnoseDeclarerStockReadonly.ts
//
// Safety: every raw query runs inside a READ ONLY transaction (Postgres itself rejects any write); the
// only app code called is the existing read loaders; nothing is printed that contains a credential
// (only the database name and whether the host looks like Render). It never touches DATABASE_URL.
//
// It answers, from the target database's OWN records: (1) is the schema/migration set the deployed
// code expects present; (2) what the Declarer Stock card shows in CDF vs USD; (3) which purchase /
// Opening Goods / price-change lines have no usable exchange rate (the lines that make a declarer's
// OTHER-currency value "—"); (4) independent SQL quantity reconciliation.
import fs from "node:fs";
import path from "node:path";
const url = process.env.DIAG_DATABASE_URL;
if (!url) { console.error("Set DIAG_DATABASE_URL (a read-only connection string is best)."); process.exit(2); }
process.env.DATABASE_URL = url;

(async () => {
  const { prisma } = await import("../lib/db");
  const { getDeclarerStockByDeclarer, getDeclarerStockMap } = await import("../lib/declarers");
  const ro = <T = Record<string, unknown>>(sql: string) => prisma.$transaction(async (tx) => { await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY"); return tx.$queryRawUnsafe<T[]>(sql); });
  const n = (x: unknown) => Number(x ?? 0);
  const usable = (r: unknown) => r != null && Number.isFinite(Number(r)) && Number(r) > 0;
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

  // 3. Lines without a usable rate (these are what blank the other-currency value)
  const lines = await ro<{ declarer: string; currency: string; rate: unknown; n: unknown }>(`select d.name declarer, sp.currency, sp."exchangeRate" rate, count(*) n from "SupplierPurchaseLine" l join "SupplierPurchase" sp on sp.id=l."purchaseId" join "Declarer" d on d.id=sp."declarerId" where sp."voidedAt" is null group by 1,2,3 order by 1`);
  const bad = lines.filter((r) => !usable(r.rate));
  console.log(`\n3. RATE AUDIT — live purchase lines routed through a declarer: ${lines.reduce((a, r) => a + n(r.n), 0)}; with NO usable recorded rate: ${bad.reduce((a, r) => a + n(r.n), 0)}`);
  for (const r of bad) console.log(`   ${r.declarer}: ${n(r.n)} line(s), ${r.currency}, rate=${r.rate ?? "null"}`);
  const og = await ro<{ declarer: string; currency: string; rate: unknown }>(`select d.name declarer, o.currency, o."exchangeRate" rate from "DeclarerOpeningStock" o join "Declarer" d on d.id=o."declarerId"`);
  console.log(`   Opening Goods lines: ${og.length}; without usable rate: ${og.filter((r) => !usable(r.rate)).length}${og.filter((r) => !usable(r.rate)).map((r) => `  [${r.declarer} ${r.currency}]`).join("")}`);
  const pc = await ro<{ declarer: string; rate: unknown }>(`select d.name declarer, p."exchangeRate" rate from "StockPriceChange" p join "Declarer" d on d.id=p."declarerId"`);
  console.log(`   Set New Price records: ${pc.length}; without usable rate: ${pc.filter((r) => !usable(r.rate)).length}`);
  const odd = lines.filter((r) => r.currency === "USD");
  if (odd.length) console.log(`   (info) declarers with USD-currency purchases: ${[...new Set(odd.map((r) => r.declarer))].join(", ")} — check the unit prices are really USD amounts`);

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
