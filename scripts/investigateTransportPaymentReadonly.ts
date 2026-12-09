// READ ONLY. One transport payment (as a Branch Statement shows it, e.g. "#1291"): its record, the Finance rate history around it, the branch's CDF and USD
// statement as the code computes them today, and the PROPOSED correction — the other-currency amount the branch account would gain and the corrected running balances.
// Writes nothing: the session is put in read-only mode and no write call exists in this file. The proposal is arithmetic on the saved records, never stored.
//   npx tsx scripts/investigateTransportPaymentReadonly.ts 1291            (the number after "#" or "TP-")
//   npx tsx scripts/investigateTransportPaymentReadonly.ts 1291 --rate=2350   (what-if only, for a rate the owner has named: also needs the owner's basis)
// Local test database only unless ALLOW_NON_LOCAL=1 is passed deliberately (production: SELECT-only report).
import "./ensureServerOnlyStub";

// DATABASE_URL from the environment (Render) or, locally, from .env — read here, never printed.
import { readFileSync, existsSync } from "node:fs";
const fromDotenv = existsSync(".env") ? readFileSync(".env", "utf8").split(/\r?\n/).find((l) => l.startsWith("DATABASE_URL="))?.slice(13).replace(/^["']|["']$/g, "") : undefined;
const url = process.env.DATABASE_URL ?? fromDotenv ?? "";
if (process.env.ALLOW_NON_LOCAL !== "1" && !(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { console.error("Refusing: DATABASE_URL is not a local test database (pass ALLOW_NON_LOCAL=1 for a read-only production report)."); process.exit(2); }

const money = (v: number, c: string) => `${v < 0 ? "-" : ""}${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: c === "USD" ? 2 : 0, maximumFractionDigits: 2 })} ${c === "USD" ? "USD" : "FC"}`;

async function main() {
  // One connection, read-only for its whole life, shared with the app's own statement builders (they use this client), so nothing in this run can write.
  const { PrismaClient } = await import("@prisma/client");
  const prisma = new PrismaClient({ datasourceUrl: url + (url.includes("?") ? "&" : "?") + "connection_limit=1" });
  (globalThis as unknown as { prisma?: unknown }).prisma = prisma;
  const { getConfiguredTimezone, businessDateOfInstant } = await import("../lib/timezone");
  const { parseBusinessDate, fmtDateInput } = await import("../lib/format");
  const { addDays, getBranchesWithGoodsBalances } = await import("../lib/metrics");
  const { getBranchStatement } = await import("../lib/statementBuilders");
  const { getManagementSummary, getGeneralReportUsd } = await import("../lib/managementSummary");
  const { rateEvidence, otherCurrencyEquivalent } = await import("../lib/transportRateEvidence");
  const { transportPaymentNumber, transportNumber } = await import("../lib/transport");
  await prisma.$executeRawUnsafe("SET default_transaction_read_only = on");

  const arg = process.argv[2] ?? "";
  const shown = Number(arg.replace(/^#|^TP-/i, "")); // the number a statement shows is 1000 + the internal sequence
  const seq = shown - 1000;
  if (!Number.isInteger(seq) || seq <= 0) { console.error("Give the payment number, e.g. 1291"); process.exit(2); }
  const rateArg = process.argv.find((a) => a.startsWith("--rate="));
  const tz = await getConfiguredTimezone();
  const p = await prisma.transportPayment.findFirst({ where: { seq }, include: { branch: { select: { id: true, name: true } }, transport: { select: { seq: true, transporterName: true, amount: true, currency: true } } } });
  if (!p) { console.log(`No transport payment numbered ${shown}.`); const d = await prisma.driverPayment.findFirst({ where: { seq }, select: { id: true } }); if (d) console.log("A DRIVER payment (DPY-) has that number: this script handles transport payments."); return; }
  const dup = await prisma.driverPayment.count({ where: { seq } });

  console.log(`\n=== 1. THE PAYMENT RECORD — ${transportPaymentNumber(p.seq)} on ${transportNumber(p.transport.seq)}`);
  console.table([{ id: p.id, amount: money(p.amount, p.currency), date: fmtDateInput(p.date), recordedAt: p.createdAt.toISOString(), status: p.status, locked: p.locked, approvedAt: p.approvedAt?.toISOString() ?? "—", method: p.method, reference: p.referenceNumber || "(none)", charges: p.charges ? money(p.charges, p.chargesCurrency) : "none", savedRate: p.exchangeRate ?? "NONE", paidFrom: p.affectsBranchBalance ? `branch ${p.branch?.name}` : p.branch ? `company cash (branch ${p.branch.name} reference only)` : "company cash" }]);
  if (dup) console.log(`Note: a driver payment also has number DPY-${shown}; the statement line "#${shown}" could be either. This is the transport payment.`);
  const expense = await prisma.companyExpense.findUnique({ where: { sourceType_sourceId: { sourceType: "transportPayment", sourceId: p.id } }, select: { seq: true, amount: true, currency: true, status: true, exchangeRate: true, paidByBranchId: true } });
  console.log(expense ? `Charge expense: EXP-${expense.seq}, ${money(expense.amount, expense.currency)}, ${expense.status}, rate ${expense.exchangeRate ?? "none"}, paid by branch: ${expense.paidByBranchId ? "yes" : "no"}` : "Charge expense: none");

  console.log("\n=== 2. FINANCE EXCHANGE-RATE HISTORY");
  const rates = await prisma.exchangeRate.findMany({ orderBy: { effectiveAt: "asc" }, select: { rate: true, effectiveAt: true, createdAt: true } });
  const ev = rateEvidence(p, rates, tz);
  console.table(rates.map((r) => ({ rate: r.rate, effectiveAt: r.effectiveAt.toISOString(), enteredAt: r.createdAt.toISOString(), note: ev.inEffect && r.rate === ev.inEffect.rate && r.effectiveAt.getTime() === ev.inEffect.effectiveAt.getTime() ? "<< in effect when the payment was recorded" : "" })));
  console.log(`Verdict: ${ev.finding} — ${ev.why}. Payment day ${ev.paymentDay}, recorded ${ev.recordedDay}.`);
  console.log(ev.rate !== null ? `Evidence rate: ${ev.rate} FC per $1 (the Finance rate in force when it was recorded, on its own date, unchanged that day).` : "No single reliable rate: the correction below needs the owner to name the rate and the basis. NOTHING IS GUESSED.");

  const rate = rateArg ? Number(rateArg.slice(7)) : ev.rate;
  console.log("\n=== 3. HOW THE BRANCH ACCOUNT TREATS IT TODAY");
  if (!p.affectsBranchBalance || !p.branch) { console.log("Paid from company cash, not a branch: no branch account is involved, so there is no missing branch deduction."); return; }
  console.log(p.status !== "approved" ? "Not approved yet: it has reached no account." : `Approved, branch-funded: reached the branch ${p.currency} account only${p.exchangeRate === null ? "; with no saved rate the other currency cannot be calculated, so that statement shows the row without a deduction" : ""}.`);

  const day = parseBusinessDate(fmtDateInput(p.date));
  const from = addDays(day, -45), to = addDays(parseBusinessDate(businessDateOfInstant(new Date(), tz)), 1);
  const st = await getBranchStatement({ branchId: p.branch.id, from, to });
  // The payment's own branch-paid charge (same currency, no rate yet) follows it into the other currency at the same rate.
  const chargeEq = rate && rate > 0 && p.exchangeRate === null && expense?.paidByBranchId && expense.exchangeRate === null && expense.status === "approved" ? otherCurrencyEquivalent(expense.amount, expense.currency, rate) : null;
  const eq0 = rate && rate > 0 ? otherCurrencyEquivalent(p.amount, p.currency, rate) : null;
  const eq = eq0 ? { currency: eq0.currency, amount: Math.round((eq0.amount + (chargeEq && chargeEq.currency === eq0.currency ? chargeEq.amount : 0)) * 100) / 100 } : null;
  const ref = p.referenceNumber || `#${1000 + p.seq}`;
  for (const cur of ["CDF", "USD"] as const) {
    const s = st?.statements.find((x) => x.currency === cur); if (!s) continue;
    let i = s.rows.findIndex((r) => r.reference === ref);
    const shift = eq && eq.currency === cur && p.exchangeRate === null ? -eq.amount : 0;
    // A statement holds no row for a payment it cannot convert: position the correction by date (rows dated after the payment; same-day rows are ordered by the statement itself, so the test, which rebuilds the real statement, is the authority).
    const placed = i >= 0;
    if (!placed) i = s.rows.findIndex((r) => fmtDateInput(r.date) > fmtDateInput(p.date));
    if (i < 0) i = s.rows.length;
    console.log(`\n--- Branch ${p.branch.name} ${cur} statement, ${fmtDateInput(from)} to ${fmtDateInput(addDays(to, -1))}: opening ${money(s.openingBalance, cur)}, closing ${money(s.closingBalance, cur)}`);
    console.log(placed ? `The payment is on this statement (${ref}).` : `The payment has NO row on this ${cur} statement${p.exchangeRate === null ? " (no rate, so no equivalent)" : ""}; rows below are the neighbours by date.`);
    const lo = Math.max(0, i - 3);
    console.table(s.rows.slice(lo, i + 4).map((r, k) => { const idx = lo + k; const after = shift && idx >= i ? r.balance + shift : r.balance; return { date: fmtDateInput(r.date), reference: r.reference, description: r.description.slice(0, 46), debit: r.debit || "", credit: r.credit || "", rate: r.exchangeRate ?? "—", balanceToday: money(r.balance, cur), ...(shift ? { balanceCorrected: money(after, cur) } : {}), "": placed && idx === i ? "<< this payment" : shift && idx === i ? "<< correction applies from here" : "" }; }));
    if (shift) console.log(`PROPOSED: ${cur} account debit ${money(eq!.amount, cur)} (${money(p.amount, p.currency)} ÷ ${rate}${chargeEq ? ` plus its ${money(expense!.amount, expense!.currency)} charge ÷ ${rate}` : ""}); every balance from the payment's date on falls by that amount; closing ${money(s.closingBalance, cur)} -> ${money(s.closingBalance + shift, cur)}.`);
  }

  console.log("\n=== 4. THE SAME BRANCH IN THE REPORTS (live figures)");
  const bal = (await getBranchesWithGoodsBalances(undefined, undefined, true)).find((b) => b.id === p.branch!.id);
  const summary = await getManagementSummary(); const gr = await getGeneralReportUsd(summary);
  const x = eq && p.exchangeRate === null ? (eq.currency === "USD" ? eq.amount : 0) : 0;
  console.table([{ "Branch Accounts / Branch Settlement": `${bal ? money(bal.balanceCdf, "CDF") : "?"}  |  ${bal ? money(bal.balanceUsd, "USD") : "?"}`, "after correction": `${bal ? money(bal.balanceCdf, "CDF") : "?"}  |  ${bal ? money(bal.balanceUsd - x, "USD") : "?"}`, "General Report Branches (USD)": money(gr.branches, "USD"), "General Report after": money(gr.branches - x, "USD") }]);
  console.log("Company cash and the Cash Flow report do not change: a branch-funded payment moves no company cash.");

  console.log("\n=== 5. OTHER PAYMENTS WITH THE SAME GAP (approved, branch-funded, no saved rate)");
  const others = await prisma.transportPayment.findMany({ where: { affectsBranchBalance: true, status: "approved", exchangeRate: null, branchId: { not: null } }, orderBy: { date: "asc" }, include: { branch: { select: { name: true } }, transport: { select: { seq: true } } } });
  const od = await prisma.driverPayment.findMany({ where: { affectsBranchBalance: true, status: "approved", exchangeRate: null, branchId: { not: null } }, orderBy: { date: "asc" }, include: { branch: { select: { name: true } } } });
  const rows = [...others.map((o) => ({ n: `TP-${o.seq} (${transportNumber(o.transport.seq)})`, o })), ...od.map((o) => ({ n: `DPY-${o.seq}`, o }))].map(({ n, o }) => { const e = rateEvidence(o, rates, tz); return { payment: n, branch: o.branch?.name, date: fmtDateInput(o.date), amount: money(o.amount, o.currency), finding: e.finding, evidenceRate: e.rate ?? "—", equivalent: e.rate ? money(otherCurrencyEquivalent(o.amount, o.currency, e.rate).amount, o.currency === "USD" ? "CDF" : "USD") : "—" }; });
  console.table(rows);
  console.log("\nNothing was changed. Applying a correction is a separate step: scripts/correctTransportPaymentRates.ts (dry run first; the owner approves the rates).");
  await prisma.$disconnect();
}
main().catch((e) => { console.error(e); process.exit(1); });
