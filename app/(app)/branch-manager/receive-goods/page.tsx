import { prisma } from "@/lib/db";
import { requireBranchManagerPage } from "@/lib/branchManagerAccess";
import { hasPermission } from "@/lib/permissions";
import { getDispatchProductOptions } from "@/lib/distribution";
import { fmtDateInput, warehouseDisplayName } from "@/lib/format";
import { getConfiguredTimezone } from "@/lib/timezone";
import RecordBranchDispatchForm from "@/components/branches/accounts/RecordBranchDispatchForm";
import BranchDispatchesTable from "@/components/branches/accounts/BranchDispatchesTable";
import type { BranchDispatchRow } from "@/components/branches/accounts/BranchDispatchRowActions";
import AccessDenied from "@/components/shared/AccessDenied";
import PageHeader from "@/components/shared/PageHeader";
import { NoBranchAssigned } from "@/components/branch-manager/NoBranchAssigned";

export const dynamic = "force-dynamic";

// /branch-manager/receive-goods — "Receive Goods" (2026-10-01 "Branch Manager screen redesign").
// The branch-facing name for the Admin GOODS DISPATCH workflow, verbatim: the same
// RecordBranchDispatchForm (same fields, products, quantities, calculations, validation) saving
// through the same create-dispatch action (branches:create OR daily-reports:create, then
// checkBranchAccess on the server), listed by the same BranchDispatchesTable and the same
// BranchGoodsDispatch rows Admin sees under Branches → Accounts → Goods Dispatched. The only
// adaptation: the form is offered the manager's one server-resolved branch (locked), and `?new=1`
// (the dashboard tile) opens the form at once. Edit / approve / delete follow the role's own grants.
// PRICE LOCK (2026-10-17): `lockPrices` — the Branch Manager enters quantities; unit prices are Head
// Office's (read-only here, enforced server-side for this role in create/updateBranchGoodsDispatch).
export default async function BranchManagerReceiveGoodsPage({ searchParams }: { searchParams: Promise<{ new?: string }> }) {
  const { user, allowed, branch } = await requireBranchManagerPage("branches", "view");
  if (!allowed) return <AccessDenied module="Goods Dispatched" />;
  if (!branch) return <NoBranchAssigned />;
  const autoOpen = (await searchParams).new === "1";
  const [canCreate, canEdit, canDelete, canApprove, canExport, canCreateProduct, tz, dispatches, products] = await Promise.all([
    hasPermission(user.id, "branches", "create"), hasPermission(user.id, "branches", "edit"), hasPermission(user.id, "branches", "delete"),
    hasPermission(user.id, "branches", "approve"), hasPermission(user.id, "branches", "export"), hasPermission(user.id, "products", "create"),
    getConfiguredTimezone(),
    prisma.branchGoodsDispatch.findMany({ where: { branchId: branch.id }, orderBy: [{ date: "desc" }, { id: "desc" }], include: { branch: true, warehouse: true, lines: true }, take: 300 }),
    // The same saved-price auto-fill data the Admin page hands the form.
    getDispatchProductOptions(),
  ]);
  const rows: BranchDispatchRow[] = dispatches.map((d) => ({
    id: d.id, version: d.version, seq: d.seq, branchId: d.branchId, branchName: d.branch.name,
    warehouseId: d.warehouseId, warehouseName: d.warehouse ? warehouseDisplayName(d.warehouse.name, d.warehouse.type) : null,
    date: fmtDateInput(d.date), currency: d.currency, totalValue: d.totalValue, exchangeRate: d.exchangeRate, notes: d.notes, status: d.status,
    lines: d.lines.map((l) => ({ productId: l.productId, productName: l.productName, quantity: l.quantity, unitPrice: l.unitPrice, lineTotal: l.lineTotal })),
    // Their OWN draft → the Submit for Approval action shows without branches:edit (submitBranchGoodsDispatch enforces it server-side).
    submittableByMe: canCreate && d.status === "draft" && d.createdById === user.id,
    mine: canCreate && d.createdById === user.id,
  }));
  const branches = [{ id: branch.id, name: branch.name }];
  return (
    <div className="wide-page">
      <PageHeader
        title="Receive Goods"
        subtitle={`${branch.name} · goods dispatched from Head Office to your branch`}
        actions={canCreate ? <RecordBranchDispatchForm branches={branches} products={products} canCreateProduct={canCreateProduct} tz={tz} autoOpen={autoOpen} lockPrices /> : undefined}
      />
      <BranchDispatchesTable rows={rows} branches={branches} canEdit={canEdit} canApprove={canApprove} canDelete={canDelete} canExport={canExport} products={products} canCreateProduct={canCreateProduct} tz={tz} lockPrices />
    </div>
  );
}
