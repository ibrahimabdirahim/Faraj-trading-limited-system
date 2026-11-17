import ExcelJS from "exceljs";
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/session";
import { getSettings } from "@/lib/settings";
import { getReportTable, reportMeta, parseReportFilters, reportRequiredModule, canAccessReportExport, ReportBranchAccessError, ReportDateRangeError, reportFilenamePeriod, type StatementSection } from "@/lib/reports";
import { getGeneratedReport } from "@/lib/reportHistory";
import { hasPermission } from "@/lib/permissions";
import { getBranchAccess } from "@/lib/branchAccess";
import { audit } from "@/lib/audit";
import { docColor, DOC_THEME } from "@/lib/docTheme";
import { fmtDate, splitCurrencyParts, uppercaseTotalsCell } from "@/lib/format";
import { getConfiguredTimezone, formatLocalDate, formatLocalDateStamp } from "@/lib/timezone";

const CRIT_ARGB = "FFDC2626";

// A negative-numbered cell's font color — red for negative, unset (inherit) otherwise. Never
// changes the number itself (numFmt still shows the "-" sign; no abs()/clamping).
function negFont(n: unknown, extra: Partial<ExcelJS.Font> = {}): Partial<ExcelJS.Font> {
  if (typeof n !== "number" || n >= 0) return extra;
  return { ...extra, color: { argb: CRIT_ARGB } };
}

// 2026-09-14 global number-formatting fix — every report builder's numericCols cell is a REAL
// JS number (see lib/reports.ts's own convention), never a currency-typed value at this layer,
// so this can't tell USD from CDF; the one thing it CAN safely tell is whether the figure
// genuinely carries cents (same "n % 1 === 0 ? 0 : 2" rule lib/format.ts's money()/unitMoney()
// already use for exactly this "currency unknown at this call site" case) — 0 decimals for a
// whole amount, 2 for a fractional one, both with thousands separators and the accounting
// negative-in-parentheses convention (";(...)" — never a bare "-", per the redesign's own rule),
// so Excel users can still sum/filter real numeric cells instead of getting a text string.
function excelNumFmt(n: number): string {
  return Number.isInteger(n) ? "#,##0;(#,##0)" : "#,##0.00;(#,##0.00)";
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
        cell.numFmt = excelNumFmt(val);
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
    if (section.numericCols.includes(ci) && typeof val === "number") cell.numFmt = excelNumFmt(val);
    cell.border = { top: { style: "thin", color: { argb: argb(brand) } } };
  });
  return cursor + 2;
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
  let table, settings, meta, tz;
  try {
    [table, settings, meta, tz] = await Promise.all([
      historical ? Promise.resolve(historical.table) : getReportTable(type, filters, access),
      getSettings(),
      Promise.resolve(reportMeta(type)),
      getConfiguredTimezone(),
    ]);
  } catch (err) {
    if (err instanceof ReportBranchAccessError) return NextResponse.json({ error: err.message }, { status: 403 });
    if (err instanceof ReportDateRangeError) return NextResponse.json({ error: err.message }, { status: 400 });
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
  const colCount = Math.max(table.columns.length, sec?.columns.length ?? 0, table.branchPerformance?.columns.length ?? 0, table.missingReportsPanel?.columns.length ?? 0, table.branchGoodsSection?.columns.length ?? 0, table.expenseBalanceSection?.columns.length ?? 0, bs?.expenses.columns.length ?? 0, bs?.supplierReport.columns.length ?? 0, bs?.conversions.columns.length ?? 0, 3);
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
  ws.getCell(4, 1).value = `As of: ${formatLocalDate(table.generatedAt, tz)}`;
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

    // 3-7. Cash Summary, Products Received, Supplier Report, Expenses, Currency Conversion Summary
    metaCursor = writeSection(ws, metaCursor, bs.cashSummary, brand, colCount);
    metaCursor = writeSection(ws, metaCursor, bs.goodsReceived, brand, colCount);
    metaCursor = writeSection(ws, metaCursor, bs.supplierReport, brand, colCount);
    metaCursor = writeSection(ws, metaCursor, bs.expenses, brand, colCount);
    metaCursor = writeSection(ws, metaCursor, bs.conversions, brand, colCount);
    metaCursor += 1;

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
    const filename = `${meta.slug}-report-${formatLocalDateStamp(tz)}${reportFilenamePeriod(meta.slug, filters)}.xlsx`;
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
        cell.numFmt = excelNumFmt(val);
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
      if (table.numericCols.includes(ci) && typeof val === "number") cell.numFmt = excelNumFmt(val);
      cell.border = { top: { style: "thin", color: { argb: argb(brand) } } };
    });
    cursor += 1;
  }
  // Report notes (the General Report's management view of the party rows) — same lines as the screen, Print, PDF and CSV; one merged, wrapped row each.
  if ((table.notes?.length ?? 0) > 0) {
    cursor += 1;
    for (const note of table.notes!) {
      ws.mergeCells(cursor, 1, cursor, Math.max(1, colCount));
      const c = ws.getCell(cursor, 1); c.value = note; c.alignment = { wrapText: true, vertical: "top" }; c.font = { size: 9, color: { argb: "FF555555" } };
      ws.getRow(cursor).height = Math.max(15, Math.ceil(note.length / 95) * 13);
      cursor += 1;
    }
  }

  for (const section of [sec, table.branchPerformance, table.missingReportsPanel, table.branchGoodsSection, table.expenseBalanceSection]) {
    if (!section) continue;
    cursor += 1;
    cursor = writeSection(ws, cursor, section, brand, colCount);
  }

  for (let i = 0; i < colCount; i++) {
    const header = table.columns[i] ?? sec?.columns[i] ?? table.branchPerformance?.columns[i] ?? table.missingReportsPanel?.columns[i] ?? table.branchGoodsSection?.columns[i] ?? table.expenseBalanceSection?.columns[i] ?? "";
    const widestMain = table.rows.map((r) => String(r[i] ?? "").length);
    const widestSec = sec?.rows.map((r) => String(r[i] ?? "").length) ?? [];
    const widest = Math.max(header.length, 0, ...widestMain, ...widestSec);
    ws.getColumn(i + 1).width = Math.min(32, Math.max(12, widest + 4));
  }
  ws.pageSetup.printArea = `A1:${ws.getColumn(colCount).letter}${cursor}`;

  const buffer = await wb.xlsx.writeBuffer();
  const filename = `${meta.slug}-report-${formatLocalDateStamp(tz)}${reportFilenamePeriod(meta.slug, filters)}.xlsx`;
  return new NextResponse(new Uint8Array(buffer), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${filename}"`,
    },
  });
}
