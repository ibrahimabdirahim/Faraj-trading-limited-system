import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { getSuppliersWithBalances } from "@/lib/metrics";
import { getConfiguredTimezone } from "@/lib/timezone";
import { withPerf } from "@/lib/perfMonitor";
import SupplierTabs from "@/components/suppliers/SupplierTabs";
import SuppliersTable from "@/components/suppliers/SuppliersTable";
import AddSupplierForm from "@/components/suppliers/AddSupplierForm";
import AccessDenied from "@/components/shared/AccessDenied";
import PageHeader from "@/components/shared/PageHeader";

export const dynamic = "force-dynamic";

export default async function SuppliersPage() {
  const { user, allowed } = await checkPageAccess("suppliers", "view");
  if (!allowed) return <AccessDenied module="Suppliers" />;
  // getSuppliersWithBalances() is independent of the permission checks — batched into the same
  // round-trip instead of running after them.
  const [canCreate, canEdit, canDelete, canExport, tz, suppliers] = await Promise.all([
    hasPermission(user.id, "suppliers", "create"),
    hasPermission(user.id, "suppliers", "edit"),
    hasPermission(user.id, "suppliers", "delete"),
    hasPermission(user.id, "suppliers", "export"),
    getConfiguredTimezone(),
    withPerf("navigation:suppliers", () => getSuppliersWithBalances()),
  ]);

  return (
    <>
      <PageHeader
        title="Suppliers"
        subtitle={`${suppliers.length} supplier${suppliers.length === 1 ? "" : "s"} · purchases, payments & outstanding balances`}
        actions={canCreate && <AddSupplierForm />}
      />
      <SupplierTabs />
      <SuppliersTable suppliers={suppliers} canCreate={canCreate} canEdit={canEdit} canDelete={canDelete} canExport={canExport} tz={tz} />
    </>
  );
}
