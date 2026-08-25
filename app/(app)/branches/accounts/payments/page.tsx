import { prisma } from "@/lib/db";
import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { getBranchAccess, branchWhere, branchIdWhere } from "@/lib/branchAccess";
import BranchAccountsTabs from "@/components/branches/accounts/BranchAccountsTabs";
import RecordBranchPaymentForm from "@/components/branches/accounts/RecordBranchPaymentForm";
import BranchPaymentsTable, { type BranchPaymentRow } from "@/components/branches/accounts/BranchPaymentsTable";
import AccessDenied from "@/components/shared/AccessDenied";

export const dynamic = "force-dynamic";

export default async function BranchPaymentsPage() {
  const { user, allowed } = await checkPageAccess("branches", "view");
  if (!allowed) return <AccessDenied module="Branch Payments" />;
  const [canCreate, canEdit, canDelete, canExport] = await Promise.all([
    hasPermission(user.id, "branches", "create"),
    hasPermission(user.id, "branches", "edit"),
    hasPermission(user.id, "branches", "delete"),
    hasPermission(user.id, "branches", "export"),
  ]);

  const access = await getBranchAccess(user.id, user.roleRef?.key);
  const [payments, branches] = await Promise.all([
    prisma.branchPayment.findMany({ where: branchWhere(access), orderBy: { date: "desc" }, include: { branch: true, createdBy: true }, take: 300 }),
    prisma.branch.findMany({ where: { type: "branch", active: true, ...branchIdWhere(access) }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } }),
  ]);

  const rows: BranchPaymentRow[] = payments.map((p) => ({
    id: p.id, version: p.version, seq: p.seq, branchId: p.branchId, branchName: p.branch.name, date: p.date.toISOString().slice(0, 10),
    amountCdf: p.amountCdf, amountUsd: p.amountUsd, method: p.method, referenceNumber: p.referenceNumber, notes: p.notes,
    status: p.status, locked: p.locked, createdByName: p.createdBy?.name ?? "—",
  }));

  return (
    <>
      <div className="page-head">
        <div><div className="page-title">Branch Payment</div><div className="page-sub">Payments received from a branch, reducing its outstanding balance</div></div>
        <div className="head-actions">{canCreate && <RecordBranchPaymentForm branches={branches} />}</div>
      </div>
      <BranchAccountsTabs />
      <BranchPaymentsTable rows={rows} branches={branches} canEdit={canEdit} canDelete={canDelete} canExport={canExport} />
    </>
  );
}
