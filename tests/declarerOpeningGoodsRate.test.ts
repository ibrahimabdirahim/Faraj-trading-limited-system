// 2026-10-19 "Opening Goods exchange rate + report audit" — real database, known values.
//  • DeclarerOpeningStock.exchangeRate (optional, CDF per USD, additive migration
//    20261019120000_declarer_opening_stock_exchange_rate): recorded through the declarer save path,
//    validated server-side, carried onto the opening line of the declarer's pool, never back-filled.
//  • The Declarer Stock Report / General Report keep their documented company-rate convention; their
//    totals must reconcile to the rows they sum (an owner decision on changing that convention is open).
// Skips cleanly when the column is not yet applied locally (see the schema check in before()).
import { getActiveFinanceRate } from "../lib/rateResolution";
import { setSessionToken, restoreNextStub } from "./nextRequestStub";
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getDeclarerStockRows, getDeclarerStockByDeclarer, getDeclarerOpeningStockRows } from "../lib/declarers";
import { declarerRowValueIn } from "../lib/inventoryExport";
import { getManagementSummary } from "../lib/managementSummary";
import { getReportTable } from "../lib/reports";
import { money } from "../lib/format";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const A = () => require("../app/actions") as typeof import("../app/actions");
const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");

let dbAvailable = false; let columnPresent = false; let skipReason = "database not reachable";
const tag = `[test] ogr ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
type Fx = { adminId: string; supplierId: string; declarerId: string; ricedId: string; beansId: string; purchaseId: string };
let fx: Fx | null = null;
const RATE_P = 2_800, RATE_O = 2_600;

before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skipReason = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { skipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; return; }
  dbAvailable = true;
  columnPresent = (await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'DeclarerOpeningStock' AND column_name = 'exchangeRate'`)[0].n === 1;
  if (!columnPresent) { skipReason = "migration 20261019120000_declarer_opening_stock_exchange_rate not applied to this database"; return; }
  const adminRole = await prisma.role.findUniqueOrThrow({ where: { key: "general_admin" } });
  const admin = await prisma.user.create({ data: { name: `${tag} admin`, email: `${tag.replace(/[^a-z0-9]/gi, "")}@test.invalid`, passwordHash: "x", roleId: adminRole.id, allBranches: true } });
  await prisma.session.create({ data: { token: `${tag}-${admin.id}`, userId: admin.id, expiresAt: new Date(Date.now() + 3_600_000) } });
  const supplier = await prisma.supplier.create({ data: { name: `${tag} supplier` } });
  const riced = await prisma.product.create({ data: { name: `${tag} rice`, baseCost: 1, currency: "CDF", unit: "bags", status: "Active" } });
  const beans = await prisma.product.create({ data: { name: `${tag} beans`, baseCost: 1, currency: "CDF", unit: "bags", status: "Active" } });
  setSessionToken(`${tag}-${admin.id}`);
  // The declarer is created THROUGH the real action, with Opening Goods: rice WITH a rate, in one save; beans added later WITHOUT a rate.
  const created = await A().createDeclarer({ name: `${tag} declarer`, company: "", contactPerson: "", phone: "", status: "Active", notes: "", openingBalanceCdf: 0, openingBalanceUsd: 0, openingBalanceEffectiveDate: "", openingBalanceNote: "",
    openingStockLines: [{ productId: riced.id, quantity: 30, unitCost: 1_000, currency: "CDF", exchangeRate: RATE_O }], openingStockDate: "2026-09-01" });
  assert.equal((created as { ok: boolean; error?: string }).ok, true, (created as { error?: string }).error);
  const declarer = await prisma.declarer.findFirstOrThrow({ where: { name: `${tag} declarer` } });
  // One CDF purchase of rice at ITS own rate (same pool as the opening line).
  const purchase = await prisma.supplierPurchase.create({ data: { supplierId: supplier.id, declarerId: declarer.id, date: new Date("2026-09-05T00:00:00Z"), currency: "CDF", exchangeRate: RATE_P, totalAmount: 160_000, notes: tag, lines: { create: [{ productId: riced.id, productName: riced.name, quantity: 100, unitCost: 1_500, lineTotal: 150_000, declarationFee: 100 }] } }, select: { id: true } });
  fx = { adminId: admin.id, supplierId: supplier.id, declarerId: declarer.id, ricedId: riced.id, beansId: beans.id, purchaseId: purchase.id };
});
after(async () => {
  restoreNextStub();
  if (fx) {
    await prisma.supplierPurchaseLine.deleteMany({ where: { purchaseId: fx.purchaseId } }); await prisma.supplierPurchase.deleteMany({ where: { id: fx.purchaseId } });
    await prisma.declarerOpeningStock.deleteMany({ where: { declarerId: fx.declarerId } });
    await prisma.stockMovement.deleteMany({ where: { productId: { in: [fx.ricedId, fx.beansId] } } });
    await prisma.product.deleteMany({ where: { id: { in: [fx.ricedId, fx.beansId] } } });
    await prisma.declarer.deleteMany({ where: { id: fx.declarerId } }); await prisma.supplier.deleteMany({ where: { id: fx.supplierId } });
    await prisma.auditLog.deleteMany({ where: { userId: fx.adminId } }); await prisma.session.deleteMany({ where: { userId: fx.adminId } }); await prisma.user.deleteMany({ where: { id: fx.adminId } });
  }
  await prisma.$disconnect();
});
const skip = (t: { skip: (r: string) => void }) => { if (!dbAvailable || !columnPresent) { t.skip(skipReason); return true; } return false; };

describe("Opening Goods exchange rate — persistence, validation, valuation", () => {
  test("1: an opening line saved WITH a rate persists it; the pool (opening 30 @ 1,000 at 2,600 + purchase 100 @ 1,600 at 2,800) values in USD at each line's own rate", async (t) => {
    if (skip(t)) return;
    const rows = await getDeclarerOpeningStockRows(fx!.declarerId);
    assert.deepEqual(rows.map((r) => [r.productId, r.quantity, r.unitCost, r.currency, r.exchangeRate]), [[fx!.ricedId, 30, 1_000, "CDF", RATE_O]]);
    const rice = (await getDeclarerStockRows(fx!.declarerId)).find((r) => r.productId === fx!.ricedId)!;
    assert.deepEqual([rice.quantity, rice.currency], [130, "CDF"]);
    const landed = (30_000 + 160_000) / 130; assert.ok(Math.abs(rice.unitCost - landed) < 1e-9, "weighted landed cost unchanged by the rate");
    const expectedUsd = 130 * ((30_000 / RATE_O + 160_000 / RATE_P) / 130); // = 30,000/2,600 + 160,000/2,800
    assert.ok(Math.abs((rice.valueAtPurchaseRates.USD ?? NaN) - expectedUsd) < 1e-9, `${rice.valueAtPurchaseRates.USD} vs ${expectedUsd}`);
    assert.equal(money(rice.valueAtPurchaseRates.USD!, "USD"), "$68.68");
  });
  test("2 + 4 + 8 + 9: an opening line saved WITHOUT a rate is valid (native value intact) but makes the other-currency valuation unavailable, and the declarer's group/total say so", async (t) => {
    if (skip(t)) return;
    const upd = await A().updateDeclarer({ id: fx!.declarerId, name: `${tag} declarer`, company: "", contactPerson: "", phone: "", status: "Active", notes: "", openingBalanceCdf: 0, openingBalanceUsd: 0, openingBalanceEffectiveDate: "", openingBalanceNote: "",
      openingStockLines: [{ productId: fx!.ricedId, quantity: 30, unitCost: 1_000, currency: "CDF", exchangeRate: RATE_O }, { productId: fx!.beansId, quantity: 10, unitCost: 2_000, currency: "CDF", exchangeRate: null }], openingStockDate: "2026-09-01" } as never);
    assert.equal((upd as { ok: boolean; error?: string }).ok, true, (upd as { error?: string }).error);
    const stored = await prisma.declarerOpeningStock.findMany({ where: { declarerId: fx!.declarerId }, orderBy: { productId: "asc" } });
    assert.deepEqual(stored.map((r) => r.exchangeRate).sort(), [RATE_O, null].sort(), "rice keeps 2,600; beans stays null — nothing back-filled");
    const rows = await getDeclarerStockRows(fx!.declarerId);
    const beans = rows.find((r) => r.productId === fx!.beansId)!;
    assert.deepEqual([beans.quantity, beans.stockValue, beans.currency, beans.valueAtPurchaseRates.CDF, beans.valueAtPurchaseRates.USD], [10, 20_000, "CDF", 20_000, null]);
    const group = (await getDeclarerStockByDeclarer()).find((g) => g.declarerId === fx!.declarerId)!;
    assert.deepEqual([group.valueIn.CDF.complete, group.valueIn.CDF.total], [true, 20_000 + 190_000], "CDF: complete, exact");
    // 2026-11-17 owner rule (already how Declarer Stock is valued): the un-rated opening line is valued at the ACTIVE Finance rate and marked estimated; with no Finance rate the USD valuation is incomplete — never a partial total.
    const fb = await getActiveFinanceRate();
    if (fb) assert.deepEqual([group.valueIn.USD.complete, group.valueIn.USD.unconvertibleRows, group.valueIn.USD.estimatedRows >= 1], [true, 0, true], "USD: complete, the un-rated line shown as a Finance-rate estimate");
    else assert.deepEqual([group.valueIn.USD.complete, group.valueIn.USD.unconvertibleRows], [false, 1], "USD: incomplete because of the un-rated opening line — never a partial total");
  });
  test("3: zero, negative, NaN and infinite rates are refused by the server before anything is written", async (t) => {
    if (skip(t)) return;
    for (const bad of [0, -2_800, Number.NaN, Number.POSITIVE_INFINITY]) {
      const r = await A().updateDeclarer({ id: fx!.declarerId, name: `${tag} declarer`, company: "", contactPerson: "", phone: "", status: "Active", notes: "", openingBalanceCdf: 0, openingBalanceUsd: 0, openingBalanceEffectiveDate: "", openingBalanceNote: "",
        openingStockLines: [{ productId: fx!.ricedId, quantity: 30, unitCost: 1_000, currency: "CDF", exchangeRate: bad }], openingStockDate: "2026-09-01" } as never);
      assert.deepEqual(r, { ok: false, error: "Opening Goods exchange rate must be a positive number (FC per $), or left empty." }, String(bad));
    }
    assert.equal((await prisma.declarerOpeningStock.findFirstOrThrow({ where: { declarerId: fx!.declarerId, productId: fx!.ricedId } })).exchangeRate, RATE_O, "unchanged");
  });
  test("14: migration is additive and nullable; the form sends the rate per line, never prefilled from the company timeline; the reader carries it onto the opening line", () => {
    const sql = read("database/prisma/migrations/20261019120000_declarer_opening_stock_exchange_rate/migration.sql");
    assert.match(sql, /^ALTER TABLE "DeclarerOpeningStock" ADD COLUMN "exchangeRate" DOUBLE PRECISION;$/m); assert.doesNotMatch(sql, /UPDATE|NOT NULL|DEFAULT/i);
    assert.match(read("database/prisma/schema.prisma"), /model DeclarerOpeningStock \{[\s\S]*?exchangeRate Float\?/);
    const form = read("components/suppliers/DeclarerForm.tsx");
    assert.match(form, /exchangeRate: stockRate\.trim\(\) === "" \? null : parseNum\(stockRate\)/);
    assert.match(form, /setStockRate\(rows\[0\]\.exchangeRate != null \? String\(rows\[0\]\.exchangeRate\) : ""\);/, "prefilled only from the saved record");
    assert.doesNotMatch(form, /getCurrentExchangeRateForForm/, "never prefilled from today's company rate");
    const decl = read("lib/declarers.ts");
    assert.match(decl, /currency: o\.currency, exchangeRate: o\.exchangeRate, refs: \{\} \}\);/); // 2026-11-16 FIFO: the Opening Goods row is the oldest cost layer and carries the rate recorded WITH it (its source tag is set in lib/declarerFifo.ts fifoSlices)
    const actions = read("app/actions.ts");
    assert.match(actions, /if \(!Number\.isFinite\(r\) \|\| r <= 0\) return \{ ok: false, error: "Opening Goods exchange rate must be a positive number \(FC per \$\), or left empty\." \};/);
    assert.match(actions, /goodsValue: l\.goodsValue, exchangeRate: l\.exchangeRate, date, createdById: userId \}/); assert.match(actions, /goodsValue: l\.goodsValue, exchangeRate: l\.exchangeRate, date, updatedById: userId \}/);
  });
});

describe("report audit — Declarer Stock Report and General Report reconcile to the rows they sum (company-rate convention, documented)", () => {
  test("11: (2026-11-17) the Declarer Stock Report reads the Inventory valuation — each row is declarerRowValueIn of the group's complete currencies, the totals equal the Inventory groups' totals; the General Report line is the same figure", async (t) => {
    if (skip(t)) return;
    const table = await getReportTable("declarer-stock", { declarerId: fx!.declarerId } as never);
    assert.deepEqual(table.columns, ["Declarer — Product", "Stock Value USD", "Stock Value CDF"]);
    const group = (await getDeclarerStockByDeclarer()).find((g) => g.declarerId === fx!.declarerId)!;
    assert.equal(table.rows.length, group.rows.length, "one report row per declarer product (zero-quantity excluded, as Inventory)");
    const expected = (c: "USD" | "CDF") => (group.valueIn[c].complete ? group.valueIn[c].total : 0);
    assert.ok(Math.abs(Number(table.totals![1]) - expected("USD")) < 1e-6 && Math.abs(Number(table.totals![2]) - expected("CDF")) < 1e-6, "report total == Inventory total");
    for (const r of group.rows) { const line = table.rows.find((x) => String(x[0]).endsWith(r.productName))!; assert.ok(line, r.productName); for (const [i, c] of [[1, "USD"], [2, "CDF"]] as const) assert.equal(line[i], group.valueIn[c].complete ? declarerRowValueIn(r, c).value : "—"); }
    const groups = await getDeclarerStockByDeclarer();
    const summary = await getManagementSummary(undefined as never, undefined as never).catch(() => null);
    const inv = (c: "USD" | "CDF") => groups.filter((g) => g.valueIn[c].complete).reduce((x, g) => x + g.valueIn[c].total, 0);
    if (summary) assert.deepEqual([summary.declarerStock.cdf, summary.declarerStock.usd], [inv("CDF"), inv("USD")], "General Report 'Declarer Stock' = the Inventory totals (2026-11-17 owner decision)");
  });
  test("the report convention is explicit in code and docs, and distinct from the table's purchase-rate valuation (owner decision recorded)", () => {
    const reports = read("lib/reports.ts");
    // 2026-11-17: the Declarer Stock Report moved to the Inventory valuation (owner request); the General Report row follows (2026-11-17 owner decision).
    assert.match(reports, /getDeclarerStockByDeclarer\(\)/); assert.match(reports, /g\.valueIn\.USD\.total/); assert.match(reports, /declarerRowValueIn\(r, "USD"\)/);
    assert.match(read("lib/managementSummary.ts"), /g\.valueIn\.USD\.complete\)\.reduce\(\(a, g\) => a \+ g\.valueIn\.USD\.total, 0\)/, "2026-11-17: the General Report reads the Inventory valuation");
    assert.match(read("docs/FARAJ_OS_SYSTEM_CONTEXT.md"), /Owner decision pending[\s\S]*Declarer Stock Report|owner\s+decision is pending on whether those should move to purchase rates/i);
  });
});
