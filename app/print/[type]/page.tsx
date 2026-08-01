import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/session";
import { getSettings } from "@/lib/settings";
import { getReportTable, reportMeta, parseReportFilters, reportRequiredModule } from "@/lib/reports";
import { getGeneratedReport } from "@/lib/reportHistory";
import { hasPermission } from "@/lib/permissions";
import { canExportReports } from "@/lib/permissionTypes";
import AutoPrint from "@/components/reports/AutoPrint";
import ReportDocument from "@/components/reports/ReportDocument";
import AccessDenied from "@/components/shared/AccessDenied";

export const dynamic = "force-dynamic";

export default async function PrintReportPage({ params, searchParams }: { params: Promise<{ type: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  const { type } = await params;
  if (!(await hasPermission(user.id, reportRequiredModule(type), "view"))) {
    return <div style={{ padding: 40 }}><AccessDenied module="this report" /></div>;
  }
  // Hard rule, independent of the permission matrix: only Super Administrator and General
  // Administrator may print/export reports. See lib/permissionTypes.ts.
  if (!canExportReports(user.roleRef?.key)) {
    return <div style={{ padding: 40 }}><AccessDenied module="this report" reason="Downloading, exporting, and printing reports is restricted to Super Administrator and General Administrator. Ask an administrator to generate this file for you." /></div>;
  }
  const sp = await searchParams;
  const usp = new URLSearchParams(Object.entries(sp).flatMap(([k, v]) => (v === undefined ? [] : [[k, Array.isArray(v) ? v[0] : v] as [string, string]])));
  const historyId = usp.get("historyId");
  const historical = historyId ? await getGeneratedReport(historyId) : null;
  if (historyId && !historical) return <div style={{ padding: 40 }}><AccessDenied module="this report" reason="This report is no longer available." /></div>;

  const filters = parseReportFilters(usp);
  const [table, settings, meta] = await Promise.all([
    historical ? Promise.resolve(historical.table) : getReportTable(type, filters),
    getSettings(),
    Promise.resolve(reportMeta(type)),
  ]);

  return (
    <div style={{ maxWidth: 900, margin: "0 auto", padding: "0 0 40px" }}>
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

      <ReportDocument table={table} settings={settings} meta={meta} userName={historical ? historical.generatedByName : user.name} />

      <AutoPrint />
    </div>
  );
}
