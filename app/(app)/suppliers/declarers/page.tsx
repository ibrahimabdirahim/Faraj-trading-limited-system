import Link from "next/link";
import { prisma } from "@/lib/db";
import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { getDeclarersWithBalances } from "@/lib/declarers";
import SupplierTabs from "@/components/suppliers/SupplierTabs";
import DeclarersTable from "@/components/suppliers/DeclarersTable";
import DeclarerForm from "@/components/suppliers/DeclarerForm";
import AccessDenied from "@/components/shared/AccessDenied";
import PageHeader from "@/components/shared/PageHeader";
import Icon from "@/components/shared/Icon";
import { getConfiguredTimezone } from "@/lib/timezone";

export const dynamic = "force-dynamic";

export default async function DeclarersPage() {
  const { user, allowed } = await checkPageAccess("suppliers", "view");
  if (!allowed) return <AccessDenied module="Declarers" />;
  // Two independent batches merged into one — neither depended on the other's result. `products`
  // powers the Opening Goods Balance section's product picker (2026-09-14) — every registered
  // product, same unfiltered full-catalog list RecordPurchaseForm's own page uses, since a
  // declarer's opening stock could be any product, not just ones it already has purchase history
  // for.
  const [canCreate, canEdit, canDelete, canCreateProduct, tz, declarers, products] = await Promise.all([
    hasPermission(user.id, "suppliers", "create"),
    hasPermission(user.id, "suppliers", "edit"),
    hasPermission(user.id, "suppliers", "delete"),
    hasPermission(user.id, "products", "create"),
    getConfiguredTimezone(),
    getDeclarersWithBalances(),
    prisma.product.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, unit: true, barcode: true } }),
  ]);

  return (
    <>
      <PageHeader
        title="Declarers"
        subtitle={`${declarers.length} declarer${declarers.length === 1 ? "" : "s"} · customs/import clearance, Declarer Stock & fees`}
        actions={
          <>
            <Link href="/suppliers/declarers/reports" className="btn"><Icon name="report" size={15} className="ico" />Declarer Reports</Link>
            {canCreate && <DeclarerForm products={products} canCreateProduct={canCreateProduct} />}
          </>
        }
      />
      <SupplierTabs />
      <DeclarersTable rows={declarers} canEdit={canEdit} canDelete={canDelete} canPay={canCreate} products={products} canCreateProduct={canCreateProduct} tz={tz} />
    </>
  );
}
