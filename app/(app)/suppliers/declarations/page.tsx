import { prisma } from "@/lib/db";
import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { getDeclarationsWithBalances } from "@/lib/declarations";
import SupplierTabs from "@/components/suppliers/SupplierTabs";
import DeclarationForm from "@/components/suppliers/DeclarationForm";
import DeclarationsTable from "@/components/suppliers/DeclarationsTable";
import AccessDenied from "@/components/shared/AccessDenied";

export const dynamic = "force-dynamic";

export default async function DeclarationsPage() {
  const { user, allowed } = await checkPageAccess("suppliers", "view");
  if (!allowed) return <AccessDenied module="Declarations" />;
  const [canCreate, canEdit, canDelete, canExport] = await Promise.all([
    hasPermission(user.id, "suppliers", "create"),
    hasPermission(user.id, "suppliers", "edit"),
    hasPermission(user.id, "suppliers", "delete"),
    hasPermission(user.id, "suppliers", "export"),
  ]);

  const [rows, allSuppliers, trashedCount] = await Promise.all([
    getDeclarationsWithBalances(),
    prisma.supplier.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, status: true } }),
    canDelete ? prisma.declaration.count({ where: { NOT: { deletedAt: null } } }) : Promise.resolve(0),
  ]);
  const activeSuppliers = allSuppliers.filter((s) => s.status === "Active");

  return (
    <>
      <div className="page-head">
        <div><div className="page-title">Declarations</div><div className="page-sub">Track a supplier&apos;s import/customs shipment as its own payable obligation, separate from their regular balance</div></div>
        <div className="head-actions">{canCreate && <DeclarationForm suppliers={activeSuppliers} />}</div>
      </div>
      <SupplierTabs />
      {/* Unfiltered (allSuppliers) — a declaration already tied to a since-deactivated supplier
          still needs it in its own edit dropdown. */}
      <DeclarationsTable rows={rows} suppliers={allSuppliers} canEdit={canEdit} canDelete={canDelete} canExport={canExport} trashedCount={trashedCount} />
    </>
  );
}
