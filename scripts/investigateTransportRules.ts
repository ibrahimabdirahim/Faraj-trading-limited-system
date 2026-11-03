// READ-ONLY investigation (transport business rules). Only SELECTs. Usage (Render Shell): npx tsx scripts/investigateTransportRules.ts
import { prisma } from "../lib/db";
import { fmtDateInput } from "../lib/format";
import { getTransportPayableRows, getTransportBalance, getTransportOpeningBalances, foldDriverOtherPayments, getDriverOtherPayments } from "../lib/transport";
const f = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });
const d = (x: Date) => fmtDateInput(x);
const ts = (x: Date | null) => (x ? x.toISOString() : "-");
const hr = (t: string) => console.log(`\n${"=".repeat(8)} ${t}`);
(async () => {
  console.log("DB:", (process.env.DATABASE_URL ?? "").replace(/\/\/[^@]*@/, "//***@"));

  hr("B1  Driver opening balances vs company opening balance vs company payable");
  const [companyOpen, driverOpen, rows, otherFold, balance] = await Promise.all([
    getTransportOpeningBalances(),
    prisma.driverOpeningBalance.findMany({ include: { driver: { select: { name: true } }, createdBy: { select: { name: true } }, updatedBy: { select: { name: true } } } }),
    getTransportPayableRows(), getDriverOtherPayments().then(foldDriverOtherPayments), getTransportBalance(),
  ]);
  console.log("Company-wide Transport Opening Balances:"); for (const o of companyOpen) console.log(`   ${o.currency} ${f(o.amount)} effective ${o.effectiveDate} notes: ${o.notes || "-"}`);
  console.log(`Driver opening balances (${driverOpen.length}):`);
  for (const o of driverOpen) console.log(`   ${o.driver.name}: CDF ${f(o.amountCdf)} USD ${f(o.amountUsd)} effective ${d(o.effectiveDate)} created ${ts(o.createdAt)} by ${o.createdBy?.name ?? "?"} updated ${ts(o.updatedAt)} by ${o.updatedBy?.name ?? "-"} notes: ${o.notes || "-"}`);
  for (const cur of ["CDF", "USD"] as const) {
    const driverRows = rows.filter((r) => r.driverId && r.currency === cur), otherRows = rows.filter((r) => !r.driverId && r.currency === cur);
    const sumDriverOpen = driverOpen.reduce((a, o) => a + (cur === "CDF" ? o.amountCdf : o.amountUsd), 0);
    const companyOpening = companyOpen.find((o) => o.currency === cur)?.amount ?? 0;
    const other = otherFold.filter((o) => o.currency === cur).reduce((a, o) => a + o.applied + o.excess, 0);
    const rowsDriver = driverRows.reduce((a, r) => a + r.outstanding, 0), rowsUnattributed = otherRows.reduce((a, r) => a + r.outstanding, 0);
    const sumDriverNet = sumDriverOpen + rowsDriver - other;                       // what the Drivers List adds up to
    const companyPayable = -(cur === "CDF" ? balance.cdf : balance.usd);           // what Dashboard / General Report / Transport Report show
    console.log(`\n   ${cur}:`);
    console.log(`     Σ driver opening balances            ${f(sumDriverOpen)}`);
    console.log(`     company-wide opening balance         ${f(companyOpening)}`);
    console.log(`     Σ outstanding of rows WITH a driver  ${f(rowsDriver)}`);
    console.log(`     Σ outstanding of rows WITHOUT driver ${f(rowsUnattributed)}  (purchases + unlinked history)`);
    console.log(`     Σ approved Other payments            ${f(other)}`);
    console.log(`     Σ DRIVER NET (Drivers List total)    ${f(sumDriverNet)}`);
    console.log(`     COMPANY PAYABLE (Dashboard/General)  ${f(companyPayable)}`);
    console.log(`     difference company − Σdrivers        ${f(companyPayable - sumDriverNet)}   = company opening ${f(companyOpening)} + unattributed ${f(rowsUnattributed)} − driver openings ${f(sumDriverOpen)}`);
    console.log(`     Interpretation 1 (driver openings are INSIDE the company opening): company payable stays ${f(companyPayable)}`);
    console.log(`     Interpretation 2 (driver openings are ADDITIONAL):               company payable would be ${f(companyPayable + sumDriverOpen)}  (+${f(sumDriverOpen)})`);
  }

  hr("B2  TR-54 / TONTON");
  const tontons = await prisma.driver.findMany({ where: { name: { contains: "TONTON", mode: "insensitive" } }, select: { id: true, name: true, driverNo: true, status: true } });
  for (const x of tontons) {
    console.log(`\nDriver ${x.name} ${x.driverNo} [${x.id}] ${x.status}`);
    const t = await prisma.transport.findMany({ where: { dispatch: { driverId: x.id } }, include: { payments: { orderBy: { createdAt: "asc" }, include: { createdBy: { select: { name: true } } } }, dispatch: { select: { seq: true, date: true, status: true, approvedAt: true, declarer: { select: { name: true } } } } }, orderBy: { date: "asc" } });
    for (const r of t) {
      const paid = r.payments.filter((p) => p.status === "approved").reduce((a, p) => a + p.amount, 0);
      console.log(`  TR-${1000 + r.seq} dispatch#${r.dispatch!.seq} (${r.dispatch!.declarer.name}, ${r.dispatch!.status}) obligation-date ${d(r.date)} created ${ts(r.createdAt)} dispatch-date ${d(r.dispatch!.date)} | ${r.currency} amount ${f(r.amount)} approved-paid ${f(paid)} outstanding ${f(r.amount - paid)}`);
      for (const p of r.payments) console.log(`      TP-${1000 + p.seq} ${f(p.amount)} dated ${d(p.date)} ${p.method} ref "${p.referenceNumber}" ${p.status} created ${ts(p.createdAt)} by ${p.createdBy?.name ?? "?"} approved ${ts(p.approvedAt)}${p.date < r.date ? "   ⚠ dated BEFORE its obligation" : ""}`);
    }
  }
  const tr54 = await prisma.transport.findFirst({ where: { seq: 54 }, include: { payments: true } });
  if (tr54) {
    for (const p of tr54.payments.filter((q) => q.amount === 700000)) {
      const elsewhere = await prisma.transportPayment.findMany({ where: { amount: p.amount, currency: p.currency, date: p.date, id: { not: p.id } }, select: { seq: true, transportId: true, status: true, createdAt: true } });
      console.log(`  same amount+date elsewhere for TP-${1000 + p.seq}: ${elsewhere.map((e) => `TP-${1000 + e.seq}(${e.status}, transport ${e.transportId})`).join(", ") || "none"}`);
    }
    const lo = Math.min(...tr54.payments.map((p) => p.createdAt.getTime())) - 15 * 60_000, hi = Math.max(...tr54.payments.map((p) => p.createdAt.getTime())) + 15 * 60_000;
    const neighbours = await prisma.transportPayment.findMany({ where: { createdAt: { gte: new Date(lo), lte: new Date(hi) } }, include: { transport: { select: { seq: true, transporterName: true, dispatch: { select: { driverName: true } } } } }, orderBy: { createdAt: "asc" } });
    console.log("  payments created in the same session (±15 min):");
    for (const p of neighbours) console.log(`      ${ts(p.createdAt)} TP-${1000 + p.seq} → TR-${1000 + p.transport.seq} (${p.transport.dispatch?.driverName || p.transport.transporterName || "no driver"}) ${f(p.amount)} dated ${d(p.date)} ${p.status}`);
    const au = await prisma.auditLog.findMany({ where: { entity: { in: ["TransportPayment", "DeclarerDispatch"] }, createdAt: { gte: new Date(lo - 30 * 60_000), lte: new Date(hi + 30 * 60_000) } }, orderBy: { createdAt: "asc" }, select: { createdAt: true, action: true, entity: true, detail: true, user: { select: { name: true } } } });
    console.log("  audit entries in that window (creator/approver appear here):");
    for (const a of au) console.log(`      ${ts(a.createdAt)} ${a.user?.name ?? "?"} ${a.action} ${a.entity}: ${a.detail.slice(0, 140)}`);
  }

  hr("B3  Eric");
  const erics = await prisma.driver.findMany({ where: { name: { contains: "Eric", mode: "insensitive" } }, select: { id: true, name: true, driverNo: true } });
  for (const x of erics) {
    const dp = await prisma.driverPayment.findMany({ where: { driverId: x.id }, include: { createdBy: { select: { name: true } } }, orderBy: { createdAt: "asc" } });
    const ob = driverOpen.find((o) => o.driver.name === x.name);
    const tr = await prisma.transport.findMany({ where: { dispatch: { driverId: x.id, status: "approved" } }, include: { payments: true } });
    console.log(`\nDriver ${x.name} ${x.driverNo} [${x.id}] | opening: ${ob ? `CDF ${f(ob.amountCdf)} USD ${f(ob.amountUsd)}` : "none"} | obligations ${tr.length} (Σ CDF ${f(tr.filter((r) => r.currency === "CDF").reduce((a, r) => a + r.amount, 0))}, approved-paid ${f(tr.flatMap((r) => r.payments).filter((p) => p.status === "approved" && p.currency === "CDF").reduce((a, p) => a + p.amount, 0))})`);
    for (const p of dp) console.log(`   DPY-${1000 + p.seq} ${p.currency} ${f(p.amount)} dated ${d(p.date)} ${p.method} ref "${p.referenceNumber}" notes "${p.notes}" ${p.status} created ${ts(p.createdAt)} by ${p.createdBy?.name ?? "?"} approved ${ts(p.approvedAt)} | split applied ${f(p.appliedToOutstanding)} / beyond-owed ${f(p.excessOwed)}`);
    const au = await prisma.auditLog.findMany({ where: { entity: "DriverPayment", detail: { contains: x.name } }, orderBy: { createdAt: "asc" }, select: { createdAt: true, action: true, detail: true, user: { select: { name: true } } } });
    for (const a of au) console.log(`   AUDIT ${ts(a.createdAt)} ${a.user?.name ?? "?"} ${a.action}: ${a.detail.slice(0, 170)}`);
  }

  hr("B5  Obligation date vs dispatch date (how often they differ)");
  const lineAlloc = await prisma.transport.findMany({ where: { lineAllocated: true, dispatchId: { not: null } }, include: { dispatch: { select: { seq: true, date: true, status: true } } } });
  const differ = lineAlloc.filter((t) => d(t.date) !== d(t.dispatch!.date));
  console.log(`   dispatch obligations: ${lineAlloc.length} | obligation date ≠ dispatch date: ${differ.length}`);
  for (const t of differ.slice(0, 25)) console.log(`      TR-${1000 + t.seq} obligation ${d(t.date)} vs dispatch#${t.dispatch!.seq} ${d(t.dispatch!.date)} (created ${d(t.createdAt)}) ${t.currency} ${f(t.amount)}`);
  const upd = await prisma.auditLog.findMany({ where: { entity: "DeclarerDispatch", action: "update" }, orderBy: { createdAt: "asc" }, select: { createdAt: true, detail: true, user: { select: { name: true } } } });
  console.log(`   dispatch edit audit entries on record: ${upd.length}`);

  hr("B6  Payment dates vs obligation dates and the cash opening");
  const pays = await prisma.transportPayment.findMany({ where: { status: "approved" }, include: { transport: { select: { seq: true, date: true, currency: true } } } });
  const earlier = pays.filter((p) => p.date < p.transport.date);
  console.log(`   approved payments: ${pays.length} | dated BEFORE their obligation: ${earlier.length}`);
  for (const cur of ["CDF", "USD"]) console.log(`      ${cur}: ${earlier.filter((p) => p.currency === cur).length} payments, Σ ${f(earlier.filter((p) => p.currency === cur).reduce((a, p) => a + p.amount, 0))}`);
  for (const p of earlier.slice(0, 25)) console.log(`      TP-${1000 + p.seq} ${p.currency} ${f(p.amount)} dated ${d(p.date)} < TR-${1000 + p.transport.seq} obligation ${d(p.transport.date)}`);
  const cashOpen = await prisma.openingCashBalance.findFirst();
  console.log(`   Opening Cash Balance: ${cashOpen ? `effective ${d(cashOpen.effectiveDate)} (CDF ${f(cashOpen.amountCdf)}, USD ${f(cashOpen.amountUsd)})` : "none"}`);
  if (cashOpen) { const pre = pays.filter((p) => p.date < cashOpen.effectiveDate); console.log(`   approved transport payments dated before the cash opening (not in Available Cash): ${pre.length}; Σ CDF ${f(pre.filter((p) => p.currency === "CDF").reduce((a, p) => a + p.amount, 0))}, USD ${f(pre.filter((p) => p.currency === "USD").reduce((a, p) => a + p.amount, 0))}`); }
  process.exit(0);
})();
