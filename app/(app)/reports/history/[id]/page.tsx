import { redirect } from "next/navigation";
import Link from "next/link";
import { getCurrentUser } from "@/lib/session";
import { hasPermission } from "@/lib/permissions";
import { reportRequiredModule, reportMeta, canAccessReportExport } from "@/lib/reports";
import { getGeneratedReport } from "@/lib/reportHistory";
import { isPreviousConventionReport, PREVIOUS_CONVENTION_NOTICE } from "@/lib/balanceConvention";
import { getBranchAccess } from "@/lib/branchAccess";
import { getSettings } from "@/lib/settings";
import { getConfiguredTimezone, formatLocalDate, formatLocalTime } from "@/lib/timezone";
import Icon from "@/components/shared/Icon";
import AccessDenied from "@/components/shared/AccessDenied";
import ReportPreview from "@/components/reports/ReportPreview";
import ReportExportActions from "@/components/reports/ReportExportActions";

export const dynamic = "force-dynamic";

// Reopens a persisted Report History snapshot exactly as it was generated — never recomputed
// against live (possibly since-changed) data. See lib/reportHistory.ts.
export default async function ViewGeneratedReportPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/os");

  const { id } = await params;
  const access = await getBranchAccess(user.id, user.roleRef?.key);
  const historical = await getGeneratedReport(id, access);
  if (!historical) return <div style={{ padding: 40 }}><AccessDenied module="this report" reason="This report is no longer available — it may have been deleted from Report History." hint={false} /></div>;

  const slug = historical.table.slug;
  if (!(await hasPermission(user.id, reportRequiredModule(slug), "view"))) {
    return <div style={{ padding: 40 }}><AccessDenied module="this report" /></div>;
  }
  // Hard rule, independent of the permission matrix: only Super Administrator and General
  // Administrator may preview/export/print reports — except "company-expense", which is
  // permission-driven instead (see canAccessReportExport in lib/reports.ts).
  if (!(await canAccessReportExport(slug, user.id, user.roleRef?.key))) {
    const reason = slug === "company-expense"
      ? "Viewing this report requires the Expense Management export permission."
      : "Viewing generated reports is restricted to Super Administrator and General Administrator.";
    return <div style={{ padding: 40 }}><AccessDenied module="this report" reason={reason} /></div>;
  }

  const [settings, tz] = await Promise.all([getSettings(), getConfiguredTimezone()]);
  const meta = reportMeta(slug);
  const data = { table: historical.table, settings, meta, userName: historical.generatedByName, viewerName: user.name, tz };

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-title">{historical.table.title}</div>
          <div className="page-sub">Report No: {historical.table.documentNo} · Generated {formatLocalDate(historical.generatedAt, tz)} {formatLocalTime(historical.generatedAt, tz, { withZone: true })} by {historical.generatedByName}</div>
        </div>
        <div className="head-actions">
          <Link href="/reports/history" className="btn"><Icon name="history" className="ico" size={15} />Back to All Reports</Link>
        </div>
      </div>

      <div className="card" style={{ padding: 16, marginBottom: 16, display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}>
        <span style={{ fontSize: 11.5, color: "var(--muted)", fontWeight: 600 }}>Export:</span>
        <ReportExportActions slug={slug} id={id} title={historical.table.title} canExport={true} />
      </div>

      {/* The locked report is shown exactly as issued — this notice only identifies a document whose
          Branch/Customer balances were issued under the previous convention (lib/balanceConvention.ts). */}
      {isPreviousConventionReport(slug, historical.generatedAt) && (
        <div className="notice" style={{ margin: "0 0 14px" }}><Icon name="info" className="ico" size={16} /><div>{PREVIOUS_CONVENTION_NOTICE}</div></div>
      )}
      <ReportPreview data={data} filterLabel={historical.filterLabel} />
    </>
  );
}
