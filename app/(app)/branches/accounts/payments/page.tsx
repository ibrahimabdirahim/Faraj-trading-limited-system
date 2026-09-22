import { prisma } from "@/lib/db";
import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { getBranchAccess, branchWhere, branchIdWhere } from "@/lib/branchAccess";
import { fmtDateInput } from "@/lib/format";
import { BRANCH_PAYMENT_SOURCE } from "@/lib/branchDailyLink";
import { getConfiguredTimezone } from "@/lib/timezone";
import BranchAccountsTabs from "@/components/branches/accounts/BranchAccountsTabs";
import RecordBranchPaymentForm from "@/components/branches/accounts/RecordBranchPaymentForm";
import BranchPaymentsTable, { type BranchPaymentRow } from "@/components/branches/accounts/BranchPaymentsTable";
import BranchCashGivenTable, { type BranchCashGivenRow } from "@/components/branches/accounts/BranchCashGivenTable";
import PaymentsTypeSwitch from "@/components/suppliers/PaymentsTypeSwitch";
import AccessDenied from "@/components/shared/AccessDenied";

export const dynamic = "force-dynamic";

export default async function BranchPaymentsPage() {
  const { user, allowed } = await checkPageAccess("branches", "view");
  if (!allowed) return <AccessDenied module="Branch Payments" />;
  // canApprove was previously missing entirely from this page — BranchPaymentsTable's own
  // "Approve" action was silently gated on canEdit instead (2026-09-14 root-cause fix, see that
  // component's own comment). A role with "branches:approve" but not "branches:edit" (or vice
  // versa) is exactly how a Branch Payment can sit in "pending" forever with no way for its actual
  // approver to see the Approve action, which is what makes a correctly-signed, correctly-saved
  // payment look like it "isn't affecting the balance" — it never got past pending in the first
  // place. Mirrors the Branch Dispatch/Goods Settlement pages' own canApprove wiring exactly.
  // access is independent of the permission checks (neither needs the other) — batched into the
  // same round-trip instead of a trailing sequential single-await.
  const [canCreate, canEdit, canApprove, canDelete, canExport, tz, access] = await Promise.all([
    hasPermission(user.id, "branches", "create"),
    hasPermission(user.id, "branches", "edit"),
    hasPermission(user.id, "branches", "approve"),
    hasPermission(user.id, "branches", "delete"),
    hasPermission(user.id, "branches", "export"),
    getConfiguredTimezone(),
    getBranchAccess(user.id, user.roleRef?.key),
  ]);
  const [payments, branches, referenceReports, cashGiven] = await Promise.all([
    prisma.branchPayment.findMany({ where: branchWhere(access), orderBy: [{ date: "desc" }, { id: "desc" }], include: { branch: true, createdBy: true, dailyReport: { select: { status: true } } }, take: 300 }),
    prisma.branch.findMany({ where: { type: "branch", active: true, ...branchIdWhere(access) }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } }),
    // Two-way visibility (Flow A): a genuinely manually-typed Daily Report ("WhatsApp" source,
    // i.e. not itself already rolled up from a Branch Payment — those already appear above via
    // their own real, linked BranchPayment row) shown here as a READ-ONLY reference, never a
    // second real transaction — see this file's own CurrencySettlement-adjacent design notes and
    // BRANCH_PAYMENT_SOURCE in lib/branchDailyLink.ts. No edit/delete/approve action renders for
    // these in BranchPaymentsTable; that only ever happens from Daily Reports.
    prisma.dailyReport.findMany({
      where: { deletedAt: null, source: { not: BRANCH_PAYMENT_SOURCE }, ...branchWhere(access) },
      orderBy: [{ date: "desc" }, { id: "desc" }], include: { branch: true, createdBy: true }, take: 300,
    }),
    // "Give Cash" records — same branch scoping as the payments above; their own card below.
    prisma.branchCashGiven.findMany({ where: branchWhere(access), orderBy: [{ date: "desc" }, { id: "desc" }], include: { branch: true, createdBy: true }, take: 300 }),
  ]);

  const rows: BranchPaymentRow[] = payments.map((p) => ({
    // fmtDateInput (2026-09-16: now UTC calendar-date getters, matching parseBusinessDate's own
    // UTC-anchored storage — see createBranchPayment's own `parseBusinessDate(input.date)`,
    // lib/format.ts) — deterministic regardless of the server's ambient timezone. This used to be
    // local-getter-based, reading back a local-midnight write (`new Date(input.date +
    // "T00:00:00")`) — safe only as long as read and write happened to run under the same
    // ambient timezone. That silently broke once Branch Payment started linking to Daily Reports
    // by branch+date: editing a payment WITHOUT touching its date field could resubmit a shifted
    // date, look like a genuine date change, and spawn a duplicate linked report instead of
    // updating the real one. Found live via this feature's own edit test; root-caused and fixed
    // at the write layer (see docs/DATE_TIME_ARCHITECTURE.md) rather than patched again here.
    id: p.id, version: p.version, seq: p.seq, branchId: p.branchId, branchName: p.branch.name, date: fmtDateInput(p.date),
    amountCdf: p.amountCdf, amountUsd: p.amountUsd,
    settlementDirection: p.settlementDirection as BranchPaymentRow["settlementDirection"], flowDirection: p.flowDirection, exchangeRate: p.exchangeRate,
    method: p.method, referenceNumber: p.referenceNumber, notes: p.notes,
    status: p.status, locked: p.locked, createdByName: p.createdBy?.name ?? "—",
    // Absent when this payment isn't part of that day's Daily Report reporting at all — see
    // BranchPayment.dailyReportId's own comment for the (rare, disclosed) cases that stay unlinked.
    reportingStatus: p.dailyReport ? (p.dailyReport.status === "approved" ? "approved" : "pending") : null,
    isReference: false,
  }));

  for (const r of referenceReports) {
    rows.push({
      id: r.id, version: r.version, seq: 0, branchId: r.branchId, branchName: r.branch.name, date: fmtDateInput(r.date),
      amountCdf: r.cashCdf, amountUsd: r.cashUsd, settlementDirection: "none", flowDirection: "branch_to_us", exchangeRate: null,
      method: "", referenceNumber: "", notes: r.note,
      status: r.status, locked: r.locked, createdByName: r.createdBy?.name ?? "—",
      reportingStatus: null, isReference: true,
    });
  }
  // Same date-then-id order as fetchMergedBranchPayments (app/actions.ts), so "Load more" continues
  // exactly where this first page stops.
  rows.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.id < b.id ? 1 : a.id > b.id ? -1 : 0));

  const cashGivenRows: BranchCashGivenRow[] = cashGiven.map((g) => ({
    id: g.id, seq: g.seq, branchId: g.branchId, branchName: g.branch.name, date: fmtDateInput(g.date),
    amountCdf: g.amountCdf, amountUsd: g.amountUsd, exchangeRate: g.exchangeRate,
    method: g.method, referenceNumber: g.referenceNumber, notes: g.notes, createdByName: g.createdBy?.name ?? "—",
  }));

  return (
    <>
      <div className="page-head">
        <div><div className="page-title">Branch Payments</div><div className="page-sub">Payments received from branches (reduce what they owe) and cash given to branches (increases it) — one list at a time</div></div>
      </div>
      <BranchAccountsTabs />
      {/* Branch Payment | Give Cash (2026-09-22) — two switchable tabs instead of two tables stacked
          down the page. Each tab owns its action button, its own table instance and its own already
          type-scoped data (BranchPayment rows vs BranchCashGiven rows — two different Prisma models,
          fetched separately above; never one merged list). `unmountInactive`: only the active tab's
          table is in the page at all, so the other never renders or fetches its totals. */}
      <PaymentsTypeSwitch
        unmountInactive idPrefix="branch-payments" label="Branch transaction type"
        tabs={[
          {
            key: "branch-payment", label: "Branch Payment",
            action: canCreate ? <RecordBranchPaymentForm branches={branches} tz={tz} /> : null,
            panel: <BranchPaymentsTable rows={rows} branches={branches} canEdit={canEdit} canApprove={canApprove} canDelete={canDelete} canExport={canExport} tz={tz} />,
          },
          {
            key: "give-cash", label: "Give Cash",
            action: canCreate ? <RecordBranchPaymentForm branches={branches} tz={tz} mode="give-cash" /> : null,
            panel: <BranchCashGivenTable rows={cashGivenRows} branches={branches} canDelete={canDelete} canExport={canExport} />,
          },
        ]}
      />
    </>
  );
}
