// THE one loader behind the Branch Payments screen (2026-09-23 "Fix duplicate Branch Payment
// display from Daily Report"). Until this fix the page's own initial query in
// app/(app)/branches/accounts/payments/page.tsx was a hand-copied twin of fetchMergedBranchPayments
// (then private to app/actions.ts) that never received the `branchPayments: { none: {} }` exclusion
// the 2026-09-19 "CRITICAL NO-DUPLICATION RULE" fix added to the shared one — so the first page
// load showed a wizard-submitted report's ONE real BranchPayment (BP-7166) AND a second "Via Daily
// Report" reference row for the exact same transaction, while "Load more"/totals/export (which did
// use the fixed function) did not. Lives here, outside the "use server" actions file, purely so the
// page and the actions can import the SAME function — there is no second query anymore.
//
// Two sources, merged into one chronological list:
//   1. Every real BranchPayment row — the canonical transaction. A payment created by the Daily
//      Report wizard's own Branch Payment step carries dailyReportId, and THAT row is where its
//      "Via Daily Report" reporting status is shown (reportingStatus below). Never a second row.
//   2. "Reference" DailyReport rows ONLY for a report that has NO BranchPayment behind it at all
//      (a genuinely manually-typed/admin-edited report whose cashCdf/cashUsd is the branch's only
//      record of that day's cash) — read-only context, never a transaction, never summed into any
//      total (isReference). A report with any linked payment is excluded here by definition.
import { prisma } from "./db";
import { fmtDateInput } from "./format";
import { branchWhere, type BranchAccess } from "./branchAccess";
import { BRANCH_PAYMENT_SOURCE } from "./branchDailyLink";

export type BranchPaymentMergedRow = {
  id: string; version: number; seq: number; branchId: string; branchName: string; date: string;
  amountCdf: number; amountUsd: number;
  settlementDirection: string; flowDirection: string; exchangeRate: number | null;
  method: string; referenceNumber: string; notes: string;
  charges: number; chargesCurrency: string; // optional bank / transaction charges (2026-10-30); 0 for a Daily-Report reference row
  status: string; locked: boolean; createdByName: string; createdById: string | null;
  // The linked Daily Report's own status when this payment is part of that day's reporting
  // ("Via Daily Report · Pending/Approved" on screen); null when the payment stands alone.
  reportingStatus: "approved" | "pending" | null;
  isReference: boolean;
};

export async function fetchMergedBranchPayments(access: BranchAccess, take: number): Promise<BranchPaymentMergedRow[]> {
  const [payments, referenceReports] = await Promise.all([
    prisma.branchPayment.findMany({ where: branchWhere(access), orderBy: [{ date: "desc" }, { id: "desc" }], include: { branch: true, createdBy: true, dailyReport: { select: { status: true } } }, take }),
    prisma.dailyReport.findMany({
      where: { deletedAt: null, source: { not: BRANCH_PAYMENT_SOURCE }, branchPayments: { none: {} }, ...branchWhere(access) },
      orderBy: [{ date: "desc" }, { id: "desc" }], include: { branch: true, createdBy: true }, take,
    }),
  ]);
  const rows: BranchPaymentMergedRow[] = payments.map((p) => ({
    // fmtDateInput reads UTC calendar-date getters, matching parseBusinessDate's own UTC-anchored
    // storage (see createBranchPayment's `parseBusinessDate(input.date)`, lib/format.ts) —
    // deterministic regardless of the server's ambient timezone.
    id: p.id, version: p.version, seq: p.seq, branchId: p.branchId, branchName: p.branch.name, date: fmtDateInput(p.date),
    amountCdf: p.amountCdf, amountUsd: p.amountUsd,
    settlementDirection: p.settlementDirection, flowDirection: p.flowDirection, exchangeRate: p.exchangeRate,
    method: p.method, referenceNumber: p.referenceNumber, notes: p.notes, charges: p.charges, chargesCurrency: p.chargesCurrency,
    status: p.status, locked: p.locked, createdByName: p.createdBy?.name ?? "—", createdById: p.createdById,
    reportingStatus: p.dailyReport ? (p.dailyReport.status === "approved" ? "approved" : "pending") : null,
    isReference: false,
  }));
  for (const r of referenceReports) {
    rows.push({
      id: r.id, version: r.version, seq: 0, branchId: r.branchId, branchName: r.branch.name, date: fmtDateInput(r.date),
      amountCdf: r.cashCdf, amountUsd: r.cashUsd, settlementDirection: "none", flowDirection: "branch_to_us", exchangeRate: null,
      method: "", referenceNumber: "", notes: r.note, charges: 0, chargesCurrency: "CDF",
      status: r.status, locked: r.locked, createdByName: r.createdBy?.name ?? "—", createdById: r.createdById,
      reportingStatus: null, isReference: true,
    });
  }
  // id as the final key, so "Load more" slices of this merged list never skip or repeat a row
  // that shares its date with others.
  rows.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
  return rows;
}
