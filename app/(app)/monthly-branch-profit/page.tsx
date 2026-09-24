import Link from "next/link";
import { checkPageAccess, hasPermission, canManageMonthlyProfit } from "@/lib/permissions";
import { prisma } from "@/lib/db";
import { getMonthlyBranchProfitList, getBranchOpeningBalances } from "@/lib/branchProfit";
import { getProfitAdjustmentHistory } from "@/lib/branchProfitAdjustment";
import { getBranchMonthlyPerformance, startOfToday } from "@/lib/metrics";
import { getBranchAccess, branchIdWhere } from "@/lib/branchAccess";
import { getSettings } from "@/lib/settings";
import { getConfiguredTimezone } from "@/lib/timezone";
import { getDeletedMonthlyBranchProfitCount } from "@/app/actions";
import AccessDenied from "@/components/shared/AccessDenied";
import PageHeader from "@/components/shared/PageHeader";
import Icon from "@/components/shared/Icon";
import PaymentsTypeSwitch from "@/components/suppliers/PaymentsTypeSwitch";
import ProfitEntryForm from "@/components/branchProfit/ProfitEntryForm";
import ProfitTable from "@/components/branchProfit/ProfitTable";
import PerformanceComparisonTable from "@/components/branchProfit/PerformanceComparisonTable";
import BranchOpeningBalanceForm from "@/components/branchProfit/BranchOpeningBalanceForm";
import ProfitAdjustmentForm from "@/components/branchProfit/ProfitAdjustmentForm";
import ProfitAdjustmentsPanel from "@/components/branchProfit/ProfitAdjustmentsPanel";
import ProfitAdjustmentHistory from "@/components/branchProfit/ProfitAdjustmentHistory";

export const dynamic = "force-dynamic";

// Technical identifiers (permission module "monthly-branch-profit", this route, the underlying
// Prisma model) are unchanged from the original module — only the user-facing name grew richer
// once this page started combining the manual profit entry with real operational data below.
//
// 2026-09-24 "Monthly Branch Profit Adjustment": the same page now carries three sections —
// Branch Performance (the existing comparison table + recorded entries, unchanged and default),
// Profit Adjustments, and Adjustment History — plus a "Profit Adjustments" header action. Every
// adjustment figure the page shows comes from the one canonical calculation (lib/metrics.ts →
// lib/profitAdjustmentMath.ts); adjustments are management reporting only and are gated by the
// exact same permission + canManageMonthlyProfit rule as everything else here.
export default async function MonthlyBranchProfitPage() {
  const { user, allowed } = await checkPageAccess("monthly-branch-profit", "view");
  // Hard rule, independent of the per-user permission matrix — Super Administrator and General
  // Administrator ONLY, unlike every other admin-tier privilege in this app (see
  // canManageMonthlyProfit's comment in lib/permissionTypes.ts).
  if (!allowed || !canManageMonthlyProfit(user.roleRef?.key)) {
    return <AccessDenied module="Monthly Branch Performance" reason="Monthly Branch Performance is restricted to Super Administrator and General Administrator." />;
  }
  // canManageMonthlyProfit already restricts this whole page to Super/General Administrator —
  // both admin-tier, so getBranchAccess always resolves allBranches:true for anyone who can
  // reach this page today. Threaded through anyway for defense-in-depth/consistency with every
  // other branch-scoped page, in case that hard rule is ever relaxed later.
  const [access, tz] = await Promise.all([getBranchAccess(user.id, user.roleRef?.key), getConfiguredTimezone()]);
  // UTC getters on a UTC-midnight-anchored business "today" (startOfToday(tz)) — never local
  // getters on a fresh `new Date()`, which resolved "current month/year" against the server's
  // own ambient timezone instead of the configured company one, same bug already fixed in this
  // page's own /api/monthly-performance-data refetch endpoint (2026-09-17 "LIVE server showing
  // incorrect dates" investigation) — this page's own first render must resolve the identical
  // default, or the initial paint and the client's own month/year refetch would disagree.
  const now = startOfToday(tz);
  const branchScope = access.allBranches ? undefined : access.branchIds;
  const [canCreate, canEdit, canDelete, canExport, branches, rows, performanceRows, openingBalances, settings, trashedCount, adjustments] = await Promise.all([
    hasPermission(user.id, "monthly-branch-profit", "create"),
    hasPermission(user.id, "monthly-branch-profit", "edit"),
    hasPermission(user.id, "monthly-branch-profit", "delete"),
    hasPermission(user.id, "monthly-branch-profit", "export"),
    prisma.branch.findMany({ where: { type: "branch", active: true, ...branchIdWhere(access) }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } }),
    getMonthlyBranchProfitList(access.allBranches ? {} : { branchIds: access.branchIds }),
    getBranchMonthlyPerformance(now.getUTCMonth() + 1, now.getUTCFullYear(), branchScope),
    getBranchOpeningBalances(branchScope),
    getSettings(),
    getDeletedMonthlyBranchProfitCount(),
    getProfitAdjustmentHistory(branchScope ? { branchIds: branchScope } : {}),
  ]);
  const manage = canManageMonthlyProfit(user.roleRef?.key);
  const adjCanCreate = canCreate && manage;
  const adjCanEdit = canEdit && manage;
  const adjCanDelete = canDelete && manage;

  return (
    <>
      <PageHeader
        title="Monthly Branch Performance"
        subtitle="The official month-end profit each branch reports to Head Office, alongside its real operational activity"
        actions={<>
          <Link href="/monthly-branch-profit/trash" className="btn"><Icon name="trash" className="ico" size={15} />Trash{trashedCount > 0 ? ` (${trashedCount})` : ""}</Link>
          {canEdit && <BranchOpeningBalanceForm branches={branches} existing={openingBalances} tz={tz} />}
          {adjCanCreate && <ProfitAdjustmentForm branches={branches} tz={tz} label="Profit Adjustments" icon="transfer" />}
          {canCreate && <ProfitEntryForm branches={branches} tz={tz} />}
        </>}
      />

      <PaymentsTypeSwitch
        idPrefix="monthly-profit"
        label="Monthly Branch Performance sections"
        tabs={[
          {
            key: "performance", label: "Branch Performance", action: null,
            panel: (
              <>
                <div style={{ marginBottom: 16 }}>
                  <PerformanceComparisonTable initialMonth={now.getUTCMonth() + 1} initialYear={now.getUTCFullYear()} initialRows={performanceRows} canExport={canExport} settings={settings} tz={tz} />
                </div>
                <div style={{ fontSize: 13.5, fontWeight: 630, margin: "0 0 8px" }}>All Recorded Profit Entries</div>
                <ProfitTable rows={rows} branches={branches} canEdit={canEdit && manage} canDelete={canDelete && manage} canExport={canExport} tz={tz} />
              </>
            ),
          },
          {
            key: "adjustments", label: "Profit Adjustments", action: null,
            panel: <ProfitAdjustmentsPanel batches={adjustments} branches={branches} canCreate={adjCanCreate} canEdit={adjCanEdit} canDelete={adjCanDelete} tz={tz} />,
          },
          {
            key: "history", label: "Adjustment History", action: null,
            panel: <ProfitAdjustmentHistory batches={adjustments} branches={branches} canEdit={adjCanEdit} canDelete={adjCanDelete} tz={tz} withFilters title="Adjustment History" />,
          },
        ]}
      />
    </>
  );
}
