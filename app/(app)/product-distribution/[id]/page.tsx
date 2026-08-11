import Link from "next/link";
import { checkPageAccess, hasPermission, ADMIN_TIER_ROLE_KEYS, type RoleKey } from "@/lib/permissions";
import { getDistributionDetail } from "@/lib/distribution";
import { getBranchAccess, canAccessBranch } from "@/lib/branchAccess";
import { prisma } from "@/lib/db";
import { distributionNumber, fmt, fmtDate, fmtTime } from "@/lib/format";
import Icon from "@/components/shared/Icon";
import AccessDenied from "@/components/shared/AccessDenied";
import BranchConfirmationsTable from "@/components/distribution/BranchConfirmationsTable";

export const dynamic = "force-dynamic";

const STATUS_LABEL: Record<string, string> = { draft: "Draft", submitted: "Submitted", approved: "Approved", completed: "Completed", cancelled: "Cancelled" };
const STATUS_CLASS: Record<string, string> = { draft: "missing", submitted: "pending", approved: "pending", completed: "approved", cancelled: "blocked" };

export default async function DistributionDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { user, allowed } = await checkPageAccess("product-distribution", "view");
  if (!allowed) return <AccessDenied module="Product Distribution" />;
  const canExport = await hasPermission(user.id, "product-distribution", "export");

  const { id } = await params;
  const d = await getDistributionDetail(id);
  if (!d) return <div style={{ padding: 40 }}><AccessDenied module="this distribution" reason="This distribution no longer exists." hint={false} /></div>;

  // A distribution touches two branches — visiting its URL directly must still require the
  // viewer be authorized for the warehouse OR at least one destination branch, same rule the
  // list page's filter already applies (see product-distribution/page.tsx).
  const access = await getBranchAccess(user.id, user.roleRef?.key);
  const canViewDistribution = canAccessBranch(access, d.warehouse.id) || d.branchBreakdown.some((b) => canAccessBranch(access, b.branchId));
  if (!canViewDistribution) return <div style={{ padding: 40 }}><AccessDenied module="this distribution" reason="You are not assigned to any branch involved in this distribution." /></div>;

  // Who can use the "Confirm Receipt" button on this page, and for which branches — Super
  // Admin/General Admin/IT Admin (or anyone with allBranches) can confirm on behalf of any
  // branch; anyone else with the "confirm" permission can only confirm a branch they're
  // individually assigned to (same rule confirmDistributionReceipt itself enforces).
  const canConfirm = await hasPermission(user.id, "product-distribution", "confirm");
  const canConfirmAnyBranch = canConfirm && (user.allBranches || ADMIN_TIER_ROLE_KEYS.includes(user.roleRef?.key as RoleKey));
  const ownBranches = canConfirm && !canConfirmAnyBranch
    ? await prisma.userBranch.findMany({ where: { userId: user.id }, select: { branchId: true } })
    : [];
  const canConfirmBranchIds = canConfirmAnyBranch ? d.branchBreakdown.map((b) => b.branchId) : ownBranches.map((b) => b.branchId);

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-title" style={{ fontFamily: "var(--mono)" }}>{distributionNumber(d.seq)}</div>
          <div className="page-sub">{d.warehouse.name} → {d.totalBranches} branch{d.totalBranches === 1 ? "" : "es"} · {fmtDate(d.date)}</div>
        </div>
        <div className="head-actions">
          <Link href="/product-distribution" className="btn"><Icon name="history" className="ico" size={15} />Back</Link>
          {canExport && <Link href={`/print/distribution/${d.id}`} target="_blank" className="btn"><Icon name="printer" className="ico" size={15} />Print</Link>}
        </div>
      </div>

      <div className="card" style={{ padding: 18, marginBottom: 16 }}>
        <div style={{ display: "flex", gap: 10, alignItems: "center", marginBottom: 14 }}>
          <span className={`status ${STATUS_CLASS[d.status] ?? "missing"}`}><i />{STATUS_LABEL[d.status] ?? d.status}</span>
          {d.hasDiscrepancy && <span className="status blocked"><i />Discrepancy</span>}
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(4,1fr)", gap: "10px 18px" }}>
          <div><div className="field-label">Warehouse</div><div style={{ fontWeight: 650 }}>{d.warehouse.name}</div></div>
          <div><div className="field-label">Branches</div><div style={{ fontWeight: 650 }}>{d.totalBranches}</div></div>
          <div><div className="field-label">Products</div><div style={{ fontWeight: 650 }}>{d.totalProducts}</div></div>
          <div><div className="field-label">Total Quantity</div><div style={{ fontWeight: 650 }}>{fmt(d.totalQtySent)}</div></div>
          <div><div className="field-label">Total Stock Value</div><div style={{ fontWeight: 650 }}>
            {d.totalStockValueCdf ? `${fmt(d.totalStockValueCdf)} CDF` : ""}
            {d.totalStockValueCdf && d.totalStockValueUsd ? " · " : ""}
            {d.totalStockValueUsd ? `$${fmt(d.totalStockValueUsd, 2)}` : ""}
            {!d.totalStockValueCdf && !d.totalStockValueUsd ? "0 CDF" : ""}
          </div></div>
          <div><div className="field-label">Created By</div><div style={{ fontWeight: 650 }}>{d.createdByName}</div></div>
          <div><div className="field-label">Created</div><div style={{ fontWeight: 650 }}>{fmtDate(d.createdAt)} {fmtTime(d.createdAt)}</div></div>
          {d.approvedByName && <div><div className="field-label">Approved By</div><div style={{ fontWeight: 650 }}>{d.approvedByName}</div></div>}
          {d.approvedAt && <div><div className="field-label">Approved</div><div style={{ fontWeight: 650 }}>{fmtDate(d.approvedAt)} {fmtTime(d.approvedAt)}</div></div>}
          {d.cancelledByName && <div><div className="field-label">Cancelled By</div><div style={{ fontWeight: 650 }}>{d.cancelledByName}</div></div>}
          {d.cancellationReason && <div><div className="field-label">Cancellation Reason</div><div style={{ fontWeight: 650 }}>{d.cancellationReason}</div></div>}
        </div>
        {d.note && <div style={{ marginTop: 14 }}><div className="field-label">Notes</div><div style={{ fontSize: 13.5 }}>{d.note}</div></div>}
      </div>

      <BranchConfirmationsTable
        distributionId={d.id} branchBreakdown={d.branchBreakdown} lines={d.lines} canConfirmBranchIds={canConfirmBranchIds}
      />

      <div className="card table-wrap">
        <table>
          <thead><tr><th>Branch</th><th>Product</th><th>Sent</th><th>Confirmed</th><th className="num">Unit Cost</th><th className="num">Stock Value</th><th>Note</th></tr></thead>
          <tbody>
            {d.lines.map((l) => (
              <tr key={l.id}>
                <td className="t-sub">{l.branchName}</td>
                <td className="t-name">{l.productName}</td>
                <td className="num">{fmt(l.quantitySent)} {l.unit}</td>
                <td className="num">{l.quantityConfirmed === null ? "—" : `${fmt(l.quantityConfirmed)} ${l.unit}`}</td>
                <td className="num">{fmt(l.unitCost)} {l.unitCostCurrency}</td>
                <td className="num">{fmt(l.stockValue)} {l.unitCostCurrency}</td>
                <td className="t-sub">{l.note || "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
