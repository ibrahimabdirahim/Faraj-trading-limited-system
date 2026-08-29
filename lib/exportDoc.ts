// Shared PDF/Excel document-writing pieces used by BOTH the generic single-table export route
// (app/api/export/route.ts) and the multi-entity Statement export route
// (app/api/statement/export/route.ts) — written once here so a company-header tweak, a number-
// format fix, or a border style change never has to be made twice.
import type ExcelJS from "exceljs";
import type { jsPDF } from "jspdf";
import type { AppSettings } from "./settings";
import { DOC_THEME, hexToRgb } from "./docTheme";

export const THIN_BORDER = { style: "thin" as const, color: { argb: "FFE6EAE8" } };

// A cell that's really a formatted number in disguise — "5,000,000", "-500,000", "(500,000)"
// (accounting-negative — see lib/format.ts's fmtAccounting; no longer produced by the Statement
// of Account path, which now uses the plain minus-sign convention like everywhere else, but this
// parser stays defensive and still recognizes the parenthesized form too), "5,000,000 CDF",
// "$5,000.50" — gets converted to a REAL Excel number with Excel's own number format applied,
// instead of staying a text string Excel can't sum/sort. Anything that doesn't cleanly parse
// (dates, references, descriptions, "—") is left as plain text. Never rounds/alters the value itself.
export function parseNumericCell(raw: string): { value: number; numFmt: string } | null {
  const s = raw.trim();
  if (!s || s === "—") return null;
  if (!/^\$?\(?-?[\d,]+(\.\d+)?\)?\s*(CDF|USD)?$/.test(s)) return null;
  const negative = s.startsWith("(") || s.startsWith("-");
  const currency = /\s(CDF|USD)$/.exec(s)?.[1];
  const digits = s.replace(/[()$,-]/g, "").replace(/\s*(CDF|USD)$/, "").trim();
  if (digits === "" || Number.isNaN(Number(digits))) return null;
  const value = (negative ? -1 : 1) * Number(digits);
  const decimals = digits.includes(".") ? "0.00" : "0";
  const prefix = s.startsWith("$") ? '"$"' : "";
  const suffix = currency ? ` "${currency}"` : "";
  const numFmt = `${prefix}#,##${decimals}${suffix};[Red](${prefix}#,##${decimals}${suffix})`;
  return { value, numFmt };
}

// A leading "-" or a parenthesized figure ("(500,000)", the accounting-negative convention — see
// lib/format.ts's fmtAccounting, unused by the Statement of Account path as of 2026-08-29, kept
// defensive here in case anything else ever produces it) both mean negative.
export function looksNegative(raw: string): boolean {
  const s = raw.trim();
  return s.startsWith("-") || s.startsWith("(");
}

// Writes one professional table (company/title/subtitle header rows, bold bordered column
// headers, real numeric cells with Excel number formats, frozen header row, autofilter, sized
// columns, optional bold+shaded last row) onto an ALREADY-CREATED worksheet — the caller owns
// workbook/worksheet creation so this can be called once for a single-table export or once per
// sheet in a multi-entity workbook.
export function writeSheetTable(ws: ExcelJS.Worksheet, opts: {
  companyName: string; title?: string; subtitle?: string;
  columns: string[]; rows: (string | number)[][]; boldLastRow?: boolean;
}) {
  const { companyName, title, subtitle, rows, boldLastRow } = opts;
  const plainColumns = opts.columns.map((c) => c.replace(/\n/g, " "));

  let r = 1;
  ws.getCell(r, 1).value = companyName;
  ws.getCell(r, 1).font = { bold: true, size: 14, color: { argb: "FF131C1A" } };
  r++;
  if (title) {
    ws.getCell(r, 1).value = title;
    ws.getCell(r, 1).font = { bold: true, size: 11, color: { argb: "FF0E7C6B" } };
    r++;
  }
  if (subtitle) {
    ws.getCell(r, 1).value = subtitle;
    ws.getCell(r, 1).font = { size: 9.5, color: { argb: "FF69766F" } };
    r++;
  }
  r++; // spacer row

  const headerRowIndex = r;
  const headerRow = ws.getRow(headerRowIndex);
  headerRow.values = plainColumns;
  headerRow.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 10 };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0E7C6B" } };
    cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
    cell.border = { top: THIN_BORDER, left: THIN_BORDER, bottom: THIN_BORDER, right: THIN_BORDER };
  });
  headerRow.height = 20;

  const lastRowIndex = rows.length - 1;
  rows.forEach((rowData, ri) => {
    const row = ws.getRow(headerRowIndex + 1 + ri);
    rowData.forEach((cellVal, ci) => {
      const cell = row.getCell(ci + 1);
      const parsed = typeof cellVal === "number" ? { value: cellVal, numFmt: "#,##0" } : parseNumericCell(String(cellVal));
      if (parsed) {
        cell.value = parsed.value;
        cell.numFmt = parsed.numFmt;
        cell.alignment = { horizontal: "right" };
      } else {
        cell.value = cellVal;
      }
      cell.border = { top: THIN_BORDER, left: THIN_BORDER, bottom: THIN_BORDER, right: THIN_BORDER };
      if (boldLastRow && ri === lastRowIndex) {
        cell.font = { bold: true };
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF1F8F6" } };
      }
    });
  });

  plainColumns.forEach((colName, ci) => {
    const contentLens = rows.map((rr) => String(rr[ci] ?? "").length);
    const width = Math.min(42, Math.max(colName.length + 4, ...contentLens, 10) + 2);
    ws.getColumn(ci + 1).width = width;
  });

  ws.views = [{ state: "frozen", ySplit: headerRowIndex, showGridLines: false }];
  ws.autoFilter = { from: { row: headerRowIndex, column: 1 }, to: { row: headerRowIndex, column: plainColumns.length } };
}

// A safe Excel worksheet name — strips characters Excel forbids and caps at its 31-char limit.
export function safeSheetName(name: string, fallback = "Sheet"): string {
  return name.replace(/[[\]*?/\\:]/g, "").slice(0, 31) || fallback;
}

// Company name + logo + report title/subtitle, redrawn on every page via autoTable's
// didDrawPage hook (or manually between entities) — the one page-header implementation every
// PDF route in this app draws from, so a design tweak is never made in two places.
export function drawPdfPageHeader(doc: jsPDF, opts: {
  settings: AppSettings; title?: string; subtitle?: string; margin: { left: number; right: number };
}) {
  const { settings, title, subtitle, margin } = opts;
  const pageWidth = doc.internal.pageSize.getWidth();
  const textRgb = hexToRgb(DOC_THEME.text);
  const mutedRgb = hexToRgb(DOC_THEME.muted);
  const borderRgb = hexToRgb(DOC_THEME.border);
  let textX = margin.left;
  const baseY = 30;
  if (settings.companyLogo) {
    try {
      const props = doc.getImageProperties(settings.companyLogo);
      const boxH = 22, boxW = (props.width / props.height) * boxH;
      doc.addImage(settings.companyLogo, props.fileType, margin.left, baseY - 17, Math.min(boxW, 32), boxH);
      textX = margin.left + Math.min(boxW, 32) + 8;
    } catch {
      // unreadable logo — fall back to text-only header
    }
  }
  doc.setFont("helvetica", "bold");
  doc.setFontSize(13);
  doc.setTextColor(...textRgb);
  doc.text(settings.companyName, textX, baseY - 4);
  if (title) {
    doc.setFontSize(11);
    doc.setTextColor(...textRgb);
    doc.text(title, pageWidth - margin.right, baseY - 10, { align: "right" });
  }
  if (subtitle) {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    doc.setTextColor(...mutedRgb);
    doc.text(subtitle, pageWidth - margin.right, baseY + 3, { align: "right" });
  }
  doc.setDrawColor(...borderRgb);
  doc.setLineWidth(0.75);
  doc.line(margin.left, baseY + 12, pageWidth - margin.right, baseY + 12);
}

// Footer + "Page X of Y" on every page of the finished document — must run after all content is
// laid out (page count is only known once the whole document exists).
export function drawPdfFooters(doc: jsPDF, opts: { settings: AppSettings; margin: { left: number; right: number } }) {
  const { settings, margin } = opts;
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const mutedRgb = hexToRgb(DOC_THEME.muted);
  const borderRgb = hexToRgb(DOC_THEME.border);
  const pageCount = doc.getNumberOfPages();
  for (let i = 1; i <= pageCount; i++) {
    doc.setPage(i);
    doc.setDrawColor(...borderRgb);
    doc.setLineWidth(0.5);
    doc.line(margin.left, pageHeight - 26, pageWidth - margin.right, pageHeight - 26);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7);
    doc.setTextColor(...mutedRgb);
    doc.text(`Generated by Faraj OS · ${settings.companyName} · Confidential — for internal business use only`, margin.left, pageHeight - 18);
    doc.text(`Page ${i} of ${pageCount}`, pageWidth - margin.right, pageHeight - 18, { align: "right" });
  }
}
