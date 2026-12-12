import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/session";
import { getSettings } from "@/lib/settings";
import { getCompanyExpenseDetail, withReportingAmounts } from "@/lib/expenses";
import ExpenseRateSummary from "@/components/expenses/ExpenseRateSummary";
import { hasPermission } from "@/lib/permissions";
import { getBranchAccess, canAccessBranch } from "@/lib/branchAccess";
import { companyExpenseNumber, fmtDate, fmt, money } from "@/lib/format";
import { getCompanyExpenseBalanceContext } from "@/app/actions";
import { getConfiguredTimezone, formatLocalDate, formatLocalTime } from "@/lib/timezone";
import { DOC_THEME } from "@/lib/docTheme";
import AutoPrint from "@/components/reports/AutoPrint";
import AccessDenied from "@/components/shared/AccessDenied";

export const dynamic = "force-dynamic";

const STATUS_LABEL: Record<string, string> = { draft: "Draft", submitted: "Submitted", approved: "Approved", rejected: "Rejected", cancelled: "Cancelled" };

export default async function PrintExpensePage({ params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/os");
  if (!(await hasPermission(user.id, "expense-management", "view"))) {
    return <div style={{ padding: 40 }}><AccessDenied module="this expense" /></div>;
  }
  // Per this module's decision to be permission-driven rather than role-hardcoded (see
  // lib/reports.ts's export-gate carve-out for "company-expense"), printing here checks the
  // module's own "export" permission instead of the Reports Center's admin-tier-only rule.
  if (!(await hasPermission(user.id, "expense-management", "export"))) {
    return <div style={{ padding: 40 }}><AccessDenied module="this expense" reason="Printing requires Expenses export permission." /></div>;
  }

  const { id } = await params;
  const [e, settings, tz] = await Promise.all([getCompanyExpenseDetail(id), getSettings(), getConfiguredTimezone()]);
  if (!e) return <div style={{ padding: 40 }}><AccessDenied module="this expense" reason="This expense no longer exists." hint={false} /></div>;

  // Same branch-scoping the on-screen detail page enforces (getCompanyExpenses excludes a
  // branch-restricted caller from a branchId=null "company-wide" expense too) — a direct print
  // URL must re-check it, not just the generic expense-management:view/export permissions above.
  const access = await getBranchAccess(user.id, user.roleRef?.key);
  const canView = access.allBranches || (e.branchId ? canAccessBranch(access, e.branchId) : false);
  if (!canView) return <div style={{ padding: 40 }}><AccessDenied module="this expense" reason="You are not assigned to the branch this expense belongs to." /></div>;
  // Branch balance impact (2026-09-27) — the same canonical before/after the detail page shows.
  const impact = e.affectsBranchBalance ? await getCompanyExpenseBalanceContext(e.id) : null;

  const now = new Date();
  const [{ reporting }] = await withReportingAmounts([e]);

  return (
    <div data-theme="light" style={{ maxWidth: 900, margin: "0 auto", padding: "0 0 40px" }}>
      <style>{`
        @media print {
          .no-print { display: none !important; }
          @page { margin: 16mm 10mm 20mm; }
          @page { @bottom-right { content: "Page " counter(page) " of " counter(pages); font-size: 8px; color: #69766F; } }
          body { background: #fff; }
        }
        body { background: #f3f5f4; }
      `}</style>
      <div className="no-print" style={{ height: 14 }} />

      <div style={{ fontFamily: "var(--sans, system-ui, sans-serif)", color: DOC_THEME.text }}>
        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 16, borderBottom: `2px solid ${DOC_THEME.brand}`, paddingBottom: 14, marginBottom: 16 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            {settings.companyLogo ? <img src={settings.companyLogo} alt={settings.companyName} style={{ width: 46, height: 46, objectFit: "contain", background: DOC_THEME.bandFill, borderRadius: 8, padding: 4 }} /> : null}
            <div>
              <div style={{ fontSize: 17, fontWeight: 750, color: DOC_THEME.text }}>{settings.companyName}</div>
              <div style={{ fontSize: 10.5, color: DOC_THEME.muted, marginTop: 2 }}>
                {[settings.companyAddress, settings.companyPhone, settings.companyEmail, settings.companyRegistrationNumber && `Reg. No: ${settings.companyRegistrationNumber}`, settings.companyTaxNumber && `Tax No: ${settings.companyTaxNumber}`].filter(Boolean).join("  ·  ")}
              </div>
            </div>
          </div>
          <div style={{ textAlign: "right", fontSize: 11.5, color: DOC_THEME.text }}>
            <div style={{ fontSize: 14.5, fontWeight: 700, marginBottom: 4 }}>Expense Voucher</div>
            <div>No: <b>{companyExpenseNumber(e.seq)}</b></div>
            <div>Date: <b>{fmtDate(e.date)}</b></div>
            <div>Status: <b>{STATUS_LABEL[e.status] ?? e.status}</b></div>
          </div>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(3,1fr)", gap: "10px 18px", background: DOC_THEME.bandFill, border: `1px solid ${DOC_THEME.border}`, borderRadius: 10, padding: "14px 18px", marginBottom: 16 }}>
          <div><div style={{ fontSize: 9.5, fontWeight: 700, textTransform: "uppercase", color: DOC_THEME.muted }}>Category</div><div style={{ fontSize: 13, fontWeight: 650, marginTop: 2 }}>{e.categoryName}</div></div>
          <div><div style={{ fontSize: 9.5, fontWeight: 700, textTransform: "uppercase", color: DOC_THEME.muted }}>Vendor</div><div style={{ fontSize: 13, fontWeight: 650, marginTop: 2 }}>{e.vendorName || "—"}</div></div>
          <div><div style={{ fontSize: 9.5, fontWeight: 700, textTransform: "uppercase", color: DOC_THEME.muted }}>Branch</div><div style={{ fontSize: 13, fontWeight: 650, marginTop: 2 }}>{e.branchName || "Head Office"}</div></div>
          <div><div style={{ fontSize: 9.5, fontWeight: 700, textTransform: "uppercase", color: DOC_THEME.muted }}>Amount</div><div style={{ fontSize: 13, fontWeight: 650, marginTop: 2 }}>{money(e.amount, e.currency as "CDF" | "USD")}</div></div>
          <div><div style={{ fontSize: 9.5, fontWeight: 700, textTransform: "uppercase", color: DOC_THEME.muted }}>Payment Method</div><div style={{ fontSize: 13, fontWeight: 650, marginTop: 2 }}>{e.paymentMethod}</div></div>
          {e.exchangeRate != null && <div><div style={{ fontSize: 9.5, fontWeight: 700, textTransform: "uppercase", color: DOC_THEME.muted }}>Exchange Rate</div><div style={{ fontSize: 13, fontWeight: 650, marginTop: 2 }}>1 USD = {fmt(e.exchangeRate)} CDF</div></div>}
          <div><div style={{ fontSize: 9.5, fontWeight: 700, textTransform: "uppercase", color: DOC_THEME.muted }}>Recorded By</div><div style={{ fontSize: 13, fontWeight: 650, marginTop: 2 }}>{e.createdByName}</div></div>
        </div>

        <div style={{ marginBottom: 12 }}><ExpenseRateSummary conversion={reporting[e.currency === "USD" ? "CDF" : "USD"]} savedRate={e.exchangeRate} print /></div>
        <div style={{ fontSize: 12 }}><b>Description: </b>{e.description}</div>
        {e.notes && <div style={{ marginTop: 10, fontSize: 12 }}><b>Notes: </b>{e.notes}</div>}
        {impact && (
          <div style={{ marginTop: 10, fontSize: 12 }}>
            <b>Branch outstanding balance ({e.branchName}): </b>{fmt(impact.beforeCdf)} FC / ${fmt(impact.beforeUsd, 2)} before → {fmt(impact.afterCdf)} FC / ${fmt(impact.afterUsd, 2)} {e.status === "approved" ? "after this expense" : "after approval (projected)"}
          </div>
        )}
        {e.approvedByName && <div style={{ marginTop: 10, fontSize: 12 }}><b>Approved By: </b>{e.approvedByName}{e.approvedAt ? ` · ${formatLocalDate(e.approvedAt, tz)}` : ""}</div>}

        <div style={{ display: "flex", gap: 40, marginTop: 30, flexWrap: "wrap" }}>
          <div style={{ flex: 1 }}>
            <div style={{ borderBottom: `1px solid ${DOC_THEME.text}`, height: 40 }} />
            <div style={{ fontSize: 11.5, fontWeight: 650, marginTop: 6 }}>Prepared By</div>
            <div style={{ fontSize: 10, color: DOC_THEME.muted, marginTop: 10 }}>Date: ______________________</div>
          </div>
          <div style={{ flex: 1 }}>
            <div style={{ borderBottom: `1px solid ${DOC_THEME.text}`, height: 40 }} />
            <div style={{ fontSize: 11.5, fontWeight: 650, marginTop: 6 }}>Approved By</div>
            <div style={{ fontSize: 10, color: DOC_THEME.muted, marginTop: 10 }}>Date: ______________________</div>
          </div>
        </div>

        <div style={{ marginTop: 20, paddingTop: 8, borderTop: `1px solid ${DOC_THEME.border}`, fontSize: 10.5, color: DOC_THEME.muted, display: "flex", justifyContent: "space-between" }}>
          <span>Generated by Faraj OS · {settings.companyName} · Confidential — for internal business use only</span>
          <span>{formatLocalDate(now, tz)} {formatLocalTime(now, tz, { withZone: true })}</span>
        </div>
      </div>

      <AutoPrint />
    </div>
  );
}
