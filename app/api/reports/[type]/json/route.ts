import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/session";
import { getSettings } from "@/lib/settings";
import { getReportTable, reportMeta, parseReportFilters, reportRequiredModule } from "@/lib/reports";
import { getGeneratedReport } from "@/lib/reportHistory";
import { hasPermission } from "@/lib/permissions";
import { canExportReports } from "@/lib/permissionTypes";

// Feeds the in-app report preview — same data, same auth/permission gates as the
// PDF/Excel/print routes, just returned as JSON instead of rendered into a file. No new
// calculations happen here; getReportTable is the same function those routes already call.
// An optional ?historyId= re-serves the exact locked snapshot from Report History instead.
export async function GET(req: Request, { params }: { params: Promise<{ type: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });

  const { type } = await params;
  if (!(await hasPermission(user.id, reportRequiredModule(type), "view"))) {
    return NextResponse.json({ error: "You do not have permission to view this report." }, { status: 403 });
  }
  // Hard rule, independent of the permission matrix: only Super Administrator and General
  // Administrator may preview/download/print reports. See lib/permissionTypes.ts.
  if (!canExportReports(user.roleRef?.key)) {
    return NextResponse.json({ error: "Only Super Administrator and General Administrator can preview or export reports." }, { status: 403 });
  }
  const searchParams = new URL(req.url).searchParams;
  const historyId = searchParams.get("historyId");
  const historical = historyId ? await getGeneratedReport(historyId) : null;
  if (historyId && !historical) return NextResponse.json({ error: "This report is no longer available." }, { status: 404 });

  const filters = parseReportFilters(searchParams);
  const [table, settings, meta] = await Promise.all([
    historical ? Promise.resolve(historical.table) : getReportTable(type, filters),
    getSettings(),
    Promise.resolve(reportMeta(type)),
  ]);
  return NextResponse.json({ table, settings, meta, userName: historical ? historical.generatedByName : user.name });
}
