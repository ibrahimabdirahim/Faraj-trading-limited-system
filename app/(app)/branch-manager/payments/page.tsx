import { requireBranchManagerPage } from "@/lib/branchManagerAccess";
import { hasPermission } from "@/lib/permissions";
import { getBranchAccess } from "@/lib/branchAccess";
import { fetchMergedBranchPayments } from "@/lib/branchPaymentsList";
import { getConfiguredTimezone } from "@/lib/timezone";
import RecordBranchPaymentForm from "@/components/branches/accounts/RecordBranchPaymentForm";
import BranchPaymentsTable, { type BranchPaymentRow } from "@/components/branches/accounts/BranchPaymentsTable";
import AccessDenied from "@/components/shared/AccessDenied";
import PageHeader from "@/components/shared/PageHeader";
import { NoBranchAssigned } from "@/components/branch-manager/NoBranchAssigned";

export const dynamic = "force-dynamic";

// /branch-manager/payments — "Make Payment" (2026-10-01 "Branch Manager screen redesign"). This IS
// the Admin Branch Payment workflow: the same RecordBranchPaymentForm → the existing create-payment
// action (branches:create + checkBranchAccess on the server), the same BranchPaymentsTable over the same
// fetchMergedBranchPayments read the Admin page uses — scoped by the user's own branch access, so a
// payment recorded here is the one row Admin sees under Branches → Accounts → Payments. The branch
// list handed to the form is ONLY the manager's assigned branch (locked in the form); the server
// re-derives access regardless of what the client sends. Approve / edit / delete follow the role's
// own grants (none by default) — never offered here beyond what the permission model allows.
export default async function BranchManagerPaymentsPage({ searchParams }: { searchParams: Promise<{ new?: string }> }) {
  const { user, allowed, branch } = await requireBranchManagerPage("branches", "view");
  if (!allowed) return <AccessDenied module="Cash Collection" />;
  if (!branch) return <NoBranchAssigned />;
  const [canCreate, canEdit, canApprove, canDelete, canExport, tz, access] = await Promise.all([
    hasPermission(user.id, "branches", "create"), hasPermission(user.id, "branches", "edit"), hasPermission(user.id, "branches", "approve"),
    hasPermission(user.id, "branches", "delete"), hasPermission(user.id, "branches", "export"), getConfiguredTimezone(), getBranchAccess(user.id, user.roleRef?.key),
  ]);
  const autoOpen = (await searchParams).new === "1"; // the dashboard tile: open the form at once
  const merged = await fetchMergedBranchPayments(access, 300);
  const rows: BranchPaymentRow[] = merged.filter((r) => r.branchId === branch.id).map((r) => ({ ...r, settlementDirection: r.settlementDirection as BranchPaymentRow["settlementDirection"], mine: !r.isReference && r.createdById === user.id }));
  const branches = [{ id: branch.id, name: branch.name }];
  return (
    <>
      <PageHeader title="Make Payment" subtitle={`${branch.name} · record cash collections`} actions={canCreate ? <RecordBranchPaymentForm branches={branches} tz={tz} autoOpen={autoOpen} submitLabel="Make Payment" /> : undefined} />
      <BranchPaymentsTable rows={rows} branches={branches} canEdit={canEdit} canApprove={canApprove} canDelete={canDelete} canExport={canExport} tz={tz} />
    </>
  );
}
