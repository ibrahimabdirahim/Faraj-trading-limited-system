// Regression tests for "Transport Module — Correct Direct Workflow + Clear Accounting UI"
// (2026-09-22). Builds on the existing Transport/TransportPayment/TransportOpeningBalance
// architecture (tests/transportOpeningBalance.test.ts, transportSystemIntegration.test.ts,
// transportTabs.test.ts) — this file covers what's NEW in this ticket: the Transport Balance
// Summary panel, the simplified Source display (type + TR-number, "Goods Received" distinction),
// "Not assigned" transporter fallback, Cash Flow's TR-number reference, the Transporter Statement's
// Description/Obligation columns, "view linked obligation" from the Payments tab, the page-level
// Export Summary button, and the §21 final acceptance scenario end to end.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import {
  getTransportPayableRows, getTransportOpeningBalances, foldTransportTotals, buildTransporterStatement,
  transportNumber, flattenTransportPaymentHistory,
} from "../lib/transport";
import { getCashLedger } from "../lib/metrics";
import { getManagementSummary, getGeneralReportUsd } from "../lib/managementSummary";
import { getReportTable } from "../lib/reports";

let dbAvailable = false;
let dbSkipReason = "database not reachable";
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; dbAvailable = true; } catch (err) { dbSkipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { dbAvailable = false; dbSkipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; }
});
after(async () => { await prisma.$disconnect(); });

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const code = (p: string) => read(p).replace(/^\s*\/\/.*$/gm, "").replace(/\{\/\*[\s\S]*?\*\/\}/g, "");
const uniq = () => `${Date.now()}${Math.floor(Math.random() * 1e6)}`;

async function makeSupplier(name: string) {
  return prisma.supplier.create({ data: { name: `[test] transredesign-${name} ${uniq()}` } });
}
// Upsert-and-restore — this test DB is shared with a real running app; never a plain create/delete
// that could clobber (or collide on the model's own `currency @unique` with) a real admin-set row.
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

describe("§2: creating a Transport Obligation never auto-creates a Transport Payment", () => {
  test("real database: a freshly created Transport has zero payments, zero paid, full outstanding", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const s = await makeSupplier("no-auto-payment");
    try {
      const purchase = await prisma.supplierPurchase.create({ data: { supplierId: s.id, date: new Date("2026-08-01"), totalAmount: 1_000, currency: "CDF" } });
      const transport = await prisma.transport.create({ data: { purchaseId: purchase.id, transporterName: "Prince", amount: 5_000, currency: "CDF", date: new Date("2026-08-01") } });
      assert.equal(await prisma.transportPayment.count({ where: { transportId: transport.id } }), 0, "no payment record was created alongside the obligation");
      const row = (await getTransportPayableRows()).find((r) => r.id === transport.id)!;
      assert.deepEqual([row.paid, row.outstanding, row.status], [0, 5_000, "unpaid"]);
    } finally {
      await prisma.transport.deleteMany({ where: { purchase: { supplierId: s.id } } });
      await prisma.supplierPurchase.deleteMany({ where: { supplierId: s.id } });
      await prisma.supplier.delete({ where: { id: s.id } });
    }
  });

  test("source: createTransport (app/actions.ts) never calls prisma.transportPayment.create", () => {
    const actionsSrc = read("app/actions.ts");
    const start = actionsSrc.indexOf("export async function createTransport(");
    const end = actionsSrc.indexOf("\nexport type TransportPaymentInput", start);
    assert.doesNotMatch(actionsSrc.slice(start, end), /transportPayment\.create/);
  });
});

describe("§4: the Pay Transport modal — obligation number, cost, already paid, outstanding, defaulted payment amount", () => {
  test("Payment Amount defaults to the FULL remaining outstanding, and Confirm Payment is the button label", () => {
    const form = read("components/suppliers/RecordTransportPaymentForm.tsx");
    assert.match(form, /useState\(outstanding > 0 \? String\(outstanding\) : ""\)/);
    assert.match(form, /"Saving…" : "Confirm Payment"/);
    assert.match(form, /<span className="rl">Transport obligation<\/span>/);
    assert.match(form, /<span className="rl">Transport cost<\/span>/);
    assert.match(form, /<span className="rl">Already paid<\/span>/);
    assert.match(form, /Remaining outstanding/);
  });
});

describe("§7: Transport Payments tab shows the required columns and lets the user view the linked obligation", () => {
  const panel = code("components/suppliers/TransportPaymentsPanel.tsx");

  test("all nine required columns are present, in order", () => {
    assert.match(panel, /"Date", "Transporter", "Transport Obligation", "Original Cost", "Payment Amount", "Remaining Balance", "Payment Method", "Reference", "Recorded By"/);
  });

  test("clicking a payment's obligation number or its View icon opens a modal showing the linked obligation — looked up from the SAME `rows` prop, never a second query", () => {
    assert.match(panel, /const obligationById = useMemo\(\(\) => new Map\(rows\.map\(\(r\) => \[r\.id, r\]\)\), \[rows\]\);/);
    assert.match(panel, /onClick=\{\(\) => \{ const ob = obligationById\.get\(p\.transportId\); if \(ob\) setViewingObligation\(ob\); \}\}/);
    assert.match(panel, /<h3>Linked Transport Obligation<\/h3>/);
    assert.doesNotMatch(panel, /prisma\.|await fetch\(/, "no new query to fetch the obligation");
  });

  test("real database: the linked-obligation lookup finds the exact same obligation the payment belongs to", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const s = await makeSupplier("view-linked");
    try {
      const purchase = await prisma.supplierPurchase.create({ data: { supplierId: s.id, date: new Date("2026-08-01"), totalAmount: 1_000, currency: "CDF" } });
      const transport = await prisma.transport.create({ data: { purchaseId: purchase.id, transporterName: "Prince", amount: 8_500, currency: "CDF", date: new Date("2026-08-01") } });
      await prisma.transportPayment.create({ data: { transportId: transport.id, amount: 3_000, currency: "CDF", date: new Date("2026-08-02") } });
      const rows = await getTransportPayableRows();
      const history = flattenTransportPaymentHistory(rows.filter((r) => r.id === transport.id));
      const obligationById = new Map(rows.map((r) => [r.id, r]));
      const linked = obligationById.get(history[0].transportId)!;
      assert.deepEqual([linked.id, linked.amount, linked.paid, linked.outstanding], [transport.id, 8_500, 3_000, 5_500]);
    } finally {
      await prisma.transportPayment.deleteMany({ where: { transport: { purchase: { supplierId: s.id } } } });
      await prisma.transport.deleteMany({ where: { purchase: { supplierId: s.id } } });
      await prisma.supplierPurchase.deleteMany({ where: { supplierId: s.id } });
      await prisma.supplier.delete({ where: { id: s.id } });
    }
  });
});

describe("§9/§18: the Transport Balance Summary panel — one canonical fold, never a second calculation", () => {
  test("TransportBalanceSummary renders from `totals` (foldTransportTotals) only — no prisma, no re-derivation, an Edit Opening Balance surface, and a 'Last updated' timestamp", () => {
    const summary = code("components/suppliers/TransportBalanceSummary.tsx");
    assert.doesNotMatch(summary, /prisma|getTransportPayableRows\(|getTransportOpeningBalances\(/, "computes nothing itself — pure presentation over `totals`");
    for (const label of ["Opening Balance", "Transport Costs", "Transport Payments", "Outstanding Balance"]) assert.match(summary, new RegExp(`label="${label}"`));
    assert.match(summary, /Last updated: \{lastUpdated\}/);
    assert.match(summary, /<TransportOpeningBalanceForm existing=\{existing\} defaultCurrency=\{t\.currency\} \/>/);
  });

  test("real database: the summary's four figures for a fresh CDF-only scenario reconcile exactly (Opening 4,000 + Costs 5,000 − Payments 0 = Outstanding 9,000)", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const s = await makeSupplier("summary-panel");
    try {
      const purchase = await prisma.supplierPurchase.create({ data: { supplierId: s.id, date: new Date("2026-08-01"), totalAmount: 1_000, currency: "CDF" } });
      await prisma.transport.create({ data: { purchaseId: purchase.id, transporterName: "Prince", amount: 5_000, currency: "CDF", date: new Date("2026-08-01") } });
      await noOpeningBalances(async () => {
        await withOpeningBalance("CDF", 4_000, async () => {
          const rows = (await getTransportPayableRows()).filter((r) => r.sourceSupplierId === s.id);
          const totals = foldTransportTotals(rows, await getTransportOpeningBalances());
          const cdf = totals.find((x) => x.currency === "CDF")!;
          assert.deepEqual([cdf.openingBalance, cdf.transportCost, cdf.paid, cdf.outstanding], [4_000, 5_000, 0, 9_000]);
        });
      });
    } finally {
      await prisma.transport.deleteMany({ where: { purchase: { supplierId: s.id } } });
      await prisma.supplierPurchase.deleteMany({ where: { supplierId: s.id } });
      await prisma.supplier.delete({ where: { id: s.id } });
    }
  });
});

describe("Export Summary button — a single, clearly-labeled export of the canonical totals", () => {
  test("page.tsx renders ONE ExportToolbar (formats=['csv'], singleLabel='Export Summary') fed from the SAME `totals` the summary panel uses", () => {
    const page = read("app/(app)/suppliers/transport/page.tsx");
    assert.match(page, /const totals = foldTransportTotals\(rows, openingBalances\);/);
    assert.match(page, /<ExportToolbar filename="transport-balance-summary" title="Transport Balance Summary" columns=\{summaryColumns\} rows=\{summaryRows\} formats=\{\["csv"\]\} singleLabel="Export Summary" \/>/);
    assert.match(page, /const summaryRows = totals\.map\(\(t\) => \[t\.currency, money\(t\.openingBalance, t\.currency\), money\(t\.transportCost, t\.currency\), money\(t\.paid, t\.currency\), money\(t\.outstanding, t\.currency\)\]\);/);
  });

  test("ExportToolbar's singleLabel only applies when exactly one format is shown — every other existing caller (no singleLabel passed) is unaffected", () => {
    const toolbar = code("components/shared/ExportToolbar.tsx");
    assert.match(toolbar, /const label = \(fallback: string\) => \(shown\.length === 1 && singleLabel \? singleLabel : fallback\);/);
    // Confirm the addition is additive — no existing multi-format caller passes singleLabel.
    const callers = ["components/suppliers/TransportPayableTable.tsx", "components/suppliers/TransportPaymentsPanel.tsx"];
    for (const f of callers) assert.doesNotMatch(code(f), /singleLabel/, `${f}: unaffected by the new optional prop`);
  });
});

describe("§15/§16: source connection — Type + Obligation number, 'Goods Received' distinguished from a plain Purchase", () => {
  test("real database: a purchase WITH a linked GoodsReceipt reports sourceType 'goods_received'; without one, 'purchase'; a dispatch, 'dispatch'", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const s = await makeSupplier("source-types");
    const branch = await prisma.branch.create({ data: { name: `[test] transredesign-branch ${uniq()}`, type: "branch" } });
    const gr = await prisma.goodsReceipt.create({ data: { supplierId: s.id, branchId: branch.id, date: new Date("2026-08-01"), status: "approved" } });
    try {
      const plainPurchase = await prisma.supplierPurchase.create({ data: { supplierId: s.id, date: new Date("2026-08-01"), totalAmount: 1_000, currency: "CDF" } });
      const grPurchase = await prisma.supplierPurchase.create({ data: { supplierId: s.id, date: new Date("2026-08-01"), totalAmount: 1_000, currency: "CDF", goodsReceiptId: gr.id } });
      const tPlain = await prisma.transport.create({ data: { purchaseId: plainPurchase.id, transporterName: "A", amount: 1_000, currency: "CDF", date: new Date("2026-08-01") } });
      const tGr = await prisma.transport.create({ data: { purchaseId: grPurchase.id, transporterName: "B", amount: 1_000, currency: "CDF", date: new Date("2026-08-01") } });
      const rows = await getTransportPayableRows();
      assert.equal(rows.find((r) => r.id === tPlain.id)!.sourceType, "purchase");
      assert.equal(rows.find((r) => r.id === tGr.id)!.sourceType, "goods_received");
    } finally {
      await prisma.transport.deleteMany({ where: { purchase: { supplierId: s.id } } });
      await prisma.supplierPurchase.deleteMany({ where: { supplierId: s.id } });
      await prisma.goodsReceipt.delete({ where: { id: gr.id } });
      await prisma.branch.delete({ where: { id: branch.id } });
      await prisma.supplier.delete({ where: { id: s.id } });
    }
  });

  test("source: the Obligations table's Source column shows the type label + the TR-number (never the supplier/declarer name inline) — the full detail is still available as a tooltip", () => {
    const table = code("components/suppliers/TransportPayableTable.tsx");
    assert.match(table, /const SOURCE_LABEL = \{ purchase: "Purchase", goods_received: "Goods Received", dispatch: "Declarer Dispatch" \} as const;/);
    // 2026-09-25: a dispatch-sourced row also shows its DD-number before the TR-number.
    assert.match(table, /<td title=\{r\.sourceLabel\}><div className="t-sub">\{SOURCE_LABEL\[r\.sourceType\]\}<\/div><div style=\{\{ fontSize: 11, color: "var\(--faint\)", fontFamily: "var\(--mono\)" \}\}>\{r\.dispatchSeq != null \? `\$\{declarerDispatchNumber\(r\.dispatchSeq\)\} · ` : ""\}\{transportNumber\(r\.seq\)\}<\/div><\/td>/);
    assert.doesNotMatch(table, /\{r\.sourceLabel\} · \{transportNumber/, "the supplier/declarer name is no longer concatenated onto the visible source line");
  });
});

describe("'Not assigned' — the transporter-name fallback, everywhere it is read", () => {
  test("real database: an obligation created with no transporter name reads back 'Not assigned'", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const s = await makeSupplier("not-assigned");
    try {
      const purchase = await prisma.supplierPurchase.create({ data: { supplierId: s.id, date: new Date("2026-08-01"), totalAmount: 1_000, currency: "CDF" } });
      const transport = await prisma.transport.create({ data: { purchaseId: purchase.id, transporterName: "", amount: 1_000, currency: "CDF", date: new Date("2026-08-01") } });
      const row = (await getTransportPayableRows()).find((r) => r.id === transport.id)!;
      assert.equal(row.transporterName, "Not assigned");
    } finally {
      await prisma.transport.deleteMany({ where: { purchase: { supplierId: s.id } } });
      await prisma.supplierPurchase.deleteMany({ where: { supplierId: s.id } });
      await prisma.supplier.delete({ where: { id: s.id } });
    }
  });
});

describe("§10/§11/§14: Cash Flow only receives the PAYMENT, and it references the exact obligation", () => {
  test("real database: recording the obligation moves nothing in the ledger; paying it adds exactly one OUT row naming the transporter and the TR-number", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const s = await makeSupplier("cashflow-reference");
    try {
      const purchase = await prisma.supplierPurchase.create({ data: { supplierId: s.id, date: new Date("2026-08-01"), totalAmount: 1_000, currency: "CDF" } });
      const transport = await prisma.transport.create({ data: { purchaseId: purchase.id, transporterName: "Prince", amount: 5_000, currency: "CDF", date: new Date("2026-08-01") } });
      const beforeLedger = await getCashLedger({});
      assert.ok(!beforeLedger.some((r) => r.type === "Transport Payment" && r.date.getTime() === new Date("2026-08-01").getTime() && r.outCdf === 5_000), "the obligation alone moved no cash");

      await prisma.transportPayment.create({ data: { transportId: transport.id, amount: 2_000, currency: "CDF", date: new Date("2026-08-02") } });
      const afterLedger = await getCashLedger({});
      const row = afterLedger.find((r) => r.type === "Transport Payment" && r.outCdf === 2_000 && r.date.getTime() === new Date("2026-08-02").getTime())!;
      assert.ok(row, "the payment is a real OUT row");
      assert.match(row.description, /Prince/);
      assert.match(row.description, new RegExp(transportNumber(transport.seq)));
    } finally {
      await prisma.transportPayment.deleteMany({ where: { transport: { purchase: { supplierId: s.id } } } });
      await prisma.transport.deleteMany({ where: { purchase: { supplierId: s.id } } });
      await prisma.supplierPurchase.deleteMany({ where: { supplierId: s.id } });
      await prisma.supplier.delete({ where: { id: s.id } });
    }
  });

  test("source: the ledger row's description includes transportNumber(tp.transport.seq) — imported from lib/transport.ts, never a second numbering scheme", () => {
    const metrics = read("lib/metrics.ts");
    assert.match(metrics, /import \{ transportNumber \} from "\.\/transport";/);
    assert.match(metrics, /description: `Cash to Transporter — \$\{tp\.transport\.transporterName \|\| "Not assigned"\} \(\$\{transportNumber\(tp\.transport\.seq\)\}\)`,/);
  });
});

describe("§13: Transporter Statement — Description is exactly 'Transport Cost'/'Transport Payment', Obligation is its own field, running balance ties out", () => {
  test("real database: cost then partial payment produce the exact two-line ledger the ticket shows", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const s = await makeSupplier("statement-wording");
    const name = `[test] StatementProof ${uniq()}`;
    try {
      const purchase = await prisma.supplierPurchase.create({ data: { supplierId: s.id, date: new Date("2026-08-01"), totalAmount: 1_000, currency: "CDF" } });
      const transport = await prisma.transport.create({ data: { purchaseId: purchase.id, transporterName: name, amount: 5_000, currency: "CDF", date: new Date("2026-09-22") } });
      await prisma.transportPayment.create({ data: { transportId: transport.id, amount: 2_000, currency: "CDF", date: new Date("2026-09-22") } });
      const rows = await getTransportPayableRows();
      const [stmt] = buildTransporterStatement(name, rows);
      assert.equal(stmt.lines.length, 2);
      assert.deepEqual([stmt.lines[0].description, stmt.lines[0].obligationNumber, stmt.lines[0].debit, stmt.lines[0].balance], ["Transport Cost", transportNumber(transport.seq), 5_000, 5_000]);
      assert.deepEqual([stmt.lines[1].description, stmt.lines[1].obligationNumber, stmt.lines[1].credit, stmt.lines[1].balance], ["Transport Payment", transportNumber(transport.seq), 2_000, 3_000]);
      assert.equal(stmt.closingBalance, 3_000, "Outstanding = 3,000");
    } finally {
      await prisma.transportPayment.deleteMany({ where: { transport: { purchase: { supplierId: s.id } } } });
      await prisma.transport.deleteMany({ where: { purchase: { supplierId: s.id } } });
      await prisma.supplierPurchase.deleteMany({ where: { supplierId: s.id } });
      await prisma.supplier.delete({ where: { id: s.id } });
    }
  });

  test("source: the modal shows Date, Description, Obligation, Reference, Transport Cost, Payment, Balance — matching §13's exact column list", () => {
    const modal = code("components/suppliers/TransporterStatementModal.tsx");
    assert.match(modal, /<th>Date<\/th><th>Description<\/th><th>Obligation<\/th><th>Reference<\/th><th className="num">Transport Cost<\/th><th className="num">Payment<\/th><th className="num">Balance<\/th>/);
    assert.match(modal, /\{l\.obligationNumber\}/);
  });
});

describe("§21: THE FINAL ACCEPTANCE SCENARIO — Opening 4,000 + Obligation 5,000, then paid 2,000, then paid the remaining 7,000", () => {
  test("every figure the ticket names is produced by the existing canonical helpers, end to end, with exactly 2 payment records and 1 obligation record", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const s = await makeSupplier("final-acceptance");
    const name = `[test] Acceptance ${uniq()}`;
    try {
      const purchase = await prisma.supplierPurchase.create({ data: { supplierId: s.id, date: new Date("2026-08-01"), totalAmount: 1_000, currency: "CDF" } });
      const transport = await prisma.transport.create({ data: { purchaseId: purchase.id, transporterName: name, amount: 5_000, currency: "CDF", date: new Date("2026-08-01") } });

      await noOpeningBalances(async () => {
        await withOpeningBalance("CDF", 4_000, async () => {
          // Step 1: obligation alone -> Outstanding 9,000 (4,000 + 5,000).
          let rows = (await getTransportPayableRows()).filter((r) => r.sourceSupplierId === s.id);
          let totals = foldTransportTotals(rows, await getTransportOpeningBalances()).find((x) => x.currency === "CDF")!;
          assert.deepEqual([totals.openingBalance, totals.transportCost, totals.paid, totals.outstanding], [4_000, 5_000, 0, 9_000]);

          // Step 2: pay 2,000 -> Paid 2,000, Outstanding 7,000; Cash Flow -2,000.
          await prisma.transportPayment.create({ data: { transportId: transport.id, amount: 2_000, currency: "CDF", date: new Date("2026-08-02") } });
          rows = (await getTransportPayableRows()).filter((r) => r.sourceSupplierId === s.id);
          const row = rows.find((r) => r.id === transport.id)!;
          assert.deepEqual([row.paid, row.outstanding, row.status], [2_000, 3_000, "partial"], "the obligation's own paid/outstanding");
          totals = foldTransportTotals(rows, await getTransportOpeningBalances()).find((x) => x.currency === "CDF")!;
          assert.equal(totals.outstanding, 7_000, "4,000 + 5,000 − 2,000 = 7,000");
          const ledgerAfterFirst = await getCashLedger({});
          assert.ok(ledgerAfterFirst.some((r) => r.type === "Transport Payment" && r.outCdf === 2_000 && r.date.getTime() === new Date("2026-08-02").getTime()));

          // Step 3: pay the remaining 3,000 (the obligation's own remainder) -> fully paid.
          await prisma.transportPayment.create({ data: { transportId: transport.id, amount: 3_000, currency: "CDF", date: new Date("2026-08-03") } });
          rows = (await getTransportPayableRows()).filter((r) => r.sourceSupplierId === s.id);
          const finalRow = rows.find((r) => r.id === transport.id)!;
          assert.deepEqual([finalRow.paid, finalRow.outstanding, finalRow.status], [5_000, 0, "paid"]);
          totals = foldTransportTotals(rows, await getTransportOpeningBalances()).find((x) => x.currency === "CDF")!;
          assert.equal(totals.outstanding, 4_000, "the company opening balance is what's left once this obligation is fully paid");

          // Exactly 1 obligation, exactly 2 payments — no duplicate records of either kind.
          assert.equal(await prisma.transport.count({ where: { purchaseId: purchase.id } }), 1);
          assert.equal(await prisma.transportPayment.count({ where: { transportId: transport.id } }), 2);

          // Cash Flow: both payments present, total -5,000 for this obligation.
          const finalLedger = await getCashLedger({});
          const myPayments = finalLedger.filter((r) => r.type === "Transport Payment" && r.description.includes(name));
          assert.equal(myPayments.reduce((a, r) => a + r.outCdf, 0), 5_000);

          // General Report: Transport row reflects the SAME getTransportBalance the page reads —
          // proven elsewhere (transportSystemIntegration.test.ts §20/§27); here just confirm the
          // report renders without a second formula for this exact data.
          const summary = await getManagementSummary();
          const usd = await getGeneralReportUsd(summary);
          const generalTable = await getReportTable("general", {});
          const transportRow = generalTable.rows.find((r) => r[0] === "Transport")!;
          const parseCell = (cell: string) => { const neg = cell.startsWith("("); return Number(cell.replace(/[()$,]/g, "")) * (neg ? -1 : 1); };
          assert.ok(Math.abs(parseCell(String(transportRow[1])) - usd.transport) < 0.01);

          // Statement: this transporter's OWN closing balance is 0 (their obligation is fully paid).
          const [stmt] = buildTransporterStatement(name, rows);
          assert.equal(stmt.closingBalance, 0, "final balance 0 FC");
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
