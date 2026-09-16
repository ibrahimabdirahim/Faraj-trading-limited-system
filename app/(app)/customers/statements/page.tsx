import { prisma } from "@/lib/db";
import { checkPageAccess } from "@/lib/permissions";
import { getSettings } from "@/lib/settings";
import { getConfiguredTimezone } from "@/lib/timezone";
import StatementWorkspace from "@/components/reports/StatementWorkspace";
import AccessDenied from "@/components/shared/AccessDenied";

export const dynamic = "force-dynamic";

// Statements tab (§13/§19/§29 of the Customers feature spec: its own dedicated tab, unlike
// Declarer's statement which only lives in the generic /reports hub) — reuses the exact same
// StatementWorkspace/getCustomerStatementAction/foldCustomerBalance chain as every other
// statement type, pre-scoped to Customer only (canSupplier/canBranch/canDeclarer all false).
// Deliberately no <CustomerTabs /> here — matches the existing codebase convention that every
// Reports/Statement page is its own self-contained workspace (see /reports's own page, which
// never renders any tab bar either) — reachable FROM the tab bar on other Customer pages, but
// doesn't show it once you're here.
export default async function CustomerStatementsPage() {
  const { allowed } = await checkPageAccess("customers", "view");
  if (!allowed) return <AccessDenied module="Customer Statements" />;

  const [customers, settings, tz] = await Promise.all([
    prisma.customer.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
    getSettings(),
    getConfiguredTimezone(),
  ]);

  return (
    <StatementWorkspace
      suppliers={[]} branches={[]} declarers={[]} customers={customers}
      companyName={settings.companyName} companyLogo={settings.companyLogo} tz={tz}
      canSupplier={false} canBranch={false} canDeclarer={false} canCustomer={true}
    />
  );
}
