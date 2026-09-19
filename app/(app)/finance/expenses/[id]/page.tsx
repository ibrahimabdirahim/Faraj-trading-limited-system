import Link from "next/link";
import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { getCompanyExpenseDetail } from "@/lib/expenses";
import { getBranchAccess, canAccessBranch } from "@/lib/branchAccess";
import { getConfiguredTimezone, formatLocalDate, formatLocalTime } from "@/lib/timezone";
import { companyExpenseNumber, fmtDate, money } from "@/lib/format";
import Icon from "@/components/shared/Icon";
import AccessDenied from "@/components/shared/AccessDenied";

export const dynamic = "force-dynamic";

const STATUS_LABEL: Record<string, string> = { draft: "Draft", submitted: "Submitted", approved: "Approved", rejected: "Rejected", cancelled: "Cancelled" };
const STATUS_CLASS: Record<string, string> = { draft: "missing", submitted: "pending", approved: "approved", rejected: "blocked", cancelled: "blocked" };

export default async function ExpenseDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { user, allowed } = await checkPageAccess("expense-management", "view");
  if (!allowed) return <AccessDenied module="Expenses" />;
  // canExport/params/tz/access are all mutually independent (none needs another's result) —
  // batched into one round-trip. getCompanyExpenseDetail below genuinely needs `id` from
  // `params`, so it can't join this same batch.
  const [canExport, { id }, tz, access] = await Promise.all([
    hasPermission(user.id, "expense-management", "export"),
    params,
    getConfiguredTimezone(),
    // Company expenses are branch-scoped (see getCompanyExpenses' own comment: a
    // branch-restricted caller never sees a branchId=null "company-wide" expense either, on the
    // list OR here) — "expense-management:view" alone is a generic module check, not a
    // per-branch one, so a direct URL visit must re-check the SAME branch access the list page
    // already filters by.
    getBranchAccess(user.id, user.roleRef?.key),
  ]);
  const e = await getCompanyExpenseDetail(id);
  if (!e) return <div style={{ padding: 40 }}><AccessDenied module="this expense" reason="This expense no longer exists." hint={false} /></div>;

  const canView = access.allBranches || (e.branchId ? canAccessBranch(access, e.branchId) : false);
  if (!canView) return <div style={{ padding: 40 }}><AccessDenied module="this expense" reason="You are not assigned to the branch this expense belongs to." /></div>;

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-title" style={{ fontFamily: "var(--mono)" }}>{companyExpenseNumber(e.seq)}</div>
          <div className="page-sub">{e.categoryName} · {fmtDate(e.date)}</div>
        </div>
        <div className="head-actions">
          <Link href="/finance/expenses" className="btn"><Icon name="history" className="ico" size={15} />Back</Link>
          {canExport && <Link href={`/print/expense/${e.id}`} target="_blank" className="btn"><Icon name="printer" className="ico" size={15} />Print</Link>}
        </div>
      </div>

      <div className="card" style={{ padding: 18, marginBottom: 16 }}>
        <div style={{ display: "flex", gap: 10, alignItems: "center", marginBottom: 14 }}>
          <span className={`status ${STATUS_CLASS[e.status] ?? "missing"}`}><i />{STATUS_LABEL[e.status] ?? e.status}</span>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(4,1fr)", gap: "10px 18px" }}>
          <div><div className="field-label">Category</div><div style={{ fontWeight: 650 }}>{e.categoryName}</div></div>
          <div><div className="field-label">Amount</div><div style={{ fontWeight: 650 }}>{money(e.amount, e.currency as "CDF" | "USD")}</div></div>
          <div><div className="field-label">Vendor</div><div style={{ fontWeight: 650 }}>{e.vendorName || "—"}</div></div>
          <div><div className="field-label">Branch</div><div style={{ fontWeight: 650 }}>{e.branchName || "Head Office"}</div></div>
          <div><div className="field-label">Payment Method</div><div style={{ fontWeight: 650 }}>{e.paymentMethod}</div></div>
          <div><div className="field-label">Recorded By</div><div style={{ fontWeight: 650 }}>{e.createdByName}</div></div>
          <div><div className="field-label">Created</div><div style={{ fontWeight: 650 }}>{formatLocalDate(e.createdAt, tz)} {formatLocalTime(e.createdAt, tz, { withZone: true })}</div></div>
          {e.approvedByName && <div><div className="field-label">Approved By</div><div style={{ fontWeight: 650 }}>{e.approvedByName}</div></div>}
          {e.approvedAt && <div><div className="field-label">Approved</div><div style={{ fontWeight: 650 }}>{formatLocalDate(e.approvedAt, tz)} {formatLocalTime(e.approvedAt, tz, { withZone: true })}</div></div>}
          {e.rejectedByName && <div><div className="field-label">Rejected By</div><div style={{ fontWeight: 650 }}>{e.rejectedByName}</div></div>}
          {e.rejectionReason && <div><div className="field-label">Rejection Reason</div><div style={{ fontWeight: 650 }}>{e.rejectionReason}</div></div>}
          {e.cancelledByName && <div><div className="field-label">Cancelled By</div><div style={{ fontWeight: 650 }}>{e.cancelledByName}</div></div>}
          {e.cancellationReason && <div><div className="field-label">Cancellation Reason</div><div style={{ fontWeight: 650 }}>{e.cancellationReason}</div></div>}
        </div>
        <div style={{ marginTop: 14 }}><div className="field-label">Description</div><div style={{ fontSize: 13.5 }}>{e.description}</div></div>
        {e.notes && <div style={{ marginTop: 14 }}><div className="field-label">Notes</div><div style={{ fontSize: 13.5 }}>{e.notes}</div></div>}
        {e.receiptImage && (
          <div style={{ marginTop: 14 }}>
            <div className="field-label">Receipt / Invoice</div>
            <img src={e.receiptImage} alt="Receipt" style={{ maxWidth: 320, borderRadius: 8, border: "1px solid var(--border)", marginTop: 6 }} />
          </div>
        )}
      </div>
    </>
  );
}
