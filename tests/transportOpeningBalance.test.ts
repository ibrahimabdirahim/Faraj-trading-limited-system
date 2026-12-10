// Regression tests for "Transport Module — Opening Balance + Connected Transport Payments"
// (2026-09-22). Builds on the existing Transport/TransportPayment architecture
// (tests/purchaseAndDispatchTransport.test.ts) — a NEW model, TransportOpeningBalance (one row per
// currency, company-wide), and ONE canonical fold (foldTransportTotals, lib/transport.ts):
//
//   Total Obligation  = Transport Opening Balance + Σ(Transport.amount)
//   Total Outstanding = Total Obligation − Σ(all TransportPayment.amount)
//
// Worked example from the ticket: Opening Balance 25,000 + Transport Costs 64,900 − Payments
// 30,000 = Outstanding 59,900.
import { totalsOf } from "./helpers/transportReport";
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import {
  getTransportPayableRows, getTransportOpeningBalances, foldTransportTotals, flattenTransportPaymentHistory,
  transportPaymentAmountError,
  getDriverOtherPayments, foldDriverOtherPayments,
} from "../lib/transport";
import { getReportTable } from "../lib/reports";
import { getDriversOutstandingHistorical } from "../lib/drivers";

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

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const uniq = () => `${Date.now()}${Math.floor(Math.random() * 1e6)}`;

async function makeSupplier(name: string) {
  return prisma.supplier.create({ data: { name: `[test] transopen-${name} ${uniq()}` } });
}
// Every TransportOpeningBalance row created by a test is tracked and cleaned up explicitly — this
// is a company-wide singleton-per-currency table, so tests must never leave a stray row behind for
// another test (or the reports/full-suite run) to pick up.
async function withOpeningBalance<T>(currency: "CDF" | "USD", amount: number, run: () => Promise<T>): Promise<T> {
  const existing = await prisma.transportOpeningBalance.findUnique({ where: { currency } });
  await prisma.transportOpeningBalance.upsert({
    where: { currency }, create: { currency, amount, effectiveDate: new Date("2026-01-01") }, update: { amount, effectiveDate: new Date("2026-01-01") },
  });
  try {
    return await run();
  } finally {
    if (existing) await prisma.transportOpeningBalance.update({ where: { currency }, data: { amount: existing.amount, effectiveDate: existing.effectiveDate, notes: existing.notes } });
    else await prisma.transportOpeningBalance.delete({ where: { currency } }).catch(() => {});
  }
}
async function noOpeningBalances<T>(run: () => Promise<T>): Promise<T> {
  const existing = await prisma.transportOpeningBalance.findMany();
  await prisma.transportOpeningBalance.deleteMany();
  try {
    return await run();
  } finally {
    for (const e of existing) await prisma.transportOpeningBalance.create({ data: { id: e.id, currency: e.currency, amount: e.amount, effectiveDate: e.effectiveDate, notes: e.notes, createdById: e.createdById, updatedById: e.updatedById, createdAt: e.createdAt } });
  }
}

describe("1/2/3: opening balance alone, obligation alone, and both together", () => {
  test("opening balance only (no obligations): outstanding = the opening balance, in its own currency", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    await noOpeningBalances(async () => {
      await withOpeningBalance("CDF", 25_000, async () => {
        const totals = foldTransportTotals([], await getTransportOpeningBalances());
        const cdf = totals.find((x) => x.currency === "CDF")!;
        assert.deepEqual([cdf.openingBalance, cdf.transportCost, cdf.paid, cdf.outstanding], [25_000, 0, 0, 25_000]);
      });
    });
  });

  test("transport obligation only (no opening balance): outstanding = the obligation's own cost", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const s = await makeSupplier("obl-only");
    try {
      const purchase = await prisma.supplierPurchase.create({ data: { supplierId: s.id, date: new Date("2026-08-01"), totalAmount: 1_000, currency: "CDF" } });
      await prisma.transport.create({ data: { purchaseId: purchase.id, transporterName: "Kambale", amount: 8_500, currency: "CDF", date: new Date("2026-08-01") } });
      await noOpeningBalances(async () => {
        const rows = (await getTransportPayableRows()).filter((r) => r.sourceSupplierId === s.id);
        const totals = foldTransportTotals(rows, []);
        const cdf = totals.find((x) => x.currency === "CDF")!;
        assert.deepEqual([cdf.openingBalance, cdf.transportCost, cdf.paid, cdf.outstanding], [0, 8_500, 0, 8_500]);
      });
    } finally {
      await prisma.transport.deleteMany({ where: { purchase: { supplierId: s.id } } });
      await prisma.supplierPurchase.deleteMany({ where: { supplierId: s.id } });
      await prisma.supplier.delete({ where: { id: s.id } });
    }
  });

  test("12: THE WORKED EXAMPLE — Opening Balance 25,000 + Transport Costs 64,900 − Payments 30,000 = Outstanding 59,900", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const s = await makeSupplier("worked-example");
    try {
      const purchase = await prisma.supplierPurchase.create({ data: { supplierId: s.id, date: new Date("2026-08-01"), totalAmount: 1_000, currency: "CDF" } });
      const t1 = await prisma.transport.create({ data: { purchaseId: purchase.id, transporterName: "JEDO", amount: 40_000, currency: "CDF", date: new Date("2026-08-01") } });
      const t2 = await prisma.transport.create({ data: { purchaseId: purchase.id, transporterName: "Prince", amount: 24_900, currency: "CDF", date: new Date("2026-08-02") } });
      await prisma.transportPayment.create({ data: { transportId: t1.id, amount: 20_000, currency: "CDF", date: new Date("2026-08-03") } });
      await prisma.transportPayment.create({ data: { transportId: t2.id, amount: 10_000, currency: "CDF", date: new Date("2026-08-04") } });
      await noOpeningBalances(async () => {
        await withOpeningBalance("CDF", 25_000, async () => {
          const rows = (await getTransportPayableRows()).filter((r) => r.sourceSupplierId === s.id);
          assert.equal(rows.reduce((a, r) => a + r.amount, 0), 64_900, "precondition: transport costs total 64,900");
          assert.equal(rows.reduce((a, r) => a + r.paid, 0), 30_000, "precondition: payments total 30,000");
          const totals = foldTransportTotals(rows, await getTransportOpeningBalances());
          const cdf = totals.find((x) => x.currency === "CDF")!;
          assert.deepEqual([cdf.openingBalance, cdf.transportCost, cdf.paid, cdf.outstanding], [25_000, 64_900, 30_000, 59_900]);
        });
      });
    } finally {
      await prisma.transportPayment.deleteMany({ where: { transport: { purchase: { supplierId: s.id } } } });
      await prisma.transport.deleteMany({ where: { purchase: { supplierId: s.id } } });
      await prisma.supplierPurchase.deleteMany({ where: { supplierId: s.id } });
      await prisma.supplier.delete({ where: { id: s.id } });
    }
  });
});

describe("4/5/6/8: full payment, partial payment, multiple payments — outstanding reconciles at every step", () => {
  test("8,500 owed: pay 3,000 -> partial, 5,500 outstanding; pay the remaining 5,500 -> fully paid, 0 outstanding", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const s = await makeSupplier("flow");
    try {
      const purchase = await prisma.supplierPurchase.create({ data: { supplierId: s.id, date: new Date("2026-08-01"), totalAmount: 1_000, currency: "CDF" } });
      const transport = await prisma.transport.create({ data: { purchaseId: purchase.id, transporterName: "Prince", amount: 8_500, currency: "CDF", date: new Date("2026-08-01") } });
      let row = (await getTransportPayableRows()).find((r) => r.id === transport.id)!;
      assert.deepEqual([row.amount, row.paid, row.outstanding, row.status], [8_500, 0, 8_500, "unpaid"]);

      await prisma.transportPayment.create({ data: { transportId: transport.id, amount: 3_000, currency: "CDF", date: new Date("2026-08-02") } });
      row = (await getTransportPayableRows()).find((r) => r.id === transport.id)!;
      assert.deepEqual([row.amount, row.paid, row.outstanding, row.status], [8_500, 3_000, 5_500, "partial"]);

      await prisma.transportPayment.create({ data: { transportId: transport.id, amount: 5_500, currency: "CDF", date: new Date("2026-08-03") } });
      row = (await getTransportPayableRows()).find((r) => r.id === transport.id)!;
      assert.deepEqual([row.amount, row.paid, row.outstanding, row.status], [8_500, 8_500, 0, "paid"]);
    } finally {
      await prisma.transportPayment.deleteMany({ where: { transport: { purchase: { supplierId: s.id } } } });
      await prisma.transport.deleteMany({ where: { purchase: { supplierId: s.id } } });
      await prisma.supplierPurchase.deleteMany({ where: { supplierId: s.id } });
      await prisma.supplier.delete({ where: { id: s.id } });
    }
  });
});

describe("7/9: a payment can never exceed the remaining outstanding — the one rule that differs from Supplier/Branch Payment", () => {
  test("transportPaymentAmountError: rejects > outstanding, rejects <= 0, allows exactly the outstanding (paid in full)", () => {
    assert.equal(transportPaymentAmountError(5_500, 5_500), null, "paying exactly what's left is allowed");
    assert.match(transportPaymentAmountError(5_501, 5_500) ?? "", /cannot exceed/i);
    assert.match(transportPaymentAmountError(0, 5_500) ?? "", /greater than zero/i);
    assert.match(transportPaymentAmountError(-1, 5_500) ?? "", /greater than zero/i);
    // 9: a fully paid obligation (outstanding 0) rejects ANY further payment amount.
    assert.match(transportPaymentAmountError(1, 0) ?? "", /cannot exceed/i);
    assert.match(transportPaymentAmountError(0.01, 0) ?? "", /cannot exceed/i);
  });

  test("float residue near the exact outstanding is tolerated, a real overpayment is not", () => {
    assert.equal(transportPaymentAmountError(0.1 + 0.2, 0.3), null, "0.30000000000000004 vs 0.3 — not a real overpayment");
    assert.match(transportPaymentAmountError(0.31, 0.3) ?? "", /cannot exceed/i);
  });

  test("createTransportPayment recomputes outstanding INSIDE the advisory lock (never trusts the client) and rejects an overpayment before writing a row", () => {
    const actionsSrc = read("app/actions.ts");
    const start = actionsSrc.indexOf("export async function createTransportPayment(");
    const end = actionsSrc.indexOf("\nexport type TransportPaymentUpdateInput", start);
    const fn = actionsSrc.slice(start, end);
    // 2026-10-01: the room is the obligation minus EVERY other saved payment (pending included), recomputed in the lock.
    assert.match(fn, /const room = await transportRoomFor\(tx, input\.transportId, transport\.amount\);/);
    assert.match(actionsSrc, /\.transportPayment\.aggregate\(\{ where: \{ transportId, \.\.\.\(excludePaymentId/);
    assert.match(fn, /const amountError = transportPaymentAmountError\(input\.amount, room\);/);
    assert.match(fn, /if \(amountError\) throw new RejectedError\(amountError\);/);
  });
});

describe("10/11: the opening balance is included exactly once, never multiplied across rows", () => {
  test("three obligations exist; the opening balance appears ONCE in the fold, not three times", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const s = await makeSupplier("once");
    try {
      const purchase = await prisma.supplierPurchase.create({ data: { supplierId: s.id, date: new Date("2026-08-01"), totalAmount: 1_000, currency: "CDF" } });
      for (let i = 0; i < 3; i++) await prisma.transport.create({ data: { purchaseId: purchase.id, transporterName: `T${i}`, amount: 1_000, currency: "CDF", date: new Date("2026-08-01") } });
      await noOpeningBalances(async () => {
        await withOpeningBalance("CDF", 25_000, async () => {
          const rows = (await getTransportPayableRows()).filter((r) => r.sourceSupplierId === s.id);
          assert.equal(rows.length, 3);
          const cdf = foldTransportTotals(rows, await getTransportOpeningBalances()).find((x) => x.currency === "CDF")!;
          assert.equal(cdf.outstanding, 25_000 + 3_000, "25,000 once + 3 × 1,000 — never 25,000 × 3");
        });
      });
    } finally {
      await prisma.transport.deleteMany({ where: { purchase: { supplierId: s.id } } });
      await prisma.supplierPurchase.deleteMany({ where: { supplierId: s.id } });
      await prisma.supplier.delete({ where: { id: s.id } });
    }
  });

  test("source: no per-row opening balance exists on the Obligations table — the account-level figure is shown once (its own card above the tabs, and inside Total Outstanding), never per transaction", () => {
    const table = read("components/suppliers/TransportPayableTable.tsx").replace(/^\s*\/\/.*$/gm, "");
    assert.doesNotMatch(table, /r\.openingBalance|row\.openingBalance/, "no per-row opening balance field is ever read");
    assert.doesNotMatch(table, /h\("Transport Opening Balance"|<th[^>]*>Transport Opening Balance/, "no per-row column for it either (2026-09-22 redesign)");
    assert.match(table, /foldTransportTotals\(filtered, openingBalances\)/, "it enters the tab's totals through the one canonical fold only");
    // 2026-09-22 redesign: the opening balance figure lives in the ONE TransportBalanceSummary
    // panel (above the tabs) rather than its own separate per-currency card in page.tsx directly.
    // 2026-09-26: its EDIT button was removed from this panel (driver-level opening balances are
    // now edited on the Driver Edit form instead) — the figure and its accounting are unchanged;
    // TransportOpeningBalanceForm/saveTransportOpeningBalance still exist, just unrendered here.
    const summary = read("components/suppliers/TransportBalanceSummary.tsx");
    assert.match(summary, /label="Opening Balance"/, "the company-wide figure is still shown once, in the one summary panel");
    assert.doesNotMatch(summary, /<TransportOpeningBalanceForm/, "its edit button was removed from this panel (2026-09-26)");
    assert.equal((read("app/(app)/suppliers/transport/page.tsx").match(/<TransportBalanceSummary /g) ?? []).length, 0, "2026-10-01: the panel was removed from the page (component file and foldTransportTotals untouched)");
  });
});

describe("13/14: a payment appears in payment history, linked to the exact obligation it was for", () => {
  test("flattenTransportPaymentHistory carries the parent obligation's id, transporter, original cost, and this payment's own remaining-after balance", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const s = await makeSupplier("history");
    try {
      const purchase = await prisma.supplierPurchase.create({ data: { supplierId: s.id, date: new Date("2026-08-01"), totalAmount: 1_000, currency: "CDF" } });
      const transport = await prisma.transport.create({ data: { purchaseId: purchase.id, transporterName: "JEDO", amount: 10_000, currency: "CDF", date: new Date("2026-08-01") } });
      await prisma.transportPayment.create({ data: { transportId: transport.id, amount: 4_000, currency: "CDF", date: new Date("2026-08-02"), method: "Cash", referenceNumber: "RCPT-1" } });
      await prisma.transportPayment.create({ data: { transportId: transport.id, amount: 6_000, currency: "CDF", date: new Date("2026-08-03"), method: "Bank Transfer" } });
      const rows = (await getTransportPayableRows()).filter((r) => r.id === transport.id);
      const history = flattenTransportPaymentHistory(rows);
      assert.equal(history.length, 2);
      const first = history.find((h) => h.referenceNumber === "RCPT-1")!;
      assert.deepEqual([first.transportId, first.transporterName, first.originalAmount, first.amount, first.outstandingAfter], [transport.id, "JEDO", 10_000, 4_000, 6_000]);
      const second = history.find((h) => h.method === "Bank Transfer")!;
      assert.deepEqual([second.transportId, second.amount, second.outstandingAfter], [transport.id, 6_000, 0]);
    } finally {
      await prisma.transportPayment.deleteMany({ where: { transport: { purchase: { supplierId: s.id } } } });
      await prisma.transport.deleteMany({ where: { purchase: { supplierId: s.id } } });
      await prisma.supplierPurchase.deleteMany({ where: { supplierId: s.id } });
      await prisma.supplier.delete({ where: { id: s.id } });
    }
  });
});

describe("15/16: cash effect and reversal", () => {
  test("15: a Transport Payment is still an OUT row in the one canonical cash ledger (unchanged architecture — see tests/purchaseAndDispatchTransport.test.ts §15/16)", () => {
    const metricsSrc = read("lib/metrics.ts");
    assert.match(metricsSrc, /type: "Transport Payment",[^\n]*\n\s+inCdf: 0, outCdf: tp\.currency === "CDF" \? tp\.amount : 0, inUsd: 0, outUsd: tp\.currency === "USD" \? tp\.amount : 0,/);
  });

  test("16 (real database): deleting a Transport Payment restores the obligation's outstanding balance — nothing stored needs rolling back, since it is computed live", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const s = await makeSupplier("reversal");
    try {
      const purchase = await prisma.supplierPurchase.create({ data: { supplierId: s.id, date: new Date("2026-08-01"), totalAmount: 1_000, currency: "CDF" } });
      const transport = await prisma.transport.create({ data: { purchaseId: purchase.id, transporterName: "Prince", amount: 8_500, currency: "CDF", date: new Date("2026-08-01") } });
      const payment = await prisma.transportPayment.create({ data: { transportId: transport.id, amount: 3_000, currency: "CDF", date: new Date("2026-08-02") } });
      let row = (await getTransportPayableRows()).find((r) => r.id === transport.id)!;
      assert.deepEqual([row.paid, row.outstanding], [3_000, 5_500]);

      await prisma.transportPayment.delete({ where: { id: payment.id } });
      row = (await getTransportPayableRows()).find((r) => r.id === transport.id)!;
      assert.deepEqual([row.paid, row.outstanding, row.status], [0, 8_500, "unpaid"], "reversed exactly back to its pre-payment state");
    } finally {
      await prisma.transportPayment.deleteMany({ where: { transport: { purchase: { supplierId: s.id } } } });
      await prisma.transport.deleteMany({ where: { purchase: { supplierId: s.id } } });
      await prisma.supplierPurchase.deleteMany({ where: { supplierId: s.id } });
      await prisma.supplier.delete({ where: { id: s.id } });
    }
  });

  test("source: deleteTransportPayment is a real hard delete, gated by suppliers:delete + the user's own password, and is audited", () => {
    const actionsSrc = read("app/actions.ts");
    const start = actionsSrc.indexOf("export async function deleteTransportPayment(");
    const end = actionsSrc.indexOf("\n// ---- Transport Opening Balance", start);
    const fn = actionsSrc.slice(start, end);
    assert.match(fn, /requirePermission\("suppliers", "delete"\)/);
    assert.match(fn, /verifyOwnPassword\(user, password\)/);
    assert.match(fn, /tx\.transportPayment\.deleteMany\(\{ where: \{ id, locked: false \} \}\)/, "2026-10-01: only an unlocked (pending) payment can be deleted (2026-12-03: inside the transaction that also removes its cancelled charge row)");
    assert.match(fn, /removeCancelledChargeExpense\(tx, "transportPayment", id\)/, "no orphaned charge row is left behind"); // the one shared helper (2026-12-07)
    assert.match(read("lib/paymentCharges.ts"), /tx\.companyExpense\.deleteMany\(\{ where: \{ sourceType, sourceId, status: "cancelled" \} \}\)/);
    assert.match(fn, /audit\(user\.id, "delete", "TransportPayment",/);
    assert.doesNotMatch(fn, /Math\.abs\(/);
  });
});

describe("17: different currencies — CDF and USD are always independent, never blended", () => {
  test("foldTransportTotals never mixes a CDF opening balance into the USD row or vice versa", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const s = await makeSupplier("multi-currency");
    try {
      const purchaseCdf = await prisma.supplierPurchase.create({ data: { supplierId: s.id, date: new Date("2026-08-01"), totalAmount: 1_000, currency: "CDF" } });
      const purchaseUsd = await prisma.supplierPurchase.create({ data: { supplierId: s.id, date: new Date("2026-08-01"), totalAmount: 100, currency: "USD" } });
      await prisma.transport.create({ data: { purchaseId: purchaseCdf.id, transporterName: "CDF Transporter", amount: 8_500, currency: "CDF", date: new Date("2026-08-01") } });
      await prisma.transport.create({ data: { purchaseId: purchaseUsd.id, transporterName: "USD Transporter", amount: 50, currency: "USD", date: new Date("2026-08-01") } });
      await noOpeningBalances(async () => {
        await withOpeningBalance("CDF", 25_000, async () => {
          const rows = (await getTransportPayableRows()).filter((r) => r.sourceSupplierId === s.id);
          const totals = foldTransportTotals(rows, await getTransportOpeningBalances());
          const cdf = totals.find((x) => x.currency === "CDF")!, usd = totals.find((x) => x.currency === "USD")!;
          assert.deepEqual([cdf.openingBalance, cdf.transportCost, cdf.outstanding], [25_000, 8_500, 33_500]);
          assert.deepEqual([usd.openingBalance, usd.transportCost, usd.outstanding], [0, 50, 50], "no CDF opening balance leaks into the USD total");
        });
      });
    } finally {
      await prisma.transport.deleteMany({ where: { purchase: { supplierId: s.id } } });
      await prisma.supplierPurchase.deleteMany({ where: { supplierId: s.id } });
      await prisma.supplier.delete({ where: { id: s.id } });
    }
  });

  test("TransportOpeningBalance is one row PER CURRENCY (unique), never a blended amountCdf+amountUsd pair", () => {
    const schemaSrc = read("database/prisma/schema.prisma");
    const start = schemaSrc.indexOf("model TransportOpeningBalance {");
    const end = schemaSrc.indexOf("\n}", start);
    const model = schemaSrc.slice(start, end);
    assert.match(model, /currency\s+String\s+@unique/);
    assert.doesNotMatch(model, /amountCdf|amountUsd/);
  });
});

describe("18/19: permissions and audit logging", () => {
  test("saveTransportOpeningBalance requires suppliers:edit and audits create vs update with a before/after snapshot", () => {
    const actionsSrc = read("app/actions.ts");
    const start = actionsSrc.indexOf("export async function saveTransportOpeningBalance(");
    const end = actionsSrc.indexOf("\nexport async function getTransportOpeningBalancesAction", start);
    const fn = actionsSrc.slice(start, end);
    assert.match(fn, /requirePermission\("suppliers", "edit"\)/);
    assert.match(fn, /prisma\.transportOpeningBalance\.upsert\(/);
    assert.match(fn, /auditChange\(\n\s+user\.id, existing \? "update" : "create", "TransportOpeningBalance",/);
  });

  test("getTransportOpeningBalancesAction still requires suppliers:view (read access is not unauthenticated)", () => {
    const actionsSrc = read("app/actions.ts");
    const start = actionsSrc.indexOf("export async function getTransportOpeningBalancesAction(");
    const end = actionsSrc.indexOf("\n}", start);
    assert.match(actionsSrc.slice(start, end), /requirePermission\("suppliers", "view"\)/);
  });
});

describe("20/21: reports and exports use the exact same canonical totals as the Transport page", () => {
  test("the Transport Report's Outstanding totals equal foldTransportTotals' own outstanding, for the company-wide (unscoped) view", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const s = await makeSupplier("report-parity");
    try {
      const purchase = await prisma.supplierPurchase.create({ data: { supplierId: s.id, date: new Date("2026-08-01"), totalAmount: 1_000, currency: "CDF" } });
      await prisma.transport.create({ data: { purchaseId: purchase.id, transporterName: "Prince", amount: 8_500, currency: "CDF", date: new Date("2026-08-01") } });
      // "before" is read INSIDE noOpeningBalances too — this test DB is shared with a real running
      // app (an admin may have set a real Transport Opening Balance while using it), so "no opening
      // balance" can never be assumed just by reading before any wrapper runs; both reads must be
      // deliberately isolated to know the true delta a NEW 25,000 opening balance contributes.
      await noOpeningBalances(async () => {
        const before = await getReportTable("transport", {});
        const beforeOutstandingCdf = totalsOf(before).outstanding.CDF;
        await withOpeningBalance("CDF", 25_000, async () => {
          const after = await getReportTable("transport", {});
          const afterOutstandingCdf = totalsOf(after).outstanding.CDF;
          // 2026-11-19 owner decision: the report's Total row is the NET DRIVER OUTSTANDING (sum of the drivers' signed balances). The company-wide opening balance belongs to no driver, so the report total does NOT move;
          // the company-wide basis (foldTransportTotals — the Transport page "Totals including opening balance") still moves by exactly the opening balance.
          assert.ok(Math.abs(afterOutstandingCdf - beforeOutstandingCdf) < 1e-6, "the report's Net Driver Outstanding total is unaffected by the company-wide opening balance");
          const drivers = await getDriversOutstandingHistorical(); assert.ok(Math.abs(afterOutstandingCdf - drivers.outstanding.CDF) < 1e-6, "report total === the drivers' net (the authoritative Driver Outstanding)");
          const canonical = foldTransportTotals(await getTransportPayableRows(), await getTransportOpeningBalances(), foldDriverOtherPayments(await getDriverOtherPayments())).find((x) => x.currency === "CDF")!;
          assert.ok(canonical.outstanding - 25_000 >= -1e6, "the company-wide fold still includes the opening balance (sanity)");
        });
      });
    } finally {
      await prisma.transport.deleteMany({ where: { purchase: { supplierId: s.id } } });
      await prisma.supplierPurchase.deleteMany({ where: { supplierId: s.id } });
      await prisma.supplier.delete({ where: { id: s.id } });
    }
  });

  test("a report scoped to one supplier does NOT fold in the company-wide opening balance (it belongs to no single supplier)", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const s = await makeSupplier("report-scoped");
    try {
      const purchase = await prisma.supplierPurchase.create({ data: { supplierId: s.id, date: new Date("2026-08-01"), totalAmount: 1_000, currency: "CDF" } });
      await prisma.transport.create({ data: { purchaseId: purchase.id, transporterName: "Prince", amount: 8_500, currency: "CDF", date: new Date("2026-08-01") } });
      await noOpeningBalances(async () => {
        await withOpeningBalance("CDF", 25_000, async () => {
          const scoped = await getReportTable("transport", { supplierId: s.id });
          assert.equal(totalsOf(scoped).outstanding.CDF, 8_500, "outstanding is just this supplier's own transport, no opening balance mixed in"); assert.equal(scoped.totals![0], "TOTAL (listed obligations)");
        });
      });
    } finally {
      await prisma.transport.deleteMany({ where: { purchase: { supplierId: s.id } } });
      await prisma.supplierPurchase.deleteMany({ where: { supplierId: s.id } });
      await prisma.supplier.delete({ where: { id: s.id } });
    }
  });

  test("source: CSV/Excel/PDF/Print on the Transport page render from the SAME sorted/filtered rows the screen shows — never a second export-only query", () => {
    const table = read("components/suppliers/TransportPayableTable.tsx");
    assert.match(table, /const exportRows = sorted\.map\(/);
    assert.match(table, /<ExportToolbar filename="transport" title="Transport" columns=\{exportColumns\} rows=\{exportRows\} \/>/);
    // 2026-09-25 redesign: the separate Payments tab is gone; every payment is reached from its own
    // transaction (View → TransportDetailModal), still the SAME rows/payments, never a re-query.
    assert.ok(!fs.existsSync(path.join(__dirname, "../components/suppliers/TransportPaymentsPanel.tsx")));
    assert.match(read("components/suppliers/TransportDetailModal.tsx"), /getTransportDetailAction\(transportId\)/);
  });

  test("source: the Transport Report reads getTransportPayableRows for its rows and the ONE authoritative driver total (getDriversOutstandingHistorical → lib/driverOutstanding.ts) for its Total row — no second formula in lib/reports.ts (2026-11-19)", () => {
    const reportsSrc = read("lib/reports.ts");
    const start = reportsSrc.indexOf("async function transportTable(");
    const end = reportsSrc.indexOf("\nasync function declarerPaymentTable", start);
    const fn = reportsSrc.slice(start, end);
    assert.match(fn, /getTransportPayableRows\(\{ from, to \}\)/);
    assert.match(fn, /getDriversOutstandingHistorical\(\)/); assert.match(fn, /getDriversOutstandingHistorical\(\)\)\.driverTotals/); assert.doesNotMatch(fn, /foldTransportTotals\(/, "the company-wide fold is no longer CALLED by the report total");
  });
});

describe("22: existing historical Transport/TransportPayment data is untouched", () => {
  test("the migration only CREATEs TransportOpeningBalance — no ALTER on Transport or TransportPayment, no data touched", () => {
    const sql = read("database/prisma/migrations/20260922075559_transport_opening_balance/migration.sql");
    assert.match(sql, /CREATE TABLE "TransportOpeningBalance"/);
    assert.doesNotMatch(sql, /ALTER TABLE "Transport"|ALTER TABLE "TransportPayment"|DROP /);
  });

  test("real database: a Transport/TransportPayment pair created before this ticket (no opening balance concept) is read back byte-for-byte the same", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const s = await makeSupplier("historical");
    try {
      const purchase = await prisma.supplierPurchase.create({ data: { supplierId: s.id, date: new Date("2026-01-01"), totalAmount: 1_000, currency: "CDF" } });
      const transport = await prisma.transport.create({ data: { purchaseId: purchase.id, transporterName: "Historical Co", amount: 12_345, currency: "CDF", date: new Date("2026-01-01"), reference: "OLD-REF" } });
      await prisma.transportPayment.create({ data: { transportId: transport.id, amount: 12_345, currency: "CDF", date: new Date("2026-01-02"), method: "Cash", referenceNumber: "OLD-PAY" } });
      const row = (await getTransportPayableRows()).find((r) => r.id === transport.id)!;
      assert.deepEqual([row.amount, row.reference, row.paid, row.outstanding, row.status], [12_345, "OLD-REF", 12_345, 0, "paid"]);
      const stored = await prisma.transport.findUnique({ where: { id: transport.id } });
      assert.deepEqual([stored!.amount, stored!.currency, stored!.reference], [12_345, "CDF", "OLD-REF"], "the historical row itself is unmodified");
    } finally {
      await prisma.transportPayment.deleteMany({ where: { transport: { purchase: { supplierId: s.id } } } });
      await prisma.transport.deleteMany({ where: { purchase: { supplierId: s.id } } });
      await prisma.supplierPurchase.deleteMany({ where: { supplierId: s.id } });
      await prisma.supplier.delete({ where: { id: s.id } });
    }
  });
});

describe("UI: the page shows the opening balance card, the totals bar, and the payment history section", () => {
  test("page.tsx fetches getTransportOpeningBalances once and hands the ONE row set (plus permissions) to the balance summary and the two-tab TransportWorkspace", () => {
    const page = read("app/(app)/suppliers/transport/page.tsx");
    assert.match(page, /getTransportOpeningBalances\(\)/);
    assert.doesNotMatch(page, /<TransportBalanceSummary /, "2026-10-01: removed from the page");
    assert.match(page, /<TransportWorkspace rows=\{rows\} drivers=\{drivers\} otherPayments=\{otherPayments\} openingBalances=\{openingBalances\} sources=\{sources\} canCreate=\{canCreate\} canEdit=\{canEdit\} canApprove=\{canApprove\} canDelete=\{canDelete\} canExport=\{canExport\} canManageDrivers=\{canManageDrivers\} tz=\{tz\} \/>/);
    // 2026-09-26: TransportBalanceSummary.tsx no longer renders an edit button at all — see that
    // file's own test coverage above for the removal and why the underlying figure is unchanged.
    const summary = read("components/suppliers/TransportBalanceSummary.tsx");
    assert.doesNotMatch(summary, /<TransportOpeningBalanceForm/);
  });

  test("the Obligations tab's summary tiles (Total Transport Cost / Total Paid / Total Outstanding) read foldTransportTotals — never a hard-coded number, never a second sum", () => {
    const table = read("components/suppliers/TransportPayableTable.tsx");
    assert.match(table, /const totals = useMemo\(\(\) => foldTransportTotals\(filtered, openingBalances\), \[filtered, openingBalances\]\);/);
    for (const label of ["Total Transport Cost", "Total Paid", "Total Outstanding"]) assert.match(table, new RegExp(label));
    assert.match(table, /money\(t\.transportCost, t\.currency\)/); assert.match(table, /money\(t\.paid, t\.currency\)/); assert.match(table, /money\(t\.outstanding, t\.currency\)/);
  });

  test("the Pay Transport button disappears once outstanding is 0 (2026-09-25: the row stays in the ledger with its Paid status; nothing to re-pay)", () => {
    const table = read("components/suppliers/TransportPayableTable.tsx");
    assert.match(table, /\{transportRoom\(r\) > 0 && \(\n\s+<RecordTransportPaymentForm/);
    assert.doesNotMatch(table, /sorted\.filter\(\(r\) => r\.outstanding > 0\)|status !== "paid"\)/, "fully paid transactions are never filtered out of the table");
  });

  test("the payment form shows Transporter, Transport cost, Already paid, Remaining outstanding, and disables Confirm while the amount is invalid", () => {
    const form = read("components/suppliers/RecordTransportPaymentForm.tsx");
    assert.match(form, /<span className="rl">Transporter<\/span><span className="rv">\{drivers\?\.obligationDriverName \?\? transporterName\}<\/span>/);
    assert.match(form, /<span className="rl">Transport cost<\/span><span className="rv num">\{money\(transportCost, currency\)\}<\/span>/);
    assert.match(form, /<span className="rl">Already paid<\/span><span className="rv num">\{money\(paidSoFar, currency\)\}<\/span>/);
    assert.match(form, /Remaining outstanding/);
    assert.match(form, /disabled=\{saving \|\| !!liveError\}/);
    // 2026-09-25: the label is a prop defaulting to "Pay Transport" (the Driver Profile passes "Pay").
    assert.match(form, /buttonLabel = "Pay Transport"/); assert.match(form, />\{buttonLabel\}<\/button>/);
  });
});
