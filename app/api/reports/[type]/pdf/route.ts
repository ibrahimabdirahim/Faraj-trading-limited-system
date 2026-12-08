import { jsPDF } from "jspdf";
import autoTable, { type CellHookData } from "jspdf-autotable";
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/session";
import { getSettings, type AppSettings } from "@/lib/settings";
import { getReportTable, reportMeta, parseReportFilters, reportRequiredModule, canAccessReportExport, ReportBranchAccessError, ReportDateRangeError, reportFilenamePeriod, type ReportTable, type StatementSection } from "@/lib/reports";
import { getGeneratedReport } from "@/lib/reportHistory";
import { hasPermission } from "@/lib/permissions";
import { getBranchAccess } from "@/lib/branchAccess";
import { audit } from "@/lib/audit";
import { docColor, DOC_THEME, drawColoredCompositeLines, hexToRgb } from "@/lib/docTheme";
import { fmtDate, fmtReportCell, splitCurrencyParts, uppercaseTotalsCell } from "@/lib/format";
import { getConfiguredTimezone, formatLocalDate, formatLocalTime, formatLocalDateStamp } from "@/lib/timezone";

// 2026-09-14 global number-formatting fix — every raw number in a numericCols-flagged cell (body
// or totals/foot row) is formatted via the SAME canonical fmtReportCell (lib/format.ts) the
// on-screen preview (ReportPreview.tsx's DataTable) uses, so the downloaded PDF can never show
// unrounded floating-point noise (e.g. -103.4934497816594) or disagree with what's on screen.
// Non-numeric cells (references, IDs, dates, statuses, already-formatted composite "CDF x · USD
// y" totals strings) pass through untouched — this never re-derives or rounds anything the
// report builder didn't already compute, only how a raw number already in the table is displayed.
function formatPdfRow(row: (string | number)[], numericCols: number[]): string[] {
  return row.map((v, i) => (numericCols.includes(i) && typeof v === "number" ? fmtReportCell(v) : String(v)));
}

function uppercaseTotalsRow(totals: (string | number)[], numericCols: number[]): string[] {
  return totals.map((v, i) => {
    const u = uppercaseTotalsCell(v, i);
    return numericCols.includes(i) && typeof u === "number" ? fmtReportCell(u) : String(u);
  });
}

// Colors negative numeric cells red (body and foot rows alike), and — for a foot-row cell whose
// text is a composite "CDF x · USD y" totals label (see lib/reports.ts's totalsLabel-building
// report types) — colors each currency independently by its own sign instead of the whole cell
// taking one color. `numericCols` is the same index list already used for right-alignment via
// columnStyles, so this only ever touches the columns that are actually numeric. Detects a
// negative cell by either a bare "-" (a composite/legacy cell not yet run through
// formatPdfRow/uppercaseTotalsRow above) or the accounting parentheses fmtReportCell now produces
// (e.g. "(103.49)") — both are real negative-value renderings, never just a hyphenated string.
export function negativeAndCompositeCellHooks(doc: jsPDF, numericCols: number[]) {
  const critHex = "#DC2626";
  return {
    didParseCell: (data: CellHookData) => {
      if (data.section === "head" || !numericCols.includes(data.column.index)) return;
      const raw = String(data.cell.raw);
      if (data.section === "foot") {
        data.cell.styles.halign = "right"; // footStyles would otherwise left-align a numeric total under right-aligned figures
        const parts = splitCurrencyParts(raw);
        if (parts) {
          data.cell.text = parts.map(() => "");
          return;
        }
      }
      const trimmed = raw.trim();
      if (trimmed.startsWith("-") || trimmed.startsWith("(")) data.cell.styles.textColor = critHex;
    },
    didDrawCell: (data: CellHookData) => {
      if (data.section !== "foot" || !numericCols.includes(data.column.index)) return;
      const parts = splitCurrencyParts(String(data.cell.raw));
      if (!parts) return;
      drawColoredCompositeLines(doc, data.cell.getTextPos(), data.cell.styles, parts, critHex, DOC_THEME.brandDark);
    },
  };
}

// The built-in PDF font has no "→" or "≈" glyph (each printed the whole line as garbled letter-spaced characters): say "to" and "~" in the PDF only.
const pdfSafe = (t: string) => t.replace(/\s*→\s*/g, " to ").replace(/≈/g, "~");

const HEADER_H = 34;
const META_H = 26;
const FOOTER_RESERVE = 22;

function headerHeight(table: ReportTable): number {
  return table.branchStatement ? HEADER_H + META_H : HEADER_H;
}

// Redrawn on every page (both the pages autoTable creates and any we add manually afterwards)
// so the logo, company block, and — for a single-branch statement — the Branch/Date/Status/
// Submitted-By/Approved-By metadata strip appear consistently throughout the document. A clean
// white header (no colored band) reads as a professional financial document, not a dashboard
// card — matches the in-app preview/print/Excel headers, which use the same treatment.
function drawHeader(doc: jsPDF, opts: { brand: [number, number, number]; settings: AppSettings; table: ReportTable; userName: string; filterLabel: string; tz: string }) {
  const { brand, settings, table, filterLabel, tz } = opts;
  const pageWidth = doc.internal.pageSize.getWidth();
  const bs = table.branchStatement;
  const textColor = hexToRgb(DOC_THEME.text);
  const mutedColor = hexToRgb(DOC_THEME.muted);

  let textX = 12;
  if (settings.companyLogo) {
    try {
      const props = doc.getImageProperties(settings.companyLogo);
      const boxH = 16, boxW = (props.width / props.height) * boxH;
      doc.addImage(settings.companyLogo, props.fileType, 10, 5, Math.min(boxW, 24), boxH);
      textX = 10 + Math.min(boxW, 24) + 5;
    } catch {
      // ignore unreadable logo, fall back to text-only header
    }
  }

  doc.setTextColor(...textColor);
  doc.setFontSize(13);
  doc.setFont("helvetica", "bold");
  doc.text(settings.companyName, textX, 11);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.5);
  doc.setTextColor(...mutedColor);
  const contactLine = [settings.companyAddress, settings.companyPhone, settings.companyEmail, settings.companyRegistrationNumber && `Reg. No: ${settings.companyRegistrationNumber}`, settings.companyTaxNumber && `Tax No: ${settings.companyTaxNumber}`].filter(Boolean).join("  ·  ");
  if (contactLine) doc.text(contactLine, textX, 17);

  const rightX = pageWidth - 12;
  doc.setFontSize(11);
  doc.setFont("helvetica", "bold");
  doc.setTextColor(...textColor);
  doc.text(bs ? `Daily Operations Report — ${bs.branchName}` : table.title, rightX, 10, { align: "right" });
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.5);
  doc.setTextColor(...mutedColor);
  doc.text(`As of: ${formatLocalDate(table.generatedAt, tz)}`, rightX, 16, { align: "right" });
  doc.text(`Period: ${pdfSafe(table.reportingPeriod)}`, rightX, 21, { align: "right" });
  doc.text(`Filters: ${filterLabel || "Both currencies"}`, rightX, 26, { align: "right" });

  doc.setDrawColor(...brand);
  doc.setLineWidth(0.6);
  doc.line(10, HEADER_H - 3, pageWidth - 10, HEADER_H - 3);
  doc.setLineWidth(0.2);

  if (bs) {
    const stripY = HEADER_H;
    doc.setFillColor(...hexToRgb(DOC_THEME.bandFill));
    doc.rect(0, stripY, pageWidth, META_H, "F");
    const cells: [string, string][] = [
      ["Branch", bs.branchName],
      ["Report Date", fmtDate(bs.reportDate)],
      ["Status", bs.status === "missing" ? "Not submitted" : bs.status[0].toUpperCase() + bs.status.slice(1)],
      ["Submitted By", bs.submittedBy],
      ["Approved By", bs.approvedBy ?? "—"],
      ["Generated", `${formatLocalDate(table.generatedAt, tz)} ${formatLocalTime(table.generatedAt, tz, { withZone: true })}`],
    ];
    const colW = (pageWidth - 20) / 3;
    cells.forEach(([label, value], i) => {
      const col = i % 3, row = Math.floor(i / 3);
      const x = 10 + col * colW;
      const y = stripY + 9 + row * 12;
      doc.setFontSize(6.3);
      doc.setFont("helvetica", "bold");
      doc.setTextColor(...hexToRgb(DOC_THEME.muted));
      doc.text(label.toUpperCase(), x, y);
      doc.setFontSize(9);
      doc.setFont("helvetica", "normal");
      doc.setTextColor(...hexToRgb(DOC_THEME.text));
      doc.text(value, x, y + 4.5);
    });
  }
}

function drawSectionTable(doc: jsPDF, opts: { section: StatementSection; y: number; brand: [number, number, number]; brandDark: [number, number, number]; band: [number, number, number]; table: ReportTable; settings: AppSettings; userName: string; filterLabel: string; tz: string }): number {
  const { section, y, brand, brandDark, band, table, settings, userName, filterLabel, tz } = opts;
  doc.setFontSize(11);
  doc.setFont("helvetica", "bold");
  doc.setTextColor(...brandDark);
  doc.text(section.title, 10, y);

  if (section.rows.length === 0) {
    doc.setFontSize(8.5);
    doc.setFont("helvetica", "normal");
    doc.setTextColor(...hexToRgb(DOC_THEME.muted));
    doc.text("None recorded.", 10, y + 7);
    return y + 14;
  }

  const cellHooks = negativeAndCompositeCellHooks(doc, section.numericCols);
  autoTable(doc, {
    startY: y + 4,
    head: [section.columns],
    body: section.rows.map((r) => formatPdfRow(r, section.numericCols)),
    foot: [uppercaseTotalsRow(section.totals, section.numericCols)],
    headStyles: { fillColor: brand, textColor: [255, 255, 255], fontStyle: "bold", fontSize: 7.5 },
    footStyles: { fillColor: [226, 241, 237], textColor: brandDark, fontStyle: "bold", fontSize: 7.5 },
    alternateRowStyles: { fillColor: band },
    styles: { fontSize: 7.5, cellPadding: 2 },
    columnStyles: Object.fromEntries(section.numericCols.map((i) => [i, { halign: "right" }])),
    margin: { left: 10, right: 10, top: headerHeight(table) + 6, bottom: FOOTER_RESERVE },
    didDrawPage: () => drawHeader(doc, { brand, settings, table, userName, filterLabel, tz }),
    didParseCell: cellHooks.didParseCell,
    didDrawCell: cellHooks.didDrawCell,
  });
  return (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 10;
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
  // A historyId re-renders the exact locked snapshot from Report History instead of
  // recomputing against (possibly since-changed) live data — see lib/reportHistory.ts.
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
  const brand = hexToRgb(docColor(meta.color));
  const brandDark = hexToRgb(DOC_THEME.brandDark);
  const band = hexToRgb(DOC_THEME.bandFill);
  const muted = hexToRgb(DOC_THEME.muted);
  const bs = table.branchStatement;
  // Wide, many-column reports (payments, company expenses, monthly profit-annual, etc.) get
  // landscape so columns aren't squeezed; the branch statement is card/section-based, not one
  // wide table, so it always stays portrait. Considers every section's own column count, not
  // just the main table's — matching the Excel route's colCount exactly (lines up just above
  // its own `landscape` decision), so a report whose main table is narrow but whose Supplier/
  // Branch-Performance/Missing-Reports section is wide doesn't stay squeezed in PDF while
  // Excel correctly goes landscape for the very same document.
  const pdfColCount = Math.max(table.columns.length, table.supplierSection?.columns.length ?? 0, table.branchPerformance?.columns.length ?? 0, table.missingReportsPanel?.columns.length ?? 0, table.branchGoodsSection?.columns.length ?? 0, table.expenseBalanceSection?.columns.length ?? 0);
  const orientation: "portrait" | "landscape" = !bs && pdfColCount >= 7 ? "landscape" : "portrait";

  await audit(user.id, "export", "Report", `Exported ${meta.title} as PDF`);

  const doc = new jsPDF({ unit: "mm", format: "a4", orientation });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const topMargin = headerHeight(table) + 6;
  const headerOpts = { brand, settings, table, userName, filterLabel, tz };
  drawHeader(doc, headerOpts);

  if (bs) {
    let y = topMargin + 4;

    // 3. Cash Summary, 4. Products Received, 5. Supplier Report, 6. Expenses,
    // 7. Currency Conversion Summary — each section checks for a page break the same way the
    // rest of this file does (drawSectionTable itself paginates via autoTable's didDrawPage).
    y = drawSectionTable(doc, { section: bs.cashSummary, y, brandDark, band, ...headerOpts });
    y = drawSectionTable(doc, { section: bs.goodsReceived, y, brandDark, band, ...headerOpts });
    y = drawSectionTable(doc, { section: bs.supplierReport, y, brandDark, band, ...headerOpts });
    y = drawSectionTable(doc, { section: bs.expenses, y, brandDark, band, ...headerOpts });
    y = drawSectionTable(doc, { section: bs.conversions, y, brandDark, band, ...headerOpts });

    y += 6;

    // 9. Signature lines (Prepared By/Approved By already shown in the header's meta band;
    // company name/page/timestamp are in the page-footer loop below, outside this bs/else
    // branch).
    if (y + 40 > pageHeight - FOOTER_RESERVE) {
      doc.addPage();
      drawHeader(doc, headerOpts);
      y = topMargin + 4;
    }

    const sigW = (pageWidth - 20 - 20) / 2;
    [["Manager Signature", 10], ["Approval Signature", 10 + sigW + 20]].forEach(([label, x]) => {
      const xn = Number(x);
      doc.setDrawColor(...hexToRgb(DOC_THEME.text));
      doc.line(xn, y + 12, xn + sigW, y + 12);
      doc.setFontSize(8.5); doc.setFont("helvetica", "bold"); doc.setTextColor(...hexToRgb(DOC_THEME.text));
      doc.text(String(label), xn, y + 17);
      doc.setFontSize(7.5); doc.setFont("helvetica", "normal"); doc.setTextColor(...muted);
      doc.text("Date: ______________________", xn, y + 23);
    });
  } else {
    const cellHooks = negativeAndCompositeCellHooks(doc, table.numericCols);
    // Main-table heading (the Expenses Report's "Expense Category Balances" caption).
    if (table.tableCaption) { doc.setFont("helvetica", "bold"); doc.setFontSize(10.5); doc.setTextColor(...hexToRgb(DOC_THEME.text)); doc.text(table.tableCaption, 10, topMargin + 2); }
    autoTable(doc, {
      startY: table.tableCaption ? topMargin + 6 : topMargin,
      head: [table.columns],
      body: table.rows.map((r) => formatPdfRow(r, table.numericCols)),
      foot: table.totals ? [uppercaseTotalsRow(table.totals, table.numericCols)] : undefined,
      headStyles: { fillColor: brand, textColor: [255, 255, 255], fontStyle: "bold" },
      footStyles: { fillColor: [226, 241, 237], textColor: brandDark, fontStyle: "bold" },
      alternateRowStyles: { fillColor: band },
      styles: { fontSize: 9, cellPadding: 2.5 },
      columnStyles: Object.fromEntries(table.numericCols.map((i) => [i, { halign: "right" }])),
      margin: { left: 10, right: 10, top: topMargin, bottom: FOOTER_RESERVE },
      didDrawPage: () => drawHeader(doc, headerOpts),
      didParseCell: cellHooks.didParseCell,
      didDrawCell: cellHooks.didDrawCell,
    });

    let y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 10;
    // Report notes (the General Report's management view of the party rows) — same lines as the screen, Print, Excel and CSV.
    if ((table.notes?.length ?? 0) > 0) {
      doc.setFont("helvetica", "normal"); doc.setFontSize(8); doc.setTextColor(...muted);
      for (const note of table.notes!) {
        const wrapped = doc.splitTextToSize(pdfSafe(note), pageWidth - 20) as string[];
        if (y + wrapped.length * 3.6 > pageHeight - FOOTER_RESERVE) { doc.addPage(); drawHeader(doc, headerOpts); y = topMargin; doc.setFont("helvetica", "normal"); doc.setFontSize(8); doc.setTextColor(...muted); }
        doc.text(wrapped, 10, y); y += wrapped.length * 3.6 + 1.5;
      }
      y += 4;
    }

    for (const sec of [table.supplierSection, table.branchPerformance, table.missingReportsPanel, table.branchGoodsSection, table.expenseBalanceSection]) {
      if (!sec) continue;
      const sectionHeadHeight = 20;
      if (y + sectionHeadHeight > pageHeight - FOOTER_RESERVE) {
        doc.addPage();
        drawHeader(doc, headerOpts);
        y = topMargin;
      }
      y = drawSectionTable(doc, { section: sec, y, brandDark, band, ...headerOpts });
    }
  }

  const pageCount = doc.getNumberOfPages();
  for (let i = 1; i <= pageCount; i++) {
    doc.setPage(i);
    const h = doc.internal.pageSize.getHeight();
    doc.setDrawColor(...hexToRgb(DOC_THEME.border));
    doc.line(10, h - 16, pageWidth - 10, h - 16);
    doc.setFontSize(7);
    doc.setFont("helvetica", "normal");
    doc.setTextColor(...muted);
    doc.text(`Generated by Faraj OS · ${settings.companyName} · Prepared by ${bs ? bs.submittedBy : userName} · Confidential — for internal business use only`, 10, h - 11);
    doc.text(`Report No: ${bs?.reportNumber ?? table.documentNo} · Generated ${formatLocalDate(new Date(), tz)} ${formatLocalTime(new Date(), tz, { withZone: true })}`, 10, h - 6.5);
    doc.text(`Page ${i} of ${pageCount}`, pageWidth - 10, h - 8.5, { align: "right" });
  }

  const buffer = Buffer.from(doc.output("arraybuffer"));
  const filename = `${meta.slug}-report-${formatLocalDateStamp(tz)}${reportFilenamePeriod(meta.slug, filters)}.pdf`;
  return new NextResponse(new Uint8Array(buffer), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${filename}"`,
    },
  });
}
