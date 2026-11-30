// Regression tests for Supplier "Receive Cash" and the Supplier account convention
// (2026-09-21 "Supplier account — fix transaction direction"):
//
//     Purchases = −     Payment = +     Receive Cash = −     Goods Settlement = +
//
// on the SIGNED supplier account (negative = Faraj owes the supplier, positive = the supplier owes
// Faraj). Receive Cash is a SupplierPayment row with kind "receive_cash": the supplier handing cash
// TO Faraj. It moves the account the same way a purchase does, and it is cash IN. Everything reads
// the one canonical fold (foldOpeningBalance) — the statement, the form preview and the payment
// detail all apply the same sign. `bal(x)` below is the signed account figure itself.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getSupplierBalanceOnly, getSuppliersWithBalances, getCashLedger, foldOpeningBalance, foldBranchGoodsBalance, SUPPLIER_RECEIVE_CASH } from "../lib/metrics";
import { foldCustomerBalance } from "../lib/customers";
import { applyCurrencySettlementDirection } from "../lib/currencySettlementMath";
import { getSupplierStatement } from "../lib/statementReport";

let dbAvailable = false;
let dbSkipReason = "database not reachable";
before(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbAvailable = true;
  } catch (err) {
    dbSkipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`;
    return;
  }
  const databaseUrl = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(databaseUrl) && /test/i.test(databaseUrl))) {
    dbAvailable = false;
    dbSkipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database";
  }
});
after(async () => {
  await prisma.$disconnect();
});

const owed = (signed: number) => 0 - signed;
const uniq = () => `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const day = (n: number) => new Date(Date.UTC(2026, 8, n));
const OPENING_DATE = new Date("2026-01-01T00:00:00.000Z");
const RATE = 2850;

async function makeSupplier(name: string, openingCdf: number, openingUsd = 0) {
  const s = await prisma.supplier.create({ data: { name: `[test] receivecash-${name} ${uniq()}` } });
  await prisma.supplierOpeningBalance.create({ data: { supplierId: s.id, amountCdf: openingCdf, amountUsd: openingUsd, effectiveDate: OPENING_DATE } });
  return s;
}
const cleanup = async (ids: string[]) => {
  await prisma.supplierPayment.deleteMany({ where: { supplierId: { in: ids } } });
  await prisma.supplierPurchase.deleteMany({ where: { supplierId: { in: ids } } });
  await prisma.supplierOpeningBalance.deleteMany({ where: { supplierId: { in: ids } } });
  await prisma.supplier.deleteMany({ where: { id: { in: ids } } });
};
// Exactly what createSupplierPayment persists once approved ("both" direction, the derived kind).
const pay = (supplierId: string, n: number, amountCdf: number, amountUsd: number, kind: "payment" | "receive_cash", rate: number | null = RATE) =>
  prisma.supplierPayment.create({ data: { supplierId, kind, date: day(n), amountCdf, amountUsd, usdSettlesCdf: true, cdfSettlesUsd: true, exchangeRate: rate, status: "approved", locked: true } });
async function ledgerNet(supplierId: string) {
  const rows = await getCashLedger({ supplierId });
  return { cdf: rows.reduce((a, r) => a + r.inCdf - r.outCdf, 0), usd: rows.reduce((a, r) => a + r.inUsd - r.outUsd, 0), rows };
}

describe("the Supplier account convention (real database)", () => {
  const bal = async (id: string) => (await getSupplierBalanceOnly(id)).balanceCdf;

  test("the exact worked example: 0 − 10,000,000 purchase + 3,000,000 payment − 2,000,000 receive cash + 1,000,000 goods settlement = −8,000,000", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const s = await makeSupplier("example", 0);
    const branch = await prisma.branch.create({ data: { name: `[test] receivecash-branch ${uniq()}`, type: "branch" } });
    try {
      await prisma.supplierPurchase.create({ data: { supplierId: s.id, date: day(2), totalAmount: 10_000_000, currency: "CDF" } });
      assert.equal(await bal(s.id), -10_000_000, "Purchases = −");
      await pay(s.id, 3, 3_000_000, 0, "payment", null);
      assert.equal(await bal(s.id), -7_000_000, "Payment = +");
      await pay(s.id, 4, 2_000_000, 0, "receive_cash", null);
      assert.equal(await bal(s.id), -9_000_000, "Receive Cash = −");
      await prisma.supplierGoodsSettlement.create({ data: { supplierId: s.id, branchId: branch.id, date: day(5), currency: "CDF", totalValue: 1_000_000, amountCdf: 1_000_000, amountUsd: 0, status: "approved" } });
      assert.equal(await bal(s.id), -8_000_000, "Goods Settlement = +");
      // The list/report source uses the same fold.
      assert.equal((await getSuppliersWithBalances()).find((x) => x.id === s.id)!.balanceCdf, -8_000_000);
    } finally {
      await prisma.supplierGoodsSettlement.deleteMany({ where: { supplierId: s.id } });
      await cleanup([s.id]);
      await prisma.branch.delete({ where: { id: branch.id } });
    }
  });

  test("a supplier who owes Faraj 20,000,000: Receive Cash 5,000,000 → 15,000,000 owed; several reconcile; another supplier is untouched; the form preview matches", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const [a, b] = [await makeSupplier("A", 20_000_000), await makeSupplier("B", 9_000_000)];
    try {
      const before = await getSupplierBalanceOnly(a.id);
      // The form's preview for Receive Cash mode: balance + (−1) × applied.
      const preview = before.balanceCdf - applyCurrencySettlementDirection(5_000_000, 0, "both", null).cdf;
      await pay(a.id, 2, 5_000_000, 0, "receive_cash", null);
      assert.equal(await bal(a.id), 15_000_000, "20,000,000 − 5,000,000 = 15,000,000");
      assert.equal(await bal(a.id), preview, "Balance After Receive Cash = saved balance");
      await pay(a.id, 3, 1_000_000, 0, "receive_cash", null); await pay(a.id, 4, 4_000_000, 0, "receive_cash", null);
      assert.equal(await bal(a.id), 10_000_000, "multiple Receive Cash reconcile");
      assert.equal(await bal(b.id), 9_000_000, "the other supplier is unchanged");
    } finally {
      await cleanup([a.id, b.id]);
    }
  });

  test("Pay Supplier is unchanged: it still ADDS to the account (25,400,000 owed by Faraj − 2,000,000 paid = 23,400,000 owed)", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const s = await makeSupplier("pay", -25_400_000);
    try {
      await pay(s.id, 2, 2_000_000, 0, "payment", null);
      assert.equal(await bal(s.id), -23_400_000);
    } finally {
      await cleanup([s.id]);
    }
  });

  test("CDF, USD and both — Receive Cash converts through the same canonical 'both' rule a payment uses, with the opposite sign", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const s = await makeSupplier("usd", 0, 1_050);
    try {
      await pay(s.id, 2, 0, 50, "receive_cash");
      const b = await getSupplierBalanceOnly(s.id);
      assert.equal(b.balanceUsd, 1_000, "$1,050 − $50");
      assert.equal(b.balanceCdf, -50 * RATE, "…and its FC equivalent at the record's own rate, also −");
    } finally {
      await cleanup([s.id]);
    }
  });

  test("the fold itself: Receive Cash is the exact mirror of a payment of the same amount, and never counted as 'paid'", () => {
    const row = { amountCdf: 5_000_000, amountUsd: 0, usdSettlesCdf: true, cdfSettlesUsd: true, exchangeRate: null, date: day(2) };
    const paid = foldOpeningBalance([], [{ ...row, kind: "payment" }], [], null);
    const received = foldOpeningBalance([], [{ ...row, kind: "receive_cash" }], [], null);
    assert.equal(paid.balanceCdf, 5_000_000);
    assert.equal(received.balanceCdf, -5_000_000);
    assert.deepEqual([received.paidCdf, received.receivedCdf], [0, 5_000_000]);
    assert.deepEqual([paid.paidCdf, paid.receivedCdf], [5_000_000, 0]);
    const metrics = read("lib/metrics.ts");
    assert.match(metrics, /balanceCdf: \(opening\?\.amountCdf \?\? 0\) \+ purchaseSign \* purchased\.cdf \+ paidSign \* paid\.cdf \+ receivedSign \* received\.cdf \+ settlementSign \* settled\.cdf,/);
    assert.match(metrics, /const paidSign = supplierPaymentAccountSign\("payment"\), receivedSign = supplierPaymentAccountSign\(SUPPLIER_RECEIVE_CASH\);/, "the sign comes from the one canonical helper");
    assert.match(metrics, /date: Date; kind: string \| null \}\[\],/, "kind is REQUIRED on the fold's input, so a caller that forgets to select it cannot compile");
  });
});

describe("company cash: Receive Cash is cash IN, Pay Supplier is cash OUT", () => {
  test("2/3: the ledger shows Receive Cash under IN and Pay Supplier under OUT, in the real amounts, and still telescopes", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const s = await makeSupplier("cash", -25_400_000);
    try {
      const start = await ledgerNet(s.id);
      await pay(s.id, 2, 5_000_000, 100, "receive_cash");
      let now = await ledgerNet(s.id);
      assert.equal(now.cdf - start.cdf, 5_000_000, "§6 — Available Cash +5,000,000");
      assert.equal(now.usd - start.usd, 100, "real USD received, never a converted figure");
      await pay(s.id, 3, 2_000_000, 0, "payment");
      now = await ledgerNet(s.id);
      assert.equal(now.cdf - start.cdf, 3_000_000, "§25 — then −2,000,000 for the payment");
      const inRow = now.rows.find((r) => r.type === "Receive Cash"), outRow = now.rows.find((r) => r.type === "Supplier Payment");
      assert.ok(inRow && inRow.inCdf === 5_000_000 && inRow.outCdf === 0 && /Cash from Supplier/.test(inRow.description));
      assert.ok(outRow && outRow.outCdf === 2_000_000 && outRow.inCdf === 0);
      assert.equal(now.rows[now.rows.length - 1].balanceCdf, now.cdf);
    } finally {
      await cleanup([s.id]);
    }
  });

  test("a PENDING Receive Cash moves neither the balance nor cash (same approval rule as a payment)", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const s = await makeSupplier("pending", -1_000_000);
    try {
      const start = await ledgerNet(s.id);
      await prisma.supplierPayment.create({ data: { supplierId: s.id, kind: "receive_cash", date: day(2), amountCdf: 400_000, usdSettlesCdf: true, cdfSettlesUsd: true, exchangeRate: RATE } });
      assert.equal(owed((await getSupplierBalanceOnly(s.id)).balanceCdf), 1_000_000);
      assert.equal((await ledgerNet(s.id)).cdf, start.cdf);
    } finally {
      await cleanup([s.id]);
    }
  });

  test("Available Cash nets Receive Cash off the supplier-payments outflow — its own formula is unchanged", () => {
    const metrics = read("lib/metrics.ts");
    assert.equal(SUPPLIER_RECEIVE_CASH, "receive_cash");
    const total = metrics.slice(metrics.indexOf("export const getSupplierPaymentsTotal"));
    const body = total.slice(0, total.indexOf("\n});"));
    assert.match(body, /const paid = sumPayments\(rows\.filter\(\(r\) => !isSupplierReceiveCash\(r\.kind\)\)\);/);
    assert.match(body, /return \{ cdf: paid\.cdf - received\.cdf, usd: paid\.usd - received\.usd \};/);
    // 2026-09-22: Available Cash is the canonical cash ledger's closing balance — a Receive Cash is an
    // IN row there, a Supplier Payment an OUT row.
    assert.match(metrics, /const \{ cdf, usd \} = await getCashAtHand\(\);/);
    assert.match(metrics, /type: "Receive Cash", description: `Cash from Supplier — \$\{p\.supplier\.name\}`,\n\s+inCdf: p\.amountCdf, outCdf: 0, inUsd: p\.amountUsd, outUsd: 0,/);
    assert.match(metrics, /where: \{ status: "approved", kind: "payment", date: \{ gte: from, lt: to \} \}, _sum:/, "'payments made' never counts cash received");
    const reports = read("lib/reports.ts");
    assert.match(reports, /where: \{ status: "approved", kind: "payment", \.\.\.dateWhere, \.\.\.branchWhere,/);
    assert.match(reports, /where: \{ branchId, date: from, status: "approved", kind: "payment" \}/);
  });
});

describe("9: the Supplier Statement shows Receive Cash as its own transaction", () => {
  test("Purchase → Receive Cash → Payment Made, each labelled; the closing balance equals the canonical balance", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const s = await makeSupplier("stmt", 0);
    try {
      await prisma.supplierPurchase.create({ data: { supplierId: s.id, date: day(2), totalAmount: 10_000_000, currency: "CDF" } });
      await pay(s.id, 3, 5_000_000, 0, "receive_cash", null);
      await pay(s.id, 4, 2_000_000, 0, "payment", null);
      const statement = await getSupplierStatement({ supplierId: s.id, from: OPENING_DATE, to: new Date("2026-12-31T00:00:00.000Z"), currency: "CDF" });
      const cdf = statement!.statements.find((x) => x.currency === "CDF")!;
      const received = cdf.rows.find((r) => /^Receive Cash/.test(r.description));
      const paid = cdf.rows.find((r) => /^Payment Made/.test(r.description));
      assert.ok(received, "a row described 'Receive Cash …'");
      assert.ok(paid, "the payment is still 'Payment Made …'");
      assert.doesNotMatch(received!.description, /Payment Made|Pay Supplier/);
      const purchase = cdf.rows.find((r) => r.debit === 10_000_000)!;
      // Signed running balance: Purchase −, Receive Cash −, Payment +.
      assert.deepEqual([purchase.balance, received!.balance, paid!.balance], [-10_000_000, -15_000_000, -13_000_000]);
      assert.deepEqual([received!.debit, received!.credit], [5_000_000, 0], "Receive Cash sits under Debit, like a purchase");
      assert.deepEqual([paid!.debit, paid!.credit], [0, 2_000_000], "Payment stays under Credit");
      assert.equal(cdf.closingBalance, (await getSupplierBalanceOnly(s.id)).balanceCdf, "statement closing = canonical balance");
      assert.equal(cdf.closingBalance, -13_000_000, "0 − 10,000,000 − 5,000,000 + 2,000,000");
      assert.deepEqual([cdf.totalGoods, cdf.totalPayments, cdf.totalCashReceived], [10_000_000, 2_000_000, 5_000_000], "never counted as a purchase or as a payment made");
      assert.equal(cdf.openingBalance - cdf.totalGoods + cdf.totalPayments + cdf.totalSettlements - cdf.totalCashReceived, cdf.closingBalance, "the statement's own totals add up");
    } finally {
      await cleanup([s.id]);
    }
  });
});

describe("10/11/12: server action — audit, duplicate guard, permission", () => {
  const actions = read("app/actions.ts");
  const create = (() => { const s = actions.slice(actions.indexOf("export async function createSupplierPayment(")); return s.slice(0, s.indexOf("\n}\n")); })();

  test("the same action, permission, validation, branch check and advisory-lock duplicate guard as Pay Supplier", () => {
    assert.match(create, /requirePermission\("suppliers", "create"\)/);
    assert.match(create, /const kind = input\.kind === "receive_cash" \? "receive_cash" : "payment";/, "never trusted as free text");
    assert.match(create, /validatePaymentAmounts\(amountUsd, amountCdf, exchangeRate\)/);
    assert.match(create, /withAdvisoryLock\(LOCK\.CREATE_DEDUP, input\.supplierId,/);
    assert.match(create, /where: \{ supplierId: input\.supplierId, kind, date: parseBusinessDate\(input\.date\), amountUsd, amountCdf,/);
    assert.match(create, /supplierId: input\.supplierId, kind, date: parseBusinessDate\(input\.date\), amountUsd, amountCdf, usdSettlesCdf, cdfSettlesUsd, exchangeRate,/);
    const update = actions.slice(actions.indexOf("export async function updateSupplierPayment("));
    assert.doesNotMatch(update.slice(0, update.indexOf("\n}\n")), /kind: input\.kind|data: \{[^}]*\bkind\b/, "an edit can never turn a payment into a receipt or back");
  });

  test("11 (real database): the duplicate guard's query finds an identical just-saved Receive Cash — but not a payment of the same amount", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const s = await makeSupplier("dup", -1_000_000);
    try {
      await pay(s.id, 2, 300_000, 0, "receive_cash");
      const where = { supplierId: s.id, date: day(2), amountUsd: 0, amountCdf: 300_000, usdSettlesCdf: true, cdfSettlesUsd: true, exchangeRate: RATE, createdAt: { gte: new Date(Date.now() - 60_000) } };
      assert.ok(await prisma.supplierPayment.findFirst({ where: { ...where, kind: "receive_cash" } }), "a second identical submit would be rejected");
      assert.equal(await prisma.supplierPayment.findFirst({ where: { ...where, kind: "payment" } }), null, "a genuine payment of the same amount is a different transaction");
    } finally {
      await cleanup([s.id]);
    }
  });

  test("audit entries for a Receive Cash say so (supplier, amounts, date, reference, notes) and use their own entity — never 'SupplierPayment'", () => {
    assert.match(actions, /function supplierPaymentAuditEntity\(kind: string \| null \| undefined\): string \{\n  return kind === "receive_cash" \? "SupplierReceiveCash" : "SupplierPayment";/);
    assert.match(create, /audit\(user\.id, "create", supplierPaymentAuditEntity\(kind\), kind === "receive_cash"\n\s+\? `Receive Cash \$\{paymentNumber\(p\.seq\)\}: \$\{supplier\.name\} · /);
    assert.match(create, /· \$\{fmtDate\(p\.date\)\}\$\{p\.referenceNumber \? ` · ref \$\{p\.referenceNumber\}` : ""\}\$\{p\.notes \? ` · \$\{p\.notes\}` : ""\}`/);
    for (const verb of ["delete", "unapprove"]) assert.match(actions, new RegExp(`audit\\(user\\.id, "${verb}", supplierPaymentAuditEntity\\(p\\.kind\\),`), verb);
    assert.match(actions, /auditChange\(user\.id, "update", supplierPaymentAuditEntity\(p\.kind\),[^\n]*paymentSnapshot\(existing\), paymentSnapshot\(p\)/, "update records old and new values (2026-11-30)");
    assert.match(actions, /user\.id, "approve", supplierPaymentAuditEntity\(p\.kind\),/);
    assert.doesNotMatch(actions, /audit(?:Change)?\(user\.id, "\w+", "SupplierPayment",/, "no audit call hard-codes the payment entity any more");
  });
});

describe("UI: one form, two modes; both buttons in the page header", () => {
  const form = read("components/suppliers/PaySupplierForm.tsx");
  const page = read("app/(app)/suppliers/payments/page.tsx");
  const table = read("components/suppliers/PaymentsTable.tsx");

  test("Pay Supplier and Receive Cash are two separate tabs, each behind the same create permission (2026-09-22: completely separate lists, not one mixed table)", () => {
    assert.match(page, /key: "pay-supplier", label: "Pay Supplier",\n\s+action: canCreate \? <PaySupplierForm suppliers=\{activeSuppliers\} branches=\{branches\} tz=\{tz\} \/> : null,/);
    assert.match(page, /key: "receive-cash", label: "Receive Cash",\n\s+action: canCreate \? <PaySupplierForm suppliers=\{activeSuppliers\} branches=\{branches\} tz=\{tz\} mode="receive-cash" \/> : null,/);
    assert.match(read("components/suppliers/PaymentsTypeSwitch.tsx"), /\{tabs\.find\(\(t\) => t\.key === tab\)\?\.action\}/);
  });

  test("Receive Cash mode has its own title, button, labels; the preview and the pay mode are exactly what they were", () => {
    assert.match(form, /mode = "pay"/);
    assert.match(form, /const receiveCash = mode === "receive-cash" \|\| payment\?\.kind === "receive_cash";/);
    assert.match(form, /<h3>\{receiveCash \? \(editing \? "Edit Receive Cash" : "Receive Cash"\) : editing \? "Edit Payment" : "Pay Supplier"\}<\/h3>/);
    assert.match(form, /editing \? "Save changes" : receiveCash \? "Receive Cash" : "Pay supplier"/);
    assert.match(form, /receiveCash \? "Balance After Receive Cash \(CDF\)" : "Balance After Payment \(CDF\)"/);
    assert.match(form, /receiveCash \? "Amount Received \(USD\)" : "Amount Paid \(USD\)"/);
    assert.match(form, /const effectSign = supplierPaymentAccountSign\(receiveCash \? SUPPLIER_RECEIVE_CASH : "payment"\);/);
    assert.match(form, /const afterCdf = selectedSupplier \? selectedSupplier\.balanceCdf \+ effectSign \* applied\.cdf : null;/, "Payment = +, Receive Cash = −");
    assert.match(read("app/actions.ts"), /const sign = supplierPaymentAccountSign\(payment\.kind\);/, "the payment detail's before/after uses the same sign");
    assert.match(form, /kind: receiveCash \? \("receive_cash" as const\) : \("payment" as const\)/);
  });

  test("2026-09-22: Pay Supplier and Receive Cash are completely separate lists — PaymentsTable is scoped by a `kind` prop, never a mixed table with a badge; the Payment Report (a separate, intentionally-combined report) still names/nets the two", () => {
    assert.match(table, /kind: "payment" \| "receive_cash";/, "the table only ever renders ONE kind at a time");
    assert.match(table, /const isReceiveCash = kind === "receive_cash";/);
    // No inline "Receive Cash" tag any more — that was the old mixed-table's only distinction
    // between the two kinds; with fully separate tables/tabs it would be pure redundancy.
    assert.doesNotMatch(table, /<span className="tag neutral"[^>]*>Receive Cash<\/span>/);
    // No "Type" column either — every row an instance of this table renders is already the same
    // kind, on screen and in every export (CSV/Excel/PDF/Print all render from the same `sorted`/
    // `exportRows`/`fetchAllExportRows`, none of which include a kind/type column any more).
    assert.doesNotMatch(table, /"Type"/);
    assert.doesNotMatch(table, /typeLabel/);
    assert.match(read("lib/reports.ts"), /isSupplierReceiveCash\(p\.kind\) \? "Receive Cash" : "Pay Supplier",/, "the SEPARATE Payment Report may still combine + label both kinds — out of scope for this split");
  });
});

describe("the same sign on every other supplier surface", () => {
  test("payments list: a Receive Cash's balance-effect columns are still negative (the accounting formula is unchanged); the footer / export totals are now scoped per kind, never netted (2026-09-22: the two kinds no longer share one list to net within)", () => {
    const table = read("components/suppliers/PaymentsTable.tsx");
    // The per-row USD/CDF Effect columns still use the exact same canonical, correctly-signed
    // calculation as before the split — only which ROWS a table instance ever sees has changed.
    assert.match(table, /const sign = supplierPaymentAccountSign\(r\.kind\);\n  return \{ cdf: sign \* applied\.cdf, usd: sign \* applied\.usd \};/);
    // The footer/on-screen total is now the plain amount for THIS kind — nothing left to net
    // against, since a Receive Cash row can never appear in the Pay Supplier table or vice versa.
    assert.match(table, /a \+ r\.amountCdf, 0\)/);
    assert.match(table, /a \+ r\.amountUsd, 0\)/);
    assert.doesNotMatch(table, /supplierPaymentAccountSign\(r\.kind\) \* r\.amountCdf/, "the footer total no longer nets a Receive Cash off a mixed sum");
    const actions = read("app/actions.ts");
    const exp = actions.slice(actions.indexOf("export async function getSupplierPaymentsExportData("));
    const body = exp.slice(0, exp.indexOf("\n}\n"));
    assert.match(body, /totalCdf \+= p\.amountCdf; totalUsd \+= p\.amountUsd;/, "server totals match the on-screen footer — the plain amount for whichever kind `where` was scoped to");
    assert.doesNotMatch(body, /supplierPaymentAccountSign/, "no sign/netting left once the query is already scoped to one kind");
  });

  test("Payment Report and the Supplier activity report show a Receive Cash negative, name it, and net it out of 'Total Paid'", () => {
    const reports = read("lib/reports.ts");
    assert.match(reports, /fmtDate\(p\.date\), p\.supplier\.name, p\.branch\?\.name \?\? "—", sign \* p\.amountCdf, sign \* p\.amountUsd,/);
    assert.match(reports, /const totalCdf = approved\.reduce\(\(a, p\) => a \+ supplierPaymentAccountSign\(p\.kind\) \* p\.amountCdf, 0\);/);
    assert.match(reports, /received \? `Receive Cash \(\$\{pay\.method\}\)` : pay\.method,/);
    assert.match(reports, /const totalPaidCdf = payments\.reduce\(\(a, p\) => a \+ paySign\(p\) \* p\.amountCdf, 0\);/);
  });

  test("dashboard widget, supplier list, General Report and Goods Settlement all read the ONE fold — no second supplier balance formula exists", () => {
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(path.join(__dirname, "..", dir), { withFileTypes: true })) {
        const rel = `${dir}/${e.name}`;
        if (e.isDirectory()) { walk(rel); continue; }
        if (/\.(ts|tsx)$/.test(e.name) && /\+ purchaseSign \* purchased\.cdf \+ paidSign \* paid\.cdf/.test(read(rel))) hits.push(rel);
      }
    };
    for (const d of ["lib", "app", "components"]) walk(d);
    assert.deepEqual(hits, ["lib/metrics.ts"]);
    const metrics = read("lib/metrics.ts");
    assert.ok(metrics.split("foldOpeningBalance(").length - 1 >= 5, "list, summary widget, single-supplier, detail and range readers all call it");
  });
});

describe("16 + other domains", () => {
  test("Branch, Customer and Give Cash logic is untouched, and the schema change is one defaulted column", () => {
    assert.equal(foldCustomerBalance([{ amountCdf: 1_000, amountUsd: 0, date: day(2) }], []).balanceCdf, 1_000, "Customer Sale = + (positive = owes Faraj, 2026-09-21)");
    assert.equal(foldBranchGoodsBalance([], [], null, [], [{ amountCdf: 1_000, amountUsd: 0, date: day(2) }]).balanceCdf, 1_000, "Branch Give Cash = +");
    const sql = read("database/prisma/migrations/20260921170000_supplier_payment_kind/migration.sql").replace(/^--.*$/gm, "").trim();
    assert.equal(sql, `ALTER TABLE "SupplierPayment" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'payment';`);
    for (const f of ["lib/customers.ts", "lib/declarers.ts", "lib/transport.ts", "lib/stockCosting.ts"]) assert.doesNotMatch(read(f), /receive_cash|RECEIVE_CASH/, f);
  });
});
