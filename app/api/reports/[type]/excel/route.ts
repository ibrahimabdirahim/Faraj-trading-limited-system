import ExcelJS from "exceljs";
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/session";
import { getSettings } from "@/lib/settings";
import { getReportTable, reportMeta, parseReportFilters, reportRequiredModule, canAccessReportExport, ReportBranchAccessError, type StatementSection } from "@/lib/reports";
import { getGeneratedReport } from "@/lib/reportHistory";
import { hasPermission } from "@/lib/permissions";
import { getBranchAccess } from "@/lib/branchAccess";
import { audit } from "@/lib/audit";
import { docColor, DOC_THEME } from "@/lib/docTheme";
import { fmt, fmtDate, fmtTime } from "@/lib/format";
import { buildExecutiveSummary } from "@/lib/reportSummaryText";
import type { ReportTable } from "@/lib/reports";

function argb(hex: string): string {
  return "FF" + hex.replace("#", "").toUpperCase();
}

function summaryPair(cdf: number, usd: number): string {
  return `${fmt(Math.round(cdf))} CDF${usd ? ` · $${fmt(usd, 2)}` : ""}`;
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

function writeStatRow(ws: ExcelJS.Worksheet, cursor: number, label: string, cdf: number, usd: number, tone: keyof typeof TONE, colCount: number): number {
  const t = TONE[tone];
  ws.getCell(cursor, 1).value = label;
  ws.getCell(cursor, 1).font = { bold: true, color: { argb: argb(t.fg) } };
  ws.getCell(cursor, 2).value = `${fmt(Math.round(cdf))} CDF`;
  ws.getCell(cursor, 2).font = { bold: true, color: { argb: argb(t.fg) } };
  ws.getCell(cursor, 3).value = `$${fmt(usd, 2)} USD`;
  ws.getCell(cursor, 3).font = { bold: true, color: { argb: argb(t.fg) } };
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
      if (section.numericCols.includes(ci) && typeof val === "number") cell.numFmt = "#,##0";
      if (ri % 2 === 1) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: argb(DOC_THEME.bandFill) } };
      cell.border = { bottom: { style: "hair", color: { argb: "FFE6EAE8" } } };
    });
    cursor += 1;
  });

  const totalsRow = ws.getRow(cursor);
  section.totals.forEach((val, ci) => {
    const cell = totalsRow.getCell(ci + 1);
    cell.value = val;
    cell.font = { bold: true };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE2F1ED" } };
    if (section.numericCols.includes(ci) && typeof val === "number") cell.numFmt = "#,##0";
    cell.border = { top: { style: "thin", color: { argb: argb(brand) } } };
  });
  return cursor + 2;
}

// The three sections that close every report — after the detailed table/statement and any
// supplier section/signatures — same order and content as ReportDocument.tsx (print/preview)
// and the PDF route, so every export format agrees.
function writeExecutiveSummary(ws: ExcelJS.Worksheet, cursor: number, table: ReportTable, colCount: number): number {
  ws.getCell(cursor, 1).value = "Executive Summary";
  ws.getCell(cursor, 1).font = { bold: true, size: 10, color: { argb: argb(DOC_THEME.brandDark) } };
  cursor += 1;
  ws.mergeCells(cursor, 1, cursor, colCount);
  const cell = ws.getCell(cursor, 1);
  cell.value = buildExecutiveSummary(table);
  cell.alignment = { wrapText: true, vertical: "top" };
  cell.font = { size: 9.5 };
  ws.getRow(cursor).height = 60;
  return cursor + 2;
}

function writeKeyStatistics(ws: ExcelJS.Worksheet, cursor: number, table: ReportTable): number {
  ws.getCell(cursor, 1).value = "Key Statistics";
  ws.getCell(cursor, 1).font = { bold: true, size: 10, color: { argb: argb(DOC_THEME.brandDark) } };
  cursor += 1;
  const s = table.summary;
  const rows: [string, string][] = [
    ["Total Revenue", summaryPair(s.totalRevenueCdf, s.totalRevenueUsd)],
    ["Total Available Cash", summaryPair(s.totalAvailableCashCdf, s.totalAvailableCashUsd)],
    ["Total Expenses", summaryPair(s.totalExpensesCdf, s.totalExpensesUsd)],
    ["Total Supplier Payments", summaryPair(s.totalSupplierPaymentsCdf, s.totalSupplierPaymentsUsd)],
    ["Converted CDF → USD", s.totalConvertedToUsd ? `$${fmt(s.totalConvertedToUsd, 2)}` : "—"],
    ["Net Cash Position", summaryPair(s.netCashPositionCdf, s.netCashPositionUsd)],
    ["Transactions", String(s.transactionCount)],
    ["Branches Included", String(s.branchCount)],
    ...(s.missingReportsCount !== undefined ? ([
      ["Approved Reports", String(s.approvedReportsCount ?? 0)],
      ["Pending Reports", String(s.pendingReportsCount ?? 0)],
      ["Missing Reports", String(s.missingReportsCount ?? 0)],
    ] as [string, string][]) : []),
  ];
  for (const [label, value] of rows) {
    ws.getCell(cursor, 1).value = label;
    ws.getCell(cursor, 1).font = { color: { argb: "FF69766F" } };
    ws.getCell(cursor, 2).value = value;
    ws.getCell(cursor, 2).font = { bold: true };
    cursor += 1;
  }
  return cursor;
}

function writeNotes(ws: ExcelJS.Worksheet, cursor: number, colCount: number): number {
  ws.mergeCells(cursor, 1, cursor, colCount);
  const cell = ws.getCell(cursor, 1);
  cell.value = "Notes: ______________________________________________________";
  cell.font = { size: 9.5, color: { argb: "FF69766F" } };
  return cursor + 1;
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
  const rows: [string, string][] = [
    ["Total Cash Collected", summaryPair(bs.cashCollectedCdf, bs.cashCollectedUsd)],
    ["Total Expenses", summaryPair(bs.expensesCdf, bs.expensesUsd)],
    ["Total Supplier Payments", summaryPair(bs.paymentsCdf, bs.paymentsUsd)],
    ["Closing Cash Balance (CDF)", `${fmt(Math.round(bs.closingCdf))} CDF`],
    ["Closing Cash Balance (USD)", `$${fmt(bs.closingUsd, 2)}`],
  ];
  for (const [label, value] of rows) {
    ws.getCell(cursor, 1).value = label;
    ws.getCell(cursor, 1).font = { color: { argb: "FF69766F" } };
    ws.getCell(cursor, 2).value = value;
    ws.getCell(cursor, 2).font = { bold: true };
    cursor += 1;
  }
  return cursor;
}

// Prepared/Approved/Printed By + Printed Date — only what's real (no "Reviewed By"/"Version",
// neither exists as a workflow concept anywhere in this app). Same vertical label/value list
// shape as writeKeyStatistics/writeFinalTotals above.
function writeAuditInfo(ws: ExcelJS.Worksheet, cursor: number, rows: [string, string][]): number {
  ws.getCell(cursor, 1).value = "Audit Information";
  ws.getCell(cursor, 1).font = { bold: true, size: 12, color: { argb: argb(DOC_THEME.brandDark) } };
  cursor += 1;
  for (const [label, value] of rows) {
    ws.getCell(cursor, 1).value = label;
    ws.getCell(cursor, 1).font = { color: { argb: "FF69766F" } };
    ws.getCell(cursor, 2).value = value;
    ws.getCell(cursor, 2).font = { bold: true };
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
  const historical = historyId ? await getGeneratedReport(historyId, access) : null;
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
  const viewerName = user.name;
  const brand = docColor(meta.color);
  const sec = table.supplierSection;
  const bs = table.branchStatement;

  await audit(user.id, "export", "Report", `Exported ${meta.title} as Excel`);

  const wb = new ExcelJS.Workbook();
  wb.creator = settings.companyName;
  wb.created = new Date();
  const ws = wb.addWorksheet(table.title.slice(0, 31));
  const colCount = Math.max(table.columns.length, sec?.columns.length ?? 0, table.branchPerformance?.columns.length ?? 0, table.missingReportsPanel?.columns.length ?? 0, bs?.expenses.columns.length ?? 0, bs?.supplierReport.columns.length ?? 0, bs?.conversions.columns.length ?? 0, 3);

  // Logo is always saved as a PNG data URL (see components/settings/LogoUpload.tsx's
  // canvas.toDataURL("image/png")) — floats over the title band's top-left corner, same
  // placement as the PDF/print headers.
  if (settings.companyLogo.startsWith("data:image/png;base64,")) {
    const imageId = wb.addImage({ base64: settings.companyLogo, extension: "png" });
    ws.addImage(imageId, { tl: { col: 0.15, row: 0.15 }, ext: { width: 34, height: 34 } });
  }

  ws.pageSetup = {
    ...ws.pageSetup,
    paperSize: 9, // A4
    orientation: "portrait",
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    margins: { left: 0.5, right: 0.5, top: 0.6, bottom: 0.6, header: 0.3, footer: 0.3 },
    printTitlesRow: "1:6",
  };
  ws.headerFooter.oddFooter = `&LGenerated by Faraj OS · ${settings.companyName} · Confidential&C&D &T&RPage &P of &N`;
  ws.headerFooter.evenFooter = ws.headerFooter.oddFooter;

  ws.mergeCells(1, 1, 1, colCount);
  const titleCell = ws.getCell(1, 1);
  titleCell.value = settings.companyName;
  titleCell.font = { bold: true, size: 16, color: { argb: "FFFFFFFF" } };
  titleCell.alignment = { vertical: "middle", indent: settings.companyLogo ? 5 : 0 };
  ws.getRow(1).height = 26;
  for (let c = 1; c <= colCount; c++) ws.getCell(1, c).fill = { type: "pattern", pattern: "solid", fgColor: { argb: argb(brand) } };

  ws.mergeCells(2, 1, 2, colCount);
  const subCell = ws.getCell(2, 1);
  subCell.value = bs ? `Faraj OS – Business Operating System   |   Daily Operations Report — ${bs.branchName}` : `${table.title} — ${table.subtitle}`;
  subCell.font = { size: 11, color: { argb: "FFFFFFFF" } };
  for (let c = 1; c <= colCount; c++) ws.getCell(2, c).fill = { type: "pattern", pattern: "solid", fgColor: { argb: argb(DOC_THEME.brandDark) } };

  const contactLine = [settings.companyAddress, settings.companyPhone, settings.companyEmail, settings.companyRegistrationNumber && `Reg. No: ${settings.companyRegistrationNumber}`, settings.companyTaxNumber && `Tax No: ${settings.companyTaxNumber}`].filter(Boolean).join("  ·  ");
  ws.mergeCells(3, 1, 3, colCount);
  ws.getCell(3, 1).value = contactLine || " ";
  ws.getCell(3, 1).font = { size: 9, color: { argb: "FF69766F" } };

  ws.mergeCells(4, 1, 4, colCount);
  ws.getCell(4, 1).value = `No: ${bs?.reportNumber ?? table.documentNo}   ·   Period: ${table.reportingPeriod}   ·   Generated ${fmtDate(table.generatedAt)} ${fmtTime(table.generatedAt)} by ${userName}`;
  ws.getCell(4, 1).font = { size: 9, italic: true, color: { argb: "FF69766F" } };

  if (bs) {
    // Report metadata — Branch/Date/Status/Prepared By/Approved By, one row each.
    let metaCursor = 6;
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

    // 2. Executive Summary
    ws.getCell(metaCursor, 1).value = "Executive Summary";
    ws.getCell(metaCursor, 1).font = { bold: true, size: 12, color: { argb: argb(DOC_THEME.brandDark) } };
    metaCursor += 1;
    metaCursor = writeStatRow(ws, metaCursor, "Opening Cash", bs.openingCdf, bs.openingUsd, "neutral", colCount);
    metaCursor = writeStatRow(ws, metaCursor, "Cash Collected", bs.cashCollectedCdf, bs.cashCollectedUsd, "good", colCount);
    metaCursor = writeStatRow(ws, metaCursor, "Expenses", bs.expensesCdf, bs.expensesUsd, "crit", colCount);
    metaCursor = writeStatRow(ws, metaCursor, "Supplier Payments", bs.paymentsCdf, bs.paymentsUsd, "warn", colCount);
    metaCursor = writeStatRow(ws, metaCursor, "Currency Conversions", bs.conversionsCdf, bs.conversionsUsd, bs.conversionsCdf >= 0 && bs.conversionsUsd >= 0 ? "good" : "crit", colCount);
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

    // 9. Footer — Audit Information + signature lines (company name/timestamp are in the
    // sheet's headerFooter already set above).
    metaCursor = writeAuditInfo(ws, metaCursor, [
      ["Prepared By", bs.submittedBy],
      ["Approved By", bs.approvedBy ?? "Pending"],
      ["Printed By", viewerName],
      ["Printed Date", `${fmtDate(new Date())} ${fmtTime(new Date())}`],
    ]);
    metaCursor += 1;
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

    const buffer = await wb.xlsx.writeBuffer();
    const filename = `${meta.slug}-report-${new Date().toISOString().slice(0, 10)}.xlsx`;
    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${filename}"`,
      },
    });
  }

  const headerRowIdx = 6;
  const headerRow = ws.getRow(headerRowIdx);
  table.columns.forEach((col, i) => { headerRow.getCell(i + 1).value = col; });
  headerRow.eachCell((cell) => {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: argb(brand) } };
    cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
    cell.alignment = { vertical: "middle" };
    cell.border = { bottom: { style: "thin", color: { argb: "FFD6DCD9" } } };
  });
  headerRow.height = 20;

  table.rows.forEach((row, ri) => {
    const excelRow = ws.getRow(headerRowIdx + 1 + ri);
    row.forEach((val, ci) => {
      const cell = excelRow.getCell(ci + 1);
      cell.value = val;
      if (table.numericCols.includes(ci) && typeof val === "number") cell.numFmt = "#,##0";
      if (ri % 2 === 1) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: argb(DOC_THEME.bandFill) } };
      cell.border = { bottom: { style: "hair", color: { argb: "FFE6EAE8" } } };
    });
  });

  let cursor = headerRowIdx + 1 + table.rows.length;
  if (table.totals) {
    const totalsRow = ws.getRow(cursor);
    table.totals.forEach((val, ci) => {
      const cell = totalsRow.getCell(ci + 1);
      cell.value = val;
      cell.font = { bold: true };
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

  // Executive Summary + Key Statistics + Audit Information + Notes always close the document,
  // after the detailed table and any supplier/branch-performance/missing-reports sections.
  cursor += 1;
  cursor = writeExecutiveSummary(ws, cursor, table, colCount);
  cursor = writeKeyStatistics(ws, cursor, table);
  cursor += 1;
  cursor = writeAuditInfo(ws, cursor, [
    ["Prepared By", userName],
    ["Printed By", viewerName],
    ["Printed Date", `${fmtDate(new Date())} ${fmtTime(new Date())}`],
  ]);
  cursor += 1;
  cursor = writeNotes(ws, cursor, colCount);

  for (let i = 0; i < colCount; i++) {
    const header = table.columns[i] ?? sec?.columns[i] ?? table.branchPerformance?.columns[i] ?? table.missingReportsPanel?.columns[i] ?? "";
    const widestMain = table.rows.map((r) => String(r[i] ?? "").length);
    const widestSec = sec?.rows.map((r) => String(r[i] ?? "").length) ?? [];
    const widest = Math.max(header.length, 0, ...widestMain, ...widestSec);
    ws.getColumn(i + 1).width = Math.min(32, Math.max(12, widest + 4));
  }

  const buffer = await wb.xlsx.writeBuffer();
  const filename = `${meta.slug}-report-${new Date().toISOString().slice(0, 10)}.xlsx`;
  return new NextResponse(new Uint8Array(buffer), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${filename}"`,
    },
  });
}
