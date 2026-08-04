import { prisma } from "@/lib/db";
import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { getDistributions, getWarehouseBranches, getWarehouseStockRows } from "@/lib/distribution";
import AccessDenied from "@/components/shared/AccessDenied";
import Icon from "@/components/shared/Icon";
import NewDistributionForm from "@/components/distribution/NewDistributionForm";
import DistributionsTable from "@/components/distribution/DistributionsTable";

export const dynamic = "force-dynamic";

export default async function ProductDistributionPage() {
  const { user, allowed } = await checkPageAccess("product-distribution", "view");
  if (!allowed) return <AccessDenied module="Product Distribution" />;
  const [canCreate, canEdit, canApprove, canDelete] = await Promise.all([
    hasPermission(user.id, "product-distribution", "create"),
    hasPermission(user.id, "product-distribution", "edit"),
    hasPermission(user.id, "product-distribution", "approve"),
    hasPermission(user.id, "product-distribution", "delete"),
  ]);

  const [rows, warehouses, branches, products] = await Promise.all([
    getDistributions(),
    getWarehouseBranches(),
    prisma.branch.findMany({ where: { type: "branch", active: true }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } }),
    prisma.product.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, unit: true } }),
  ]);

  const stockRowsList = await Promise.all(warehouses.map((w) => getWarehouseStockRows(w.id)));
  const stockByWarehouse = Object.fromEntries(warehouses.map((w, i) => [w.id, stockRowsList[i]]));

  return (
    <>
      <div className="page-head">
        <div><div className="page-title">Product Distribution</div><div className="page-sub">Distribute Main Warehouse stock out to branches</div></div>
        <div className="head-actions">
          {canCreate && <NewDistributionForm warehouses={warehouses} branches={branches} products={products} stockByWarehouse={stockByWarehouse} />}
        </div>
      </div>
      {warehouses.length === 0 && (
        <div className="notice" style={{ marginBottom: 16 }}><Icon name="alert" className="ico" size={18} /><div>No warehouse branch configured — create one with Type: Warehouse in Settings → Branches first.</div></div>
      )}
      <DistributionsTable rows={rows} warehouses={warehouses} branches={branches} products={products} stockByWarehouse={stockByWarehouse} canEdit={canEdit} canApprove={canApprove} canDelete={canDelete} />
    </>
  );
}
