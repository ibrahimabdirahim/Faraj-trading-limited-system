// Regression tests for "System-wide Transport Integration" (2026-09-22, §20–§31) — Transport must
// not be an isolated module: the same Transport/TransportPayment/TransportOpeningBalance records
// must be reflected consistently in the Transport page, the Transport Report, the General Report,
// Cash Flow, the Transporter Statement, and the Dashboard, all from ONE canonical helper
// (getTransportBalance / foldTransportTotals, lib/transport.ts) — never a second calculation.
//
// FINAL RECONCILIATION EXAMPLE (§30): Opening Transport Balance 25,000 + Transport Obligation
// 8,500 − Transport Payment 3,000 = Outstanding 30,500.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import {
  getTransportPayableRows, getTransportOpeningBalances, foldTransportTotals, flattenTransportPaymentHistory,
  getTransportBalance, getTransportOutstandingHistorical, buildTransporterStatement,
} from "../lib/transport";
import { getManagementSummary, getGeneralReportUsd } from "../lib/managementSummary";
import { getDriversOutstandingHistorical, getTransportPayablePosition } from "../lib/drivers";
import { getDashboardOverview } from "../lib/dashboardOverview";
import { getReportTable } from "../lib/reports";
import { getCurrentExchangeRate } from "../lib/currencySettlement";
import { convertOneWay } from "../lib/currencySettlementMath";
import { getCashLedger } from "../lib/metrics";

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
const code = (p: string) => read(p).replace(/^\s*\/\/.*$/gm, "").replace(/\{\/\*[\s\S]*?\*\/\}/g, "");
const uniq = () => `${Date.now()}${Math.floor(Math.random() * 1e6)}`;

async function makeSupplier(name: string) {
  return prisma.supplier.create({ data: { name: `[test] transint-${name} ${uniq()}` } });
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
// Upsert-and-restore, never a plain create (this test DB is shared with a real running app — an
// admin may already have set a real Transport Opening Balance, and a plain `.create()` would throw
// on the model's own `currency @unique` constraint instead of temporarily overriding it).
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

describe("30/31: THE FINAL RECONCILIATION — Opening 25,000 + Obligation 8,500 − Payment 3,000 = Outstanding 30,500, reconciling across every surface", () => {
  test("Transport page, Transport Report, General Report, Transporter Statement, Cash Flow, Payment History and Dashboard all agree", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const s = await makeSupplier("final-reconciliation");
    const transporterName = `[test] Prince ${uniq()}`;
    try {
      const purchase = await prisma.supplierPurchase.create({ data: { supplierId: s.id, date: new Date("2026-08-01"), totalAmount: 1_000, currency: "CDF" } });
      const transport = await prisma.transport.create({ data: { purchaseId: purchase.id, transporterName, amount: 8_500, currency: "CDF", date: new Date("2026-08-01") } });
      const payment = await prisma.transportPayment.create({ data: { transportId: transport.id, amount: 3_000, currency: "CDF", date: new Date("2026-08-02"), method: "Cash", referenceNumber: "RCPT-30500" } });

      await noOpeningBalances(async () => {
        await withOpeningBalance("CDF", 25_000, async () => {
          const [rows, openingBalances] = await Promise.all([getTransportPayableRows(), getTransportOpeningBalances()]);
          const own = rows.filter((r) => r.sourceSupplierId === s.id);
          assert.equal(own.length, 1);
          assert.deepEqual([own[0].amount, own[0].paid, own[0].outstanding], [8_500, 3_000, 5_500], "the obligation's own figures");

          // TRANSPORT PAGE — foldTransportTotals over the company's rows (this test's own row plus
          // whatever else already exists in the shared test DB — isolated by checking the DELTA
          // the opening balance itself contributes, which is exact regardless of other rows).
          const totalsWithOpening = foldTransportTotals(rows, openingBalances);
          const totalsWithoutOpening = foldTransportTotals(rows, []);
          const cdfWith = totalsWithOpening.find((x) => x.currency === "CDF")!;
          const cdfWithout = totalsWithoutOpening.find((x) => x.currency === "CDF")!;
          assert.equal(cdfWith.outstanding - cdfWithout.outstanding, 25_000, "TRANSPORT PAGE: the opening balance contributes exactly 25,000 to Total Outstanding");

          // Isolate this test's OWN 8,500/3,000/5,500 by re-folding over ONLY this test's rows with
          // a synthetic opening balance of exactly 25,000 — this reproduces the ticket's own
          // exact worked example (25,000 + 8,500 − 3,000 = 30,500) without being polluted by
          // whatever other Transport data already exists in the shared test database.
          const isolated = foldTransportTotals(own, openingBalances.map((o) => ({ ...o, amount: o.currency === "CDF" ? 25_000 : 0 })));
          const isolatedCdf = isolated.find((x) => x.currency === "CDF")!;
          assert.deepEqual([isolatedCdf.openingBalance, isolatedCdf.transportCost, isolatedCdf.paid, isolatedCdf.outstanding], [25_000, 8_500, 3_000, 30_500], "TRANSPORT PAGE (isolated): 25,000 + 8,500 − 3,000 = 30,500");

          // TRANSPORT REPORT — same delta check: adding the opening balance moves the report's own
          // Outstanding CDF total by exactly 25,000 (company-wide, unscoped view).
          const reportBefore = await getReportTable("transport", {});
          const outstandingCdfCol = 10;
          const reportOutstandingBefore = Number(reportBefore.totals![outstandingCdfCol]);
          // (re-read with the opening balance already applied by the outer withOpeningBalance —
          // compare against the no-opening-balance figure computed via noOpeningBalances nesting)
          await noOpeningBalances(async () => {
            const reportNoOpening = await getReportTable("transport", {});
            // 2026-11-19 owner decision: the report's Total row is the NET DRIVER OUTSTANDING — the company-wide opening balance belongs to no driver, so it is NOT in that total (it is named in the report's note instead).
            assert.ok(Math.abs(reportOutstandingBefore - Number(reportNoOpening.totals![outstandingCdfCol])) < 1e-6, "TRANSPORT REPORT: the company-wide opening balance is NOT part of the Net Driver Outstanding total");
            assert.match([reportBefore.subtitle, ...(reportBefore.notes ?? [])].join(" "), /company-wide Transport Opening Balance[\s\S]*NOT part of the Net Driver Outstanding total/);
          });

          // GENERAL REPORT — Transport row is getTransportBalance's own CDF figure, negated
          // (negative = Faraj owes), converted the SAME way Cash/Expenses already are.
          const summary = await getManagementSummary();
          const usd = await getGeneralReportUsd(summary);
          const balance = await getTransportBalance();
          void balance; const position = await getTransportPayablePosition();
          assert.deepEqual([summary.transport.cdf, summary.transport.usd], [position.nativeCdf, position.nativeUsd], "GENERAL REPORT: ManagementSummary.transport === the drivers' sum (getTransportPayablePosition), never re-derived");
          // 2026-11-04: valued at the rates stored on each obligation's own source (never the current rate); the CDF side reconciles with getTransportBalance.
          const historical = await getTransportOutstandingHistorical();
          // 2026-11-05 owner rule: the General Report Transport is the SUM OF THE DRIVERS' balances (Drivers List); the company opening and any no-driver obligation are reported separately.
          const driverSum = await getDriversOutstandingHistorical();
          assert.ok(Math.abs(usd.transport + driverSum.usdEquivalent) < 0.01, "GENERAL REPORT: Transport USD = −(the sum of the drivers' final balances), company perspective");
          assert.ok(driverSum.separate.companyOpening.CDF >= 25_000, "the company Transport Opening Balance is reported separately, not added to the drivers' total");
          assert.ok(Math.abs(historical.outstanding.CDF + balance.cdf) < 1e-6 && Math.abs(historical.outstanding.USD + balance.usd) < 1e-6, "GENERAL REPORT: the same Outstanding as getTransportBalance (liability sign)");
          assert.ok(Math.abs(historical.convertedCdf + historical.unconvertedCdf - historical.outstanding.CDF) < 1e-6, "GENERAL REPORT: converted + unconverted CDF = the Outstanding CDF");
          const generalTable = await getReportTable("general", {});
          const transportRow = generalTable.rows.find((r) => r[0] === "Transport")!;
          assert.ok(transportRow, "GENERAL REPORT: a 'Transport' row exists");
          const parseCell = (cell: string) => { const neg = cell.startsWith("("); return Number(cell.replace(/[()$,]/g, "")) * (neg ? -1 : 1); };
          assert.ok(Math.abs(parseCell(String(transportRow[1])) - usd.transport) < 0.01, "GENERAL REPORT row === getGeneralReportUsd().transport");

          // TRANSPORTER STATEMENT — this transporter's own ledger closes on their own outstanding
          // (8,500 − 3,000 = 5,500), the company opening balance is never allocated into it.
          const statements = buildTransporterStatement(transporterName, rows);
          const stmt = statements.find((x) => x.currency === "CDF")!;
          assert.deepEqual([stmt.totalCost, stmt.totalPaid, stmt.closingBalance], [8_500, 3_000, 5_500]);
          assert.equal(stmt.lines[stmt.lines.length - 1].balance, 5_500, "the ledger's own running balance ends where the obligation's outstanding is");
          const costLine = stmt.lines.find((l) => l.debit === 8_500)!;
          const paymentLine = stmt.lines.find((l) => l.credit === 3_000)!;
          assert.deepEqual([costLine.transportId, paymentLine.transportId], [transport.id, transport.id], "PAYMENT HISTORY: linked to the exact transport obligation");
          assert.match(paymentLine.reference, /RCPT-30500/);

          // CASH FLOW — the payment is a real OUT row in the one canonical ledger, reversible.
          const metrics = read("lib/metrics.ts");
          assert.match(metrics, /type: "Transport Payment",[^\n]*\n\s+inCdf: 0, outCdf: tp\.currency === "CDF" \? tp\.amount : 0, inUsd: 0, outUsd: tp\.currency === "USD" \? tp\.amount : 0,/);

          // PAYMENT HISTORY — flattened, linked to the exact obligation, with the correct remaining-after balance.
          const history = flattenTransportPaymentHistory(own);
          const historyRow = history.find((h) => h.id === payment.id)!;
          assert.deepEqual([historyRow.transportId, historyRow.originalAmount, historyRow.amount, historyRow.outstandingAfter], [transport.id, 8_500, 3_000, 5_500]);

          // DASHBOARD — same delta check as the Transport page/report: the opening balance moves
          // DashboardOverview.transport.cdf by exactly 25,000, and it agrees with getTransportBalance.
          const overview = await getDashboardOverview();
          assert.deepEqual([overview.transport.cdf, overview.transport.usd], [position.nativeCdf, position.nativeUsd], "DASHBOARD: DashboardOverview.transport === the drivers' sum, never re-derived");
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

describe("§20/§27: ONE canonical helper — no separate calculation exists in any consumer", () => {
  test("getManagementSummary and getDashboardOverview both call getTransportPayablePosition (the General Report's driver sum) — never a second Transport sum", () => {
    const managementSrc = code("lib/managementSummary.ts");
    const dashboardSrc = code("lib/dashboardOverview.ts");
    assert.match(managementSrc, /getTransportPayablePosition\(\)/);
    assert.match(dashboardSrc, /getTransportPayablePosition\(\)/);
    assert.doesNotMatch(managementSrc, /prisma\.transport\b|prisma\.transportPayment\b|prisma\.transportOpeningBalance\b/, "managementSummary.ts never reads Transport tables directly");
    assert.doesNotMatch(dashboardSrc, /prisma\.transport\b|prisma\.transportPayment\b|prisma\.transportOpeningBalance\b/, "dashboardOverview.ts never reads Transport tables directly");
  });

  test("generalTable (Reports Center export path) and ManagementDashboard (on-screen) both read usd.transport from the SAME getGeneralReportUsd — never a second Transport figure", () => {
    const reportsSrc = code("lib/reports.ts");
    const dashSrc = code("components/reports/ManagementDashboard.tsx");
    assert.match(reportsSrc, /\{ label: "Transport", usd: usd\.transport \}/);
    assert.match(dashSrc, /usdRow\("transport", "Transport", usd\.transport,/);
  });

  test("foldTransportTotals is the ONLY place that adds the Transport Opening Balance to obligation outstanding — no duplicate '+ opening' arithmetic anywhere else", () => {
    const walk = (dir: string, out: string[] = []) => { for (const e of fs.readdirSync(path.join(__dirname, "..", dir), { withFileTypes: true })) { const rel = `${dir}/${e.name}`; if (e.isDirectory()) walk(rel, out); else if (/\.(ts|tsx)$/.test(e.name)) out.push(rel); } return out; };
    const all = [...walk("lib"), ...walk("app"), ...walk("components")];
    const users = all.filter((f) => /foldTransportTotals\(/.test(code(f)));
    assert.ok(users.includes("lib/transport.ts"), "defined in lib/transport.ts");
    for (const f of users) {
      if (f === "lib/transport.ts") continue; // the definition itself
      assert.doesNotMatch(code(f), /openingBalance \+ .*outstanding|outstanding \+ .*openingBalance/i, `${f}: no hand-rolled re-addition of opening balance + outstanding`);
    }
  });
});

describe("§21: the Transport Report shows every required field", () => {
  test("columns include Date, Transporter, Source, Cost (per currency), Paid, Outstanding, Status, and the totals row carries the Net Driver Outstanding (2026-11-19; was company-wide opening-inclusive)", () => {
    const reportsSrc = read("lib/reports.ts");
    const start = reportsSrc.indexOf("async function transportTable(");
    const end = reportsSrc.indexOf("\nasync function declarerPaymentTable", start);
    const fn = reportsSrc.slice(start, end);
    assert.match(fn, /"Date", "Transport #", "Source", "Source Ref", "Transporter", "Cost USD", "Cost CDF", "Paid USD", "Paid CDF", "Outstanding USD", "Outstanding CDF", "Status", "Payments", "Payment History"/);
    assert.match(fn, /"Total — Net Driver Outstanding"/); assert.match(fn, /"Total \(listed obligations\)"/); assert.match(fn, /dt\.USD\.net, dt\.CDF\.net/);
  });
});

describe("§23: Cash Flow — Transport Payment is a real, connected, reversible cash movement", () => {
  test("the Faraj Cash Flow worksheet (CashFlowPanel) reads the exact same getCashLedger rows — no second Transport cash calculation for Print/PDF/Excel/CSV", () => {
    const panelSrc = code("components/reports/CashFlowPanel.tsx");
    assert.match(panelSrc, /getCashFlowChartDataAction/);
    assert.doesNotMatch(panelSrc, /prisma\.transportPayment/, "the worksheet never queries Transport tables itself — it only renders getCashLedger's own rows");
  });

  test("real database: deleting a Transport Payment removes its OUT row from the ledger — the cash effect reverses automatically because the ledger is computed live, never stored", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const s = await makeSupplier("cashflow-reversal");
    try {
      const purchase = await prisma.supplierPurchase.create({ data: { supplierId: s.id, date: new Date("2026-08-01"), totalAmount: 1_000, currency: "CDF" } });
      const transport = await prisma.transport.create({ data: { purchaseId: purchase.id, transporterName: `[test] CashFlow ${uniq()}`, amount: 8_500, currency: "CDF", date: new Date("2026-08-01") } });
      const payment = await prisma.transportPayment.create({ data: { transportId: transport.id, amount: 3_000, currency: "CDF", date: new Date("2026-08-02") } });
      let ledger = await getCashLedger({});
      const row = ledger.find((r) => r.type === "Transport Payment" && r.outCdf === 3_000 && r.date.getTime() === new Date("2026-08-02").getTime());
      assert.ok(row, "the payment appears as a real OUT row in the canonical ledger");

      await prisma.transportPayment.delete({ where: { id: payment.id } });
      ledger = await getCashLedger({});
      assert.ok(!ledger.some((r) => r.type === "Transport Payment" && r.outCdf === 3_000 && r.date.getTime() === new Date("2026-08-02").getTime()), "reversed — the row is gone from the live-computed ledger");
    } finally {
      await prisma.transportPayment.deleteMany({ where: { transport: { purchase: { supplierId: s.id } } } });
      await prisma.transport.deleteMany({ where: { purchase: { supplierId: s.id } } });
      await prisma.supplierPurchase.deleteMany({ where: { supplierId: s.id } });
      await prisma.supplier.delete({ where: { id: s.id } });
    }
  });
});

describe("§24: Transporter Statement — reuses the existing running-ledger convention, never a second calculation, never the company opening balance mis-attributed", () => {
  test("two different transporters on the same product/date range get two independent statements, and the company opening balance is in neither", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const s = await makeSupplier("two-transporters");
    const nameA = `[test] Alpha ${uniq()}`, nameB = `[test] Beta ${uniq()}`;
    try {
      const purchase = await prisma.supplierPurchase.create({ data: { supplierId: s.id, date: new Date("2026-08-01"), totalAmount: 1_000, currency: "CDF" } });
      const tA = await prisma.transport.create({ data: { purchaseId: purchase.id, transporterName: nameA, amount: 5_000, currency: "CDF", date: new Date("2026-08-01") } });
      await prisma.transportPayment.create({ data: { transportId: tA.id, amount: 2_000, currency: "CDF", date: new Date("2026-08-02") } });
      await prisma.transport.create({ data: { purchaseId: purchase.id, transporterName: nameB, amount: 9_000, currency: "CDF", date: new Date("2026-08-01") } });

      await withOpeningBalance("CDF", 25_000, async () => {
        const rows = await getTransportPayableRows();
        const [stmtA] = buildTransporterStatement(nameA, rows);
        const [stmtB] = buildTransporterStatement(nameB, rows);
        assert.deepEqual([stmtA.totalCost, stmtA.totalPaid, stmtA.closingBalance], [5_000, 2_000, 3_000]);
        assert.deepEqual([stmtB.totalCost, stmtB.totalPaid, stmtB.closingBalance], [9_000, 0, 9_000]);
        assert.notEqual(stmtA.closingBalance, 3_000 + 25_000, "the company opening balance is not folded into Alpha's own statement");
        assert.notEqual(stmtB.closingBalance, 9_000 + 25_000, "…nor into Beta's — it belongs to neither individually");
      });
    } finally {
      await prisma.transportPayment.deleteMany({ where: { transport: { purchase: { supplierId: s.id } } } });
      await prisma.transport.deleteMany({ where: { purchase: { supplierId: s.id } } });
      await prisma.supplierPurchase.deleteMany({ where: { supplierId: s.id } });
      await prisma.supplier.delete({ where: { id: s.id } });
    }
  });

  test("source: getTransporterStatementAction is permission-gated and reads the SAME getTransportPayableRows the Transport page reads", () => {
    const actionsSrc = read("app/actions.ts");
    const start = actionsSrc.indexOf("export async function getTransporterStatementAction(");
    const end = actionsSrc.indexOf("\n}", start);
    const fn = actionsSrc.slice(start, end);
    assert.match(fn, /requirePermission\("suppliers", "view"\)/);
    assert.match(fn, /getTransportPayableRows\(\)/);
    assert.match(fn, /buildTransporterStatement\(transporterName, rows\)/);
  });
});

describe("§25: Dashboard — Transport Payable uses the canonical figure, gated by the same permission as the Transport module itself", () => {
  test("FinancialPositionPanel reads overview.transport, gated by canSuppliers (Transport lives under the suppliers module)", () => {
    const panel = code("components/dashboard/FinancialPositionPanel.tsx");
    // 2026-11-17: the USD figure is the USD VALUE of the whole balance (usdEquivalent) — it used to be the USD-denominated pool only, which read $0.00 beside a large FC balance.
    // 2026-11-17 (USD-only rebuild): the panel shows overview.financialPosition's Transport row, shown only with canSuppliers; that row's USD is getTransportPayablePosition().usd (the General Report figure).
    assert.match(panel, /r\.key === "transport" && canSuppliers/);
    assert.match(code("lib/dashboardOverview.ts"), /transport: \{ usd: transport\.usd, unconvertedCdf: transport\.unconvertedCdf/);
  });
});

describe("§28: business dates — Transport uses the existing canonical business-date architecture, never a second date system", () => {
  test("no Transport-related source file constructs a date via toISOString().slice or a raw offset — parseBusinessDate/fmtDateInput only", () => {
    const files = ["lib/transport.ts", "app/actions.ts", "components/suppliers/TransportPayableTable.tsx", "components/suppliers/TransportDetailModal.tsx", "components/suppliers/PayTransportButton.tsx", "components/suppliers/DriversListPanel.tsx", "components/suppliers/TransportWorkspace.tsx", "components/suppliers/RecordTransportButton.tsx", "components/suppliers/RecordTransportPaymentForm.tsx", "components/suppliers/TransportOpeningBalanceForm.tsx"];
    for (const f of files) {
      assert.doesNotMatch(code(f), /toISOString\(\)\.slice/, `${f}: no ad hoc ISO-slice date`);
      assert.doesNotMatch(code(f), /new Date\(\)\.getTime\(\) [+-]/, `${f}: no raw timezone-offset arithmetic`);
    }
    assert.match(code("app/actions.ts").slice(code("app/actions.ts").indexOf("export async function saveTransportOpeningBalance(")), /parseBusinessDate\(input\.effectiveDate\)/);
  });
});

describe("§29: historical data — no migration touches existing Transport/TransportPayment rows; this feature is additive only", () => {
  test("every migration since Transport/TransportPayment were introduced only CREATEs or ADDs — none ALTERs/DROPs an existing Transport column", () => {
    const dir = path.join(__dirname, "../database/prisma/migrations");
    const relevant = fs.readdirSync(dir).filter((d) => /transport/i.test(d));
    assert.ok(relevant.length >= 2, "at least the original Transport migration and this ticket's TransportOpeningBalance one");
    for (const d of relevant) {
      const sql = fs.readFileSync(path.join(dir, d, "migration.sql"), "utf8");
      assert.doesNotMatch(sql, /ALTER TABLE "Transport"\b.*DROP|ALTER TABLE "TransportPayment"\b.*DROP/i, `${d}: no destructive ALTER on Transport/TransportPayment`);
      assert.doesNotMatch(sql, /DELETE FROM|TRUNCATE/i, `${d}: no data deletion`);
    }
  });
});
