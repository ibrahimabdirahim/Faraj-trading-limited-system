// 2026-10-20 "Verify real database data". READ-ONLY invariant: the Declarer Stock and Central Stock
// quantities the app computes equal an independent raw-SQL recomputation over ALL rows in the local test
// database (no fixtures, no writes). Expected values come from SQL, not from the production helpers.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../lib/db";
import { getDeclarerStockMap } from "../lib/declarers";
import { getWarehouseStockMaps, getCentralBranch, centralStockQuantity } from "../lib/distribution";

let ok = false; let why = "database not reachable";
const q = <T = Record<string, unknown>>(s: string) => prisma.$queryRawUnsafe<T[]>(s);
const n = (x: unknown) => Number(x ?? 0);
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { why = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { why = "refusing to run — DATABASE_URL doesn't look like a local test database"; return; }
  ok = true;
});
after(async () => { await prisma.$disconnect(); });

test("Declarer Stock quantity per declarer/product = Opening Goods + live purchase lines − approved dispatches ± adjustments (raw SQL)", async (t) => {
  if (!ok) return t.skip(why);
  const exp = new Map<string, number>(); const add = (k: string, v: number) => exp.set(k, (exp.get(k) ?? 0) + v);
  for (const r of await q<{ d: string; p: string; s: unknown }>(`select "declarerId" d, "productId" p, sum(quantity) s from "DeclarerOpeningStock" group by 1,2`)) add(`${r.d}|${r.p}`, n(r.s));
  for (const r of await q<{ d: string; p: string; s: unknown }>(`select sp."declarerId" d, l."productId" p, sum(l.quantity) s from "SupplierPurchaseLine" l join "SupplierPurchase" sp on sp.id=l."purchaseId" where sp."declarerId" is not null and sp."voidedAt" is null and l."productId" is not null group by 1,2`)) add(`${r.d}|${r.p}`, n(r.s));
  for (const r of await q<{ d: string; p: string; s: unknown }>(`select dd."declarerId" d, l."productId" p, sum(l.quantity) s from "DeclarerDispatchLine" l join "DeclarerDispatch" dd on dd.id=l."dispatchId" where dd.status='approved' group by 1,2`)) add(`${r.d}|${r.p}`, -n(r.s));
  // Declarer Stock Adjustments (2026-11-02) are part of the quantity: stored signed (+ adds, − removes), effective immediately.
  for (const r of await q<{ d: string; p: string; s: unknown }>(`select "declarerId" d, "productId" p, sum(quantity) s from "DeclarerStockAdjustment" group by 1,2`)) add(`${r.d}|${r.p}`, n(r.s));
  const ids = (await q<{ id: string }>(`select id from "Declarer"`)).map((d) => d.id);
  const app = await getDeclarerStockMap(ids);
  for (const id of ids) {
    const m = app.get(id) ?? new Map<string, number>();
    const keys = new Set([...m.keys(), ...[...exp.keys()].filter((k) => k.startsWith(`${id}|`)).map((k) => k.split("|")[1])]);
    for (const p of keys) assert.ok(Math.abs((exp.get(`${id}|${p}`) ?? 0) - (m.get(p) ?? 0)) < 1e-6, `declarer ${id.slice(-6)} product ${p.slice(-6)}: sql ${exp.get(`${id}|${p}`) ?? 0} vs app ${m.get(p) ?? 0}`);
  }
});

test("Central Stock quantity per product = opening + receipts − distributions ± adjustments − branch dispatches + central purchases + declarer dispatches + branch settlements − supplier settlements − sales (raw SQL)", async (t) => {
  if (!ok) return t.skip(why);
  const central = await getCentralBranch(); if (!central) return t.skip("no Central Stock branch");
  const cid = central.id; const e = new Map<string, number>(); const add = (p: string, v: number) => e.set(p, (e.get(p) ?? 0) + v);
  const rows = async (sql: string, sign: number) => { for (const r of await q<{ p: string; s: unknown }>(sql)) add(r.p, sign * n(r.s)); };
  for (const r of await q<{ id: string; o: unknown }>(`select id, "openingQuantity" o from "Product"`)) add(r.id, n(r.o));
  await rows(`select r."productId" p, sum(r.quantity) s from "StockReceipt" r left join "GoodsReceipt" g on g.id=r."goodsReceiptId" where r."branchId"='${cid}' and (r."goodsReceiptId" is null or g.status='approved') group by 1`, 1);
  await rows(`select l."productId" p, sum(l."quantitySent") s from "DistributionLine" l join "Distribution" d on d.id=l."distributionId" where d."warehouseBranchId"='${cid}' and d.status in ('approved','completed') group by 1`, -1);
  await rows(`select "productId" p, sum(quantity) s from "StockMovement" where "branchId"='${cid}' and type='adjustment' group by 1`, 1);
  await rows(`select m."productId" p, sum(m.quantity) s from "StockMovement" m join "BranchGoodsDispatch" b on b.id=m."dispatchId" where m."branchId"='${cid}' and m.type='dispatch' and b.status='approved' group by 1`, 1);
  await rows(`select l."productId" p, sum(l.quantity) s from "SupplierPurchaseLine" l join "SupplierPurchase" sp on sp.id=l."purchaseId" where sp."voidedAt" is null and sp."goodsReceiptId" is null and sp."declarerId" is null and l."productId" is not null group by 1`, 1);
  await rows(`select l."productId" p, sum(l.quantity) s from "DeclarerDispatchLine" l join "DeclarerDispatch" dd on dd.id=l."dispatchId" where dd.status='approved' group by 1`, 1);
  await rows(`select l."productId" p, sum(l.quantity) s from "BranchGoodsSettlementLine" l join "BranchGoodsSettlement" s on s.id=l."settlementId" where s.status='approved' and l."productId" is not null group by 1`, 1);
  await rows(`select l."productId" p, sum(l.quantity) s from "SupplierGoodsSettlementLine" l join "SupplierGoodsSettlement" s on s.id=l."settlementId" where s.status='approved' and s."goodsAccounted"=true and l."productId" is not null group by 1`, -1);
  await rows(`select l."productId" p, sum(l.quantity) s from "CustomerSaleLine" l join "CustomerSale" s on s.id=l."saleId" where s."voidedAt" is null and s."stockAccounted"=true and l."productId" is not null group by 1`, -1);
  const wm = (await getWarehouseStockMaps([cid])).get(cid)!;
  for (const p of await q<{ id: string; name: string; o: unknown }>(`select id, name, "openingQuantity" o from "Product"`)) {
    assert.ok(Math.abs((e.get(p.id) ?? 0) - centralStockQuantity(wm, { id: p.id, openingQuantity: n(p.o) })) < 1e-6, `${p.name}: sql ${e.get(p.id) ?? 0} vs app ${centralStockQuantity(wm, { id: p.id, openingQuantity: n(p.o) })}`);
  }
});
