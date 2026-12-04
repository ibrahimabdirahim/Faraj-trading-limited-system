// 2026-11-30 Declarer Statement presentation: every cell shows what the row already records, a dash only where there is nothing to show, and no figure that
// counts (debit, credit, balance, totals) is affected. Local test database, own fixtures.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../lib/db";
import { getDeclarerStatement } from "../lib/statementReport";
import { getDeclarerBalanceOnly } from "../lib/declarers";
import { buildCrossCurrencyEntityLedgerRows, type LedgerRow } from "../lib/statementExportRows";
import { summarizeStatement } from "../lib/statementSummary";
import { declarerEquivalent, declarerGroupEquivalent } from "../lib/declarerEquivalent";

const D = (s: string) => new Date(`${s}T00:00:00.000Z`);
const tag = `[test] dsd ${Date.now()}`;
let ready = false, declarerId = "", supplierId = "";
const products: string[] = [];

before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch { return; }
  if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) return;
  declarerId = (await prisma.declarer.create({ data: { name: `${tag} decl` } })).id; supplierId = (await prisma.supplier.create({ data: { name: `${tag} sup` } })).id;
  for (const n of ["rice", "oil", "found"]) products.push((await prisma.product.create({ data: { name: `${tag} ${n}`, unit: "bag", status: "Active", currency: "CDF", baseCost: 0 } })).id);
  await prisma.declarerOpeningBalance.create({ data: { declarerId, amountCdf: -500, amountUsd: 0, effectiveDate: D("2026-01-01") } });
  const buy = (productId: string, currency: string, fee: number, rate: number | null, invoiceNumber: string) => prisma.supplierPurchase.create({ data: { supplierId, declarerId, date: D("2026-02-01"), invoiceNumber, currency, exchangeRate: rate, totalAmount: 100, lines: { create: [{ productId, productName: "x", quantity: 10, unitCost: 10, declarationFee: fee, lineTotal: 100 }] } } });
  await buy(products[0], "CDF", 100, 2_000, "CDF-IN"); await buy(products[1], "USD", 2, null, "USD-NORATE");
  const send = (productId: string, date: string, quantity: number) => prisma.declarerDispatch.create({ data: { declarerId, date: D(date), status: "approved", locked: true, lines: { create: [{ productId, quantity, unitCost: 1, currency: "CDF" }] } } });
  await new Promise((r) => setTimeout(r, 15));
  await send(products[0], "2026-02-05", 3); await send(products[1], "2026-02-06", 4); await send(products[2], "2026-02-07", 2); // the third has no declaration value
  const pay = (date: string, ref: string, amountCdf: number, amountUsd: number, extra: object = {}) => prisma.declarerPayment.create({ data: { declarerId, date: D(date), referenceNumber: ref, amountCdf, amountUsd, usdSettlesCdf: true, cdfSettlesUsd: true, exchangeRate: 2_000, status: "approved", ...extra } });
  await pay("2026-02-10", "PAY-FC", 200, 0); await pay("2026-02-11", "PAY-USD", 0, 3); await pay("2026-02-12", "PAY-MIX", 100, 1);
  await pay("2026-02-13", "PAY-NORATE", 40, 0, { usdSettlesCdf: false, cdfSettlesUsd: false, exchangeRate: null });
  ready = true;
});
after(async () => {
  if (declarerId) {
    await prisma.declarerPayment.deleteMany({ where: { declarerId } }); await prisma.declarerDispatch.deleteMany({ where: { declarerId } }); await prisma.supplierPurchase.deleteMany({ where: { supplierId } });
    await prisma.declarerOpeningBalance.deleteMany({ where: { declarerId } }); await prisma.declarer.delete({ where: { id: declarerId } }); await prisma.supplier.delete({ where: { id: supplierId } }); await prisma.product.deleteMany({ where: { id: { in: products } } });
  }
  await prisma.$disconnect();
});

type Data = Extract<LedgerRow, { kind: "data" }>;
const load = async () => (await getDeclarerStatement({ declarerId, from: D("2026-01-01"), to: D("2026-03-01") }))!.statements;
const ledger = async (currency: "CDF" | "USD", view: "detailed" | "summary" = "detailed") => {
  const s = await load(); return buildCrossCurrencyEntityLedgerRows("d", view === "summary" ? s.map(summarizeStatement) : s, currency).filter((r): r is Data => r.kind === "data");
};
// the shown money / goods columns (a Declarer Statement has no Original Amount column)
const cells = (r: Data) => [r.qty, r.unitValue, r.debit, r.credit, r.rate, r.equivalent, r.balance];
const find = (rows: Data[], reference: string) => rows.find((r) => r.reference === reference)!;

test("the opening row stays simple; a purchase and each kind of payment show what they record", async (t) => {
  if (!ready) return t.skip("not a local test database");
  const rows = await ledger("CDF");
  assert.deepEqual(cells(rows[0]), ["—", "—", "500 FC", "—", "—", "—", "-500 FC"]);
  assert.deepEqual(cells(find(rows, "CDF-IN")), ["10", "1,000 FC", "1,000 FC", "—", "2,000", "USD 0.50", "-1,500 FC"], "the purchase is the charge: saved Declarer Total, its saved rate, its equivalent");
  assert.ok(rows.every((r) => !/Dispatch|Goods Received/i.test(r.description)), "the fixture has three approved dispatches; none has a row");
  const pay = (list: Data[], ref: string) => { const r = find(list, ref); return [r.description, r.credit, r.rate, r.equivalent]; };
  assert.deepEqual(pay(rows, "PAY-FC"), ["Payment Made (Cash)", "200 FC", "2,000", "USD 0.10"]);
  assert.deepEqual(pay(rows, "PAY-USD"), ["Payment Made (Cash, paid $3)", "6,000 FC", "2,000", "USD 3.00"], "what was handed over is in the description");
  assert.deepEqual(pay(rows, "PAY-MIX"), ["Payment Made (Cash, 100 FC + $1)", "2,100 FC", "2,000", "USD 1.05"]);
  assert.deepEqual(pay(rows, "PAY-NORATE"), ["Payment Made (Cash)", "40 FC", "—", "—"], "no saved rate: no rate and no equivalent are invented");
  const usd = await ledger("USD");
  assert.deepEqual(pay(usd, "PAY-USD"), ["Payment Made (Cash)", "$3", "2,000", "CDF 6,000"]);
  assert.deepEqual(pay(usd, "PAY-FC"), ["Payment Made (Cash, paid 200 FC)", "$0.10", "2,000", "CDF 200"]);
  assert.deepEqual(pay(usd, "PAY-MIX").slice(0, 1), ["Payment Made (Cash, 100 FC + $1)"]);
});

test("each purchase appears once per currency view with its own saved rate; a purchase without a saved rate keeps its dashes and its original value", async (t) => {
  if (!ready) return t.skip("not a local test database");
  const rows = await ledger("CDF");
  assert.equal(rows.filter((r) => r.reference === "CDF-IN").length, 1, "one purchase, one row (it has no other-currency equivalent row in its own statement)");
  const noRate = find(rows, "USD-NORATE");
  assert.deepEqual(cells(noRate).slice(0, 6), ["10", "—", "—", "—", "—", "USD 20.00"]); assert.equal(noRate.noUnitEquivalent, true, "no saved rate: a dash as the main value (never an invented conversion), the original USD 20.00 stays visible");
  const inUsd = find(await ledger("USD"), "CDF-IN");
  assert.deepEqual([inUsd.rate, inUsd.unitValue, inUsd.debit, inUsd.equivalent, inUsd.noUnitEquivalent], ["2,000", "$0.50", "$0.50", "CDF 1,000", true], "seen from the USD statement: the saved total at the purchase's own rate, the original FC total beside it");
  const usdNoRate = find(await ledger("USD"), "USD-NORATE");
  assert.deepEqual([usdNoRate.unitValue, usdNoRate.debit, usdNoRate.rate, usdNoRate.equivalent], ["$20", "$20", "—", "—"]);
});

test("totals, running balance and closing balance are the account's own figures, in both views; dispatches contribute to none of them", async (t) => {
  if (!ready) return t.skip("not a local test database");
  const statements = await load(); const c = statements.find((s) => s.currency === "CDF")!, u = statements.find((s) => s.currency === "USD")!, balance = (await getDeclarerBalanceOnly(declarerId))!;
  // CDF: −500 opening − 1,000 (10 × 100 purchase) + 200 + 6,000 + 2,100 + 40. USD: −0.50 (the FC purchase at 2,000) − 20 (10 × $2 purchase) + 0.10 + 3 + 1.05; the no-rate payment stays in FC only.
  assert.equal(c.closingBalance, 6_840); assert.equal(c.closingBalance, balance.balanceCdf); assert.ok(Math.abs(u.closingBalance - balance.balanceUsd) < 1e-9, `${u.closingBalance} vs ${balance.balanceUsd}`);
  assert.ok(Math.abs(u.closingBalance - -16.35) < 1e-9, `USD closing ${u.closingBalance}`);
  assert.deepEqual([c.totalGoods, c.totalPayments], [1_000, 8_340]);
  assert.deepEqual([c.totalGoodsQuantity, u.totalGoodsQuantity], [20, 20], "the two purchases' quantities, in both currency statements; the 9 dispatched units are not counted");
  for (const view of ["detailed", "summary"] as const) assert.equal((await ledger("CDF", view)).at(-1)!.balanceValue, 6_840, view);
  assert.equal((await ledger("CDF", "summary")).find((r) => r.reference === "PAY-USD")!.description, "Payment Made (Cash, paid $3)");
  const fs = await import("node:fs"); const read = (f: string) => fs.readFileSync(new URL(f, import.meta.url), "utf8");
  assert.match(read("../components/reports/StatementLedger.tsx"), /\{!declarer && <th>Original Amount<\/th>\}/);
  assert.match(read("../app/api/statement/export/route.ts"), /entityLabel === "Declarer" \? cells\.filter\(\(_, i\) => i !== ORIGINAL_COLUMN\) : cells/);
});

test("a purchase in the other currency shows its declaration value in the statement's own currency at its saved rate; a new approved dispatch changes no row, total or closing balance", async (t) => {
  if (!ready) return t.skip("not a local test database");
  const extra = await prisma.product.create({ data: { name: `${tag} sugar`, unit: "bag", status: "Active", currency: "CDF", baseCost: 0 } }); products.push(extra.id);
  await prisma.supplierPurchase.create({ data: { supplierId, declarerId, date: D("2026-02-02"), invoiceNumber: "USD-RATE", currency: "USD", exchangeRate: 2_350, totalAmount: 100, lines: { create: [{ productId: extra.id, productName: "x", quantity: 10, unitCost: 10, declarationFee: 2, lineTotal: 100 }] } } });
  const snapshot = async () => JSON.stringify([await ledger("CDF"), await ledger("USD"), await ledger("CDF", "summary"), (await load()).map((x) => [x.currency, x.closingBalance, x.totalGoods, x.totalPayments, x.totalGoodsQuantity])]);
  const fc = find(await ledger("CDF"), "USD-RATE"), usd = find(await ledger("USD"), "USD-RATE");
  assert.deepEqual([fc.description, fc.qty, fc.unitValue, fc.debit, fc.rate, fc.equivalent], ["Purchase (CDF equivalent) — x", "10", "47,000 FC", "47,000 FC", "2,350", "USD 20.00"]);
  assert.deepEqual([usd.description, usd.qty, usd.unitValue, usd.debit, usd.rate, usd.equivalent], ["Purchase — x", "10", "$20", "$20", "2,350", "CDF 47,000"]);
  const before = await snapshot();
  await prisma.declarerDispatch.create({ data: { declarerId, date: D("2026-02-20"), status: "approved", locked: true, lines: { create: [{ productId: extra.id, quantity: 4, unitCost: 1, currency: "CDF" }] } } });
  assert.equal(await snapshot(), before, "a dispatch has no representation in the Declarer Statement");
  assert.ok((await ledger("CDF")).concat(await ledger("USD")).every((r) => !/Dispatch|Goods Received/i.test(r.description)));
});

test("pure rule: no amount or no saved rate = no equivalent; a summary group with one unknown part is unknown", () => {
  const row = (o: Partial<Parameters<typeof declarerEquivalent>[0]>) => ({ debit: 0, credit: 0, exchangeRate: 2_000, ...o });
  assert.equal(declarerEquivalent(row({}), "CDF"), null); assert.equal(declarerEquivalent(row({ debit: 100, exchangeRate: null }), "CDF"), null);
  assert.equal(declarerEquivalent(row({ debit: 16_000, shownGoods: { quantity: 4, unitValue: 2 } }), "CDF"), 8);
  assert.equal(declarerGroupEquivalent([row({ debit: 2_000 }), row({ debit: 18_800, exchangeRate: 2_350, shownGoods: { quantity: 4, unitValue: 2 } }), row({})], "CDF"), 9);
  assert.equal(declarerGroupEquivalent([row({ debit: 2_000 }), row({ debit: 5, exchangeRate: null })], "CDF"), null);
});

test("no Declaration Value cell ever carries the other currency: converted at the row's own rate, or a dash when none was saved (CDF and USD statements, detailed view)", async (t) => {
  if (!ready) return t.skip("not a local test database");
  for (const currency of ["CDF", "USD"] as const) {
    const rows = await ledger(currency, "detailed");
    for (const r of rows) {
      if (r.unitValue === "—") continue;
      assert.ok(currency === "CDF" ? !r.unitValue.includes("$") : !/FC/.test(r.unitValue), `${currency} statement: "${r.unitValue}" on ${r.reference} ${r.description} is the other currency`);
    }
  }
  // a USD purchase with no saved rate: its purchase row is a reference row in the CDF statement — dash, not "$2"
  const fcRows = await ledger("CDF", "detailed");
  const noRate = fcRows.filter((r) => /no recorded rate/.test(r.description) && /^Purchase/.test(r.description));
  assert.ok(noRate.length > 0 && noRate.every((r) => r.unitValue === "—"), "no saved rate = dash");
});


test("a declarer with no transactions (and one with only an opening balance) has a clean statement: closing = opening, no rows, no error", async (t) => {
  if (!ready) return t.skip("not a local test database");
  const empty = await prisma.declarer.create({ data: { name: `${tag} empty` } }), onlyOpening = await prisma.declarer.create({ data: { name: `${tag} onlyopen` } });
  try {
    await prisma.declarerOpeningBalance.create({ data: { declarerId: onlyOpening.id, amountCdf: -700, amountUsd: 12, effectiveDate: D("2026-01-01") } });
    for (const [id, cdf, usd] of [[empty.id, 0, 0], [onlyOpening.id, -700, 12]] as const) {
      const sts = (await getDeclarerStatement({ declarerId: id, from: D("2000-01-01"), to: D("2027-01-01") }))!.statements;
      const balance = (await getDeclarerBalanceOnly(id))!;
      assert.deepEqual([balance.balanceCdf, balance.balanceUsd], [cdf, usd]);
      for (const s of sts) { assert.equal(s.closingBalance, s.currency === "CDF" ? cdf : usd); assert.ok(s.rows.every((r) => r.debit === 0 && r.credit === 0), "no purchase or payment rows"); }
    }
  } finally { await prisma.declarerOpeningBalance.deleteMany({ where: { declarerId: { in: [empty.id, onlyOpening.id] } } }); await prisma.declarer.deleteMany({ where: { id: { in: [empty.id, onlyOpening.id] } } }); }
});
