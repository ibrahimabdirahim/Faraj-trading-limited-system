import { prisma } from "@/lib/db";
import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { getBranchesWithGoodsBalances } from "@/lib/metrics";
import { getBranchAccess, branchIdWhere } from "@/lib/branchAccess";
import BranchAccountsTabs from "@/components/branches/accounts/BranchAccountsTabs";
import BranchGoodsOpeningBalanceForm from "@/components/branches/accounts/BranchGoodsOpeningBalanceForm";
import BranchAccountsListTable, { type BranchAccountRow } from "@/components/branches/accounts/BranchAccountsListTable";
import AccessDenied from "@/components/shared/AccessDenied";
import PageHeader from "@/components/shared/PageHeader";
import { getConfiguredTimezone } from "@/lib/timezone";

export const dynamic = "force-dynamic";

export default async function BranchAccountsListPage() {
  const { user, allowed } = await checkPageAccess("branches", "view");
  if (!allowed) return <AccessDenied module="Branch Accounts" />;
  // canEdit/access are independent of each other (neither needs the other's result) — batched
  // instead of two sequential single-awaits.
  const [canEdit, canSetOpening, access] = await Promise.all([
    hasPermission(user.id, "branches", "edit"),
    hasPermission(user.id, "branches", "approve"), // changing an opening goods balance needs branches:approve (2026-11-05)
    getBranchAccess(user.id, user.roleRef?.key),
  ]);
  const [balances, branches, tz] = await Promise.all([
    getBranchesWithGoodsBalances(access.allBranches ? undefined : access.branchIds),
    prisma.branch.findMany({ where: { type: "branch", active: true, ...branchIdWhere(access) }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } }),
    getConfiguredTimezone(),
  ]);

  const openingRows = balances
    .filter((b) => b.openingEffectiveDate)
    .map((b) => ({ branchId: b.id, amountCdf: b.openingCdf, amountUsd: b.openingUsd, effectiveDate: b.openingEffectiveDate, notes: b.openingNote }));

  const rows: BranchAccountRow[] = balances.map((b) => ({
    id: b.id, name: b.name, manager: b.manager,
    openingCdf: b.openingCdf, openingUsd: b.openingUsd,
    dispatchedCdf: b.dispatchedCdf, dispatchedUsd: b.dispatchedUsd,
    givenCdf: b.givenCdf, givenUsd: b.givenUsd,
    expensedCdf: b.expensedCdf, expensedUsd: b.expensedUsd,
    paidCdf: b.paidCdf, paidUsd: b.paidUsd,
    balanceCdf: b.balanceCdf, balanceUsd: b.balanceUsd,
  }));

  return (
    <>
      <PageHeader
        title="Branch Accounts"
        actions={canSetOpening && <BranchGoodsOpeningBalanceForm branches={branches} existing={openingRows} tz={tz} />}
      />
      <BranchAccountsTabs />
      <BranchAccountsListTable rows={rows} branches={branches} openingRows={openingRows} canEdit={canSetOpening} tz={tz} />
    </>
  );
}
