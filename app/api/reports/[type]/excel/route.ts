import ExcelJS from "exceljs";
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/session";
import { getSettings } from "@/lib/settings";
import { getReportTable, reportMeta, parseReportFilters, reportRequiredModule, canAccessReportExport, ReportBranchAccessError, type StatementSection, type ReportTable } from "@/lib/reports";
import { getGeneratedReport } from "@/lib/reportHistory";
import { hasPermission } from "@/lib/permissions";
import { getBranchAccess } from "@/lib/branchAccess";
import { audit } from "@/lib/audit";
import { docColor, DOC_THEME } from "@/lib/docTheme";
import { dualAmountParts, fmt, fmtDate, splitCurrencyParts, uppercaseTotalsCell } from "@/lib/format";

const CRIT_ARGB = "FFDC2626";

// A negative-numbered cell's font color — red for negative, unset (inherit) otherwise. Never
// changes the number itself (numFmt still shows the "-" sign; no abs()/clamping).
function negFont(n: unknown, extra: Partial<ExcelJS.Font> = {}): Partial<ExcelJS.Font> {
  if (typeof n !== "number" || n >= 0) return extra;
  return { ...extra, color: { argb: CRIT_ARGB } };
}

// Turns independently-signed parts (see lib/format.ts's dualAmountParts/splitCurrencyParts)
// into ExcelJS rich text runs — each currency's own run gets its own color, instead of the
// whole cell taking one color (or none).
function partsToRichText(parts: { text: string; negative: boolean }[], normalArgb: string, bold: boolean): { richText: { text: string; font: Partial<ExcelJS.Font> }[] } {
  const runs: { text: string; font: Partial<ExcelJS.Font> }[] = [];
  parts.forEach((p, i) => {
    if (i > 0) runs.push({ text: " · ", font: { bold, color: { argb: normalArgb } } });
    runs.push({ text: p.text, font: { bold, color: { argb: p.negative ? CRIT_ARGB : normalArgb } } });
  });
  return { richText: runs };
}

// Renders a composite "CDF x · USD y" totals-label string as rich text. Returns null when the
// string isn't actually composite, so callers fall back to a plain value.
function richComposite(raw: string, normalArgb: string, bold: boolean): { richText: { text: string; font: Partial<ExcelJS.Font> }[] } | null {
  const parts = splitCurrencyParts(raw);
  return parts ? partsToRichText(parts, normalArgb, bold) : null;
}

function argb(hex: string): string {
  return "FF" + hex.replace("#", "").toUpperCase();
}

// Fixed light-theme tone palette for the statement's highlight rows — mirrors
// components/reports/ReportDocument.tsx and the PDF route exactly.
const TONE: Record<string, { bg: string; fg: string }> = {
  neutral: { bg: "#F1F5F9", fg: "#475569" },
  good: { bg: "#E6F5EC", fg: "#16A34A" },
  warn: { bg: "#FBF0DE", fg: "#C77300" },
  crit: { bg: "#FBE7E7", fg: "#DC2626" },
  brand: { bg: "#E2F1ED", fg: "#0A5D50" },
};

// CDF and USD each color by their OWN sign (falling back to the row's tone color when
// non-negative), matching StatCard/drawStatCard — a negative figure in one currency never tints
// the other, and never flips the whole row's tone/fill.
function writeStatRow(ws: ExcelJS.Worksheet, cursor: number, label: string, cdf: number, usd: number, tone: keyof typeof TONE, colCount: number): number {
  const t = TONE[tone];
  ws.getCell(cursor, 1).value = label;
  ws.getCell(cursor, 1).font = { bold: true, color: { argb: argb(t.fg) } };
  ws.getCell(cursor, 2).value = `${fmt(Math.round(cdf))} CDF`;
  ws.getCell(cursor, 2).font = { bold: true, color: { argb: cdf < 0 ? CRIT_ARGB : argb(t.fg) } };
  ws.getCell(cursor, 3).value = `$${fmt(usd, 2)} USD`;
  ws.getCell(cursor, 3).font = { bold: true, color: { argb: usd < 0 ? CRIT_ARGB : argb(t.fg) } };
  for (let c = 1; c <= colCount; c++) ws.getCell(cursor, c).fill = { type: "pattern", pattern: "solid", fgColor: { argb: argb(t.bg) } };
  ws.getRow(cursor).height = 20;
  return cursor + 1;
}

function writeSection(ws: ExcelJS.Worksheet, cursor: number, section: StatementSection, brand: string, colCount: number): number {
  ws.mergeCells(cursor, 1, cursor, colCount);
  ws.getCell(cursor, 1).value = section.title;
  ws.getCell(cursor, 1).font = { bold: true, size: 12, color: { argb: argb(DOC_THEME.brandDark) } };
  cursor += 2;

  if (section.rows.length === 0) {
    ws.getCell(cursor, 1).value = "None recorded.";
    ws.getCell(cursor, 1).font = { italic: true, color: { argb: "FF69766F" } };
    return cursor + 2;
  }

  const headerRow = ws.getRow(cursor);
  section.columns.forEach((col, i) => { headerRow.getCell(i + 1).value = col; });
  headerRow.eachCell((cell) => {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: argb(brand) } };
    cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
    cell.alignment = { vertical: "middle" };
    cell.border = { bottom: { style: "thin", color: { argb: "FFD6DCD9" } } };
  });
  headerRow.height = 20;
  cursor += 1;

  section.rows.forEach((row, ri) => {
    const excelRow = ws.getRow(cursor);
    row.forEach((val, ci) => {
      const cell = excelRow.getCell(ci + 1);
      cell.value = val;
      if (section.numericCols.includes(ci) && typeof val === "number") {
        cell.numFmt = "#,##0";
        cell.font = negFont(val);
      }
      if (ri % 2 === 1) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: argb(DOC_THEME.bandFill) } };
      cell.border = { bottom: { style: "hair", color: { argb: "FFE6EAE8" } } };
    });
    cursor += 1;
  });

  const totalsRow = ws.getRow(cursor);
  section.totals.forEach((val, ci) => {
    const cell = totalsRow.getCell(ci + 1);
    const uv = uppercaseTotalsCell(val, ci);
    const rich = typeof uv === "string" ? richComposite(uv, "FF000000", true) : null;
    if (rich) {
      cell.value = rich;
    } else {
      cell.value = uv;
      cell.font = negFont(uv, { bold: true });
    }
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE2F1ED" } };
    if (section.numericCols.includes(ci) && typeof val === "number") cell.numFmt = "#,##0";
    cell.border = { top: { style: "thin", color: { argb: argb(brand) } } };
  });
  return cursor + 2;
}

// A single plain-number row (Products Received, Total Products, Total Transactions) — same
// shell as writeStatRow but one figure, no CDF/USD split.
function writeMiniStatRow(ws: ExcelJS.Worksheet, cursor: number, label: string, value: number): number {
  ws.getCell(cursor, 1).value = label;
  ws.getCell(cursor, 1).font = { bold: true, color: { argb: "FF475569" } };
  ws.getCell(cursor, 2).value = value;
  ws.getCell(cursor, 2).font = { bold: true, color: { argb: "FF475569" } };
  for (const c of [1, 2]) ws.getCell(cursor, c).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF1F5F9" } };
  ws.getRow(cursor).height = 20;
  return cursor + 1;
}

// Final Totals — the closing recap for the single-branch Daily Operations Report, distinct
// from writeKeyStatistics' generic 9-row block (which reads table.summary, the same for every
// report type) since this reads the statement's own bs fields directly.
function writeFinalTotals(ws: ExcelJS.Worksheet, cursor: number, bs: NonNullable<ReportTable["branchStatement"]>): number {
  ws.getCell(cursor, 1).value = "Final Totals";
  ws.getCell(cursor, 1).font = { bold: true, size: 12, color: { argb: argb(DOC_THEME.brandDark) } };
  cursor += 1;
  const rows: [string, { text: string; negative: boolean }[]][] = [
    ["Total Cash Collected", dualAmountParts(bs.cashCollectedCdf, bs.cashCollectedUsd)],
    ["Total Expenses", dualAmountParts(bs.expensesCdf, bs.expensesUsd)],
    ["Total Supplier Payments", dualAmountParts(bs.paymentsCdf, bs.paymentsUsd)],
    ["Closing Cash Balance (CDF)", [{ text: `${fmt(Math.round(bs.closingCdf))} CDF`, negative: bs.closingCdf < 0 }]],
    ["Closing Cash Balance (USD)", [{ text: `$${fmt(bs.closingUsd, 2)}`, negative: bs.closingUsd < 0 }]],
  ];
  for (const [label, parts] of rows) {
    ws.getCell(cursor, 1).value = label;
    ws.getCell(cursor, 1).font = { color: { argb: "FF69766F" } };
    ws.getCell(cursor, 2).value = partsToRichText(parts, "FF000000", true);
    cursor += 1;
  }
  return cursor;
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
  let table, settings, meta;
  try {
    [table, settings, meta] = await Promise.all([
      historical ? Promise.resolve(historical.table) : getReportTable(type, filters, access),
      getSettings(),
      Promise.resolve(reportMeta(type)),
    ]);
  } catch (err) {
    if (err instanceof ReportBranchAccessError) return NextResponse.json({ error: err.message }, { status: 403 });
    throw err;
  }
  const userName = historical ? historical.generatedByName : user.name;
  // historical.filterLabel is the exact label shown when this snapshot was first generated
  // (Report History always has one); a live, non-historical download falls back to a minimal
  // currency-only label since there's no per-filter name lookup wired up here.
  const filterLabel = historical ? historical.filterLabel : (filters.currency ? `${filters.currency} only` : "Both currencies");
  const brand = docColor(meta.color);
  const sec = table.supplierSection;
  const bs = table.branchStatement;
  // Wide, many-column reports (payments, company expenses, monthly profit-annual, etc.) get
  // landscape so columns aren't squeezed; the branch statement is a vertical document (cards +
  // section tables), not one wide table, so it always stays portrait.
  const colCount = Math.max(table.columns.length, sec?.columns.length ?? 0, table.branchPerformance?.columns.length ?? 0, table.missingReportsPanel?.columns.length ?? 0, bs?.expenses.columns.length ?? 0, bs?.supplierReport.columns.length ?? 0, bs?.conversions.columns.length ?? 0, 3);
  const landscape = !bs && colCount >= 7;

  await audit(user.id, "export", "Report", `Exported ${meta.title} as Excel`);

  const wb = new ExcelJS.Workbook();
  wb.creator = settings.companyName;
  wb.created = new Date();
  const ws = wb.addWorksheet(table.title.slice(0, 31));

  // Logo is always saved as a PNG data URL (see components/settings/LogoUpload.tsx's
  // canvas.toDataURL("image/png")) — floats over the title band's top-left corner, same
  // placement as the PDF/print headers.
  if (settings.companyLogo.startsWith("data:image/png;base64,")) {
    const imageId = wb.addImage({ base64: settings.companyLogo, extension: "png" });
    ws.addImage(imageId, { tl: { col: 0.15, row: 0.15 }, ext: { width: 34, height: 34 } });
  }

  // HEADER_ROWS: 1 company, 2 report title, 3 contact, 4 As of, 5 Period, 6 Filters, 7 spacer —
  // the generic table's column-header row and the branch statement's meta block both start
  // right after, at HEADER_ROWS + 1, so there's one source of truth for where the header ends.
  const HEADER_ROWS = 7;
  ws.pageSetup = {
    ...ws.pageSetup,
    paperSize: 9, // A4
    orientation: landscape ? "landscape" : "portrait",
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    margins: { left: 0.5, right: 0.5, top: 0.6, bottom: 0.6, header: 0.3, footer: 0.3 },
    printTitlesRow: `1:${HEADER_ROWS + 1}`,
  };
  ws.headerFooter.oddFooter = `&LGenerated by Faraj OS · ${settings.companyName} · Prepared by ${bs ? bs.submittedBy : userName} · Confidential&CReport No: ${bs?.reportNumber ?? table.documentNo} · &D &T&RPage &P of &N`;
  ws.headerFooter.evenFooter = ws.headerFooter.oddFooter;

  ws.mergeCells(1, 1, 1, colCount);
  const titleCell = ws.getCell(1, 1);
  titleCell.value = settings.companyName;
  titleCell.font = { bold: true, size: 16, color: { argb: "FFFFFFFF" } };
  titleCell.alignment = { vertical: "middle", indent: settings.companyLogo ? 5 : 0 };
  ws.getRow(1).height = 26;
  for (let c = 1; c <= colCount; c++) ws.getCell(1, c).fill = { type: "pattern", pattern: "solid", fgColor: { argb: argb(brand) } };

  ws.mergeCells(2, 1, 2, colCount);
  const titleRowCell = ws.getCell(2, 1);
  titleRowCell.value = bs ? `Daily Operations Report — ${bs.branchName}` : table.title;
  titleRowCell.font = { size: 12, bold: true, color: { argb: "FFFFFFFF" } };
  for (let c = 1; c <= colCount; c++) ws.getCell(2, c).fill = { type: "pattern", pattern: "solid", fgColor: { argb: argb(DOC_THEME.brandDark) } };

  const contactLine = [settings.companyAddress, settings.companyPhone, settings.companyEmail, settings.companyRegistrationNumber && `Reg. No: ${settings.companyRegistrationNumber}`, settings.companyTaxNumber && `Tax No: ${settings.companyTaxNumber}`].filter(Boolean).join("  ·  ");
  ws.mergeCells(3, 1, 3, colCount);
  ws.getCell(3, 1).value = contactLine || " ";
  ws.getCell(3, 1).font = { size: 9, color: { argb: "FF69766F" } };

  ws.mergeCells(4, 1, 4, colCount);
  ws.getCell(4, 1).value = `As of: ${fmtDate(table.generatedAt)}`;
  ws.getCell(4, 1).font = { size: 9.5, bold: true, color: { argb: "FF2A3630" } };

  ws.mergeCells(5, 1, 5, colCount);
  ws.getCell(5, 1).value = `Period: ${table.reportingPeriod}`;
  ws.getCell(5, 1).font = { size: 9.5, bold: true, color: { argb: "FF2A3630" } };

  ws.mergeCells(6, 1, 6, colCount);
  ws.getCell(6, 1).value = `Filters: ${filterLabel || "Both currencies"}`;
  ws.getCell(6, 1).font = { size: 9.5, bold: true, color: { argb: "FF2A3630" } };

  if (bs) {
    // Report metadata — Branch/Date/Status/Prepared By/Approved By, one row each.
    let metaCursor = HEADER_ROWS + 1;
    const metaPairs: [string, string][] = [
      ["Branch", bs.branchName],
      ["Report Date", fmtDate(bs.reportDate)],
      ["Report Status", bs.status === "missing" ? "Not submitted" : bs.status[0].toUpperCase() + bs.status.slice(1)],
      ["Prepared By", bs.submittedBy],
      ["Approved By", bs.approvedBy ?? "—"],
    ];
    for (const [label, value] of metaPairs) {
      ws.getCell(metaCursor, 1).value = label;
      ws.getCell(metaCursor, 1).font = { bold: true, color: { argb: "FF69766F" } };
      ws.getCell(metaCursor, 2).value = value;
      ws.getCell(metaCursor, 2).font = { bold: true };
      metaCursor += 1;
    }
    metaCursor += 1;

    metaCursor = writeStatRow(ws, metaCursor, "Opening Cash", bs.openingCdf, bs.openingUsd, "neutral", colCount);
    metaCursor = writeStatRow(ws, metaCursor, "Cash Collected", bs.cashCollectedCdf, bs.cashCollectedUsd, "good", colCount);
    metaCursor = writeStatRow(ws, metaCursor, "Expenses", bs.expensesCdf, bs.expensesUsd, "crit", colCount);
    metaCursor = writeStatRow(ws, metaCursor, "Supplier Payments", bs.paymentsCdf, bs.paymentsUsd, "warn", colCount);
    metaCursor = writeStatRow(ws, metaCursor, "Currency Conversions", bs.conversionsCdf, bs.conversionsUsd, "neutral", colCount);
    metaCursor = writeStatRow(ws, metaCursor, "Closing Cash", bs.closingCdf, bs.closingUsd, "brand", colCount);
    metaCursor += 1;
    metaCursor = writeMiniStatRow(ws, metaCursor, "Products Received", bs.productsReceivedQty);
    metaCursor = writeMiniStatRow(ws, metaCursor, "Total Products", bs.distinctProductsReceived);
    metaCursor = writeMiniStatRow(ws, metaCursor, "Total Transactions", bs.transactionCount);
    metaCursor += 1;

    // 3-7. Cash Summary, Products Received, Supplier Report, Expenses, Currency Conversion Summary
    metaCursor = writeSection(ws, metaCursor, bs.cashSummary, brand, colCount);
    metaCursor = writeSection(ws, metaCursor, bs.goodsReceived, brand, colCount);
    metaCursor = writeSection(ws, metaCursor, bs.supplierReport, brand, colCount);
    metaCursor = writeSection(ws, metaCursor, bs.expenses, brand, colCount);
    metaCursor = writeSection(ws, metaCursor, bs.conversions, brand, colCount);

    // 8. Final Totals
    metaCursor = writeFinalTotals(ws, metaCursor, bs);
    metaCursor += 2;

    // 9. Signature lines (Prepared By/Approved By already shown in the meta block above;
    // company name/timestamp are in the sheet's headerFooter already set above).
    ws.getCell(metaCursor, 1).value = "Manager Signature: ______________________";
    ws.getCell(metaCursor, 1).font = { bold: true };
    metaCursor += 1;
    ws.getCell(metaCursor, 1).value = "Date: ______________________";
    metaCursor += 2;
    ws.getCell(metaCursor, 1).value = "Approval Signature: ______________________";
    ws.getCell(metaCursor, 1).font = { bold: true };
    metaCursor += 1;
    ws.getCell(metaCursor, 1).value = "Date: ______________________";

    for (let i = 0; i < colCount; i++) {
      const header = bs.supplierReport.columns[i] ?? bs.expenses.columns[i] ?? bs.conversions.columns[i] ?? bs.goodsReceived.columns[i] ?? "";
      ws.getColumn(i + 1).width = Math.min(32, Math.max(16, header.length + 6));
    }
    ws.pageSetup.printArea = `A1:${ws.getColumn(colCount).letter}${metaCursor}`;

    const buffer = await wb.xlsx.writeBuffer();
    const filename = `${meta.slug}-report-${new Date().toISOString().slice(0, 10)}.xlsx`;
    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${filename}"`,
      },
    });
  }

  const headerRowIdx = HEADER_ROWS + 1;
  const headerRow = ws.getRow(headerRowIdx);
  table.columns.forEach((col, i) => { headerRow.getCell(i + 1).value = col; });
  headerRow.eachCell((cell) => {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: argb(brand) } };
    cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
    cell.alignment = { vertical: "middle" };
    cell.border = { bottom: { style: "thin", color: { argb: "FFD6DCD9" } } };
  });
  headerRow.height = 20;
  // Frozen header row + dropdown filters on the column-header row so a long report stays
  // navigable/sortable once opened in Excel — scrolling never loses the column labels.
  ws.views = [{ state: "frozen", ySplit: headerRowIdx }];
  ws.autoFilter = { from: { row: headerRowIdx, column: 1 }, to: { row: headerRowIdx, column: table.columns.length } };

  table.rows.forEach((row, ri) => {
    const excelRow = ws.getRow(headerRowIdx + 1 + ri);
    row.forEach((val, ci) => {
      const cell = excelRow.getCell(ci + 1);
      cell.value = val;
      if (table.numericCols.includes(ci) && typeof val === "number") {
        cell.numFmt = "#,##0";
        cell.font = negFont(val);
      }
      if (ri % 2 === 1) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: argb(DOC_THEME.bandFill) } };
      cell.border = { bottom: { style: "hair", color: { argb: "FFE6EAE8" } } };
    });
  });

  let cursor = headerRowIdx + 1 + table.rows.length;
  if (table.totals) {
    const totalsRow = ws.getRow(cursor);
    table.totals.forEach((val, ci) => {
      const cell = totalsRow.getCell(ci + 1);
      const uv = uppercaseTotalsCell(val, ci);
      const rich = typeof uv === "string" ? richComposite(uv, "FF000000", true) : null;
      if (rich) {
        cell.value = rich;
      } else {
        cell.value = uv;
        cell.font = negFont(uv, { bold: true });
      }
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE2F1ED" } };
      if (table.numericCols.includes(ci) && typeof val === "number") cell.numFmt = "#,##0";
      cell.border = { top: { style: "thin", color: { argb: argb(brand) } } };
    });
    cursor += 1;
  }

  for (const section of [sec, table.branchPerformance, table.missingReportsPanel]) {
    if (!section) continue;
    cursor += 1;
    cursor = writeSection(ws, cursor, section, brand, colCount);
  }

  for (let i = 0; i < colCount; i++) {
    const header = table.columns[i] ?? sec?.columns[i] ?? table.branchPerformance?.columns[i] ?? table.missingReportsPanel?.columns[i] ?? "";
    const widestMain = table.rows.map((r) => String(r[i] ?? "").length);
    const widestSec = sec?.rows.map((r) => String(r[i] ?? "").length) ?? [];
    const widest = Math.max(header.length, 0, ...widestMain, ...widestSec);
    ws.getColumn(i + 1).width = Math.min(32, Math.max(12, widest + 4));
  }
  ws.pageSetup.printArea = `A1:${ws.getColumn(colCount).letter}${cursor}`;

  const buffer = await wb.xlsx.writeBuffer();
  const filename = `${meta.slug}-report-${new Date().toISOString().slice(0, 10)}.xlsx`;
  return new NextResponse(new Uint8Array(buffer), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${filename}"`,
    },
  });
}
