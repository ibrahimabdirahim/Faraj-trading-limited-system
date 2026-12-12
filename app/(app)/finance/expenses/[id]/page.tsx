import Link from "next/link";
import { prisma } from "@/lib/db";
import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { getCompanyExpenseDetail, getExpenseCategories, withReportingAmounts } from "@/lib/expenses";
import ExpenseRateSummary from "@/components/expenses/ExpenseRateSummary";
import { getCompanyExpenseBalanceContext } from "@/app/actions";
import { getBranchAccess, canAccessBranch, branchIdWhere } from "@/lib/branchAccess";
import { getConfiguredTimezone, formatLocalDate, formatLocalTime } from "@/lib/timezone";
import { companyExpenseNumber, fmtDate, fmt, money } from "@/lib/format";
import Icon from "@/components/shared/Icon";
import AccessDenied from "@/components/shared/AccessDenied";
import NewExpenseForm from "@/components/expenses/NewExpenseForm";

export const dynamic = "force-dynamic";

const STATUS_LABEL: Record<string, string> = { draft: "Draft", submitted: "Submitted", approved: "Approved", rejected: "Rejected", cancelled: "Cancelled" };
const STATUS_CLASS: Record<string, string> = { draft: "missing", submitted: "pending", approved: "approved", rejected: "blocked", cancelled: "blocked" };

export default async function ExpenseDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { user, allowed } = await checkPageAccess("expense-management", "view");
  if (!allowed) return <AccessDenied module="Expenses" />;
  // canExport/params/tz/access are all mutually independent (none needs another's result) —
  // batched into one round-trip. getCompanyExpenseDetail below genuinely needs `id` from
  // `params`, so it can't join this same batch.
  const [canExport, canEdit, { id }, tz, access] = await Promise.all([
    hasPermission(user.id, "expense-management", "export"),
    hasPermission(user.id, "expense-management", "edit"),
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
  // Branch balance impact (2026-09-27) — only for an expense saved under the branch-balance rule;
  // before/after from the ONE canonical fold (see getCompanyExpenseBalanceContext). Null for a
  // Head Office expense or one saved before the rule existed.
  const impact = e.affectsBranchBalance ? await getCompanyExpenseBalanceContext(e.id) : null;
  const cur = e.currency as "CDF" | "USD";
  const [{ reporting }] = await withReportingAmounts([e]);
  // Edit (2026-09-28 "General Expense: Add Edit and Opening Balance") — same gate ExpenseRowActions
  // already uses on the list (canShowEdit = ["draft","rejected"].includes(status) && canEdit): an
  // approved expense must be unapproved first, same asymmetry as every other approval workflow in
  // this app. categories/branches are only fetched once we know the caller can actually view/edit
  // this record — never needed for a denied/missing expense above.
  const canShowEdit = canEdit && ["draft", "rejected"].includes(e.status);
  const [categories, branches] = await Promise.all([
    getExpenseCategories(false),
    prisma.branch.findMany({ where: { type: "branch", active: true, ...branchIdWhere(access) }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } }),
  ]);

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
          {canShowEdit && (
            <NewExpenseForm
              type={e.affectsBranchBalance ? "settlement" : "general"} categories={categories} branches={branches} expenseId={e.id} tz={tz}
              trigger={<button type="button" className="btn"><Icon name="edit" className="ico" size={15} />Edit</button>}
            />
          )}
        </div>
      </div>

      <div className="card" style={{ padding: 18, marginBottom: 16 }}>
        <div style={{ display: "flex", gap: 10, alignItems: "center", marginBottom: 14 }}>
          <span className={`status ${STATUS_CLASS[e.status] ?? "missing"}`}><i />{STATUS_LABEL[e.status] ?? e.status}</span>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(4,1fr)", gap: "10px 18px" }}>
          <div><div className="field-label">Type</div><div style={{ fontWeight: 650 }}>{e.affectsBranchBalance ? "Expense Settlement" : "General Expense"}</div></div>
          <div><div className="field-label">Category</div><div style={{ fontWeight: 650 }}>{e.categoryName}</div></div>
          <div><div className="field-label">Amount</div><div style={{ fontWeight: 650 }}>{money(e.amount, e.currency as "CDF" | "USD")}</div></div>
          <div><div className="field-label">Vendor</div><div style={{ fontWeight: 650 }}>{e.vendorName || "—"}</div></div>
          <div><div className="field-label">Branch</div><div style={{ fontWeight: 650 }}>{e.branchName || "Head Office"}</div></div>
          {!e.affectsBranchBalance && <div><div className="field-label">Paid From</div><div style={{ fontWeight: 650 }}>{e.paidByBranchName ? `${e.paidByBranchName} (branch money)` : "Company cash"}</div></div>}
          <div><div className="field-label">Payment Method</div><div style={{ fontWeight: 650 }}>{e.paymentMethod}</div></div>
          <div><div className="field-label">Effect on category balance</div><div style={{ fontWeight: 650 }}>{e.balanceEffect === "decrease" ? "Decrease" : "Increase"}</div></div>
          {e.exchangeRate != null && <div><div className="field-label">Exchange Rate</div><div style={{ fontWeight: 650 }} className="num">1 USD = {fmt(e.exchangeRate)} CDF</div></div>}
          <div><div className="field-label">Recorded By</div><div style={{ fontWeight: 650 }}>{e.createdByName}</div></div>
          <div><div className="field-label">Created</div><div style={{ fontWeight: 650 }}>{formatLocalDate(e.createdAt, tz)} {formatLocalTime(e.createdAt, tz, { withZone: true })}</div></div>
          {e.approvedByName && <div><div className="field-label">Approved By</div><div style={{ fontWeight: 650 }}>{e.approvedByName}</div></div>}
          {e.approvedAt && <div><div className="field-label">Approved</div><div style={{ fontWeight: 650 }}>{formatLocalDate(e.approvedAt, tz)} {formatLocalTime(e.approvedAt, tz, { withZone: true })}</div></div>}
          {e.rejectedByName && <div><div className="field-label">Rejected By</div><div style={{ fontWeight: 650 }}>{e.rejectedByName}</div></div>}
          {e.rejectionReason && <div><div className="field-label">Rejection Reason</div><div style={{ fontWeight: 650 }}>{e.rejectionReason}</div></div>}
          {e.cancelledByName && <div><div className="field-label">Cancelled By</div><div style={{ fontWeight: 650 }}>{e.cancelledByName}</div></div>}
          {e.cancellationReason && <div><div className="field-label">Cancellation Reason</div><div style={{ fontWeight: 650 }}>{e.cancellationReason}</div></div>}
        </div>
        <ExpenseRateSummary conversion={reporting[cur === "USD" ? "CDF" : "USD"]} savedRate={e.exchangeRate} />
        <div style={{ marginTop: 14 }}><div className="field-label">Description</div><div style={{ fontSize: 13.5 }}>{e.description}</div></div>
        {e.notes && <div style={{ marginTop: 14 }}><div className="field-label">Notes</div><div style={{ fontSize: 13.5 }}>{e.notes}</div></div>}
        {e.receiptImage && (
          <div style={{ marginTop: 14 }}>
            <div className="field-label">Receipt / Invoice</div>
            <img src={e.receiptImage} alt="Receipt" style={{ maxWidth: 320, borderRadius: 8, border: "1px solid var(--border)", marginTop: 6 }} />
          </div>
        )}
      </div>

      {/* Branch balance impact — the same figures the Branch Accounts pop-up and statement show for
          this expense: positive = the branch owes Faraj. Pending: what approving will do; approved:
          what approving did. A Head Office / legacy expense has no such block. */}
      {e.branchId && e.affectsBranchBalance && (
        <div className="card" style={{ padding: 18, marginBottom: 16 }}>
          <div className="ws-section-head" style={{ marginBottom: 10 }}><span className="ws-section-ico tone-warn"><Icon name="coins" size={18} /></span><div><h4>Branch Outstanding Balance — {e.branchName}</h4><p>{e.status === "approved" ? "This expense increased what the branch owes Faraj." : "Once approved, this expense will increase what the branch owes Faraj."} Amount in {cur}, plus its equivalent at the stored rate.</p></div></div>
          {impact ? (
            <div className="review-block">
              <div className="review-line"><span className="rl">Outstanding Before (CDF / USD)</span><span className="rv num">{fmt(impact.beforeCdf)} FC / ${fmt(impact.beforeUsd, 2)}</span></div>
              <div className="review-line"><span className="rl">This Expense</span><span className="rv num">+{fmt(impact.appliedCdf)} FC · +${fmt(impact.appliedUsd, 2)}</span></div>
              <div className="review-line"><span className="rl" style={{ fontWeight: 700 }}>{e.status === "approved" ? "Outstanding After" : "Projected Outstanding After Approval"} (CDF / USD)</span><span className="rv num" style={{ fontWeight: 700 }}>{fmt(impact.afterCdf)} FC / ${fmt(impact.afterUsd, 2)}</span></div>
            </div>
          ) : (
            <div style={{ fontSize: 12.5, color: "var(--muted)" }}>Balance context unavailable.</div>
          )}
        </div>
      )}
    </>
  );
}
