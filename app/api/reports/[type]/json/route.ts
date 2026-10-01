import { jsonNoStore } from "@/lib/apiResponse";
import { getCurrentUser } from "@/lib/session";
import { getSettings } from "@/lib/settings";
import { getConfiguredTimezone } from "@/lib/timezone";
import { getReportTable, reportMeta, parseReportFilters, reportRequiredModule, canAccessReportExport, ReportBranchAccessError, ReportDateRangeError } from "@/lib/reports";
import { getGeneratedReport } from "@/lib/reportHistory";
import { hasPermission } from "@/lib/permissions";
import { getBranchAccess } from "@/lib/branchAccess";

// Feeds the in-app report preview — same data, same auth/permission gates as the
// PDF/Excel/print routes, just returned as JSON instead of rendered into a file. No new
// calculations happen here; getReportTable is the same function those routes already call.
// An optional ?historyId= re-serves the exact locked snapshot from Report History instead.
export async function GET(req: Request, { params }: { params: Promise<{ type: string }> }) {
  const user = await getCurrentUser();
  if (!user) return jsonNoStore({ error: "Not authenticated" }, { status: 401 });

  const { type } = await params;
  if (!(await hasPermission(user.id, reportRequiredModule(type), "view"))) {
    return jsonNoStore({ error: "You do not have permission to view this report." }, { status: 403 });
  }
  // Hard rule, independent of the permission matrix: only Super Administrator and General
  // Administrator may preview/download/print reports — except "company-expense", which is
  // permission-driven instead (see canAccessReportExport in lib/reports.ts).
  if (!(await canAccessReportExport(type, user.id, user.roleRef?.key))) {
    return jsonNoStore({ error: "You do not have permission to preview or export this report." }, { status: 403 });
  }
  const searchParams = new URL(req.url).searchParams;
  const access = await getBranchAccess(user.id, user.roleRef?.key);
  const historyId = searchParams.get("historyId");
  const historical = historyId ? await getGeneratedReport(historyId, access, type) : null;
  if (historyId && !historical) return jsonNoStore({ error: "This report is no longer available." }, { status: 404 });

  const filters = parseReportFilters(searchParams);
  let table, settings, meta, tz;
  try {
    [table, settings, meta, tz] = await Promise.all([
      historical ? Promise.resolve(historical.table) : getReportTable(type, filters, access),
      getSettings(),
      Promise.resolve(reportMeta(type)),
      getConfiguredTimezone(),
    ]);
  } catch (err) {
    if (err instanceof ReportBranchAccessError) return jsonNoStore({ error: err.message }, { status: 403 });
    if (err instanceof ReportDateRangeError) return jsonNoStore({ error: err.message }, { status: 400 });
    throw err;
  }
  // table.summary always carries real revenue/cash/expense/payment totals, computed
  // unconditionally by getReportTable for every report type — including "company-expense",
  // whose own export gate above is permission-driven, not admin-only. The in-app preview
  // component never renders these fields today, but that's a UI choice, not a guarantee: this
  // is a network response, inspectable by the same authenticated caller regardless of what the
  // page happens to render. Mask them here the same way maskRevenue (lib/metrics.ts) already
  // masks the Dashboard's figures for a viewer without finance:view — never ship real revenue
  // over the wire to someone who isn't authorized to see it, even if nothing currently draws it.
  const canViewFinance = await hasPermission(user.id, "finance", "view");
  const responseTable = canViewFinance ? table : {
    ...table,
    summary: {
      ...table.summary,
      totalRevenueCdf: 0, totalRevenueUsd: 0,
      totalAvailableCashCdf: 0, totalAvailableCashUsd: 0,
      totalExpensesCdf: 0, totalExpensesUsd: 0,
      totalSupplierPaymentsCdf: 0, totalSupplierPaymentsUsd: 0,
      totalConvertedToUsd: 0,
      netCashPositionCdf: 0, netCashPositionUsd: 0,
    },
  };
  // userName = who originally generated this report (the historical snapshot's author, if
  // reopening one from Report History); viewerName = whoever is looking at it right now —
  // the two can differ, which is exactly what the Audit Information "Printed By" row needs.
  return jsonNoStore({ table: responseTable, settings, meta, tz, userName: historical ? historical.generatedByName : user.name, viewerName: user.name });
}
