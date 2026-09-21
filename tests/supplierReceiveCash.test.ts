// Regression tests for "Supplier Payments — add Receive Cash" (2026-09-21).
//
//   | Action       | Money direction   | Supplier outstanding | Faraj Available Cash |
//   | Pay Supplier | Faraj -> Supplier | DECREASES            | DECREASES            |
//   | Receive Cash | Supplier -> Faraj | DECREASES            | INCREASES            |
//
// Receive Cash is a SupplierPayment row with kind "receive_cash". Its effect on the supplier's
// balance is identical to a payment's (no balance fold reads `kind`), so every balance, statement
// and report picks it up unchanged; only the CASH readers and the labels differ. The supplier
// balance is stored signed (negative = outstanding), so `owed(x) = 0 − x` is the business figure.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getSupplierBalanceOnly, getCashLedger, foldOpeningBalance, foldBranchGoodsBalance, SUPPLIER_RECEIVE_CASH } from "../lib/metrics";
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

describe("supplier outstanding (real database)", () => {
  test("§25 + 1/3/7/8/13/14: 25,400,000 − 5,000,000 received = 20,400,000; − 2,000,000 paid = 18,400,000; another supplier is untouched", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const [a, b] = [await makeSupplier("A", -25_400_000), await makeSupplier("B", -9_000_000)];
    try {
      const outstanding = async (id: string) => owed((await getSupplierBalanceOnly(id)).balanceCdf);
      assert.equal(await outstanding(a.id), 25_400_000);

      // 13: the form's preview (same expression for both modes) equals the saved balance.
      const before = await getSupplierBalanceOnly(a.id);
      const preview = before.balanceCdf + applyCurrencySettlementDirection(5_000_000, 0, "both", null).cdf;
      await pay(a.id, 2, 5_000_000, 0, "receive_cash", null);
      assert.equal(await outstanding(a.id), 20_400_000, "1: Receive Cash decreases outstanding");
      assert.equal((await getSupplierBalanceOnly(a.id)).balanceCdf, preview, "13: Balance After Receive Cash = saved balance");

      await pay(a.id, 3, 2_000_000, 0, "payment", null);
      assert.equal(await outstanding(a.id), 18_400_000, "3: Pay Supplier still decreases outstanding");

      await pay(a.id, 4, 400_000, 0, "receive_cash", null); await pay(a.id, 5, 1_000_000, 0, "receive_cash", null);
      assert.equal(await outstanding(a.id), 17_000_000, "14: multiple Receive Cash reconcile");
      assert.equal(await outstanding(b.id), 9_000_000, "8: the other supplier is unchanged");
    } finally {
      await cleanup([a.id, b.id]);
    }
  });

  test("§8 + 15: opening 30,000,000 + purchase 10,000,000 − Receive Cash 5,000,000 = 35,000,000", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const s = await makeSupplier("purchase", -30_000_000);
    try {
      await prisma.supplierPurchase.create({ data: { supplierId: s.id, date: day(2), totalAmount: 10_000_000, currency: "CDF" } });
      await pay(s.id, 3, 5_000_000, 0, "receive_cash", null);
      assert.equal(owed((await getSupplierBalanceOnly(s.id)).balanceCdf), 35_000_000);
    } finally {
      await cleanup([s.id]);
    }
  });

  test("4/5/6: CDF, USD and both — converted through the same canonical 'both' rule a payment uses", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const s = await makeSupplier("usd", -25_400_000, -1_050);
    try {
      await pay(s.id, 2, 0, 50, "receive_cash");
      const bal = await getSupplierBalanceOnly(s.id);
      assert.equal(owed(bal.balanceUsd), 1_000, "$1,050 − $50");
      assert.equal(owed(bal.balanceCdf), 25_400_000 - 50 * RATE, "…and its FC equivalent at the record's own rate");
    } finally {
      await cleanup([s.id]);
    }
  });

  test("no balance fold ever looks at `kind` — a Receive Cash and a payment of the same amount fold identically", () => {
    const row = { amountCdf: 5_000_000, amountUsd: 0, usdSettlesCdf: true, cdfSettlesUsd: true, exchangeRate: null, date: day(2) };
    const opening = { amountCdf: -25_400_000, amountUsd: 0, effectiveDate: OPENING_DATE };
    assert.equal(foldOpeningBalance([], [{ ...row, kind: "receive_cash" } as typeof row], [], opening).balanceCdf, foldOpeningBalance([], [row], [], opening).balanceCdf);
    const metrics = read("lib/metrics.ts");
    const fold = metrics.slice(metrics.indexOf("export function foldOpeningBalance("));
    assert.doesNotMatch(fold.slice(0, fold.indexOf("\n}\n")), /kind/);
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
    assert.match(body, /const paid = sumPayments\(rows\.filter\(\(r\) => r\.kind !== SUPPLIER_RECEIVE_CASH\)\);/);
    assert.match(body, /return \{ cdf: paid\.cdf - received\.cdf, usd: paid\.usd - received\.usd \};/);
    assert.match(metrics, /\+ allTimeBranchPayments\.cdf - allTimePayments\.cdf - OTHER_COMPANY_EXPENSES_CDF/, "Available Cash still simply subtracts that net figure");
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
      assert.equal(received!.credit, 5_000_000);
      assert.equal(paid!.credit, 2_000_000);
      assert.equal(cdf.closingBalance, (await getSupplierBalanceOnly(s.id)).balanceCdf, "statement closing = canonical balance");
      assert.equal(owed(cdf.closingBalance), 3_000_000, "10,000,000 − 5,000,000 − 2,000,000");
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
    for (const verb of ["update", "delete", "unapprove"]) assert.match(actions, new RegExp(`audit\\(user\\.id, "${verb}", supplierPaymentAuditEntity\\(p\\.kind\\),`), verb);
    assert.match(actions, /user\.id, "approve", supplierPaymentAuditEntity\(p\.kind\),/);
    assert.doesNotMatch(actions, /audit\(user\.id, "\w+", "SupplierPayment",/, "no audit call hard-codes the payment entity any more");
  });
});

describe("UI: one form, two modes; both buttons in the page header", () => {
  const form = read("components/suppliers/PaySupplierForm.tsx");
  const page = read("app/(app)/suppliers/payments/page.tsx");
  const table = read("components/suppliers/PaymentsTable.tsx");

  test("Pay Supplier and Receive Cash sit together in the header action slot, behind the same create permission", () => {
    assert.match(page, /supplierAction=\{canCreate \? <><PaySupplierForm suppliers=\{activeSuppliers\} branches=\{branches\} tz=\{tz\} \/><PaySupplierForm suppliers=\{activeSuppliers\} branches=\{branches\} tz=\{tz\} mode="receive-cash" \/><\/> : null\}/);
    assert.match(read("components/suppliers/PaymentsTypeSwitch.tsx"), /\{tab === "supplier" \? supplierAction : declarerAction\}/);
  });

  test("Receive Cash mode has its own title, button, labels; the preview and the pay mode are exactly what they were", () => {
    assert.match(form, /mode = "pay"/);
    assert.match(form, /const receiveCash = mode === "receive-cash" \|\| payment\?\.kind === "receive_cash";/);
    assert.match(form, /<h3>\{receiveCash \? \(editing \? "Edit Receive Cash" : "Receive Cash"\) : editing \? "Edit Payment" : "Pay Supplier"\}<\/h3>/);
    assert.match(form, /editing \? "Save changes" : receiveCash \? "Receive Cash" : "Pay supplier"/);
    assert.match(form, /receiveCash \? "Balance After Receive Cash \(CDF\)" : "Balance After Payment \(CDF\)"/);
    assert.match(form, /receiveCash \? "Amount Received \(USD\)" : "Amount Paid \(USD\)"/);
    assert.match(form, /const afterCdf = selectedSupplier \? selectedSupplier\.balanceCdf \+ applied\.cdf : null;/, "same preview: both reduce what is owed");
    assert.match(form, /kind: receiveCash \? \("receive_cash" as const\) : \("payment" as const\)/);
  });

  test("history distinguishes the two: a Receive Cash tag in the list, a Type column in every export and in the Payment Report", () => {
    assert.match(table, /\{r\.kind === "receive_cash" && <span className="tag neutral"[^>]*>Receive Cash<\/span>\}/);
    assert.match(table, /"Status", "User", "Type"\];/);
    assert.equal(table.split("typeLabel(r.kind)").length - 1, 2, "on-screen export and full export");
    assert.match(read("lib/reports.ts"), /p\.kind === "receive_cash" \? "Receive Cash" : "Pay Supplier",/);
  });
});

describe("16 + other domains", () => {
  test("Branch, Customer and Give Cash logic is untouched, and the schema change is one defaulted column", () => {
    assert.equal(foldCustomerBalance([{ amountCdf: 1_000, amountUsd: 0, date: day(2) }], []).balanceCdf, -1_000);
    assert.equal(foldBranchGoodsBalance([], [], null, [], [{ amountCdf: 1_000, amountUsd: 0, date: day(2) }]).balanceCdf, -1_000);
    const sql = read("database/prisma/migrations/20260921170000_supplier_payment_kind/migration.sql").replace(/^--.*$/gm, "").trim();
    assert.equal(sql, `ALTER TABLE "SupplierPayment" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'payment';`);
    for (const f of ["lib/customers.ts", "lib/declarers.ts", "lib/transport.ts", "lib/stockCosting.ts"]) assert.doesNotMatch(read(f), /receive_cash|RECEIVE_CASH/, f);
  });
});
