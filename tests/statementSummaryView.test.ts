// 2026-10-01 "Consistent Detailed Statements and Summary Statements for All Modules".
// A. the Branch Statement's other-currency dispatch rows are per-product (same products as the native
//    currency, converted at the dispatch's STORED rate); B–F. the Summary Statement view is one row per
//    ORIGINAL transaction (grouped by stable id, never by reference/date) and reconciles to the
//    detailed statement's closing balance; G. the selector / export plumbing.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getBranchStatement, getSupplierStatement, getCustomerStatement, getDeclarerStatement, type CurrencyStatement } from "../lib/statementBuilders";
import { getBranchGoodsBalanceOnly } from "../lib/metrics";
import { summarizeStatement, normalizeStatementView, applyStatementViewToStatements } from "../lib/statementSummary";
import { buildCrossCurrencyLedgerRows } from "../lib/statementExportRows";
import { getReportTable } from "../lib/reports";

let dbAvailable = false;
let skipReason = "database not reachable";
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; dbAvailable = true; } catch (err) { skipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { dbAvailable = false; skipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; }
});
after(async () => { await prisma.$disconnect(); });

const FROM = new Date("2000-01-01"), TO = new Date("2100-01-01");
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps;
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const read = (f: string) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const tagOf = () => `[test] ssv ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const pick = (ss: CurrencyStatement[], c: "CDF" | "USD") => ss.find((s) => s.currency === c)!;

// Every summary must keep the detailed statement's opening/closing and all totals, and its rows must
// carry exactly the detailed rows' debit/credit — the two views are one set of records.
function assertReconciles(detailed: CurrencyStatement, summary: CurrencyStatement) {
  assert.equal(summary.openingBalance, detailed.openingBalance);
  assert.equal(summary.closingBalance, detailed.closingBalance);
  assert.equal(summary.rows.length === 0 ? summary.openingBalance : summary.rows[summary.rows.length - 1].balance, detailed.rows.length === 0 ? detailed.openingBalance : detailed.rows[detailed.rows.length - 1].balance, "last running balance equal");
  assert.ok(near(sum(summary.rows.map((r) => r.debit)), sum(detailed.rows.map((r) => r.debit))), "debit total");
  assert.ok(near(sum(summary.rows.map((r) => r.credit)), sum(detailed.rows.map((r) => r.credit))), "credit total");
  assert.equal(summary.totalGoods, detailed.totalGoods);
  assert.equal(summary.totalPayments, detailed.totalPayments);
}
// Summary rows are in the same order the transactions first appear in the detailed statement.
function assertOrderPreserved(detailed: CurrencyStatement, summary: CurrencyStatement) {
  const seen: string[] = [];
  for (const r of detailed.rows) if (r.txn && !seen.includes(r.txn)) seen.push(r.txn);
  assert.deepEqual(summary.rows.map((r) => r.txn), seen);
}

// ---------- Fixtures ----------
type DispatchLine = { productName: string; quantity: number; unitPrice: number };
async function branchFixture(opening: number, fn: (c: { branchId: string; dispatch: (i: { date: string; currency: "CDF" | "USD"; rate: number | null; lines: DispatchLine[]; totalValue?: number }) => Promise<{ id: string; seq: number }> }) => Promise<void>) {
  const branch = await prisma.branch.create({ data: { name: `${tagOf()} branch`, type: "branch" } });
  if (opening) await prisma.branchGoodsOpeningBalance.create({ data: { branchId: branch.id, amountCdf: opening, amountUsd: 0, convention: "business", effectiveDate: new Date("2026-01-01") } });
  const dispatch = (i: { date: string; currency: "CDF" | "USD"; rate: number | null; lines: DispatchLine[]; totalValue?: number }) =>
    prisma.branchGoodsDispatch.create({ data: {
      branchId: branch.id, date: new Date(i.date), currency: i.currency, exchangeRate: i.rate, status: "approved",
      totalValue: i.totalValue ?? sum(i.lines.map((l) => l.quantity * l.unitPrice)),
      lines: { create: i.lines.map((l) => ({ productName: l.productName, quantity: l.quantity, unitPrice: l.unitPrice, lineTotal: l.quantity * l.unitPrice })) },
    } });
  try { await fn({ branchId: branch.id, dispatch }); }
  finally {
    await prisma.branchPayment.deleteMany({ where: { branchId: branch.id } });
    await prisma.branchCashGiven.deleteMany({ where: { branchId: branch.id } });
    await prisma.branchGoodsDispatch.deleteMany({ where: { branchId: branch.id } });
    await prisma.branchGoodsOpeningBalance.deleteMany({ where: { branchId: branch.id } });
    await prisma.branch.delete({ where: { id: branch.id } });
  }
}
const branchStatements = async (branchId: string) => (await getBranchStatement({ branchId, from: FROM, to: TO }))!.statements;

const SIX = [
  { productName: "JIMBO", quantity: 10, unitPrice: 1_000_000 },
  { productName: "OMO SACK BIGTIME", quantity: 4, unitPrice: 2_500_000 },
  { productName: "EXTRA BISCO", quantity: 20, unitPrice: 250_000 },
  { productName: "OKI", quantity: 5, unitPrice: 800_000 },
  { productName: "SARDINE ROCH", quantity: 8, unitPrice: 600_000 },
  { productName: "VIMMIK", quantity: 3, unitPrice: 1_200_000 },
];

describe("A. Branch Statement — the USD view shows the same product rows as the CDF view (BD-1037 shape)", () => {
  test("1/2: a six-product CDF dispatch is six rows in the CDF statement AND six rows in the USD statement, same products, quantity and reference", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await branchFixture(0, async ({ branchId, dispatch }) => {
      const d = await dispatch({ date: "2026-09-10", currency: "CDF", rate: 2_800, lines: SIX });
      const [cdf, usd] = [pick(await branchStatements(branchId), "CDF"), pick(await branchStatements(branchId), "USD")];
      const c = cdf.rows.filter((r) => r.kind === "goods"), u = usd.rows.filter((r) => r.kind === "goods");
      assert.equal(c.length, 6); assert.equal(u.length, 6, "USD view is no longer one collapsed row");
      assert.deepEqual(u.map((r) => r.productName), c.map((r) => r.productName));
      assert.deepEqual(u.map((r) => r.quantity), c.map((r) => r.quantity));
      assert.ok(u.every((r) => r.reference === c[0].reference && /USD equivalent/.test(r.description) && r.description.includes(` — ${r.productName}`)));
      assert.ok(c.every((r) => r.txn === `dispatch:${d.id}`) && u.every((r) => r.txn === `dispatch:${d.id}`));
    });
  });

  test("3/4/5: each USD row is its product's CDF value ÷ the STORED rate; rows reconcile to the dispatch total; closing balance equals the canonical fold", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await branchFixture(0, async ({ branchId, dispatch }) => {
      await dispatch({ date: "2026-09-10", currency: "CDF", rate: 2_800, lines: SIX });
      const usd = pick(await branchStatements(branchId), "USD");
      const rows = usd.rows.filter((r) => r.kind === "goods");
      SIX.forEach((l, i) => {
        assert.ok(near(rows[i].debit, (l.quantity * l.unitPrice) / 2_800, 1e-9), `${l.productName} debit`);
        assert.ok(near(rows[i].unitValue as number, l.unitPrice / 2_800, 1e-9), `${l.productName} unit value`);
        assert.equal(rows[i].exchangeRate, 2_800);
      });
      const total = sum(SIX.map((l) => l.quantity * l.unitPrice));
      assert.ok(near(sum(rows.map((r) => r.debit)), total / 2_800, 1e-6), "rows sum to the dispatch's USD total");
      assert.ok(near(usd.closingBalance, total / 2_800, 1e-6));
      assert.ok(near(rows[rows.length - 1].balance, usd.closingBalance, 1e-9), "running balance steps to the same closing");
      const canon = await getBranchGoodsBalanceOnly(branchId);
      assert.ok(near(usd.closingBalance, canon.balanceUsd, 1e-6) && near(pick(await branchStatements(branchId), "CDF").closingBalance, canon.balanceCdf, 1e-6));
    });
  });

  test("a USD-priced dispatch mirrors it: product rows in the CDF statement, each × the stored rate", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await branchFixture(0, async ({ branchId, dispatch }) => {
      await dispatch({ date: "2026-09-11", currency: "USD", rate: 2_750, lines: [{ productName: "A", quantity: 3, unitPrice: 40 }, { productName: "B", quantity: 2, unitPrice: 55.5 }] });
      const cdf = pick(await branchStatements(branchId), "CDF"), usd = pick(await branchStatements(branchId), "USD");
      const rows = cdf.rows.filter((r) => r.kind === "goods");
      assert.deepEqual(rows.map((r) => r.productName), ["A", "B"]);
      assert.ok(near(rows[0].debit, 3 * 40 * 2_750) && near(rows[1].debit, 2 * 55.5 * 2_750));
      assert.ok(near(rows[0].unitValue as number, 40 * 2_750));
      assert.equal(usd.rows.filter((r) => r.kind === "goods").length, 2, "native side unchanged: two product rows");
      assert.ok(near(cdf.closingBalance, (120 + 111) * 2_750, 1e-6));
    });
  });

  test("the STORED rate is used, never a current one: two dispatches at different rates convert independently", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await branchFixture(0, async ({ branchId, dispatch }) => {
      await dispatch({ date: "2026-09-01", currency: "CDF", rate: 2_000, lines: [{ productName: "X", quantity: 1, unitPrice: 2_000_000 }, { productName: "Y", quantity: 1, unitPrice: 1_000_000 }] });
      await dispatch({ date: "2026-09-02", currency: "CDF", rate: 4_000, lines: [{ productName: "X", quantity: 1, unitPrice: 2_000_000 }, { productName: "Y", quantity: 1, unitPrice: 1_000_000 }] });
      const rows = pick(await branchStatements(branchId), "USD").rows.filter((r) => r.kind === "goods");
      assert.deepEqual(rows.map((r) => r.debit), [1_000, 500, 500, 250]);
    });
  });

  test("6/7: missing conversion data is safe — no stored rate means no USD rows at all (nothing invented); lines that do not reconcile keep the single combined row", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await branchFixture(0, async ({ branchId, dispatch }) => {
      await dispatch({ date: "2026-09-01", currency: "CDF", rate: null, lines: SIX });
      const ss = await branchStatements(branchId);
      assert.equal(pick(ss, "CDF").rows.filter((r) => r.kind === "goods").length, 6);
      assert.equal(ss.find((s) => s.currency === "USD")?.rows.length ?? 0, 0, "no rate → no fabricated USD rows");
    });
    await branchFixture(0, async ({ branchId, dispatch }) => {
      // Header total edited away from its lines (historical data): the equivalent stays ONE row.
      await dispatch({ date: "2026-09-01", currency: "CDF", rate: 2_800, lines: [{ productName: "P", quantity: 1, unitPrice: 1_000 }, { productName: "Q", quantity: 1, unitPrice: 1_000 }], totalValue: 5_600_000 });
      const usd = pick(await branchStatements(branchId), "USD");
      const rows = usd.rows.filter((r) => r.kind === "goods");
      assert.equal(rows.length, 1); assert.ok(near(rows[0].debit, 2_000) && near(usd.closingBalance, 2_000));
    });
  });

  test("the combined (cross-currency) ledger does not double-count a dispatch whose equivalent is now several rows", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await branchFixture(0, async ({ branchId, dispatch }) => {
      await dispatch({ date: "2026-09-10", currency: "CDF", rate: 2_800, lines: SIX });
      const ss = await branchStatements(branchId);
      for (const cur of ["CDF", "USD"] as const) {
        const rows = buildCrossCurrencyLedgerRows([{ name: "B", statements: ss }], cur).filter((r) => r.kind === "data" && r.description !== "Opening Balance");
        assert.equal(rows.length, 6, `${cur} ledger lists the six products once`);
      }
    });
  });
});

describe("B/E. Summary statement — Branch", () => {
  test("a multi-product dispatch is ONE row (its total, both currencies); payments, Give Cash and a second dispatch stay separate; order and closing preserved", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await branchFixture(50_000_000, async ({ branchId, dispatch }) => {
      const d1 = await dispatch({ date: "2026-09-10", currency: "CDF", rate: 2_800, lines: SIX });
      const d2 = await dispatch({ date: "2026-09-12", currency: "CDF", rate: 2_800, lines: [{ productName: "ONE", quantity: 2, unitPrice: 1_000_000 }] });
      await prisma.branchPayment.create({ data: { branchId, date: new Date("2026-09-15"), amountCdf: 23_000_000, amountUsd: 2_000, settlementDirection: "both", flowDirection: "branch_to_us", exchangeRate: 2_290, method: "Cash", status: "approved" } });
      await prisma.branchPayment.create({ data: { branchId, date: new Date("2026-09-16"), amountCdf: 1_000_000, amountUsd: 0, settlementDirection: "none", flowDirection: "branch_to_us", exchangeRate: null, method: "Cash", status: "approved" } });
      await prisma.branchCashGiven.create({ data: { branchId, date: new Date("2026-09-17"), amountCdf: 5_000_000, amountUsd: 0, exchangeRate: 2_800 } });
      for (const cur of ["CDF", "USD"] as const) {
        const detailed = pick(await branchStatements(branchId), cur), summary = summarizeStatement(detailed);
        assertReconciles(detailed, summary); assertOrderPreserved(detailed, summary);
        // d1 + d2 + 2 payments + cash given = 5 original transactions.
        assert.equal(summary.rows.length, cur === "CDF" ? 5 : 4, `${cur}: one row per original transaction (the plain CDF payment has no USD row)`);
        const goods = summary.rows.filter((r) => r.txn === `dispatch:${d1.id}`);
        assert.equal(goods.length, 1);
        assert.equal(goods[0].description, "Goods Dispatched" + (cur === "USD" ? " (USD equivalent)" : ""));
        assert.equal(goods[0].quantity, 50, "total quantity across the six products");
        assert.equal(summary.rows.filter((r) => r.txn === `dispatch:${d2.id}`).length, 1);
        const total = sum(SIX.map((l) => l.quantity * l.unitPrice));
        assert.ok(near(goods[0].debit, cur === "CDF" ? total : total / 2_800, 1e-6), "summary debit = the dispatch total in this currency");
      }
    });
  });

  test("the mixed FC/USD received payment (ticket C's two rows) is ONE summary row whose credit is the whole payment", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await branchFixture(100_000_000, async ({ branchId }) => {
      await prisma.branchPayment.create({ data: { branchId, date: new Date("2026-09-20"), amountCdf: 23_000_000, amountUsd: 2_000, settlementDirection: "both", flowDirection: "branch_to_us", exchangeRate: 2_290, method: "Cash", status: "approved" } });
      const detailed = pick(await branchStatements(branchId), "CDF");
      assert.equal(detailed.rows.filter((r) => r.kind === "payment").length, 2, "detailed view still has the two component rows");
      const summary = summarizeStatement(detailed);
      assertReconciles(detailed, summary);
      const pay = summary.rows.filter((r) => r.kind === "payment");
      assert.equal(pay.length, 1);
      assert.equal(pay[0].credit, 27_580_000); assert.equal(pay[0].balance, 72_420_000); assert.equal(pay[0].exchangeRate, 2_290);
      assert.doesNotMatch(pay[0].description, /component/);
    });
  });

  test("the detailed statement itself is unchanged by the projection (summarizing never mutates it)", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await branchFixture(0, async ({ branchId, dispatch }) => {
      await dispatch({ date: "2026-09-10", currency: "CDF", rate: 2_800, lines: SIX });
      const detailed = pick(await branchStatements(branchId), "CDF");
      const before = JSON.stringify(detailed);
      summarizeStatement(detailed);
      assert.equal(JSON.stringify(detailed), before);
      assert.equal(detailed.rows.length, 6);
    });
  });
});

describe("C/D. Summary statement — Supplier and Customer", () => {
  test("Supplier: a three-line purchase is ONE row; two purchases with the SAME blank invoice number stay separate; payment is its own row; closing unchanged", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const supplier = await prisma.supplier.create({ data: { name: `${tagOf()} supplier` } });
    try {
      const mk = (date: string, lines: [string, number, number][], rate: number | null, currency = "CDF") =>
        prisma.supplierPurchase.create({ data: { supplierId: supplier.id, date: new Date(date), invoiceNumber: "", currency, exchangeRate: rate, totalAmount: sum(lines.map(([, q, c]) => q * c)), lines: { create: lines.map(([n, q, c]) => ({ productName: n, quantity: q, unitCost: c, lineTotal: q * c })) } } });
      const p1 = await mk("2026-09-01", [["A", 2, 1_000], ["B", 3, 2_000], ["C", 1, 500]], 2_800);
      const p2 = await mk("2026-09-01", [["D", 4, 1_000]], 2_800); // same date, same (blank) reference as p1
      await prisma.supplierPayment.create({ data: { supplierId: supplier.id, date: new Date("2026-09-05"), amountCdf: 3_000, amountUsd: 0, method: "Cash", status: "approved" } });
      for (const cur of ["CDF", "USD"] as const) {
        const detailed = pick((await getSupplierStatement({ supplierId: supplier.id, from: FROM, to: TO }))!.statements, cur), summary = summarizeStatement(detailed);
        assertReconciles(detailed, summary); assertOrderPreserved(detailed, summary);
        assert.equal(summary.rows.filter((r) => r.txn === `purchase:${p1.id}`).length, 1);
        assert.equal(summary.rows.filter((r) => r.txn === `purchase:${p2.id}`).length, 1, "same date + blank reference does NOT merge different purchases");
        assert.equal(summary.rows.filter((r) => r.kind === "payment").length, cur === "CDF" ? 1 : 0, "a plain CDF payment is one row in CDF only");
        const row = summary.rows.find((r) => r.txn === `purchase:${p1.id}`)!;
        assert.ok(near(row.debit, cur === "CDF" ? 8_500 : 8_500 / 2_800, 1e-9));
        // 2026-11-02: the cross-currency equivalent of a purchase now carries the same per-product rows as the native side
        // (product, quantity, converted unit value), so the quantity exists on BOTH currencies' rows — the transaction total is unchanged.
        assert.equal(row.quantity, 6);
      }
      assert.ok(pick((await getSupplierStatement({ supplierId: supplier.id, from: FROM, to: TO }))!.statements, "CDF").rows.length >= 4, "detailed view keeps every product line");
    } finally {
      await prisma.supplierPayment.deleteMany({ where: { supplierId: supplier.id } });
      await prisma.supplierPurchase.deleteMany({ where: { supplierId: supplier.id } });
      await prisma.supplier.delete({ where: { id: supplier.id } });
    }
  });

  test("Customer: a multi-product sale is ONE row, separate sales and the payment stay separate, closing unchanged", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const customer = await prisma.customer.create({ data: { name: `${tagOf()} customer` } });
    try {
      const sale = (date: string, lines: [string, number, number][]) => prisma.customerSale.create({ data: { customerId: customer.id, date: new Date(date), currency: "CDF", amountCdf: sum(lines.map(([, q, u]) => q * u)), exchangeRate: 2_800, lines: { create: lines.map(([n, q, u]) => ({ productName: n, quantity: q, unitPrice: u, lineTotal: q * u })) } } });
      const s1 = await sale("2026-09-02", [["A", 2, 1_000], ["B", 1, 3_000], ["C", 5, 100]]);
      const s2 = await sale("2026-09-02", [["A", 1, 1_000]]);
      await prisma.customerPayment.create({ data: { customerId: customer.id, date: new Date("2026-09-06"), amountCdf: 2_000, amountUsd: 0, method: "Cash", status: "approved" } });
      for (const cur of ["CDF", "USD"] as const) {
        const detailed = pick((await getCustomerStatement({ customerId: customer.id, from: FROM, to: TO }))!.statements, cur), summary = summarizeStatement(detailed);
        assertReconciles(detailed, summary); assertOrderPreserved(detailed, summary);
        assert.equal(summary.rows.filter((r) => r.txn === `sale:${s1.id}`).length, 1);
        assert.equal(summary.rows.filter((r) => r.txn === `sale:${s2.id}`).length, 1);
        if (cur === "CDF") {
          assert.equal(summary.rows.length, 3);
          assert.equal(summary.rows.find((r) => r.txn === `sale:${s1.id}`)!.debit, 5_500);
          assert.equal(summary.rows.filter((r) => r.kind === "payment").length, 1);
        }
      }
    } finally {
      await prisma.customerPayment.deleteMany({ where: { customerId: customer.id } });
      await prisma.customerSale.deleteMany({ where: { customerId: customer.id } });
      await prisma.customer.delete({ where: { id: customer.id } });
    }
  });
});

describe("Declarer summary and Dispatch summary", () => {
  test("Declarer: a multi-line purchase is ONE row carrying its total declaration charge; separate purchases stay separate; dispatches have no row; closing unchanged", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const tag = tagOf();
    const supplier = await prisma.supplier.create({ data: { name: `${tag} sup` } });
    const declarer = await prisma.declarer.create({ data: { name: `${tag} decl` } });
    const goods = await Promise.all(["A", "B", "C", "D"].map((n) => prisma.product.create({ data: { name: `${tag} ${n}`, unit: "Piece", status: "Active", currency: "CDF", baseCost: 0, openingQuantity: 0 } })));
    try {
      const mk = (date: string, lines: [string, number, number][], rate: number | null) => prisma.supplierPurchase.create({ data: { supplierId: supplier.id, declarerId: declarer.id, date: new Date(date), invoiceNumber: "", currency: "CDF", exchangeRate: rate, totalAmount: sum(lines.map(([, q]) => q * 1_000)), lines: { create: lines.map(([n, q, fee]) => ({ productId: goods["ABCD".indexOf(n)].id, productName: n, quantity: q, unitCost: 1_000, lineTotal: q * 1_000, declarationFee: fee })) } } });
      const p1 = await mk("2026-09-03", [["A", 2, 100], ["B", 3, 50], ["C", 1, 200]], 2_800);
      const p2 = await mk("2026-09-03", [["D", 5, 100]], 2_800);
      const send = (lines: [string, number][]) => prisma.declarerDispatch.create({ data: { declarerId: declarer.id, date: new Date("2026-09-05"), status: "approved", locked: true, lines: { create: lines.map(([n, q]) => ({ productId: goods["ABCD".indexOf(n)].id, quantity: q, unitCost: 1_000, currency: "CDF" })) } } });
      const s1 = await send([["A", 2], ["B", 3], ["C", 1]]), s2 = await send([["D", 5]]);
      for (const cur of ["CDF", "USD"] as const) {
        const detailed = pick((await getDeclarerStatement({ declarerId: declarer.id, from: FROM, to: TO }))!.statements, cur), summary = summarizeStatement(detailed);
        assertReconciles(detailed, summary); assertOrderPreserved(detailed, summary);
        assert.equal(summary.rows.length, 2, "2026-12-04: the Declarer ledger is purchases + payments — one summary row per purchase, none for the two dispatches");
        assert.ok(summary.rows.every((r) => r.txn === `received:${p1.id}` || r.txn === `received:${p2.id}`), "every row is a purchase");
        const r1 = summary.rows.find((r) => r.txn === `received:${p1.id}`)!;
        assert.ok(near(r1.debit, cur === "CDF" ? 550 : 550 / 2_800, 1e-9), "a three-line purchase is ONE row: its charge = Σ quantity × declaration fee");
        assert.equal(summary.rows.filter((r) => r.txn === `received:${p2.id}`).length, 1);
        assert.equal(summary.rows.filter((r) => r.txn === `dispatch:${s1.id}` || r.txn === `dispatch:${s2.id}`).length, 0, "a dispatch has no row");
      }
    } finally {
      await prisma.declarerDispatch.deleteMany({ where: { declarerId: declarer.id } }); await prisma.supplierPurchase.deleteMany({ where: { supplierId: supplier.id } });
      await prisma.product.deleteMany({ where: { id: { in: goods.map((g) => g.id) } } });
      await prisma.declarer.delete({ where: { id: declarer.id } });
      await prisma.supplier.delete({ where: { id: supplier.id } });
    }
  });

  test("Declarer statement: a two-line approved Declarer Dispatch with no declaration value has no row at all and moves nothing", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const tag = tagOf();
    const declarer = await prisma.declarer.create({ data: { name: `${tag} decl` } });
    const products = await Promise.all(["a", "b"].map((n) => prisma.product.create({ data: { name: `${tag} ${n}`, unit: "Piece", status: "Active", currency: "CDF", baseCost: 0, openingQuantity: 0 } })));
    try {
      const d = await prisma.declarerDispatch.create({ data: { declarerId: declarer.id, date: new Date("2026-09-04"), status: "approved", locked: true, lines: { create: [{ productId: products[0].id, quantity: 2, unitCost: 1_000, currency: "CDF" }, { productId: products[1].id, quantity: 3, unitCost: 500, currency: "CDF" }] } } });
      const detailed = pick((await getDeclarerStatement({ declarerId: declarer.id, from: FROM, to: TO }))!.statements, "CDF");
      assert.equal(detailed.rows.filter((r) => r.txn === `dispatch:${d.id}`).length, 0, "a dispatch with no charge is an inventory movement: no Declarer Statement row (2026-12-03)");
      const summary = summarizeStatement(detailed);
      assertReconciles(detailed, summary);
      assert.equal(summary.rows.filter((r) => r.txn === `dispatch:${d.id}`).length, 0);
      assert.equal(summary.closingBalance, detailed.closingBalance, "an informational dispatch never moves the balance");
    } finally {
      await prisma.declarerDispatch.deleteMany({ where: { declarerId: declarer.id } });
      await prisma.product.deleteMany({ where: { id: { in: products.map((p) => p.id) } } });
      await prisma.declarer.delete({ where: { id: declarer.id } });
    }
  });

  test("F. Dispatch report: Summary = one row per dispatch (products, quantity, value, status); Detailed still lists every product line; totals reconcile; different dispatches stay separate", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const tag = tagOf();
    const declarer = await prisma.declarer.create({ data: { name: `${tag} decl` } });
    const products = await Promise.all(["a", "b", "c"].map((n) => prisma.product.create({ data: { name: `${tag} ${n}`, unit: "Piece", status: "Active", currency: "CDF", baseCost: 0, openingQuantity: 0 } })));
    try {
      const mk = (date: string, ref: string, lines: [number, number, number][]) => prisma.declarerDispatch.create({ data: { declarerId: declarer.id, date: new Date(date), reference: ref, status: "approved", locked: true, lines: { create: lines.map(([i, q, u]) => ({ productId: products[i].id, quantity: q, unitCost: u, currency: "CDF" })) } } });
      await mk("2026-09-04", `${tag}-1`, [[0, 2, 1_000], [1, 3, 500], [2, 1, 2_000]]);
      await mk("2026-09-05", `${tag}-2`, [[0, 4, 1_000]]);
      const filters = { declarerId: declarer.id, from: new Date("2026-09-01"), to: new Date("2026-10-01") };
      const detailed = await getReportTable("declarer-dispatch", filters), summary = await getReportTable("declarer-dispatch", { ...filters, view: "summary" });
      assert.equal(detailed.rows.length, 4, "detailed: every product line");
      assert.equal(summary.rows.length, 2, "summary: one row per dispatch");
      assert.deepEqual(summary.columns, ["Date", "Reference", "Declarer", "Products", "Quantity", "Goods Value", "Status"]);
      assert.deepEqual(summary.rows.map((r) => [r[1], r[3], r[4]]), [[`${tag}-2`, 1, 4], [`${tag}-1`, 3, 6]], "newest first, same order as the detailed report");
      assert.equal(summary.totals?.[4], detailed.totals?.[4], "total quantity reconciles");
      assert.equal(summary.totals?.[5], detailed.totals?.[7], "total value reconciles");
      assert.match(summary.subtitle, /Summary Statement/); assert.match(detailed.subtitle, /Detailed Statement/);
    } finally {
      await prisma.declarerDispatch.deleteMany({ where: { declarerId: declarer.id } });
      await prisma.product.deleteMany({ where: { id: { in: products.map((p) => p.id) } } });
      await prisma.declarer.delete({ where: { id: declarer.id } });
    }
  });
});

describe("summarizeStatement — pure behaviour", () => {
  const row = (txn: string | undefined, balance: number, o: Partial<CurrencyStatement["rows"][number]> = {}) => ({ date: new Date("2026-09-01"), reference: "R", description: "Goods Dispatched", debit: 0, credit: 0, balance, kind: "goods" as const, exchangeRate: null, txn, ...o });
  const stmt = (rows: CurrencyStatement["rows"], opening = 0): CurrencyStatement => ({ currency: "CDF", openingBalance: opening, rows, totalGoods: 0, totalPayments: 0, totalSettlements: 0, totalGoodsQuantity: 0, totalCashReceived: 0, closingBalance: rows.length ? rows[rows.length - 1].balance : opening });

  test("rows with no transaction id (a legacy saved snapshot) are never merged — each is its own transaction", () => {
    const s = stmt([row(undefined, 10, { debit: 10 }), row(undefined, 25, { debit: 15 })]);
    const out = summarizeStatement(s);
    assert.equal(out.rows.length, 2); assert.deepEqual(out.rows.map((r) => r.balance), [10, 25]);
  });
  test("rows sharing only a reference/date but different ids are not merged; an empty statement stays empty", () => {
    const out = summarizeStatement(stmt([row("a", 5, { debit: 5 }), row("b", 9, { debit: 4 })]));
    assert.equal(out.rows.length, 2);
    assert.equal(summarizeStatement(stmt([], 7)).closingBalance, 7);
  });
  test("a non-contiguous group still reconciles to the closing balance", () => {
    const s = stmt([row("a", 5, { debit: 5 }), row("b", 8, { debit: 3 }), row("a", 10, { debit: 2 })]);
    const out = summarizeStatement(s);
    assert.equal(out.rows.length, 2); assert.equal(out.rows[out.rows.length - 1].balance, 10); assert.equal(out.closingBalance, 10);
  });
  test("normalizeStatementView / applyStatementViewToStatements: anything but 'summary' is the untouched detailed view", () => {
    assert.equal(normalizeStatementView("summary"), "summary");
    for (const v of [undefined, null, "", "detailed", "SUMMARY", 1, {}]) assert.equal(normalizeStatementView(v), "detailed");
    const s = [stmt([row("a", 1, { debit: 1 })])];
    assert.equal(applyStatementViewToStatements(s, "detailed"), s);
    assert.notEqual(applyStatementViewToStatements(s, "summary"), s);
  });
});

describe("G. View selector, headings, exports and access (source pins)", () => {
  test("the workspace has the Detailed/Summary selector as local state — switching it never regenerates or resets the filters — and passes it into the ledger", () => {
    const ws = read("components/reports/StatementWorkspace.tsx");
    assert.match(ws, /STATEMENT_VIEWS\.map/); assert.match(ws, /STATEMENT_VIEW_LABEL\[v\]/);
    assert.match(ws, /const \[view, setView\] = useState<StatementView>\("detailed"\)/);
    assert.match(ws, /onClick=\{\(\) => setView\(v\)\}/, "the selector only sets the view");
    assert.match(ws, /usedFilters=\{\{ \.\.\.result\.usedFilters, view \}\}/);
    const changeKind = ws.slice(ws.indexOf("function changeKind"), ws.indexOf("function changeEntityMode"));
    assert.doesNotMatch(changeKind, /setView/, "changing the statement type keeps the chosen view");
  });
  test("the ledger shows the view in the heading metadata and projects the SAME statements", () => {
    const l = read("components/reports/StatementLedger.tsx"), h = read("components/reports/StatementHeader.tsx");
    assert.match(l, /viewLine=\{STATEMENT_VIEW_LABEL\[view\]\}/); assert.match(h, /View: \{viewLine\}/);
    assert.match(l, /applyStatementViewToStatements\(e\.statements, view\)/);
    assert.match(l, /buildCrossCurrencyLedgerRows\(viewEntities/);
  });
  test("exports: the selected view is sent, applied server-side to the SAME statements, named in the PDF/Excel heading and the filename; saved snapshots stay detailed", () => {
    const route = read("app/api/statement/export/route.ts"), btn = read("components/reports/StatementExportButtons.tsx");
    assert.match(btn, /\{ kind, format, \.\.\.usedFilters \}/, "view travels inside usedFilters");
    assert.match(route, /normalizeStatementView\(body\.savedStatementId \? undefined : body\.view\)/);
    assert.match(route, /applyStatementViewToStatements\(e\.statements, view\)/);
    assert.match(route, /\[reportType, viewLine, entityLine, periodLabel, currencyLine\]/);
    assert.match(route, /`View: \$\{viewLine\}`/);
    assert.match(route, /view === "summary" \? "-summary" : ""/);
  });
  test("access control is untouched: the export route and every statement action still gate on the same permissions", () => {
    const route = read("app/api/statement/export/route.ts");
    assert.match(route, /hasPermission\(user\.id, requiredModule, "view"\)/);
    assert.match(route, /canAccessBranch\(access, body\.entityId\)/);
    assert.match(route, /restrictToIds: access\.allBranches \? undefined : access\.branchIds/);
    const actions = read("app/actions.ts");
    for (const [fn, mod] of [["getSupplierStatementAction", "suppliers"], ["getBranchStatementAction", "branches"], ["getCustomerStatementAction", "customers"]]) {
      const body = actions.slice(actions.indexOf(`export async function ${fn}`), actions.indexOf(`export async function ${fn}`) + 400);
      assert.match(body, new RegExp(`requirePermission\\("${mod}", "view"\\)`), fn);
    }
  });
  test("the dispatch report's selector is wired end to end: toolbar → filter state → query string → parser → builder", () => {
    assert.match(read("components/reports/ReportToolbar.tsx"), /slug === "declarer-dispatch" && \(/);
    assert.match(read("lib/reportClient.ts"), /p\.set\("view", filters\.view\)/);
    assert.match(read("lib/reports.ts"), /sp\.get\("view"\) === "summary"/);
  });
  test("no accounting/schema/creation code changed: the ticket's diff touches only reporting files", () => {
    const b = read("lib/statementBuilders.ts");
    assert.doesNotMatch(b, /Math\.abs\(\s*(?:statement|running|closing|balance)/, "no sign-hiding abs on balances");
    assert.match(b, /stamp\.end\(\);\n  return \{\n    supplier:/);
    assert.equal((b.match(/stamp\.begin\(/g) ?? []).length, 15, "every source loop is stamped with its record id (15 since the Declarer dispatch loop was removed 2026-12-04)");
  });
});
