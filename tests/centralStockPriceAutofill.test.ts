// 2026-10-08 owner rule: AFTER goods are in Central Stock, the forms that take them out of it (or
// return them to it) pre-fill their transaction/unit price from the CURRENT Central Stock price —
// Branch Goods Dispatch, Customer Sale, Branch Goods Settlement, Supplier Goods Settlement — read
// through ONE canonical reader (getCentralStockPrices → getWarehouseStockRowsForWarehouses, the
// figure the Central Stock screen shows) and ONE helper (defaultCentralPriceIn). BEFORE Central,
// Declarer Dispatch keeps pricing from the declarer pool (landed cost). The default is editable and
// never feeds the inventory engine, which values outflows on its own. Proven on the local test
// database with tagged rows, removed afterwards.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getCentralBranch, getDispatchProductOptions, getBranchStockOptions, getCentralStockPrices, getWarehouseStockRowsForWarehouses } from "../lib/distribution";
import { getDeclarerStockOptions, getDeclarerStockRows } from "../lib/declarers";
import { defaultCentralPriceIn, centralProductPrice, defaultUnitPriceIn } from "../lib/productDefaultPrice";
import { recordStockPriceChange } from "../lib/stockPriceChange";
import { convertOneWay } from "../lib/currencySettlementMath";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const strip = (src: string) => src.split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*|\/\*)/.test(l)).join("\n").replace(/\/\/.*$/gm, "");
const code = (p: string) => strip(read(p));
const tag = `[test] cspa ${Date.now()}`;
const D = (s: string) => new Date(`${s}T00:00:00.000Z`);

describe("the helper (pure)", () => {
  test("same currency → the Central price exactly; other currency → converted at the form's rate and rounded; no Central price or no rate → null, never a purchase price or base cost", () => {
    const p = { centralUnitCost: 2_500, centralCostCurrency: "CDF", lastPurchasePrice: 2_000, lastPurchaseCurrency: "CDF", baseCost: 777, currency: "CDF" };
    assert.equal(defaultCentralPriceIn(p, "CDF", 2_850), 2_500);
    assert.equal(defaultCentralPriceIn(p, "USD", 2_850), Math.round(convertOneWay(2_500, "CDF", 2_850)! * 100) / 100);
    assert.equal(defaultCentralPriceIn(p, "USD", null), null, "no rate → left for the user");
    assert.deepEqual(centralProductPrice(p), { amount: 2_500, currency: "CDF" });
    for (const none of [null, undefined, {}, { centralUnitCost: 0, centralCostCurrency: "CDF" }, { lastPurchasePrice: 2_000, lastPurchaseCurrency: "CDF", baseCost: 777, currency: "CDF" }]) {
      assert.equal(defaultCentralPriceIn(none, "CDF", 2_850), null, JSON.stringify(none));
    }
    assert.equal(defaultUnitPriceIn(p, "CDF", 2_850), 2_000, "the purchase-price helper still exists for the Purchase form and is a different number");
  });
});

let dbAvailable = false, skipReason = "database not reachable";
let central: { id: string; name: string } | null = null;
let supplierId = "", declarerId = "", userId = "";
let branch: { id: string; name: string } | null = null;
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; dbAvailable = true; } catch (err) { skipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { dbAvailable = false; skipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; return; }
  central = await getCentralBranch();
  if (!central) { dbAvailable = false; skipReason = "no Central Branch in the local database"; return; }
  supplierId = (await prisma.supplier.create({ data: { name: `${tag} supplier` } })).id;
  declarerId = (await prisma.declarer.create({ data: { name: `${tag} declarer` } })).id;
  userId = (await prisma.user.findFirstOrThrow({ select: { id: true } })).id;
  branch = await prisma.branch.create({ data: { name: `${tag} branch`, type: "branch" } });
});
after(async () => {
  if (dbAvailable) {
    const ids = (await prisma.product.findMany({ where: { name: { startsWith: tag } }, select: { id: true } })).map((p) => p.id);
    await prisma.stockPriceChange.deleteMany({ where: { productId: { in: ids } } });
    await prisma.declarerDispatch.deleteMany({ where: { notes: tag } });
    await prisma.supplierPurchaseLine.deleteMany({ where: { productId: { in: ids } } });
    await prisma.supplierPurchase.deleteMany({ where: { notes: tag } });
    await prisma.product.deleteMany({ where: { id: { in: ids } } });
    await prisma.branch.deleteMany({ where: { name: { startsWith: tag } } });
    await prisma.declarer.deleteMany({ where: { id: declarerId } });
    await prisma.supplier.deleteMany({ where: { id: supplierId } });
  }
  await prisma.$disconnect();
});
const product = (name: string, currency = "CDF") => prisma.product.create({ data: { name: `${tag} ${name}`, currency, baseCost: 777, unit: "bags", status: "Active" } });
const buy = (p: { id: string; name: string }, qty: number, cost: number, date: Date, viaDeclarer = false, fee = 0) =>
  prisma.supplierPurchase.create({ data: { supplierId, ...(viaDeclarer ? { declarerId } : {}), date, currency: "CDF", totalAmount: qty * cost, notes: tag, lines: { create: [{ productId: p.id, productName: p.name, quantity: qty, unitCost: cost, declarationFee: fee, lineTotal: qty * cost }] } } as never });
async function dispatchToCentral(p: { id: string }, qty: number, date: Date) {
  const landed = (await getDeclarerStockRows(declarerId)).find((r) => r.productId === p.id)!;
  await prisma.declarerDispatch.create({ data: { declarerId, date, status: "approved", locked: true, notes: tag, lines: { create: [{ productId: p.id, quantity: qty, unitCost: landed.landedCost, currency: landed.landedCurrency, transportCost: 0 }] } } });
}
const centralRow = async (productId: string) => ((await getWarehouseStockRowsForWarehouses([central!.id])).get(central!.id) ?? []).find((r) => r.productId === productId)!;
// What each form's product pick writes, using the exact helpers/fields the forms use.
async function defaults(productId: string, currency: "CDF" | "USD" = "CDF", rate: number | null = null) {
  const opt = (await getDispatchProductOptions()).find((p) => p.id === productId);          // Branch Goods Dispatch, Customer Sale, Supplier Goods Settlement
  const bopt = (await getBranchStockOptions(branch!.id)).find((o) => o.productId === productId); // Branch Goods Settlement
  return {
    branchDispatch: defaultCentralPriceIn(opt, currency, rate), customerSale: defaultCentralPriceIn(opt, currency, rate), supplierSettlement: defaultCentralPriceIn(opt, currency, rate),
    branchSettlement: bopt?.centralUnitCost ?? null, branchSettlementCurrency: bopt?.centralCostCurrency ?? null,
  };
}

describe("§17/§19 — Purchase price ≠ Declarer landed ≠ Central price (real database)", () => {
  test("Purchase 2,000 → landed 2,100 → Central 100 @ 2,500: all four forms default 2,500; Declarer Dispatch stays 2,100; Set New Price 3,000 → all four default 3,000", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await product("owner");
    await buy(p, 100, 2_000, D("2026-09-01"), true, 100);
    const declarerOpt = (await getDeclarerStockOptions(declarerId)).find((o) => o.productId === p.id)!;
    assert.deepEqual([declarerOpt.landedCost, declarerOpt.currency], [2_100, "CDF"], "Declarer Dispatch's own option: the landed cost");
    // 50 dispatched to Central at the landed 2,100 (the declarer keeps 50 @ 2,100); 50 bought directly at 2,900 → Central 100 @ 2,500.
    await dispatchToCentral(p, 50, D("2026-09-05"));
    await buy(p, 50, 2_900, D("2026-09-10"));
    const row = await centralRow(p.id); assert.deepEqual([row.available, row.unitCost, row.costed], [100, 2_500, true], "the Central Stock screen shows 2,500");
    assert.deepEqual((await getCentralStockPrices()).get(p.id), { unitCost: 2_500, currency: "CDF" }, "the canonical reader hands the same figure to the forms");
    let d = await defaults(p.id);
    assert.deepEqual(d, { branchDispatch: 2_500, customerSale: 2_500, supplierSettlement: 2_500, branchSettlement: 2_500, branchSettlementCurrency: "CDF" }, "not 2,000 (purchase), not 2,100 (landed), not 777 (base cost)");
    const opt = (await getDispatchProductOptions()).find((x) => x.id === p.id)!;
    assert.deepEqual([opt.lastPurchasePrice, opt.centralUnitCost], [2_900, 2_500], "the last purchase price is still carried for the Purchase form but is NOT the default here");
    // Declarer Dispatch is unchanged by Central's price.
    assert.equal((await getDeclarerStockOptions(declarerId, [p.id])).find((o) => o.productId === p.id)!.landedCost, 2_100);
    // Set New Price → 3,000: every after-Central form follows; the declarer pool does not.
    const r = await recordStockPriceChange({ productId: p.id, declarerId: null, unitCost: 3_000, expectedUnitCost: 2_500 }, userId); assert.ok(r.ok, JSON.stringify(r));
    d = await defaults(p.id);
    assert.deepEqual(d, { branchDispatch: 3_000, customerSale: 3_000, supplierSettlement: 3_000, branchSettlement: 3_000, branchSettlementCurrency: "CDF" }, "a stale 2,500 or the 2,000 purchase price never comes back");
    assert.equal((await getDeclarerStockOptions(declarerId, [p.id])).find((o) => o.productId === p.id)!.landedCost, 2_100, "Declarer Dispatch still prices before Central");
  });
  test("§11 multiple products: each form default is that product's own Central price — 2,500 / 7,200 / 1,850", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const [a, b, c] = [await product("A"), await product("B"), await product("C")];
    await buy(a, 10, 2_500, D("2026-09-01")); await buy(b, 10, 7_200, D("2026-09-01")); await buy(c, 10, 1_850, D("2026-09-01"));
    assert.deepEqual([(await defaults(a.id)).branchDispatch, (await defaults(b.id)).customerSale, (await defaults(c.id)).supplierSettlement, (await defaults(c.id)).branchSettlement], [2_500, 7_200, 1_850, 1_850]);
  });
  test("§12 no Central price: a product never costed into Central (the screen's base-cost fallback) gets NO default — never the purchase price or base cost; a product at 0 on hand with costed history keeps its last average", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const never = await product("never");
    assert.equal((await centralRow(never.id)).costed, false);
    assert.equal((await getCentralStockPrices()).get(never.id), undefined);
    assert.deepEqual(await defaults(never.id), { branchDispatch: null, customerSale: null, supplierSettlement: null, branchSettlement: null, branchSettlementCurrency: null });
    const emptied = await product("emptied"); await buy(emptied, 10, 4_000, D("2026-09-01"));
    await prisma.supplierGoodsSettlement.create({ data: { supplierId, branchId: null, date: D("2026-09-02"), currency: "CDF", totalValue: 40_000, notes: tag, amountCdf: 40_000, amountUsd: 0, goodsAccounted: true, status: "approved", createdById: userId, lines: { create: [{ productId: emptied.id, productName: emptied.name, quantity: 10, unitValue: 4_000, lineTotal: 40_000 }] } } });
    const row = await centralRow(emptied.id); assert.deepEqual([row.available, row.unitCost, row.costed], [0, 4_000, true]);
    assert.equal((await defaults(emptied.id)).branchSettlement, 4_000, "a return to an empty Central shelf defaults to the price Central last carried — the screen's own figure");
    await prisma.supplierGoodsSettlementLine.deleteMany({ where: { productId: emptied.id } }); await prisma.supplierGoodsSettlement.deleteMany({ where: { notes: tag } });
  });
  test("§13 currency: a USD pool defaults in USD; expressed in a CDF form only through the form's rate", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const u = await product("usd", "USD");
    await prisma.supplierPurchase.create({ data: { supplierId, date: D("2026-09-01"), currency: "USD", totalAmount: 500, notes: tag, lines: { create: [{ productId: u.id, productName: u.name, quantity: 25, unitCost: 20, lineTotal: 500 }] } } as never });
    assert.deepEqual((await getCentralStockPrices()).get(u.id), { unitCost: 20, currency: "USD" });
    assert.equal((await defaults(u.id, "USD")).customerSale, 20);
    assert.equal((await defaults(u.id, "CDF", 2_000)).branchDispatch, 40_000);
    assert.equal((await defaults(u.id, "CDF", null)).branchDispatch, null, "no rate → no guess");
  });
});

describe("wiring (source) — one reader, one helper, four forms; Declarer Dispatch untouched; the engine untouched", () => {
  const dist = code("lib/distribution.ts");
  test("every after-Central page hands its form the canonical option builder (the Central price rides on it)", () => {
    for (const f of ["app/(app)/branches/accounts/dispatch/page.tsx", "app/(app)/customers/sales/page.tsx", "app/(app)/suppliers/goods-settlement/page.tsx"]) {
      assert.match(code(f), /getDispatchProductOptions\(\)/, f);
      assert.doesNotMatch(code(f), /getLatestPurchasePriceByProduct|prisma\.product\.findMany/, `${f}: no page-local product/price list`);
    }
  });
  test("getCentralStockPrices reads the canonical Central rows once (costed only) and both option builders carry it", () => {
    assert.match(dist, /export async function getCentralStockPrices\(\)[\s\S]*?getWarehouseStockRowsForWarehouses\(\[central\.id\]\)[\s\S]*?if \(r\.costed && r\.unitCost > 0\) out\.set\(r\.productId, \{ unitCost: r\.unitCost, currency: r\.costCurrency \}\);/);
    assert.match(dist, /centralUnitCost: cp\?\.unitCost, centralCostCurrency: cp\?\.currency/);
    assert.match(dist, /centralUnitCost: centralPrices\.get\(r\.productId\)\?\.unitCost, centralCostCurrency: centralPrices\.get\(r\.productId\)\?\.currency,/);
    assert.match(dist, /costed: average !== undefined,/);
    assert.equal((dist.match(/computeMovingAverageCosts\(/g) ?? []).length, 2, "no new walk — the price comes from the existing reader");
  });
  test("each after-Central form pre-fills through defaultCentralPriceIn / centralUnitCost and no longer reads lastPurchasePrice or baseCost for a default", () => {
    const dispatch = code("components/branches/accounts/RecordBranchDispatchForm.tsx"), sale = code("components/customers/SaleProductLines.tsx"), sup = code("components/suppliers/RecordGoodsSettlementForm.tsx"), br = code("components/branches/accounts/RecordBranchGoodsSettlementForm.tsx");
    for (const [f, src] of [["dispatch", dispatch], ["supplier settlement", sup]] as const) {
      assert.match(src, /const central = centralProductPrice\(product\);\s*const savedPrice = central\?\.amount;\s*const savedCurrency = central\?\.currency;/, f);
      assert.match(src, /defaultCentralPriceIn\(product, effectiveCurrency as "CDF" \| "USD", rate(Num|Val)\)/, f);
      assert.doesNotMatch(src, /lastPurchasePrice|\.baseCost|defaultUnitPriceIn/, `${f}: no purchase-price default`);
    }
    assert.match(sale, /const saved = centralProductPrice\(matched\);/); assert.match(sale, /defaultCentralPriceIn\(matched, switchTo \?\? currency, exchangeRate\)/);
    assert.doesNotMatch(sale, /lastPurchasePrice|savedProductPrice|defaultUnitPriceIn/);
    assert.match(br, /function effectiveUnitCost\(opt\?: StockOption\): number \{\s*return opt\?\.centralUnitCost \?\? 0;\s*\}/);
    assert.match(br, /if \(!opt \|\| !\(effectiveUnitCost\(opt\) > 0\)\) return "";/, "no Central price → empty field");
    assert.doesNotMatch(br, /lastPurchasePrice \?\?/);
    const resolve = code("app/actions.ts").slice(code("app/actions.ts").indexOf("async function resolveBranchSettlementLineCosts"));
    assert.match(resolve.slice(0, resolve.indexOf("\n}\n")), /const defaultCost = opt\.centralUnitCost \?\? 0;[\s\S]*has no Central Stock price yet/);
  });
  test("Declarer Dispatch and the Purchase form never read a Central price; the engine, the gate, locks and the sale/dispatch accounting are untouched", () => {
    for (const f of ["components/suppliers/DeclarerDispatchForm.tsx", "components/suppliers/RecordPurchaseForm.tsx", "components/suppliers/TransactionProductLines.tsx"]) assert.doesNotMatch(code(f), /centralUnitCost|defaultCentralPriceIn|getCentralStockPrices/, f);
    assert.match(code("components/suppliers/DeclarerDispatchForm.tsx"), /unitCost: opt\?\.landedCost \?\? 0/);
    for (const f of ["lib/stockCosting.ts", "lib/centralStockPrice.ts", "lib/declarerStockCost.ts", "lib/branchStockValuation.ts"]) assert.doesNotMatch(code(f), /centralUnitCost|getCentralStockPrices|defaultCentralPriceIn/, f);
    const actions = code("app/actions.ts");
    for (const fn of ["createCustomerSale", "approveBranchGoodsDispatch", "approveSupplierGoodsSettlement", "approveBranchGoodsSettlement"]) {
      const a = actions.indexOf(`export async function ${fn}`); const body = actions.slice(a, actions.indexOf("\n}\n", a));
      assert.doesNotMatch(body, /getCentralStockPrices|centralUnitCost|defaultCentralPriceIn/, `${fn}: the default never reaches accounting`);
    }
  });
});
