import ExcelJS from "exceljs";
import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/session";
import { getSettings } from "@/lib/settings";
import { DOC_THEME, docColor, drawColoredCompositeLines } from "@/lib/docTheme";
import { writeSheetTable, safeSheetName, looksNegative, drawPdfPageHeader, drawPdfFooters } from "@/lib/exportDoc";
import { audit } from "@/lib/audit";

// Generic "export whatever a table is currently showing" endpoint — the counterpart to the
// Reports module's per-report-type CSV/Excel/PDF routes (app/api/reports/[type]/*), for plain
// list tables (Suppliers, Products, Inventory, Users, etc.) that don't need that pipeline's
// statement formatting/report-history/permission-tiering. Runs server-side deliberately (not a
// client-bundled exceljs/jspdf) so no table's client JS bundle grows just for an export button —
// same reasoning as why the Reports routes already generate server-side. Auth-only: the caller
// already had to be permission-gated to see the rows it's posting here, so no separate
// per-export permission check is needed.
//
// The PDF-layout fields below (subtitle/orientation/columnWidthsPct/columnAlign/
// negativeRedColumns/boldLastRow) are ALL optional and PDF-only — every existing caller that
// doesn't pass them (Suppliers, Products, Inventory, Users, ...) gets byte-identical output to
// before; a caller with a genuinely wide, financial table (e.g. Branch Performance) can opt in
// to a properly laid-out landscape report instead of autoTable's unconstrained auto-sizing,
// without a second PDF-generation code path. Company header/logo/page-numbers (PDF) and the
// professional worksheet formatting (Excel) come from lib/exportDoc.ts, shared with
// app/api/statement/export/route.ts's multi-entity export so neither can drift from the other.
type ExportColumnAlign = "left" | "center" | "right";

export type ExportPayload = {
  format: "csv" | "excel" | "pdf";
  filename: string;
  title?: string;
  // Shown under the title, e.g. "Period: August 2026" — PDF and Excel.
  subtitle?: string;
  // Column header text. A "\n" in a label renders as a controlled, manual line break in the PDF
  // (autoTable respects literal newlines) instead of letting autoTable's own word-wrapping break
  // a long header at an arbitrary point — the CSV/Excel writers below strip it back to a space.
  columns: string[];
  rows: (string | number)[][];
  // Explicit PDF orientation. Omitted falls back to the existing columns.length > 6 heuristic,
  // so callers that never cared keep their current behavior exactly.
  orientation?: "portrait" | "landscape";
  // Percentage (of the usable page width, after margins) for each column, same length/order as
  // `columns`. Omitted lets autoTable auto-size columns as it always has.
  columnWidthsPct?: number[];
  // Per-column text alignment, same length/order as `columns`. Omitted defaults to left.
  columnAlign?: ExportColumnAlign[];
  // Column indices (0-based) whose negative numeric values render in the app's real "crit" red
  // instead of default text color — never converts/clamps the value itself, purely a color hint.
  negativeRedColumns?: number[];
  // When true, the LAST row in `rows` (e.g. "ALL BRANCHES TOTAL") is drawn bold with a shaded
  // background, matching the on-screen totals-row convention (report-totals-row) — PDF and Excel.
  boldLastRow?: boolean;
  // OPT-IN (Inventory downloads): lines written above the CSV table (title, location, currency, generated-at, totals) — a CSV has no subtitle, so
  // without this the file would lose that context. Omitted = byte-identical CSV to before for every other caller.
  csvHeaderLines?: string[];
};

// Neutralizes CSV/formula injection (CWE-1236) — a cell whose text starts with =, +, -, or @ is
// auto-executed as a formula the moment the file is opened in Excel/Sheets, and every field
// exported here can contain user-entered text (supplier names, notes, descriptions). Prefixing
// with a single quote is the standard mitigation both Excel and Sheets render as literal text.
function csvField(val: string | number): string {
  let s = String(val);
  if (/^[=+\-@]/.test(s)) s = `'${s}`;
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function buildCsv(columns: string[], rows: (string | number)[][], headerLines?: string[]): string {
  const plainColumns = columns.map((c) => c.replace(/\n/g, " "));
  const preamble = headerLines && headerLines.length > 0 ? [...headerLines.map((l) => csvField(String(l))), ""] : [];
  const lines = [...preamble, plainColumns.map(csvField).join(","), ...rows.map((r) => r.map(csvField).join(","))];
  return lines.join("\r\n") + "\r\n";
}

async function buildExcel(payload: ExportPayload): Promise<ArrayBuffer> {
  const { columns, rows, title, subtitle, boldLastRow } = payload;
  const wb = new ExcelJS.Workbook();
  wb.creator = "Faraj OS";
  wb.created = new Date();
  const settings = await getSettings();
  const ws = wb.addWorksheet(safeSheetName(title || "Export"), { views: [{ showGridLines: false }] });
  writeSheetTable(ws, { companyName: settings.companyName, title, subtitle, columns, rows, boldLastRow });
  return wb.xlsx.writeBuffer() as Promise<ArrayBuffer>;
}

// Exported (not just used by POST below) so a verification script can generate and inspect a
// real PDF via the exact same code path the app itself uses — never a second implementation to
// keep in sync. Async because it fetches the company header (name/logo) — every caller already
// awaits this from POST below.
export async function buildPdf(payload: ExportPayload): Promise<ArrayBuffer> {
  const { columns, rows, title, subtitle, columnWidthsPct, columnAlign, negativeRedColumns, boldLastRow } = payload;
  const settings = await getSettings();
  const orientation = payload.orientation ?? (columns.length > 6 ? "landscape" : "portrait");
  const doc = new jsPDF({ orientation, unit: "pt", format: "a4" });
  const margin = { left: 28, right: 28, top: 74, bottom: 40 };
  const pageWidth = doc.internal.pageSize.getWidth();
  const usableWidth = pageWidth - margin.left - margin.right;

  const columnStyles: Record<number, { cellWidth?: number; halign?: ExportColumnAlign }> = {};
  columns.forEach((_, i) => {
    columnStyles[i] = {
      ...(columnWidthsPct?.[i] ? { cellWidth: usableWidth * (columnWidthsPct[i] / 100) } : {}),
      ...(columnAlign?.[i] ? { halign: columnAlign[i] } : {}),
    };
  });

  const critColor = docColor("var(--crit)");
  const lastRowIndex = rows.length - 1;
  // Separator used to join independent CDF/USD amounts into one totals-row cell (see
  // totalsMonthlyCell in PerformanceComparisonTable.tsx) — splitting on it recovers each
  // currency's own figure so it can be colored by its own sign, instead of the whole cell
  // taking one color from whichever amount happens to come first.
  const CURRENCY_JOIN = " · ";

  autoTable(doc, {
    head: [columns],
    body: rows.map((r) => r.map(String)),
    startY: margin.top,
    margin,
    tableWidth: columnWidthsPct ? usableWidth : "auto",
    styles: { fontSize: 8.5, cellPadding: { top: 4, right: 5, bottom: 4, left: 5 }, lineColor: DOC_THEME.border, lineWidth: 0.5, valign: "middle", font: "helvetica" },
    headStyles: { fillColor: DOC_THEME.brand, textColor: "#FFFFFF", fontSize: 7.5, fontStyle: "bold", cellPadding: { top: 5, right: 5, bottom: 5, left: 5 }, halign: "center", valign: "middle" },
    alternateRowStyles: { fillColor: DOC_THEME.bandFill },
    columnStyles,
    showHead: "everyPage",
    didDrawPage: () => drawPdfPageHeader(doc, { settings, title, subtitle, margin }),
    didParseCell: (data) => {
      // Header row: only left-align Branch's own header, right-align stays center like the
      // rest — but every OTHER row (body) should follow the requested per-column alignment,
      // already set via columnStyles above; this hook only handles color, not alignment.
      if (data.section !== "body") return;
      const raw = String(data.cell.raw);
      const isComposite = negativeRedColumns?.includes(data.column.index) && raw.includes(CURRENCY_JOIN);
      if (isComposite) {
        // Blank the auto-drawn text (its line count — not content — drives row height, so this
        // doesn't change the cell's size) and hand actual drawing to didDrawCell below, which
        // colors each currency's line independently.
        data.cell.text = raw.split(CURRENCY_JOIN).map(() => "");
      } else {
        const isNegative = negativeRedColumns?.includes(data.column.index) && looksNegative(raw);
        if (isNegative) data.cell.styles.textColor = critColor;
      }
      if (boldLastRow && data.row.index === lastRowIndex) {
        data.cell.styles.fontStyle = "bold";
        data.cell.styles.fillColor = DOC_THEME.bandFill;
      }
    },
    didDrawCell: (data) => {
      if (data.section !== "body") return;
      const raw = String(data.cell.raw);
      if (!(negativeRedColumns?.includes(data.column.index) && raw.includes(CURRENCY_JOIN))) return;
      const parts = raw.split(CURRENCY_JOIN).map((text) => ({ text, negative: looksNegative(text) }));
      drawColoredCompositeLines(doc, data.cell.getTextPos(), data.cell.styles, parts, critColor, DOC_THEME.text);
    },
  });

  drawPdfFooters(doc, { settings, margin });
  return doc.output("arraybuffer");
}

export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });

  const body = (await req.json()) as ExportPayload;
  const { format, columns, rows } = body;
  const filename = (body.filename || "export").replace(/[^a-z0-9-_]+/gi, "-");
  if (!Array.isArray(columns) || !Array.isArray(rows)) {
    return NextResponse.json({ error: "Malformed export payload." }, { status: 400 });
  }
  // Bound the export size — this endpoint serializes the whole payload in-memory (no streaming),
  // matching the same practical ceiling the Reports module's exports already assume.
  if (rows.length > 20000) {
    return NextResponse.json({ error: "Too many rows to export at once (max 20,000)." }, { status: 400 });
  }

  await audit(user.id, "export", "Table", `Exported "${body.title || filename}" as ${format.toUpperCase()} (${rows.length} rows)`);

  if (format === "csv") {
    return new NextResponse(buildCsv(columns, rows, Array.isArray(body.csvHeaderLines) ? body.csvHeaderLines.slice(0, 20) : undefined), {
      headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${filename}.csv"` },
    });
  }

  if (format === "excel") {
    const buffer = await buildExcel(body);
    return new NextResponse(buffer, {
      headers: { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": `attachment; filename="${filename}.xlsx"` },
    });
  }

  // format === "pdf"
  const pdfBuffer = await buildPdf(body);
  return new NextResponse(pdfBuffer, {
    headers: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${filename}.pdf"` },
  });
}
