import Link from "next/link";
import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { getDeclarersWithBalances } from "@/lib/declarers";
import SupplierTabs from "@/components/suppliers/SupplierTabs";
import DeclarersTable from "@/components/suppliers/DeclarersTable";
import DeclarerForm from "@/components/suppliers/DeclarerForm";
import AccessDenied from "@/components/shared/AccessDenied";
import PageHeader from "@/components/shared/PageHeader";
import Icon from "@/components/shared/Icon";

export const dynamic = "force-dynamic";

export default async function DeclarersPage() {
  const { user, allowed } = await checkPageAccess("suppliers", "view");
  if (!allowed) return <AccessDenied module="Declarers" />;
  const [canCreate, canEdit, canDelete] = await Promise.all([
    hasPermission(user.id, "suppliers", "create"),
    hasPermission(user.id, "suppliers", "edit"),
    hasPermission(user.id, "suppliers", "delete"),
  ]);

  const declarers = await getDeclarersWithBalances();

  return (
    <>
      <PageHeader
        title="Declarers"
        subtitle={`${declarers.length} declarer${declarers.length === 1 ? "" : "s"} · customs/import clearance, Declarer Stock & fees`}
        actions={
          <>
            <Link href="/suppliers/declarers/reports" className="btn"><Icon name="report" size={15} className="ico" />Declarer Reports</Link>
            {canCreate && <DeclarerForm />}
          </>
        }
      />
      <SupplierTabs />
      <DeclarersTable rows={declarers} canEdit={canEdit} canDelete={canDelete} canPay={canCreate} />
    </>
  );
}
