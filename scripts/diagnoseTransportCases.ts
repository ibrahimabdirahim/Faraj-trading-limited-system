// READ-ONLY case file for specific Transport obligations flagged by scripts/reconcile-transport-ledger.ts (2026-10-30). Only SELECTs — no create / update /
// delete / upsert / approve, no raw SQL, no migration, nothing is repaired. Safe in the Render Shell (it prints which database it used, password masked).
//
// For each Transport id it prints:
//   • the obligation itself (seq / TR number, amount, currency, date, recorded transporter, reference, notes, line-allocated, creator, created-at);
//   • its source: the Declarer Dispatch or Supplier Purchase if the link still exists (declarer, driver, approval state, dispatch lines' transport), otherwise
//     "UNLINKED" — and in that case the audit-log entries that mention a deleted dispatch/purchase near the obligation's date, and any CANDIDATE dispatches
//     (same date + same driver name as the recorded transporter + line transport summing to this amount + no obligation of their own). Candidates are
//     evidence to REVIEW only; this script never assigns a driver or a source;
//   • EVERY payment on it: id, TP number, amount, currency, date, method, reference, notes, status, locked, version, charges, approved-at, created-at, creator;
//     pairs of payments identical on amount/date/method/reference are flagged and compared (creation gap, same creator, status/approval times, whether the sum
//     still fits inside the obligation) together with every OTHER payment company-wide that matches the same amount/date/method (to show whether the twin
//     belongs to another obligation, which would make it a separate payment rather than a double entry);
//   • audit-log history for the obligation, each payment (TP-number / transport number in the detail) and, for a linked source, the dispatch / purchase;
//   • the financial impact: the obligation's outstanding, the driver's outstanding (only when a real driver link exists) and the company transport total
//     with and without the case — i.e. what changes if the owner decides to correct it.
// Matching payment details do NOT prove duplication — the script reports the evidence and an explicit "undetermined / needs owner" verdict unless the data
// itself decides it.
// Usage (Render Shell):  npx tsx scripts/diagnoseTransportCases.ts [transportId ...] [--json]
//   (no ids → the four cases reported on 2026-10-30)
import { prisma } from "../lib/db";
import { fmtDateInput } from "../lib/format";
import { getTransportPayableRows, foldTransportTotals, getTransportOpeningBalances, getDriverOtherPayments, foldDriverOtherPayments, transportNumber, transportPaymentNumber } from "../lib/transport";

const DEFAULT_IDS = ["cmukprqn0000zj13na2dgdhg4", "cmumsoqh600gnkv3mxys54a6y", "cmuzoqep800oak83mqthjm8l2", "cmuo2vh8f00zrkv3mkc5t5v8y"];
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
const day = (d: Date) => fmtDateInput(d);

async function main() {
  const json = process.argv.includes("--json");
  const ids = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  const wanted = ids.length ? ids : DEFAULT_IDS;
  (json ? console.error : console.log)("Database:", (process.env.DATABASE_URL ?? "").replace(/:\/\/[^@]*@/, "://***@"));

  const rowsAll = await getTransportPayableRows();
  const openings = await getTransportOpeningBalances();
  const otherFold = foldDriverOtherPayments(await getDriverOtherPayments());
  const companyNow = foldTransportTotals(rowsAll, openings, otherFold);
  const out: unknown[] = [];

  for (const id of wanted) {
    const t = await prisma.transport.findUnique({
      where: { id },
      include: {
        createdBy: { select: { name: true, email: true } },
        payments: { orderBy: [{ date: "asc" }, { createdAt: "asc" }], include: { createdBy: { select: { name: true, email: true } } } },
        purchase: { select: { id: true, date: true, invoiceNumber: true, totalAmount: true, currency: true, voidedAt: true, supplier: { select: { name: true } } } },
        dispatch: { select: { id: true, seq: true, date: true, status: true, approvedAt: true, reference: true, driverId: true, driverName: true, driverNo: true, declarer: { select: { name: true } }, lines: { select: { quantity: true, transportCost: true, currency: true, product: { select: { name: true } } } } } },
      },
    });
    const c: Record<string, unknown> = { transportId: id };
    if (!t) { c.found = false; c.note = "No Transport with this id in this database."; out.push(c); continue; }
    c.found = true;
    const tn = transportNumber(t.seq);
    c.obligation = { number: tn, seq: t.seq, amount: t.amount, currency: t.currency, date: day(t.date), recordedTransporter: t.transporterName, reference: t.reference, notes: t.notes, lineAllocated: t.lineAllocated, createdBy: t.createdBy ? `${t.createdBy.name} <${t.createdBy.email}>` : null, createdAt: iso(t.createdAt) };

    // ---- source ----
    if (t.dispatch) {
      c.source = { kind: "Declarer Dispatch", id: t.dispatch.id, seq: t.dispatch.seq, date: day(t.dispatch.date), status: t.dispatch.status, approvedAt: iso(t.dispatch.approvedAt), declarer: t.dispatch.declarer.name, driverId: t.dispatch.driverId, driverSnapshot: `${t.dispatch.driverName} ${t.dispatch.driverNo}`.trim(), lineTransport: t.dispatch.lines.map((l) => `${l.product.name}: ${l.transportCost} ${l.currency}`) };
    } else if (t.purchase) {
      c.source = { kind: "Supplier Purchase", id: t.purchase.id, date: day(t.purchase.date), invoice: t.purchase.invoiceNumber, supplier: t.purchase.supplier.name, total: `${t.purchase.totalAmount} ${t.purchase.currency}`, voidedAt: iso(t.purchase.voidedAt) };
    } else {
      const near = new Date(t.date.getTime()); const from = new Date(near.getTime() - 5 * 86_400_000), to = new Date(near.getTime() + 5 * 86_400_000);
      const audit = await prisma.auditLog.findMany({
        where: { OR: [{ entity: { in: ["DeclarerDispatch", "SupplierPurchase", "Transport"] }, action: { in: ["delete", "void", "unapprove"] }, createdAt: { gte: new Date(t.createdAt.getTime() - 30 * 86_400_000) } }, { detail: { contains: tn } }] },
        orderBy: { createdAt: "asc" }, take: 60, select: { createdAt: true, action: true, entity: true, detail: true, user: { select: { name: true } } },
      });
      const sameDay = await prisma.declarerDispatch.findMany({
        where: { date: { gte: from, lte: to } }, select: { id: true, seq: true, date: true, status: true, driverId: true, driverName: true, lines: { select: { transportCost: true } }, transports: { where: { lineAllocated: true }, select: { id: true } } },
      });
      const candidates = sameDay.filter((d) => d.transports.length === 0 && Math.abs(d.lines.reduce((a, l) => a + l.transportCost, 0) - t.amount) < 0.005 && d.driverName.trim().toLowerCase() === t.transporterName.trim().toLowerCase())
        .map((d) => ({ dispatchId: d.id, seq: d.seq, date: day(d.date), status: d.status, driverId: d.driverId, driverName: d.driverName }));
      c.source = { kind: "UNLINKED", dispatchId: null, purchaseId: null, explanation: "Transport.dispatchId / purchaseId are onDelete: SetNull — an unlinked obligation is what remains after its source dispatch/purchase was hard-deleted (or was created without one).", auditEntriesAroundCreation: audit.map((a) => `${iso(a.createdAt)} ${a.user?.name ?? "?"} ${a.action} ${a.entity}: ${a.detail.slice(0, 200)}`), candidateSources_REVIEW_ONLY_NOT_ASSIGNED: candidates };
    }

    // ---- payments ----
    const pays = t.payments;
    c.payments = pays.map((p) => ({ id: p.id, number: transportPaymentNumber(p.seq), amount: p.amount, currency: p.currency, date: day(p.date), method: p.method, reference: p.referenceNumber, notes: p.notes, status: p.status, locked: p.locked, version: p.version, charges: p.charges, chargesCurrency: p.chargesCurrency, approvedAt: iso(p.approvedAt), createdAt: iso(p.createdAt), createdBy: p.createdBy ? `${p.createdBy.name} <${p.createdBy.email}>` : null }));
    const groups = new Map<string, typeof pays>();
    for (const p of pays) { const k = [p.amount, p.currency, day(p.date), p.method, p.referenceNumber].join("|"); groups.set(k, [...(groups.get(k) ?? []), p]); }
    const twins: unknown[] = [];
    for (const [k, g] of groups) {
      if (g.length < 2) continue;
      const approvedSum = pays.filter((p) => p.status === "approved").reduce((a, p) => a + p.amount, 0);
      const elsewhere = await prisma.transportPayment.findMany({ where: { amount: g[0].amount, currency: g[0].currency, date: g[0].date, method: g[0].method, transportId: { not: t.id } }, select: { id: true, seq: true, transportId: true, status: true, referenceNumber: true, createdAt: true } });
      const gapMin = (g[g.length - 1].createdAt.getTime() - g[0].createdAt.getTime()) / 60_000;
      twins.push({
        key: k, paymentIds: g.map((p) => p.id), count: g.length, createdGapMinutes: Math.round(gapMin * 100) / 100,
        sameCreator: new Set(g.map((p) => p.createdById)).size === 1, statuses: g.map((p) => p.status), approvedAt: g.map((p) => iso(p.approvedAt)),
        approvedTotalOnObligation: approvedSum, obligationAmount: t.amount, bothFitInsideObligation: approvedSum <= t.amount + 0.005,
        sameAmountSameDayOnOtherObligations: elsewhere.map((e) => ({ paymentId: e.id, number: transportPaymentNumber(e.seq), transportId: e.transportId, status: e.status, reference: e.referenceNumber })),
        verdict: "UNDETERMINED — identical amount/date/method/reference is NOT proof of a double entry (two real cash payments of the same sum on one day look exactly like this). Decide from the cash records / the driver / the creator.",
        weakEvidenceForDoubleEntry: [gapMin < 2 ? "created within 2 minutes of each other" : null, new Set(g.map((p) => p.createdById)).size === 1 ? "same creator" : null, g.every((p) => p.referenceNumber === "") ? "no reference on either" : null].filter(Boolean),
        weakEvidenceForSeparatePayments: [gapMin >= 60 ? "created an hour or more apart" : null, elsewhere.length ? "an identical payment also exists on another obligation" : null, approvedSum > t.amount - 0.005 && approvedSum <= t.amount + 0.005 ? "together they exactly settle the obligation" : null].filter(Boolean),
      });
    }
    c.identicalPaymentGroups = twins;

    // ---- audit history for this obligation / its payments / its source ----
    const needles = [tn, ...pays.map((p) => transportPaymentNumber(p.seq)), ...(t.dispatch ? [`DD-${1000 + t.dispatch.seq}`] : [])];
    const history = await prisma.auditLog.findMany({
      where: { OR: [...needles.map((n) => ({ detail: { contains: n } })), { entity: "TransportPayment", createdAt: { gte: pays.length ? new Date(Math.min(...pays.map((p) => p.createdAt.getTime())) - 600_000) : t.createdAt, lte: pays.length ? new Date(Math.max(...pays.map((p) => p.createdAt.getTime())) + 600_000) : new Date() } }] },
      orderBy: { createdAt: "asc" }, take: 80, select: { createdAt: true, action: true, entity: true, detail: true, user: { select: { name: true } } },
    });
    c.auditHistory = history.map((a) => `${iso(a.createdAt)} ${a.user?.name ?? "?"} ${a.action} ${a.entity}: ${a.detail.slice(0, 220)}`);

    // ---- financial impact ----
    const row = rowsAll.find((r) => r.id === t.id);
    const withoutCase = foldTransportTotals(rowsAll.filter((r) => r.id !== t.id), openings, otherFold);
    const cur = (t.currency === "USD" ? "USD" : "CDF") as "CDF" | "USD";
    const now = companyNow.find((x) => x.currency === cur)?.outstanding ?? 0, without = withoutCase.find((x) => x.currency === cur)?.outstanding ?? 0;
    const approvedPaid = pays.filter((p) => p.status === "approved").reduce((a, p) => a + p.amount, 0);
    c.impact = {
      countedInReports: !!row, obligationOutstanding: t.amount - approvedPaid, currency: t.currency,
      companyTransportOutstanding: { with: now, without, caseContributes: now - without },
      driver: t.dispatch?.driverId ? { driverId: t.dispatch.driverId, note: "this obligation is inside that driver's balance" } : { note: "no driver link — NOT in any driver's balance, but IS in the company transport total / Transport Report / Dashboard / General Report" },
      ifOnePaymentOfTwinPairIsRemoved: twins.length ? `the obligation's outstanding (and the driver's / company's) would rise by ${(twins[0] as { key: string }).key.split("|")[0]} ${t.currency} per approved payment removed` : null,
    };
    out.push(c);
  }
  if (json) { console.log(JSON.stringify(out, null, 2)); return; }
  for (const c of out as Record<string, unknown>[]) { console.log("\n" + "=".repeat(100)); console.log(JSON.stringify(c, null, 2)); }
}

// No process.exit() after printing: it cuts off output still waiting in a pipe (the --json report was truncated at 8 KB).
main().catch((e: unknown) => { console.error(`Diagnostic failed (read-only, nothing was changed): ${e instanceof Error ? e.message : e}`); process.exitCode = 1; }).finally(() => prisma.$disconnect());
