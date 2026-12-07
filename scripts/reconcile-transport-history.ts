// READ-ONLY historical-data compatibility audit for the 2026-09-25/26 transport, driver, purchase
// and dispatch changes. This script only ever SELECTs — it never writes, in any mode — and it is
// idempotent: run it as often as you like, before and after a deployment, against whichever
// database DATABASE_URL points at (say which one you ran it against when you quote it).
//
// What it checks, and which recent rule each check protects:
//   T1  every Purchase / Declarer Dispatch has at most ONE line-allocated Transport, and its amount
//       equals the sum of its lines' stored transportCost (syncLineTransport contract, 2026-09-21)
//   T2  lines that carry transport but whose source has NO obligation at all (a real historical gap
//       the Transport Transactions table cannot show — reported, never auto-created)
//   T3  Transport rows with no source: a LINE-ALLOCATED one is an error (its lines are deleted with
//       the source, so it can only exist through a bug); a STANDALONE one is a warning — the
//       expected result of hard-deleting a voided purchase / pending dispatch (Transport.purchaseId/
//       dispatchId are onDelete: SetNull so the obligation and its payments survive as history) —
//       shown in the app as "Unlinked (source deleted)", listed here for review, never touched
//   T4  no obligation is overpaid (Σpayments ≤ amount — transportPaymentAmountError rule)
//   T5  driver attribution of dispatch transports: snapshot / live / "Not assigned" counts
//       (dispatchDriverSnapshot, 2026-09-25 audit) — "Not assigned" here is expected history, not a defect
//   T6  per-unit reconstruction is lossless for EVERY stored line amount (lineTransportPerUnit ↔
//       lineTransportFromPerUnit, 2026-09-25) — re-saving an untouched line stores the same amount
//   T7  Drivers / DriverOpeningBalance: counts, and that every driver's Outstanding folds exactly
//       (applyDriverOpeningBalance = opening + cost − paid, per currency)
//   T8  company Transport totals: foldTransportTotals equals a raw re-sum of the rows, and the Cash
//       Flow ledger carries exactly one "Transport Payment" entry per TransportPayment row
//   T9  Central Stock valuation rows satisfy stockValue = available × unitCost; Declarer Stock rows
//       satisfy stockValue = quantity × unitCost (unchanged rules the Products page now surfaces)
//   T10 immutable snapshots (GeneratedReport, SavedStatement) are counted, never touched
//
// Usage:  npx tsx scripts/reconcile-transport-history.ts          (summary + every finding)
//         npx tsx scripts/reconcile-transport-history.ts --json   (machine-readable)
import { prisma } from "../lib/db";
import { getTransportPayableRows, foldTransportTotals, getTransportOpeningBalances, foldTransportByDriver, applyDriverOpeningBalance, dispatchDriverSnapshot, getDriverOtherPayments, foldDriverOtherPayments, isApprovedTransportPayment } from "../lib/transport";
import { lineTransportFromPerUnit, lineTransportPerUnit } from "../lib/lineTransport";
import { getDrivers } from "../lib/drivers";
import { getCentralBranch, getWarehouseStockRowsForWarehouses } from "../lib/distribution";
import { getDeclarerStockRows } from "../lib/declarers";
import { getCashLedger } from "../lib/metrics";

const round2 = (n: number) => Math.round(n * 100) / 100;
const near = (a: number, b: number) => Math.abs(a - b) < 0.005;

export type Finding = { check: string; severity: "info" | "warn" | "error"; detail: string };
export type ReconcileResult = { database: string; counts: Record<string, number>; findings: Finding[]; ok: boolean };

export async function reconcileTransportHistory(): Promise<ReconcileResult> {
  const findings: Finding[] = [];
  const counts: Record<string, number> = {};
  const note = (check: string, severity: Finding["severity"], detail: string) => findings.push({ check, severity, detail });

  const [transports, purchaseLines, dispatchLines, dispatches, drivers, openings, payments, otherPaymentCount, branchTransport, branchDriver] = await Promise.all([
    prisma.transport.findMany({ select: { id: true, seq: true, purchaseId: true, dispatchId: true, lineAllocated: true, amount: true, currency: true, transporterName: true, dispatch: { select: { status: true } }, payments: { select: { amount: true, status: true } } } }),
    prisma.supplierPurchaseLine.findMany({ select: { purchaseId: true, quantity: true, transportCost: true, purchase: { select: { voidedAt: true } } } }),
    prisma.declarerDispatchLine.findMany({ select: { dispatchId: true, quantity: true, transportCost: true } }),
    prisma.declarerDispatch.findMany({ select: { id: true, driverId: true, driverName: true, driverNo: true, driver: { select: { id: true, name: true, driverNo: true } } } }),
    prisma.driver.findMany({ select: { id: true, name: true, driverNo: true } }),
    prisma.driverOpeningBalance.findMany(),
    prisma.transportPayment.count({ where: { status: "approved" } }),
    prisma.driverPayment.count({ where: { status: "approved" } }), // "Other" driver payments sit in the same Cash Flow entry type
    // Paid with a branch's money (2026-12-07): moves no company cash, so it has no Cash Flow entry.
    prisma.transportPayment.count({ where: { status: "approved", affectsBranchBalance: true } }),
    prisma.driverPayment.count({ where: { status: "approved", affectsBranchBalance: true } }),
  ]);
  counts.transports = transports.length; counts.transportPayments = payments; counts.otherDriverPayments = otherPaymentCount; counts.branchPaidTransportPayments = branchTransport + branchDriver;
  counts.purchaseLines = purchaseLines.length; counts.dispatchLines = dispatchLines.length;
  counts.dispatches = dispatches.length; counts.drivers = drivers.length; counts.driverOpeningBalances = openings.length;

  // T1 / T2 — one line-allocated obligation per source, equal to the lines' sum.
  const sumBy = <K extends string>(rows: { key: K | null; amount: number }[]) => {
    const m = new Map<string, number>();
    for (const r of rows) if (r.key) m.set(r.key, (m.get(r.key) ?? 0) + r.amount);
    return m;
  };
  const purchaseLineSum = sumBy(purchaseLines.filter((l) => !l.purchase.voidedAt).map((l) => ({ key: l.purchaseId, amount: l.transportCost })));
  const dispatchLineSum = sumBy(dispatchLines.map((l) => ({ key: l.dispatchId, amount: l.transportCost })));
  const allocatedBy = new Map<string, typeof transports>();
  for (const t of transports) {
    if (!t.lineAllocated) continue;
    const key = t.purchaseId ? `purchase:${t.purchaseId}` : t.dispatchId ? `dispatch:${t.dispatchId}` : "none";
    allocatedBy.set(key, [...(allocatedBy.get(key) ?? []), t]);
  }
  let t1Mismatch = 0;
  for (const [key, rows] of allocatedBy) {
    if (rows.length > 1) { t1Mismatch++; note("T1", "error", `${key} has ${rows.length} line-allocated Transport rows (expected at most 1)`); continue; }
    const [kind, id] = key.split(":");
    const expected = round2((kind === "purchase" ? purchaseLineSum : dispatchLineSum).get(id) ?? 0);
    if (!near(rows[0].amount, expected)) { t1Mismatch++; note("T1", "error", `${key}: obligation ${rows[0].amount} ${rows[0].currency} ≠ Σ line transport ${expected}`); }
  }
  counts.t1Mismatches = t1Mismatch;
  let t2Missing = 0;
  for (const [id, sum] of purchaseLineSum) if (sum > 0 && !allocatedBy.has(`purchase:${id}`)) { t2Missing++; note("T2", "warn", `purchase ${id}: lines carry ${round2(sum)} transport but no line-allocated Transport obligation exists`); }
  for (const [id, sum] of dispatchLineSum) if (sum > 0 && !allocatedBy.has(`dispatch:${id}`)) { t2Missing++; note("T2", "warn", `dispatch ${id}: lines carry ${round2(sum)} transport but no line-allocated Transport obligation exists`); }
  counts.t2MissingObligations = t2Missing;

  // T3 / T4
  const orphans = transports.filter((t) => !t.purchaseId && !t.dispatchId);
  counts.t3UnlinkedStandalone = orphans.filter((t) => !t.lineAllocated).length;
  counts.t3UnlinkedLineAllocated = orphans.filter((t) => t.lineAllocated).length;
  for (const t of orphans) {
    const paid = t.payments.filter(isApprovedTransportPayment).reduce((a, p) => a + p.amount, 0); // approved only; a pending payment has paid nothing
    if (t.lineAllocated) note("T3", "error", `TR-${1000 + t.seq} (${t.id}) is line-allocated but has no source — impossible through the app; investigate`);
    else note("T3", "warn", `TR-${1000 + t.seq} (${t.id}): standalone obligation ${t.amount} ${t.currency}, paid ${paid}, outstanding ${round2(t.amount - paid)} — source deleted after it was recorded (SetNull); shown as "Unlinked (source deleted)"; review, never auto-corrected`);
  }
  let overpaid = 0;
  for (const t of transports) { const paid = t.payments.reduce((a, p) => a + p.amount, 0); if (paid > t.amount + 1e-6) { overpaid++; note("T4", "error", `TR-${1000 + t.seq}: paid ${paid} > amount ${t.amount}`); } }
  counts.t4Overpaid = overpaid;

  // T5 — driver attribution of dispatch-sourced transports.
  const dispatchById = new Map(dispatches.map((d) => [d.id, d]));
  let viaSnapshot = 0, viaLiveOnly = 0, notAssigned = 0, freeText = 0;
  for (const t of transports) {
    if (t.purchaseId) { if (!t.transporterName.trim()) notAssigned++; else freeText++; continue; }
    const d = t.dispatchId ? dispatchById.get(t.dispatchId) : null;
    const snap = dispatchDriverSnapshot(d ? { driverName: d.driverName, driverNo: d.driverNo, driver: d.driver } : null);
    if (snap.driverName && d?.driverName.trim()) viaSnapshot++;
    else if (snap.driverName) viaLiveOnly++;
    else if (t.transporterName.trim()) freeText++;
    else notAssigned++;
  }
  counts.t5DriverViaSnapshot = viaSnapshot; counts.t5DriverViaLiveRowOnly = viaLiveOnly; counts.t5FreeTextTransporter = freeText; counts.t5NotAssigned = notAssigned;
  if (viaLiveOnly) note("T5", "info", `${viaLiveOnly} dispatch transport(s) resolve a driver only through the live Driver row (empty snapshot) — pre-snapshot history, displayed via the documented fallback`);
  if (notAssigned) note("T5", "info", `${notAssigned} transport(s) show "Not assigned" — no driver on the dispatch / no transporter on the purchase; expected history, not a defect`);

  // T6 — per-unit reconstruction is lossless.
  let lossy = 0;
  for (const l of [...purchaseLines, ...dispatchLines]) {
    if (!(l.transportCost > 0) || !(l.quantity > 0)) continue;
    if (!near(lineTransportFromPerUnit(l.quantity, lineTransportPerUnit(l.transportCost, l.quantity)), round2(l.transportCost))) { lossy++; note("T6", "error", `line amount ${l.transportCost} on qty ${l.quantity} does not round-trip through per-unit`); }
  }
  counts.t6LossyPerUnitLines = lossy;

  // T7 — driver outstanding folds exactly.
  const rows = await getTransportPayableRows();
  const byDriver = foldTransportByDriver(rows);
  const otherAmounts = foldDriverOtherPayments(await getDriverOtherPayments()); // approved "Other" driver payments (2026-10-29)
  const openingByDriver = new Map(openings.map((o) => [o.driverId, o]));
  let t7Mismatch = 0;
  for (const d of drivers) {
    const folded = applyDriverOpeningBalance(byDriver.filter((t) => t.driverId === d.id), openingByDriver.get(d.id) ?? null, d, otherAmounts);
    for (const f of folded) if (!near(f.outstanding, f.openingBalance + f.transportCost - f.paid - f.otherApplied - f.otherBeyondOwed)) { t7Mismatch++; note("T7", "error", `${d.name} ${f.currency}: outstanding ${f.outstanding} ≠ ${f.openingBalance} + ${f.transportCost} − ${f.paid}`); }
  }
  const listed = await getDrivers({ withTransport: true });
  for (const d of listed) for (const t of d.transport) {
    const f = applyDriverOpeningBalance(byDriver.filter((x) => x.driverId === d.id), openingByDriver.get(d.id) ?? null, d, otherAmounts).find((x) => x.currency === t.currency);
    if (!f || !near(f.outstanding, t.outstanding)) { t7Mismatch++; note("T7", "error", `${d.name} ${t.currency}: Drivers List outstanding ${t.outstanding} ≠ fold ${f?.outstanding}`); }
  }
  counts.t7DriverFoldMismatches = t7Mismatch;
  counts.driversWithOpeningBalance = drivers.filter((d) => openingByDriver.has(d.id)).length;

  // T8 — company totals and Cash Flow.
  const totals = foldTransportTotals(rows, await getTransportOpeningBalances(), otherAmounts);
  let t8Mismatch = 0;
  for (const cur of ["CDF", "USD"] as const) {
    // a pending dispatch's transport is not an obligation yet (APPROVED_SOURCE_WHERE, lib/transport.ts)
    const raw = transports.filter((t) => t.currency === cur && (!t.dispatch || t.dispatch.status === "approved"));
    const rawCost = raw.reduce((a, t) => a + t.amount, 0), rawPaid = raw.reduce((a, t) => a + t.payments.filter(isApprovedTransportPayment).reduce((x, p) => x + p.amount, 0), 0);
    const t = totals.find((x) => x.currency === cur);
    if ((raw.length > 0 || t) && (!t || !near(t.transportCost, rawCost) || !near(t.paid, rawPaid))) { t8Mismatch++; note("T8", "error", `${cur}: foldTransportTotals cost/paid ${t?.transportCost}/${t?.paid} ≠ raw ${rawCost}/${rawPaid}`); }
  }
  const ledgerTransportPayments = (await getCashLedger({})).filter((e) => e.type === "Transport Payment").length;
  counts.t8CashFlowTransportPaymentEntries = ledgerTransportPayments;
  if (ledgerTransportPayments !== payments + otherPaymentCount - branchTransport - branchDriver) { t8Mismatch++; note("T8", "error", `Cash Flow has ${ledgerTransportPayments} Transport Payment entries but ${payments} TransportPayment + ${otherPaymentCount} DriverPayment rows exist (${branchTransport + branchDriver} of them branch-paid)`); }
  counts.t8TotalsMismatches = t8Mismatch;

  // T9 — valuation identities.
  const central = await getCentralBranch();
  let t9Mismatch = 0;
  if (central) {
    const stock = (await getWarehouseStockRowsForWarehouses([central.id])).get(central.id) ?? [];
    counts.centralStockProducts = stock.length;
    for (const r of stock) if (!near(r.stockValue, r.available * r.unitCost)) { t9Mismatch++; note("T9", "error", `${r.productName}: stockValue ${r.stockValue} ≠ ${r.available} × ${r.unitCost}`); }
  } else note("T9", "warn", "no Central Branch configured — Central Stock valuation not checked");
  const declarers = await prisma.declarer.findMany({ select: { id: true, name: true } });
  let declarerRows = 0;
  for (const d of declarers) for (const r of await getDeclarerStockRows(d.id)) { declarerRows++; if (!near(r.stockValue, r.quantity * r.unitCost)) { t9Mismatch++; note("T9", "error", `${d.name} / ${r.productName}: declarer stockValue ${r.stockValue} ≠ ${r.quantity} × ${r.unitCost}`); } }
  counts.declarerStockRows = declarerRows; counts.t9ValuationMismatches = t9Mismatch;

  // T10 — snapshots counted, untouched.
  counts.generatedReports = await prisma.generatedReport.count(); counts.savedStatements = await prisma.savedStatement.count();

  const url = process.env.DATABASE_URL ?? "";
  return { database: url.replace(/:[^:@]*@/, ":***@"), counts, findings, ok: !findings.some((f) => f.severity === "error") };
}

if (require.main === module) {
  reconcileTransportHistory()
    .then((r) => {
      if (process.argv.includes("--json")) { console.log(JSON.stringify(r, null, 2)); return; }
      console.log(`Database: ${r.database}\n`);
      for (const [k, v] of Object.entries(r.counts)) console.log(`${k.padEnd(40)} ${v}`);
      console.log("");
      for (const f of r.findings) console.log(`[${f.severity.toUpperCase()}] ${f.check}: ${f.detail}`);
      console.log(`\n${r.ok ? "OK — no error-level findings" : "ERRORS FOUND"} (${r.findings.length} finding(s))`);
    })
    .catch((err) => { console.error(err); process.exitCode = 1; })
    .finally(() => prisma.$disconnect());
}
