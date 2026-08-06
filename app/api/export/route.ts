import ExcelJS from "exceljs";
import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/session";
import { DOC_THEME } from "@/lib/docTheme";
import { audit } from "@/lib/audit";

// Generic "export whatever a table is currently showing" endpoint — the counterpart to the
// Reports module's per-report-type CSV/Excel/PDF routes (app/api/reports/[type]/*), for plain
// list tables (Suppliers, Products, Inventory, Users, etc.) that don't need that pipeline's
// statement formatting/report-history/permission-tiering. Runs server-side deliberately (not a
// client-bundled exceljs/jspdf) so no table's client JS bundle grows just for an export button —
// same reasoning as why the Reports routes already generate server-side. Auth-only: the caller
// already had to be permission-gated to see the rows it's posting here, so no separate
// per-export permission check is needed.
type ExportPayload = {
  format: "csv" | "excel" | "pdf";
  filename: string;
  title?: string;
  columns: string[];
  rows: (string | number)[][];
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
    const lines = [columns.map(csvField).join(","), ...rows.map((r) => r.map(csvField).join(","))];
    return new NextResponse(lines.join("\r\n") + "\r\n", {
      headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${filename}.csv"` },
    });
  }

  if (format === "excel") {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Export");
    ws.addRow(columns).font = { bold: true, color: { argb: "FFFFFFFF" } };
    ws.getRow(1).eachCell((cell) => { cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0E7C6B" } }; });
    for (const r of rows) ws.addRow(r);
    ws.columns.forEach((col) => { col.width = 18; });
    const buffer = await wb.xlsx.writeBuffer();
    return new NextResponse(buffer as ArrayBuffer, {
      headers: { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": `attachment; filename="${filename}.xlsx"` },
    });
  }

  // format === "pdf"
  const doc = new jsPDF({ orientation: columns.length > 6 ? "landscape" : "portrait" });
  if (body.title) {
    doc.setFontSize(14);
    doc.setTextColor(DOC_THEME.text);
    doc.text(body.title, 14, 15);
  }
  autoTable(doc, {
    head: [columns],
    body: rows.map((r) => r.map(String)),
    startY: body.title ? 20 : 12,
    headStyles: { fillColor: DOC_THEME.brand, textColor: "#FFFFFF" },
    styles: { fontSize: 8.5, cellPadding: 4 },
    alternateRowStyles: { fillColor: DOC_THEME.bandFill },
  });
  const pdfBuffer = doc.output("arraybuffer");
  return new NextResponse(pdfBuffer, {
    headers: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${filename}.pdf"` },
  });
}
