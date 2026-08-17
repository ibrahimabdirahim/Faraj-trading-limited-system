import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/session";
import { getReportTable, reportMeta, parseReportFilters, reportRequiredModule, canAccessReportExport, ReportBranchAccessError } from "@/lib/reports";
import { getGeneratedReport } from "@/lib/reportHistory";
import { hasPermission } from "@/lib/permissions";
import { getBranchAccess } from "@/lib/branchAccess";
import { audit } from "@/lib/audit";

// Quotes a CSV field only when it needs it (contains a comma, quote, or newline) — RFC 4180.
// Also neutralizes CSV/formula injection (CWE-1236): a cell starting with =, +, -, or @ is
// auto-executed as a formula the instant the file is opened in Excel/Sheets, and these rows can
// carry user-entered text (branch names, notes, supplier data). A leading single quote is the
// standard mitigation both Excel and Sheets render as literal text.
function csvField(val: string | number): string {
  let s = String(val);
  if (/^[=+\-@]/.test(s)) s = `'${s}`;
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function toCsvRow(cells: (string | number)[]): string {
  return cells.map(csvField).join(",");
}

export async function GET(req: Request, { params }: { params: Promise<{ type: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });

  const { type } = await params;
  if (!(await hasPermission(user.id, reportRequiredModule(type), "view"))) {
    return NextResponse.json({ error: "You do not have permission to view this report." }, { status: 403 });
  }
  // Hard rule, independent of the permission matrix: only Super Administrator and General
  // Administrator may download/export reports — except "company-expense", which is
  // permission-driven instead (see canAccessReportExport in lib/reports.ts).
  if (!(await canAccessReportExport(type, user.id, user.roleRef?.key))) {
    return NextResponse.json({ error: "You do not have permission to export this report." }, { status: 403 });
  }
  const searchParams = new URL(req.url).searchParams;
  const access = await getBranchAccess(user.id, user.roleRef?.key);
  const historyId = searchParams.get("historyId");
  const historical = historyId ? await getGeneratedReport(historyId, access, type) : null;
  if (historyId && !historical) return NextResponse.json({ error: "This report is no longer available." }, { status: 404 });

  const filters = parseReportFilters(searchParams);
  let table, meta;
  try {
    [table, meta] = await Promise.all([
      historical ? Promise.resolve(historical.table) : getReportTable(type, filters, access),
      Promise.resolve(reportMeta(type)),
    ]);
  } catch (err) {
    if (err instanceof ReportBranchAccessError) return NextResponse.json({ error: err.message }, { status: 403 });
    throw err;
  }

  // A flat data export of the report's detailed table — column headers, every row, then the
  // totals row if there is one. Statement-style formatting (branch statement stat cards,
  // signatures, etc.) doesn't translate to a spreadsheet, so CSV always exports the plain
  // table, which every report type always has (see branchSummaryTable and friends).
  const lines = [toCsvRow(table.columns), ...table.rows.map(toCsvRow)];
  if (table.totals) lines.push(toCsvRow(table.totals));
  const csv = lines.join("\r\n") + "\r\n";

  await audit(user.id, "export", "Report", `Exported ${meta.title} as CSV`);
  const filename = `${meta.slug}-report-${new Date().toISOString().slice(0, 10)}.csv`;
  return new NextResponse(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
    },
  });
}
