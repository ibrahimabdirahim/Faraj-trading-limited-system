import { prisma } from "@/lib/db";
import { requireBranchManagerPage } from "@/lib/branchManagerAccess";
import { hasPermission } from "@/lib/permissions";
import { fmtDateInput, warehouseDisplayName } from "@/lib/format";
import { getConfiguredTimezone } from "@/lib/timezone";
import RecordBranchGoodsSettlementForm from "@/components/branches/accounts/RecordBranchGoodsSettlementForm";
import BranchGoodsSettlementsTable from "@/components/branches/accounts/BranchGoodsSettlementsTable";
import type { BranchGoodsSettlementRow } from "@/components/branches/accounts/BranchGoodsSettlementRowActions";
import AccessDenied from "@/components/shared/AccessDenied";
import PageHeader from "@/components/shared/PageHeader";
import { NoBranchAssigned } from "@/components/branch-manager/NoBranchAssigned";

export const dynamic = "force-dynamic";

// /branch-manager/goods-settlement (2026-10-01 "Branch Manager screen redesign") — the Admin Goods
// Settlement workflow for the manager's own branch: the same RecordBranchGoodsSettlementForm →
// the existing create-settlement action (branches:create + checkBranchAccess), the same table and row actions,
// the same BranchGoodsSettlement rows Admin lists under Branches → Accounts → Goods Settlement. The
// query is bound to the server-resolved branch id; the form's branch list is that one branch only.
export default async function BranchManagerGoodsSettlementPage({ searchParams }: { searchParams: Promise<{ new?: string }> }) {
  const { user, allowed, branch } = await requireBranchManagerPage("branches", "view");
  if (!allowed) return <AccessDenied module="Goods Settlement" />;
  if (!branch) return <NoBranchAssigned />;
  const autoOpen = (await searchParams).new === "1"; // the dashboard tile: open the form at once
  const [canCreate, canEdit, canDelete, canApprove, canExport, tz, settlements] = await Promise.all([
    hasPermission(user.id, "branches", "create"), hasPermission(user.id, "branches", "edit"), hasPermission(user.id, "branches", "delete"),
    hasPermission(user.id, "branches", "approve"), hasPermission(user.id, "branches", "export"), getConfiguredTimezone(),
    prisma.branchGoodsSettlement.findMany({ where: { branchId: branch.id }, orderBy: [{ date: "desc" }, { id: "desc" }], include: { branch: true, centralBranch: true, lines: true }, take: 300 }),
  ]);
  const rows: BranchGoodsSettlementRow[] = settlements.map((s) => ({
    id: s.id, version: s.version, seq: s.seq, branchId: s.branchId, branchName: s.branch.name,
    centralBranchId: s.centralBranchId, centralBranchName: s.centralBranch ? warehouseDisplayName(s.centralBranch.name, s.centralBranch.type) : null,
    date: fmtDateInput(s.date), currency: s.currency, totalValue: s.totalValue, notes: s.notes, status: s.status,
    amountCdf: s.amountCdf, amountUsd: s.amountUsd, exchangeRate: s.exchangeRate, goodsAccounted: s.goodsAccounted,
    lines: s.lines.map((l) => ({ productId: l.productId, productName: l.productName, quantity: l.quantity, unitCost: l.unitCost, lineTotal: l.lineTotal })),
    mine: canCreate && s.createdById === user.id,
  }));
  const branches = [{ id: branch.id, name: branch.name }];
  return (
    <>
      <PageHeader title="Goods Settlement" subtitle={`${branch.name} · settle dispatched goods`} actions={canCreate ? <RecordBranchGoodsSettlementForm branches={branches} tz={tz} autoOpen={autoOpen} lockPrices /> : undefined} />
      <BranchGoodsSettlementsTable rows={rows} branches={branches} canEdit={canEdit} canApprove={canApprove} canDelete={canDelete} canExport={canExport} tz={tz} lockPrices />
    </>
  );
}
