import Link from "next/link";
import { checkPageAccess, hasPermission, canManageMonthlyProfit } from "@/lib/permissions";
import { prisma } from "@/lib/db";
import { getMonthlyBranchProfitList, getBranchOpeningBalances } from "@/lib/branchProfit";
import { getBranchMonthlyPerformance } from "@/lib/metrics";
import { getBranchAccess, branchIdWhere } from "@/lib/branchAccess";
import { getSettings } from "@/lib/settings";
import { getConfiguredTimezone } from "@/lib/timezone";
import { getDeletedMonthlyBranchProfitCount } from "@/app/actions";
import AccessDenied from "@/components/shared/AccessDenied";
import PageHeader from "@/components/shared/PageHeader";
import Icon from "@/components/shared/Icon";
import ProfitEntryForm from "@/components/branchProfit/ProfitEntryForm";
import ProfitTable from "@/components/branchProfit/ProfitTable";
import PerformanceComparisonTable from "@/components/branchProfit/PerformanceComparisonTable";
import BranchOpeningBalanceForm from "@/components/branchProfit/BranchOpeningBalanceForm";

export const dynamic = "force-dynamic";

// Technical identifiers (permission module "monthly-branch-profit", this route, the underlying
// Prisma model) are unchanged from the original module — only the user-facing name grew richer
// once this page started combining the manual profit entry with real operational data below.
export default async function MonthlyBranchProfitPage() {
  const { user, allowed } = await checkPageAccess("monthly-branch-profit", "view");
  // Hard rule, independent of the per-user permission matrix — Super Administrator and General
  // Administrator ONLY, unlike every other admin-tier privilege in this app (see
  // canManageMonthlyProfit's comment in lib/permissionTypes.ts).
  if (!allowed || !canManageMonthlyProfit(user.roleRef?.key)) {
    return <AccessDenied module="Monthly Branch Performance" reason="Monthly Branch Performance is restricted to Super Administrator and General Administrator." />;
  }
  const now = new Date();
  // canManageMonthlyProfit already restricts this whole page to Super/General Administrator —
  // both admin-tier, so getBranchAccess always resolves allBranches:true for anyone who can
  // reach this page today. Threaded through anyway for defense-in-depth/consistency with every
  // other branch-scoped page, in case that hard rule is ever relaxed later.
  const access = await getBranchAccess(user.id, user.roleRef?.key);
  const [canCreate, canEdit, canDelete, canExport, branches, rows, performanceRows, openingBalances, settings, trashedCount, tz] = await Promise.all([
    hasPermission(user.id, "monthly-branch-profit", "create"),
    hasPermission(user.id, "monthly-branch-profit", "edit"),
    hasPermission(user.id, "monthly-branch-profit", "delete"),
    hasPermission(user.id, "monthly-branch-profit", "export"),
    prisma.branch.findMany({ where: { type: "branch", active: true, ...branchIdWhere(access) }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } }),
    getMonthlyBranchProfitList(access.allBranches ? {} : { branchIds: access.branchIds }),
    getBranchMonthlyPerformance(now.getMonth() + 1, now.getFullYear(), access.allBranches ? undefined : access.branchIds),
    getBranchOpeningBalances(access.allBranches ? undefined : access.branchIds),
    getSettings(),
    getDeletedMonthlyBranchProfitCount(),
    getConfiguredTimezone(),
  ]);

  return (
    <>
      <PageHeader
        title="Monthly Branch Performance"
        subtitle="The official month-end profit each branch reports to Head Office, alongside its real operational activity"
        actions={<>
          <Link href="/monthly-branch-profit/trash" className="btn"><Icon name="trash" className="ico" size={15} />Trash{trashedCount > 0 ? ` (${trashedCount})` : ""}</Link>
          {canEdit && <BranchOpeningBalanceForm branches={branches} existing={openingBalances} tz={tz} />}
          {canCreate && <ProfitEntryForm branches={branches} />}
        </>}
      />

      <div style={{ marginBottom: 16 }}>
        <PerformanceComparisonTable initialMonth={now.getMonth() + 1} initialYear={now.getFullYear()} initialRows={performanceRows} canExport={canExport} settings={settings} tz={tz} />
      </div>

      <div style={{ fontSize: 13.5, fontWeight: 630, margin: "0 0 8px" }}>All Recorded Profit Entries</div>
      <ProfitTable rows={rows} branches={branches} canEdit={canEdit && canManageMonthlyProfit(user.roleRef?.key)} canDelete={canDelete && canManageMonthlyProfit(user.roleRef?.key)} canExport={canExport} tz={tz} />
    </>
  );
}
