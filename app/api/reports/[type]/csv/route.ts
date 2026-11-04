import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/session";
import { getReportTable, reportMeta, parseReportFilters, reportRequiredModule, canAccessReportExport, ReportBranchAccessError, ReportDateRangeError, reportFilenamePeriod } from "@/lib/reports";
import { getGeneratedReport } from "@/lib/reportHistory";
import { hasPermission } from "@/lib/permissions";
import { getBranchAccess } from "@/lib/branchAccess";
import { audit } from "@/lib/audit";
import { getConfiguredTimezone, formatLocalDateStamp } from "@/lib/timezone";

// Quotes a CSV field only when it needs it (contains a comma, quote, or newline) — RFC 4180.
// Also neutralizes CSV/formula injection (CWE-1236): a cell starting with =, +, -, or @ is
// auto-executed as a formula the instant the file is opened in Excel/Sheets, and these rows can
// carry user-entered text (branch names, notes, supplier data). A leading single quote is the
// standard mitigation both Excel and Sheets render as literal text.
//
// 2026-09-14 global number-formatting fix — a genuine `number`-typed cell is rounded to 2
// decimals here (never more: CSV/spreadsheet numeric cells must stay comma-free and
// parenthesis-free so they re-import as real numbers, unlike the PDF/on-screen accounting
// display — see fmtReportCell's own comment for that display-only formatting) purely to strip
// unrounded floating-point noise (e.g. -103.4934497816594 -> -103.49); the sign and magnitude are
// unchanged, so the exported figure still reconciles exactly with the report it came from.
//
// 2026-09-14 live-verification fix — the formula-injection guard below must NEVER fire for a
// genuine `number`-typed cell: a real negative figure like -103.49 is not a formula-injection
// vector (that risk only exists for free-text string cells a user actually typed — branch names,
// notes, etc.), but the guard was applying uniformly to the stringified form of EVERY cell,
// prepending a literal "'" to any negative number and turning it into text a spreadsheet can no
// longer sum or filter (found live: CSV showed `'-103.49` instead of a real numeric -103.49).
// Restricting the check to non-numeric cells removes that false positive without weakening the
// mitigation for its actual target (user-entered text).
function csvField(val: string | number): string {
  if (typeof val === "number") return String(Math.round(val * 100) / 100);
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
  let table, meta, tz;
  try {
    [table, meta, tz] = await Promise.all([
      historical ? Promise.resolve(historical.table) : getReportTable(type, filters, access),
      Promise.resolve(reportMeta(type)),
      getConfiguredTimezone(),
    ]);
  } catch (err) {
    if (err instanceof ReportBranchAccessError) return NextResponse.json({ error: err.message }, { status: 403 });
    if (err instanceof ReportDateRangeError) return NextResponse.json({ error: err.message }, { status: 400 });
    throw err;
  }

  // A flat data export of the report's detailed table — column headers, every row, then the
  // totals row if there is one. Statement-style formatting (branch statement stat cards,
  // signatures, etc.) doesn't translate to a spreadsheet, so CSV always exports the plain
  // table, which every report type always has (see branchSummaryTable and friends).
  const lines = [toCsvRow(table.columns), ...table.rows.map(toCsvRow)];
  if (table.totals) lines.push(toCsvRow(table.totals));
  // Notes (the detailed reports' missing-historical-rate information, 2026-11-04) — a CSV has no heading to carry them.
  for (const note of table.notes ?? []) lines.push(toCsvRow(["Note", note]));
  const csv = lines.join("\r\n") + "\r\n";

  await audit(user.id, "export", "Report", `Exported ${meta.title} as CSV`);
  const filename = `${meta.slug}-report-${formatLocalDateStamp(tz)}${reportFilenamePeriod(meta.slug, filters)}.csv`;
  return new NextResponse(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
    },
  });
}
