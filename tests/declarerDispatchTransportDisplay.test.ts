// 2026-10-07 "Show Declarer Dispatch transport on saved/approved dispatches".
//
// Central Stock already capitalised a dispatch's transport (each DeclarerDispatchLine.transportCost,
// the line amounts whose sum is the dispatch's ONE line-allocated Transport payable), but the saved
// dispatch itself only showed a Goods Value. The list, the detail modal and the print document now
// show Goods Value / Transport / Dispatch Total through ONE read model — lib/declarerDispatchTotals.ts —
// which reads the same stored fields Central Stock reads, through the same conversion helper, at the
// same captured rate. Nothing is recomputed independently, nothing is written, no rate is invented.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getCentralBranch, getWarehouseStockRowsForWarehouses } from "../lib/distribution";
import { getDeclarerStockRows, getDeclarerDispatchDetail } from "../lib/declarers";
import { getCurrentExchangeRate } from "../lib/currencySettlement";
import { lineTransportTotal } from "../lib/lineTransport";
import { declarerDispatchTotals, dispatchRateFor, formatMoneyByCurrency } from "../lib/declarerDispatchTotals";
import { declarerDispatchSorters, transportSortKey, totalSortKey } from "../lib/declarerDispatchSort";
import { money } from "../lib/format";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const strip = (src: string) => src.split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*|\/\*)/.test(l)).join("\n").replace(/\/\/.*$/gm, "");
const code = (p: string) => strip(read(p));
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps;
const tag = `[test] ddtd ${Date.now()}`;
const PDATE = new Date("2026-09-20T00:00:00.000Z"), DDATE = new Date("2026-10-01T00:00:00.000Z");

const L = (quantity: number, unitCost: number, currency = "CDF", transportCost = 0) => ({ quantity, unitCost, currency, transportCost });

describe("declarerDispatchTotals — the one saved-dispatch read model (pure)", () => {
  test("same currency: Goods 20 × 1,700 = 34,000 FC, Transport 2,000 FC, Dispatch Total 36,000 FC — no conversion, no rate involved", () => {
    const t = declarerDispatchTotals({ lines: [L(20, 1_700, "CDF", 2_000)], transportCurrency: "CDF", exchangeRate: null }, null);
    assert.deepEqual(t.goods, [{ currency: "CDF", amount: 34_000 }]);
    assert.deepEqual(t.transport, { amount: 2_000, currency: "CDF" });
    assert.deepEqual(t.total, [{ currency: "CDF", amount: 36_000 }]);
    assert.deepEqual([t.converted, t.rate], [false, null]);
    assert.equal(formatMoneyByCurrency(t.total!, money), money(36_000, "CDF"));
  });
  test("no transport recorded: Transport is null (shown as —), the Total is simply the goods value — never a fabricated 0 transport row", () => {
    for (const src of [{ lines: [L(50, 2_000)], transportCurrency: null, exchangeRate: null }, { lines: [L(50, 2_000, "CDF", 0)], transportCurrency: "CDF", exchangeRate: null }]) {
      const t = declarerDispatchTotals(src, 2_850);
      assert.equal(t.transport, null); assert.deepEqual(t.total, [{ currency: "CDF", amount: 100_000 }]); assert.equal(t.rate, null);
    }
  });
  test("cross-currency: USD goods + CDF transport use the rate CAPTURED on the dispatch (2,000), not the current rate (4,000) — and the original transport amount is kept", () => {
    const t = declarerDispatchTotals({ lines: [L(20, 21, "USD", 2_000)], transportCurrency: "CDF", exchangeRate: 2_000 }, 4_000);
    assert.deepEqual(t.transport, { amount: 2_000, currency: "CDF" }, "shown as recorded: 2,000 FC");
    assert.ok(near(t.total![0].amount, 421) && t.total![0].currency === "USD", `420 + 2,000/2,000 = 421 USD, got ${JSON.stringify(t.total)}`);
    assert.deepEqual([t.converted, t.rate], [true, { value: 2_000, source: "captured" }]);
  });
  test("legacy dispatch (no captured rate) mirrors Central Stock's rule: the current company rate, flagged as such; with no rate at all the Total is withheld (null), never 0 and never today's guess", () => {
    const legacy = declarerDispatchTotals({ lines: [L(20, 21, "USD", 2_000)], transportCurrency: "CDF", exchangeRate: null }, 4_000);
    assert.ok(near(legacy.total![0].amount, 420.5)); assert.deepEqual(legacy.rate, { value: 4_000, source: "current" });
    const none = declarerDispatchTotals({ lines: [L(20, 21, "USD", 2_000)], transportCurrency: "CDF", exchangeRate: null }, null);
    assert.deepEqual([none.total, none.transport, none.rate, none.converted], [null, { amount: 2_000, currency: "CDF" }, null, false]);
    assert.deepEqual(dispatchRateFor(0, 2_850), { value: 2_850, source: "current" }, "a 0/invalid captured rate is not a rate");
  });
  test("several lines: each line's transport joins ITS OWN currency bucket (the per-line allocation Central Stock uses), goods stay per snapshotted currency", () => {
    const t = declarerDispatchTotals({ lines: [L(100, 1_700, "CDF", 10_000), L(40, 2_100, "CDF", 2_000), L(10, 5, "USD", 2_000)], transportCurrency: "CDF", exchangeRate: 2_000 }, null);
    assert.deepEqual(t.goods, [{ currency: "CDF", amount: 254_000 }, { currency: "USD", amount: 50 }]);
    assert.deepEqual(t.transport, { amount: 14_000, currency: "CDF" });
    assert.deepEqual(t.total, [{ currency: "CDF", amount: 266_000 }, { currency: "USD", amount: 51 }]);
  });
  test("the module writes nothing and never uses Math.abs or a hard-coded rate", () => {
    const src = code("lib/declarerDispatchTotals.ts");
    assert.doesNotMatch(src, /prisma|\.update\(|\.create\(|Math\.abs/);
    assert.match(src, /import \{ lineTransportTotal, transportInCurrency \} from "\.\/lineTransport";/, "the same helpers Central Stock's transportPerUnit and the payable sync use");
  });
});

describe("list sort keys for the two new columns", () => {
  const row = (lines: ReturnType<typeof L>[], transportCurrency: string | null, exchangeRate: number | null) => ({
    date: "2026-10-01", reference: "", declarerName: "x", driverName: "", status: "approved",
    lines: lines.map((l) => ({ productName: "p", ...l })), transports: transportCurrency ? [{ currency: transportCurrency, lineAllocated: true }] : [], exchangeRate,
  });
  test("Transport and Total order by the displayed figures (in FC for comparability); a dispatch without transport sorts as 0 / its goods", () => {
    const a = row([L(20, 1_700, "CDF", 2_000)], "CDF", null), b = row([L(50, 2_000)], null, null), c = row([L(20, 21, "USD", 2_000)], "CDF", 2_000);
    assert.deepEqual([transportSortKey(a, 2_850), transportSortKey(b, 2_850)], [2_000, 0]);
    assert.deepEqual([totalSortKey(a, 2_850), totalSortKey(b, 2_850)], [36_000, 100_000]);
    assert.ok(near(totalSortKey(c, 2_850), 421 * 2_850), "a USD total compares through convertOneWay at the page rate");
    const sorters = declarerDispatchSorters(2_850);
    assert.deepEqual(Object.keys(sorters), ["date", "reference", "declarer", "driver", "products", "goodsValue", "transport", "total", "destination", "status"]);
  });
});

describe("one source of truth across the list, the detail modal and the print document (source)", () => {
  test("the table's Goods Value / Transport / Total cells all read savedDispatchTotals → declarerDispatchTotals; the old private goodsValueOf formula is gone", () => {
    const src = code("components/suppliers/DeclarerDispatchTable.tsx");
    assert.match(src, /import \{ declarerDispatchTotals, formatMoneyByCurrency, type DeclarerDispatchTotals \} from "@\/lib\/declarerDispatchTotals";/);
    assert.match(src, /export function savedDispatchTotals\(row: Pick<DeclarerDispatchRow, "lines" \| "transports" \| "exchangeRate">, currentRate: number \| null \| undefined\): DeclarerDispatchTotals \{\n\s+return declarerDispatchTotals\(\{\n\s+lines: row\.lines,\n\s+transportCurrency: row\.transports\.find\(\(t\) => t\.lineAllocated\)\?\.currency \?\? row\.transports\[0\]\?\.currency \?\? null,\n\s+exchangeRate: row\.exchangeRate,/);
    assert.doesNotMatch(src, /function goodsValueOf|totalsByCurrency/);
    assert.match(src, /<SortableHeader label="Goods Value" sortKey="goodsValue"[\s\S]*<SortableHeader label="Transport" sortKey="transport"[\s\S]*<SortableHeader label="Total" sortKey="total"/, "Goods Value stays its own column; Transport and Total are shown beside it, not folded into it");
    assert.match(src, /\{moneyList\(t\.goods\)\}/); assert.match(src, /\{t\.transport \? money\(t\.transport\.amount, t\.transport\.currency\) : <span className="t-sub">—<\/span>\}/);
    assert.match(src, /\{t\.total \? moneyList\(t\.total\) : <span className="t-sub" title=\{note \?\? undefined\}>—<\/span>\}/);
    assert.match(src, /exchangeRate: number \| null;/, "the row carries the captured rate");
    assert.match(src, /<DeclarerDispatchDetailModal row=\{row\} currentRate=\{currentRate \?\? null\}/);
    assert.doesNotMatch(src, /Math\.abs|Landed/);
  });
  test("the detail modal shows Destination plus a DISPATCH TOTAL block (Goods Value / + Transport / = Dispatch Total) from the same read model, never labelled as Central Stock's carrying value", () => {
    const src = code("components/suppliers/DeclarerDispatchDetailModal.tsx");
    assert.match(src, /import \{ savedDispatchTotals, totalRateNote, type DeclarerDispatchRow \} from "\.\/DeclarerDispatchTable";/);
    assert.match(src, /const totals = savedDispatchTotals\(row, currentRate\);/);
    assert.match(src, /<span className="rl">Destination<\/span><span className="rv">Central Stock<\/span>/);
    assert.match(src, /DISPATCH TOTAL/); assert.match(src, /<span className="rl">Goods Value<\/span>/); assert.match(src, /<span className="rl">\+ Transport<\/span>/); assert.match(src, /<span className="rl">= Dispatch Total<\/span>/);
    assert.match(src, /totals\.transport \? money\(totals\.transport\.amount, totals\.transport\.currency\) : "—"/);
    assert.match(src, /Transport \/ Unit/, "the existing per-line allocation columns stay");
    assert.doesNotMatch(src, /Landed Stock Value|Math\.abs/);
  });
  test("the print document prints the same three figures from declarerDispatchTotals (detail reader now exposes the captured exchangeRate)", () => {
    const src = code("app/print/declarer-dispatch/[id]/page.tsx");
    assert.match(src, /const totals = declarerDispatchTotals\(d, currentRateRow\?\.rate \?\? null\);/);
    assert.match(src, /= Dispatch Total/); assert.match(src, /\+ Transport/);
    assert.doesNotMatch(src, /totalsByCurrency|Math\.abs/);
    const decl = code("lib/declarers.ts");
    assert.match(decl, /exchangeRate: number \| null;\n\};/); assert.match(decl, /exchangeRate: d\.exchangeRate,\n\s+\};/);
    assert.match(code("app/(app)/inventory/declarer-dispatch/page.tsx"), /transports: d\.transports, exchangeRate: d\.exchangeRate,/, "the list row carries the captured rate");
  });
  test("nothing in the costing / approval / payable chain changed for this task: Central Stock still reads per-line transport at the captured rate, once", () => {
    const dist = code("lib/distribution.ts");
    assert.match(dist, /const dispatchRate = l\.dispatch\.exchangeRate \?\? rate;/);
    assert.match(dist, /const dispatchShare = transportPerUnit\(l, l\.currency, transportCurrency, dispatchRate\);/);
    assert.match(dist, /const unitWithTransport = l\.unitCost \+ dispatchShare;/);
    assert.doesNotMatch(dist, /declarerDispatchTotals/, "Central Stock does not depend on the display read model (or vice versa)");
    assert.doesNotMatch(code("app/actions.ts"), /declarerDispatchTotals/, "no server action reads or writes through the display read model");
  });
});

// Real database: a controlled, tagged, approved dispatch — then the saved-dispatch figures are compared
// with Central Stock's corresponding goods / dispatch-transport / landed figures for the same product.
let dbAvailable = false, skipReason = "database not reachable";
let central: { id: string; name: string } | null = null;
let supplierId = "", declarerId = "";
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; dbAvailable = true; } catch (err) { skipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { dbAvailable = false; skipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; return; }
  const col = await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'DeclarerDispatch' AND column_name = 'exchangeRate'`;
  if (!col[0]?.n) { dbAvailable = false; skipReason = "run: npx prisma migrate deploy --schema=database/prisma/schema.prisma (migration 20261007150000_declarer_dispatch_exchange_rate)"; return; }
  central = await getCentralBranch();
  if (!central) { dbAvailable = false; skipReason = "no Central Branch in the local database"; return; }
  supplierId = (await prisma.supplier.create({ data: { name: `${tag} supplier` } })).id;
  declarerId = (await prisma.declarer.create({ data: { name: `${tag} declarer` } })).id;
});
after(async () => {
  if (dbAvailable) {
    const ids = (await prisma.product.findMany({ where: { name: { startsWith: tag } }, select: { id: true } })).map((p) => p.id);
    await prisma.transport.deleteMany({ where: { OR: [{ dispatch: { notes: tag } }, { purchase: { notes: tag } }] } });
    await prisma.declarerDispatch.deleteMany({ where: { notes: tag } });
    await prisma.supplierPurchaseLine.deleteMany({ where: { productId: { in: ids } } });
    await prisma.supplierPurchase.deleteMany({ where: { notes: tag } });
    await prisma.product.deleteMany({ where: { id: { in: ids } } });
    await prisma.declarer.deleteMany({ where: { id: declarerId } });
    await prisma.supplier.deleteMany({ where: { id: supplierId } });
    await prisma.exchangeRate.deleteMany({ where: { notes: { startsWith: tag } } });
  }
  await prisma.$disconnect();
});
const product = (name: string, currency: string) => prisma.product.create({ data: { name: `${tag} ${name}`, currency, baseCost: 0, unit: "Piece", status: "Active" } });
async function buy(p: { id: string; name: string }, currency: string, qty: number, cost: number, fee: number, transport: number) {
  const pu = await prisma.supplierPurchase.create({ data: { supplierId, declarerId, date: PDATE, currency, totalAmount: qty * cost, notes: tag, lines: { create: [{ productId: p.id, productName: p.name, quantity: qty, unitCost: cost, declarationFee: fee, transportCost: transport, lineTotal: qty * cost }] } } as never });
  if (transport) await prisma.transport.create({ data: { purchaseId: pu.id, lineAllocated: true, amount: transport, currency, date: PDATE } });
}
const landedOf = async (productId: string) => (await getDeclarerStockRows(declarerId)).find((r) => r.productId === productId)!;
// Exactly what createDeclarerDispatch + approveDeclarerDispatch leave behind (see declarerDispatchTransportCosting.test.ts).
async function dispatch(lines: { p: { id: string }; qty: number; transport: number }[], transportCurrency: string | null, exchangeRate: number | null) {
  const snap = await Promise.all(lines.map(async (l) => ({ productId: l.p.id, quantity: l.qty, unitCost: (await landedOf(l.p.id)).landedCost, currency: (await landedOf(l.p.id)).landedCurrency, transportCost: l.transport })));
  const d = await prisma.declarerDispatch.create({ data: { declarerId, date: DDATE, status: "approved", locked: true, exchangeRate, notes: tag, lines: { create: snap } } });
  const total = lines.reduce((a, l) => a + l.transport, 0);
  if (transportCurrency && total > 0) await prisma.transport.create({ data: { dispatchId: d.id, lineAllocated: true, amount: total, currency: transportCurrency, date: DDATE } });
  return d.id;
}
// The saved dispatch exactly as the list page / detail modal / print page read it (same includes), fed to the one read model.
async function saved(id: string) {
  const d = (await prisma.declarerDispatch.findUnique({ where: { id }, include: { lines: true, transports: { select: { amount: true, currency: true, lineAllocated: true } } } }))!;
  const rate = (await getCurrentExchangeRate())?.rate ?? null;
  return { d, totals: declarerDispatchTotals({ lines: d.lines, transportCurrency: d.transports.find((t) => t.lineAllocated)?.currency ?? d.transports[0]?.currency ?? null, exchangeRate: d.exchangeRate }, rate) };
}
async function centralRow(productId: string) { return ((await getWarehouseStockRowsForWarehouses([central!.id])).get(central!.id) ?? []).find((r) => r.productId === productId)!; }
const accountingSnapshot = async () => JSON.stringify([await prisma.declarerDispatch.findMany({ orderBy: { id: "asc" }, include: { lines: true } }), await prisma.transport.findMany({ orderBy: { id: "asc" } }), await prisma.companyExpense.count(), await prisma.transportPayment.count()]);

describe("reconciliation on the real database — saved dispatch ⇄ Central Stock", () => {
  test("same currency: saved dispatch Goods 34,000 FC / Transport 2,000 FC / Total 36,000 FC ⇄ Central Stock Goods Value 34,000 / Dispatch Transport 2,000 / Landed 36,000 (unit 1,700 + 100 = 1,800)", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await product("same", "CDF"); await buy(p, "CDF", 100, 1_500, 100, 10_000); // landed 1,500 + 100 + 100 = 1,700
    assert.deepEqual([(await landedOf(p.id)).landedCost, (await landedOf(p.id)).landedCurrency], [1_700, "CDF"]);
    const id = await dispatch([{ p, qty: 20, transport: 2_000 }], "CDF", null);
    const before = await accountingSnapshot();
    const { d, totals } = await saved(id);
    assert.deepEqual(totals.goods, [{ currency: "CDF", amount: 34_000 }]);
    assert.deepEqual(totals.transport, { amount: 2_000, currency: "CDF" });
    assert.deepEqual(totals.total, [{ currency: "CDF", amount: 36_000 }]);
    // The displayed transport IS the dispatch's one Transport payable — amount and currency — and the sum of its line amounts.
    const payables = d.transports.filter((x) => x.lineAllocated);
    assert.equal(payables.length, 1, "exactly one line-allocated Transport payable");
    assert.deepEqual([payables[0].amount, payables[0].currency], [totals.transport!.amount, totals.transport!.currency]);
    assert.equal(lineTransportTotal(d.lines), totals.transport!.amount);
    // Central Stock for the same product: the same goods value, the same transport, landed = the two together.
    const r = await centralRow(p.id);
    assert.deepEqual([r.available, r.goodsUnitCost, r.goodsValue, r.dispatchTransportValue, r.unitCost, r.stockValue, r.costCurrency], [20, 1_700, 34_000, 2_000, 1_800, 36_000, "CDF"]);
    assert.equal(r.goodsValue, totals.goods[0].amount); assert.equal(r.dispatchTransportValue, totals.transport!.amount); assert.equal(r.stockValue, totals.total![0].amount);
    assert.ok(near(r.goodsValue + r.dispatchTransportValue, r.stockValue), "landed value still = goods cost + dispatch transport");
    // The print document's own reader carries the same inputs (and the captured rate).
    const detail = (await getDeclarerDispatchDetail(id))!;
    assert.deepEqual(declarerDispatchTotals(detail, null), totals);
    assert.equal(await accountingSnapshot(), before, "reading the saved dispatch, its detail and Central Stock wrote nothing");
  });
  test("cross currency: USD goods + 2,000 FC transport captured at 2,000 FC/$ — saved dispatch shows Transport 2,000 FC (as recorded) and Total $421.00; Central Stock shows Dispatch Transport $1.00 and Landed $421.00; a later company rate of 4,000 changes neither", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await product("cross", "USD"); await buy(p, "USD", 100, 20, 0.5, 50); // landed 21 USD
    const id = await dispatch([{ p, qty: 20, transport: 2_000 }], "CDF", 2_000);
    const check = async () => {
      const { totals } = await saved(id);
      assert.deepEqual(totals.goods, [{ currency: "USD", amount: 420 }]);
      assert.deepEqual(totals.transport, { amount: 2_000, currency: "CDF" });
      assert.ok(near(totals.total![0].amount, 421) && totals.total![0].currency === "USD", JSON.stringify(totals.total));
      assert.deepEqual(totals.rate, { value: 2_000, source: "captured" });
      const r = await centralRow(p.id);
      assert.ok(near(r.goodsValue, 420) && near(r.dispatchTransportValue, 1) && near(r.stockValue, 421) && r.costCurrency === "USD", `${r.goodsValue} / ${r.dispatchTransportValue} / ${r.stockValue} ${r.costCurrency}`);
      assert.ok(near(r.dispatchTransportValue, totals.total![0].amount - totals.goods[0].amount), "Central's dispatch transport = the converted transport inside the saved Total");
    };
    await check();
    const later = await prisma.exchangeRate.create({ data: { rate: 4_000, effectiveAt: new Date(Date.now() + 60_000), notes: `${tag} later rate` } });
    try { await check(); } finally { await prisma.exchangeRate.delete({ where: { id: later.id } }); }
  });
  test("no transport: saved dispatch shows Transport — and Total = Goods; Central Stock shows 0 dispatch transport for it", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await product("none", "CDF"); await buy(p, "CDF", 100, 2_000, 50, 5_000); // landed 2,100
    const id = await dispatch([{ p, qty: 20, transport: 0 }], null, null);
    const { d, totals } = await saved(id);
    assert.equal(d.transports.length, 0); assert.equal(totals.transport, null); assert.deepEqual(totals.total, [{ currency: "CDF", amount: 42_000 }]);
    const r = await centralRow(p.id); assert.deepEqual([r.goodsValue, r.dispatchTransportValue, r.stockValue], [42_000, 0, 42_000]);
  });
  test("every pre-existing dispatch: its displayed Transport equals its one line-allocated Transport payable (amount and currency) and the sum of its stored line amounts; untouched by this task", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const rate = (await getCurrentExchangeRate())?.rate ?? null;
    const all = await prisma.declarerDispatch.findMany({ where: { NOT: { notes: tag } }, include: { lines: true, transports: { select: { amount: true, currency: true, lineAllocated: true } } } });
    const missing: string[] = [];
    for (const d of all) {
      const payables = d.transports.filter((x) => x.lineAllocated);
      assert.ok(payables.length <= 1, `${d.id}: at most one line-allocated Transport payable`);
      const totals = declarerDispatchTotals({ lines: d.lines, transportCurrency: payables[0]?.currency ?? d.transports[0]?.currency ?? null, exchangeRate: d.exchangeRate }, rate);
      if (payables.length === 1) assert.deepEqual([totals.transport?.amount, totals.transport?.currency], [payables[0].amount, payables[0].currency], d.id);
      else { assert.equal(totals.transport, null, d.id); if (d.status === "approved") missing.push(d.id); }
      assert.equal(lineTransportTotal(d.lines), totals.transport?.amount ?? 0, d.id);
    }
    t.diagnostic(`${all.length} pre-existing dispatches; ${missing.length} approved without any recorded transport (shown as —): ${missing.join(", ") || "none"}`);
  });
});
