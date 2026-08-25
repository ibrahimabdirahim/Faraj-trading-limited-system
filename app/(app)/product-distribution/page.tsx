import { prisma } from "@/lib/db";
import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { getDistributions, getWarehouseBranches, getWarehouseStockRowsForWarehouses } from "@/lib/distribution";
import { getBranchAccess } from "@/lib/branchAccess";
import AccessDenied from "@/components/shared/AccessDenied";
import Icon from "@/components/shared/Icon";
import PageHeader from "@/components/shared/PageHeader";
import NewDistributionForm from "@/components/distribution/NewDistributionForm";
import DistributionsTable from "@/components/distribution/DistributionsTable";

export const dynamic = "force-dynamic";

export default async function ProductDistributionPage() {
  const { user, allowed } = await checkPageAccess("product-distribution", "view");
  if (!allowed) return <AccessDenied module="Product Distribution" />;
  const [canCreate, canEdit, canApprove, canDelete, canExport, canCreateProduct] = await Promise.all([
    hasPermission(user.id, "product-distribution", "create"),
    hasPermission(user.id, "product-distribution", "edit"),
    hasPermission(user.id, "product-distribution", "approve"),
    hasPermission(user.id, "product-distribution", "delete"),
    hasPermission(user.id, "product-distribution", "export"),
    hasPermission(user.id, "products", "create"),
  ]);

  // A distribution touches two branches (source warehouse + destination) — the destination
  // selector on the create form stays unrestricted (a warehouse legitimately distributes to
  // many branches, not just the creator's own assignment; the spec's "must be their own
  // branch" rule is for the RECEIVING/confirming side, already enforced in
  // confirmDistributionReceipt). Only the LIST of distributions the viewer sees is narrowed.
  const access = await getBranchAccess(user.id, user.roleRef?.key);
  const [rows, warehouses, branches, products] = await Promise.all([
    getDistributions(access.allBranches ? {} : { branchIds: access.branchIds }),
    getWarehouseBranches(),
    prisma.branch.findMany({ where: { type: "branch", active: true }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } }),
    prisma.product.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, unit: true, barcode: true } }),
  ]);

  const stockRowsByWarehouse = await getWarehouseStockRowsForWarehouses(warehouses.map((w) => w.id));
  const stockByWarehouse = Object.fromEntries(warehouses.map((w) => [w.id, stockRowsByWarehouse.get(w.id) ?? []]));

  return (
    <>
      <PageHeader
        title="Product Distribution"
        subtitle="Distribute Main Warehouse stock out to branches"
        actions={canCreate && <NewDistributionForm warehouses={warehouses} branches={branches} products={products} stockByWarehouse={stockByWarehouse} canCreateProduct={canCreateProduct} />}
      />
      {warehouses.length === 0 && (
        <div className="notice" style={{ marginBottom: 16 }}><Icon name="alert" className="ico" size={18} /><div>No warehouse branch configured — create one with Type: Warehouse in Settings → Branches first.</div></div>
      )}
      <DistributionsTable rows={rows} warehouses={warehouses} branches={branches} products={products} stockByWarehouse={stockByWarehouse} canEdit={canEdit} canApprove={canApprove} canDelete={canDelete} canExport={canExport} canCreateProduct={canCreateProduct} />
    </>
  );
}
