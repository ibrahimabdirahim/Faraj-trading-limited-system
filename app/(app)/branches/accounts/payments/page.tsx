import { prisma } from "@/lib/db";
import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { getBranchAccess, branchWhere, branchIdWhere } from "@/lib/branchAccess";
import { fmtDateInput } from "@/lib/format";
import { fetchMergedBranchPayments } from "@/lib/branchPaymentsList";
import { getConfiguredTimezone } from "@/lib/timezone";
import BranchAccountsTabs from "@/components/branches/accounts/BranchAccountsTabs";
import RecordBranchPaymentForm from "@/components/branches/accounts/RecordBranchPaymentForm";
import BranchPaymentsTable, { type BranchPaymentRow } from "@/components/branches/accounts/BranchPaymentsTable";
import BranchCashGivenTable, { type BranchCashGivenRow } from "@/components/branches/accounts/BranchCashGivenTable";
import BranchToBranchPaymentsTable from "@/components/branches/accounts/BranchToBranchPaymentsTable";
import RecordBranchToBranchPaymentForm from "@/components/branches/accounts/RecordBranchToBranchPaymentForm";
import { fetchBranchTransfers } from "@/lib/branchTransfers";
import PaymentsTypeSwitch from "@/components/suppliers/PaymentsTypeSwitch";
import AccessDenied from "@/components/shared/AccessDenied";

export const dynamic = "force-dynamic";

export default async function BranchPaymentsPage() {
  const { user, allowed } = await checkPageAccess("branches", "view");
  if (!allowed) return <AccessDenied module="Cash Collection" />;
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
  // THE same fetchMergedBranchPayments "Load more"/totals/export read (lib/branchPaymentsList.ts)
  // — one BranchPayment = one row, with "Via Daily Report" carried on that canonical row. Until
  // 2026-09-23 this page ran its own hand-copied twin of that query, which lacked the shared
  // function's `branchPayments: { none: {} }` exclusion and so listed a wizard-submitted report's
  // single real payment twice on first load (BP-xxxx, then again as a "Via Daily Report" row).
  const [merged, transfers, branches, cashGiven] = await Promise.all([
    fetchMergedBranchPayments(access, 300),
    // Branch-to-Branch Payments (2026-09-23) — THE same loader "Load more"/totals/export/print read.
    fetchBranchTransfers({}, access, { take: 300 }),
    prisma.branch.findMany({ where: { type: "branch", active: true, ...branchIdWhere(access) }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } }),
    // "Give Cash" records — same branch scoping as the payments above; their own card below.
    prisma.branchCashGiven.findMany({ where: branchWhere(access), orderBy: [{ date: "desc" }, { id: "desc" }], include: { branch: true, createdBy: true }, take: 300 }),
  ]);
  const rows: BranchPaymentRow[] = merged.map((r) => ({ ...r, settlementDirection: r.settlementDirection as BranchPaymentRow["settlementDirection"] }));

  const cashGivenRows: BranchCashGivenRow[] = cashGiven.map((g) => ({
    id: g.id, seq: g.seq, branchId: g.branchId, branchName: g.branch.name, date: fmtDateInput(g.date),
    amountCdf: g.amountCdf, amountUsd: g.amountUsd, exchangeRate: g.exchangeRate,
    method: g.method, referenceNumber: g.referenceNumber, notes: g.notes, createdByName: g.createdBy?.name ?? "—",
    version: g.version, status: g.status, locked: g.locked, charges: g.charges, chargesCurrency: g.chargesCurrency,
  }));

  return (
    <>
      <div className="page-head">
        <div><div className="page-title">Cash Collection</div></div>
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
            key: "branch-payment", label: "Cash Collection",
            action: canCreate ? <RecordBranchPaymentForm branches={branches} tz={tz} /> : null,
            panel: <BranchPaymentsTable rows={rows} branches={branches} canEdit={canEdit} canApprove={canApprove} canDelete={canDelete} canExport={canExport} tz={tz} />,
          },
          {
            key: "give-cash", label: "Give Cash",
            action: canCreate ? <RecordBranchPaymentForm branches={branches} tz={tz} mode="give-cash" /> : null,
            panel: <BranchCashGivenTable rows={cashGivenRows} branches={branches} tz={tz} canEdit={canEdit} canApprove={canApprove} canDelete={canDelete} canExport={canExport} />,
          },
          // Branch to Branch Payment (2026-09-23) — its own model (BranchToBranchPayment), its own
          // table, its own form; ONE transaction per transfer, both balance effects derived from it.
          {
            key: "branch-to-branch", label: "Branch to Branch Payment",
            action: canCreate ? <RecordBranchToBranchPaymentForm branches={branches} tz={tz} /> : null,
            panel: <BranchToBranchPaymentsTable rows={transfers} branches={branches} tz={tz} canApprove={canApprove} canEdit={canEdit} canDelete={canDelete} canExport={canExport} />,
          },
        ]}
      />
    </>
  );
}
