import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { getCustomersWithBalances } from "@/lib/customers";
import { withPerf } from "@/lib/perfMonitor";
import CustomerTabs from "@/components/customers/CustomerTabs";
import CustomersTable from "@/components/customers/CustomersTable";
import CustomerForm from "@/components/customers/CustomerForm";
import AccessDenied from "@/components/shared/AccessDenied";
import PageHeader from "@/components/shared/PageHeader";
import { getConfiguredTimezone } from "@/lib/timezone";

export const dynamic = "force-dynamic";

// Customer List (§3/§29 of the Customers feature spec) — mirrors the Suppliers page exactly:
// PageHeader + grouped-operation tab bar + a single balances table, using
// getCustomersWithBalances (lib/customers.ts), the one canonical Customer balance source.
export default async function CustomersPage() {
  const { user, allowed } = await checkPageAccess("customers", "view");
  if (!allowed) return <AccessDenied module="Customers" />;
  const [canCreate, canEdit, canDelete, canPay, tz] = await Promise.all([
    hasPermission(user.id, "customers", "create"),
    hasPermission(user.id, "customers", "edit"),
    hasPermission(user.id, "customers", "delete"),
    hasPermission(user.id, "customers", "create"),
    getConfiguredTimezone(),
  ]);

  const customers = await withPerf("navigation:customers", () => getCustomersWithBalances());

  return (
    <>
      <PageHeader
        title="Customers"
        subtitle="Customer accounts, sales, payments and statements"
        actions={canCreate && <CustomerForm />}
      />
      <CustomerTabs />
      <CustomersTable rows={customers} canEdit={canEdit} canDelete={canDelete} canPay={canPay} tz={tz} />
    </>
  );
}
