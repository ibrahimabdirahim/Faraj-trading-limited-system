import { prisma } from "@/lib/db";
import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { getBranchAccess, branchWhere, branchIdWhere } from "@/lib/branchAccess";
import BranchAccountsTabs from "@/components/branches/accounts/BranchAccountsTabs";
import RecordBranchGoodsSettlementForm from "@/components/branches/accounts/RecordBranchGoodsSettlementForm";
import BranchGoodsSettlementsTable from "@/components/branches/accounts/BranchGoodsSettlementsTable";
import type { BranchGoodsSettlementRow } from "@/components/branches/accounts/BranchGoodsSettlementRowActions";
import AccessDenied from "@/components/shared/AccessDenied";
import { fmtDateInput, warehouseDisplayName } from "@/lib/format";
import { getConfiguredTimezone } from "@/lib/timezone";

export const dynamic = "force-dynamic";

export default async function BranchGoodsSettlementPage() {
  const { user, allowed } = await checkPageAccess("branches", "view");
  if (!allowed) return <AccessDenied module="Goods Settlement" />;
  // access is independent of the permission checks — batched into the same round-trip instead
  // of a trailing sequential single-await.
  const [canCreate, canEdit, canDelete, canApprove, canExport, tz, access] = await Promise.all([
    hasPermission(user.id, "branches", "create"),
    hasPermission(user.id, "branches", "edit"),
    hasPermission(user.id, "branches", "delete"),
    hasPermission(user.id, "branches", "approve"),
    hasPermission(user.id, "branches", "export"),
    getConfiguredTimezone(),
    getBranchAccess(user.id, user.roleRef?.key),
  ]);
  const [settlements, branches] = await Promise.all([
    prisma.branchGoodsSettlement.findMany({ where: branchWhere(access), orderBy: [{ date: "desc" }, { id: "desc" }], include: { branch: true, centralBranch: true, lines: true }, take: 300 }),
    prisma.branch.findMany({ where: { type: "branch", active: true, ...branchIdWhere(access) }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } }),
  ]);

  const rows: BranchGoodsSettlementRow[] = settlements.map((s) => ({
    id: s.id, version: s.version, seq: s.seq, branchId: s.branchId, branchName: s.branch.name,
    centralBranchId: s.centralBranchId, centralBranchName: s.centralBranch ? warehouseDisplayName(s.centralBranch.name, s.centralBranch.type) : null,
    date: fmtDateInput(s.date), currency: s.currency, totalValue: s.totalValue, notes: s.notes, status: s.status,
    amountCdf: s.amountCdf, amountUsd: s.amountUsd, exchangeRate: s.exchangeRate, goodsAccounted: s.goodsAccounted,
    lines: s.lines.map((l) => ({ productId: l.productId, productName: l.productName, quantity: l.quantity, unitCost: l.unitCost, lineTotal: l.lineTotal })),
  }));

  return (
    <>
      <div className="page-head">
        <div><div className="page-title">Goods Settlement</div><div className="page-sub">Return physical goods from a branch back to Central Stock</div></div>
        <div className="head-actions">{canCreate && <RecordBranchGoodsSettlementForm branches={branches} tz={tz} />}</div>
      </div>
      <BranchAccountsTabs />
      {branches.length === 0 && (
        <div className="notice" style={{ marginBottom: 16 }}>No branch assigned to your account — goods settlements can&apos;t be recorded here.</div>
      )}
      <BranchGoodsSettlementsTable rows={rows} branches={branches} canEdit={canEdit} canApprove={canApprove} canDelete={canDelete} canExport={canExport} tz={tz} />
    </>
  );
}
