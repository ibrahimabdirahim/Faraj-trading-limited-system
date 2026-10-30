// READ-ONLY transport ledger audit (2026-10-30). Only SELECTs — never writes, never repairs. Run against whichever DATABASE_URL is set (say which one
// when quoting). It complements scripts/reconcile-transport-history.ts (T1–T10) with the payment↔obligation relationship checks:
//   L1 a source with MORE THAN ONE line-allocated Transport (an obligation counted twice)
//   L2 a payment whose currency differs from its obligation's
//   L3 an obligation whose APPROVED payments exceed its amount (negative outstanding)
//   L4 an APPROVED payment on an obligation whose source dispatch is not approved (counts nowhere, yet cash left)
//   L5 possible duplicate payments: same obligation + amount + date + method + reference, more than one row
//   L6 Other (driver) payments whose stored split does not add up (applied + excess ≠ amount for approved; non-zero for pending)
//   L7 a driver's outstanding recomputed independently (Σ approved-dispatch obligations − Σ approved payments − Σ Other payments (full) + opening) vs the app's fold
//   L8 obligations on an approved dispatch with no driver, or whose payments sit on an unlinked source (listed as "needs a human", never attributed)
//   I1 (INFORMATIONAL, not a defect) every driver/currency whose NET balance is negative = a legitimate driver credit (overpaid) under the 2026-10-30 net rule
//   I2 (INFORMATIONAL) release impact: for every driver/currency with approved "Other" payments, the balance under the OLD rule (excess added back as "owed to
//      the driver") vs the NEW net rule, and the difference — the exact figures to review before deploying
// Findings are printed in two blocks: DISCREPANCIES (L-codes: need a decision/investigation) and INFORMATIONAL (I-codes: expected under the new rule).
// STRICTLY READ-ONLY: only prisma.*.findMany / the existing read helpers are called — no create/update/delete/upsert/approve, no raw writes. Safe to run on
// production in the Render Shell (say which database DATABASE_URL points at when quoting the output). Add --json for machine-readable output.
// RUN IT AFTER the net-balance code is deployed (it compares the independent figures with the app's own fold; on older code L7 would flag every driver
// with Other payments, which the script detects and reports instead of printing false discrepancies). Needs only DATABASE_URL (already set in the Render
// Shell), the migrations that deploy already applies (no schema change, nothing to repair), and tsx (present in the Render Shell).
// Usage (Render Shell):  npx tsx scripts/reconcile-transport-ledger.ts [--json]
import { prisma } from "../lib/db";
import { getTransportPayableRows, foldTransportByDriver, applyDriverOpeningBalance, getDriverOtherPayments, foldDriverOtherPayments } from "../lib/transport";

const near = (a: number, b: number) => Math.abs(a - b) < 0.005;
async function main() {
  (process.argv.includes("--json") ? console.error : console.log)("Database:", (process.env.DATABASE_URL ?? "").replace(/:\/\/[^@]*@/, "://***@"));
  const findings: string[] = [], info: string[] = [];
  const f = (code: string, msg: string) => findings.push(`[${code}] ${msg}`);
  const i = (code: string, msg: string) => info.push(`[${code}] ${msg}`);
  const transports = await prisma.transport.findMany({ include: { payments: true, dispatch: { select: { id: true, seq: true, status: true, driverId: true } } } });

  const bySource = new Map<string, number>();
  for (const t of transports) if (t.lineAllocated) { const k = t.dispatchId ?? t.purchaseId; if (k) bySource.set(k, (bySource.get(k) ?? 0) + 1); }
  for (const [k, c] of bySource) if (c > 1) f("L1", `source ${k} has ${c} line-allocated obligations`);

  for (const t of transports) {
    const label = `TR seq ${t.seq} (${t.id})`;
    for (const p of t.payments) if (p.currency !== t.currency) f("L2", `${label}: payment ${p.id} is ${p.currency}, obligation ${t.currency}`);
    const approved = t.payments.filter((p) => p.status === "approved").reduce((a, p) => a + p.amount, 0);
    if (approved > t.amount + 0.005) f("L3", `${label}: approved payments ${approved} > amount ${t.amount} ${t.currency}`);
    if (t.dispatch && t.dispatch.status !== "approved" && t.payments.some((p) => p.status === "approved")) f("L4", `${label}: approved payment(s) on a ${t.dispatch.status} dispatch (DD seq ${t.dispatch.seq})`);
    const seen = new Map<string, number>();
    for (const p of t.payments) { const k = [p.amount, p.date.toISOString(), p.method, p.referenceNumber].join("|"); seen.set(k, (seen.get(k) ?? 0) + 1); }
    for (const [k, c] of seen) if (c > 1) f("L5", `${label}: ${c} payments identical on amount/date/method/reference (${k}) — confirm they are not a double entry`);
    if (!t.dispatchId && !t.purchaseId && t.payments.length) f("L8", `${label}: unlinked source with ${t.payments.length} payment(s) — not attributable to any driver`);
    if (t.dispatch && t.dispatch.status === "approved" && !t.dispatch.driverId) f("L8", `${label}: approved dispatch DD seq ${t.dispatch.seq} has no driver — outstanding sits under "Not assigned"`);
  }

  const others = await prisma.driverPayment.findMany();
  for (const p of others) {
    if (p.status === "approved" && !near(p.appliedToOutstanding + p.excessOwed, p.amount)) f("L6", `DriverPayment ${p.id}: applied ${p.appliedToOutstanding} + excess ${p.excessOwed} ≠ amount ${p.amount}`);
    if (p.status !== "approved" && (p.appliedToOutstanding !== 0 || p.excessOwed !== 0)) f("L6", `DriverPayment ${p.id}: pending but carries a split`);
  }

  const rows = await getTransportPayableRows();
  const otherFold = foldDriverOtherPayments(await getDriverOtherPayments());
  const drivers = await prisma.driver.findMany({ include: { openingBalance: true } });
  const jsonRows: unknown[] = [];
  let staleCode = false;
  for (const d of drivers) {
    for (const currency of ["CDF", "USD"] as const) {
      const mine = transports.filter((t) => t.currency === currency && t.dispatch?.driverId === d.id && t.dispatch.status === "approved");
      const o = otherFold.filter((x) => x.driverId === d.id && x.currency === currency);
      const applied = o.reduce((a, x) => a + x.applied, 0), excess = o.reduce((a, x) => a + x.excess, 0);
      const opening = (currency === "CDF" ? d.openingBalance?.amountCdf : d.openingBalance?.amountUsd) ?? 0;
      const obligationNet = mine.reduce((a, t) => a + t.amount - t.payments.filter((p) => p.status === "approved").reduce((b, p) => b + p.amount, 0), 0);
      const expected = opening + obligationNet - applied - excess; // NEW: true net balance (the whole Other payment is subtracted)
      const fold = applyDriverOpeningBalance(foldTransportByDriver(rows).filter((t) => t.driverId === d.id), d.openingBalance ? { amountCdf: d.openingBalance.amountCdf, amountUsd: d.openingBalance.amountUsd } : null, { id: d.id, name: d.name, driverNo: d.driverNo }, otherFold).find((t) => t.currency === currency);
      const app = fold?.outstanding ?? 0;
      if (fold && !("otherBeyondOwed" in fold)) { if (!staleCode) f("L0", "the deployed code predates the net-balance rule (no otherBeyondOwed) — L7 skipped; deploy first, then re-run"); staleCode = true; }
      else if (!near(expected, app)) f("L7", `driver ${d.name} (${d.id}) ${currency}: independent ${expected} vs app ${app}`);
      if (expected < -0.005) i("I1", `driver ${d.name} (${d.id}) ${currency}: ${expected} — driver credit (overpaid); legitimate under the net rule`);
      if (applied + excess > 0) {
        const oldOutstanding = opening + obligationNet - applied; // OLD: only the applied part was subtracted…
        i("I2", `driver ${d.name} (${d.id}) ${currency}: OLD outstanding ${oldOutstanding}${excess > 0 ? ` + owed-to-driver ${excess}` : ""} → NEW ${expected} (difference ${expected - oldOutstanding}; reason: Other payments ${applied + excess} now subtracted in full, ${excess} beyond what was owed)`);
      }
      jsonRows.push({ driverId: d.id, driver: d.name, currency, opening, obligationNet, otherApplied: applied, otherBeyondOwed: excess, newNet: expected, oldOutstanding: opening + obligationNet - applied, oldOwedToDriver: excess });
    }
  }
  if (process.argv.includes("--json")) { console.log(JSON.stringify({ discrepancies: findings, informational: info, drivers: jsonRows }, null, 2)); return; }
  console.log(`obligations ${transports.length} · payments ${transports.reduce((a, t) => a + t.payments.length, 0)} · other driver payments ${others.length} · drivers ${drivers.length}`);
  console.log(`\nDISCREPANCIES (${findings.length}) — need a decision / investigation`);
  console.log(findings.length ? findings.join("\n") : "  none");
  console.log(`\nINFORMATIONAL (${info.length}) — expected under the 2026-10-30 net-balance rule, not defects`);
  console.log(info.length ? info.join("\n") : "  none");
}

main().then(() => process.exit(0)).catch((e: unknown) => {
  const msg = e instanceof Error ? e.message : String(e);
  console.error(/P2021|P2022|does not exist/.test(msg)
    ? `Cannot read the transport tables — a column/table is missing, so migrations are not fully applied on this database. Nothing was changed. (${msg.split("\n").pop()})`
    : `Reconciliation failed (read-only, nothing was changed): ${msg}`);
  process.exit(1);
});
