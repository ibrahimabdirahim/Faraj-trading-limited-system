import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/session";
import { getSettings } from "@/lib/settings";
import { getConfiguredTimezone } from "@/lib/timezone";
import { getReportTable, reportMeta, parseReportFilters, reportRequiredModule, canAccessReportExport, ReportBranchAccessError, ReportDateRangeError } from "@/lib/reports";
import { getGeneratedReport } from "@/lib/reportHistory";
import { hasPermission } from "@/lib/permissions";
import { getBranchAccess } from "@/lib/branchAccess";
import AutoPrint from "@/components/reports/AutoPrint";
import ReportDocument from "@/components/reports/ReportDocument";
import AccessDenied from "@/components/shared/AccessDenied";

export const dynamic = "force-dynamic";

export default async function PrintReportPage({ params, searchParams }: { params: Promise<{ type: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/os");

  const { type } = await params;
  if (!(await hasPermission(user.id, reportRequiredModule(type), "view"))) {
    return <div style={{ padding: 40 }}><AccessDenied module="this report" /></div>;
  }
  // Hard rule, independent of the permission matrix: only Super Administrator and General
  // Administrator may print/export reports — except "company-expense", which is
  // permission-driven instead (see canAccessReportExport in lib/reports.ts).
  if (!(await canAccessReportExport(type, user.id, user.roleRef?.key))) {
    const reason = type === "company-expense"
      ? "Downloading, exporting, and printing this report requires the Expense Management export permission."
      : "Downloading, exporting, and printing reports is restricted to Super Administrator and General Administrator. Ask an administrator to generate this file for you.";
    return <div style={{ padding: 40 }}><AccessDenied module="this report" reason={reason} hint={false} /></div>;
  }
  const sp = await searchParams;
  const usp = new URLSearchParams(Object.entries(sp).flatMap(([k, v]) => (v === undefined ? [] : [[k, Array.isArray(v) ? v[0] : v] as [string, string]])));
  const access = await getBranchAccess(user.id, user.roleRef?.key);
  const historyId = usp.get("historyId");
  const historical = historyId ? await getGeneratedReport(historyId, access, type) : null;
  if (historyId && !historical) return <div style={{ padding: 40 }}><AccessDenied module="this report" reason="This report is no longer available." hint={false} /></div>;

  const filters = parseReportFilters(usp);
  let table, settings, meta, tz;
  try {
    [table, settings, meta, tz] = await Promise.all([
      historical ? Promise.resolve(historical.table) : getReportTable(type, filters, access),
      getSettings(),
      Promise.resolve(reportMeta(type)),
      getConfiguredTimezone(),
    ]);
  } catch (err) {
    if (err instanceof ReportBranchAccessError) return <div style={{ padding: 40 }}><AccessDenied module="this report" reason={err.message} /></div>;
    if (err instanceof ReportDateRangeError) return <div style={{ padding: 40 }}><AccessDenied module="this report" reason={err.message} hint={false} /></div>;
    throw err;
  }
  // historical.filterLabel is the exact label shown when this snapshot was first generated
  // (Report History always has one); a live, non-historical print/download falls back to a
  // minimal currency-only label since there's no per-filter name lookup wired up here.
  const filterLabel = historical ? historical.filterLabel : (filters.currency ? `${filters.currency} only` : "Both currencies");

  return (
    // data-theme="light" forces every CSS-custom-property-driven descendant (notably the
    // reused ReportCharts, which colors via var(--brand) etc.) to the fixed light palette —
    // ReportDocument itself is already fixed-light-theme, but without this a viewer with OS
    // dark mode on would otherwise get a dark-styled chart embedded in an otherwise light,
    // printed document.
    <div data-theme="light" style={{ maxWidth: 900, margin: "0 auto", padding: "0 0 40px" }}>
      <style>{`
        @media print {
          .no-print { display: none !important; }
          @page { margin: 16mm 10mm 20mm; }
          @page { @bottom-right { content: "Page " counter(page) " of " counter(pages); font-size: 8px; color: #69766F; } }
          body { background: #fff; }
          .report-chart-card { break-inside: avoid; }
        }
        body { background: #f3f5f4; }
      `}</style>

      <div className="no-print" style={{ height: 14 }} />

      <ReportDocument table={table} settings={settings} meta={meta} userName={historical ? historical.generatedByName : user.name} filterLabel={filterLabel} tz={tz} />

      <AutoPrint />
    </div>
  );
}
